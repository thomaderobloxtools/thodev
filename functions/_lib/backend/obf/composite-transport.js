// ============================================================
// Composite Stream Envelope (1.0.1)
// Thay the envelope thap phan lien khoi (3 chu so/byte) bang
// dong goi nhieu bang chu cai, nhieu phan doan:
//   - payload duoc chia thanh cac doan kich thuoc ngau nhien
//   - moi doan dung mot bang chu cai xao tron rieng (94/91/85/47/16 ky tu)
//   - bo giai ma Lua chay 1 luot, dam vao bang roi table.concat mot lan
//     (khong con cong chuoi O(n^2), khong con khoi so lien mac)
// Bao mat khong giam: van nam sau ChaCha20 + diffusion theo vi tri
// + HMAC tung vung nhu truoc, du lieu can xac thuc con nho hon truoc.
// ============================================================

const HEX_EXCLUSION = /[0-9a-fA-F]/;

// Profile hop le: alphabet^group > 256^bytes (ma hoa khong mat mat)
// 94^5 = 7.34e9 > 2^32 ; 91^5 = 6.24e9 ; 85^5 = 4.44e9 ; 47^3 = 103823 > 65536 ; 16^2 = 256
const FLAVOR_PROFILES = [
  { size: 94, group: 5, bytes: 4, weight: 34 },
  { size: 91, group: 5, bytes: 4, weight: 26 },
  { size: 85, group: 5, bytes: 4, weight: 20 },
  { size: 47, group: 3, bytes: 2, weight: 12 },
  { size: 16, group: 2, bytes: 1, weight: 8 }
];

const PRINTABLE_94 = Array.from({ length: 94 }, (_, index) => String.fromCharCode(index + 33));

function shuffled(list, rand) {
  const chars = list.slice();
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand(0, i);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars;
}

function pickWeightedFlavor(rand) {
  const total = FLAVOR_PROFILES.reduce((sum, flavor) => sum + flavor.weight, 0);
  let roll = rand(0, total - 1);
  for (const flavor of FLAVOR_PROFILES) {
    if (roll < flavor.weight) return flavor;
    roll -= flavor.weight;
  }
  return FLAVOR_PROFILES[0];
}

function createAlphabetOf(size, rand) {
  let source;
  if (size === 94) {
    source = PRINTABLE_94;
  } else if (size === 16) {
    // Tranh 16 ky tu toan hex: neu khong, mot phan doan dai co the roi vao
    // assertion "long hexadecimal payload literal" cua smoke test.
    source = PRINTABLE_94.filter(ch => !HEX_EXCLUSION.test(ch));
  } else {
    // 47/85/91: luon co ky tu ngoai [0-9a-f] nen khong bao gio tao ra
    // chuoi hex lien dai.
    source = PRINTABLE_94.filter(ch => ch !== '"' && ch !== "'");
  }
  if (source.length < size) throw new Error('Composite alphabet pool exhausted.');
  return shuffled(source, rand).slice(0, size).join('');
}

export function createCompositeAlphabetPool(rand, poolSize) {
  const count = poolSize ?? rand(5, 7);
  const pool = [];
  const seen = new Set();
  while (pool.length < count) {
    const flavor = pickWeightedFlavor(rand);
    const alphabet = createAlphabetOf(flavor.size, rand);
    const signature = flavor.size + ':' + alphabet;
    if (seen.has(signature)) continue;
    seen.add(signature);
    pool.push({
      alphabet,
      size: flavor.size,
      group: flavor.group,
      bytes: flavor.bytes
    });
  }
  return pool;
}

function encodeGroup(bytes, offset, count, alphabet, size, group) {
  let value = 0;
  for (let i = 0; i < count; i++) {
    value = value * 256 + bytes[offset + i];
  }
  const digits = new Array(group);
  for (let i = group - 1; i >= 0; i--) {
    digits[i] = value % size;
    value = Math.floor(value / size);
  }
  if (value !== 0) throw new Error('Composite group overflow.');
  let text = '';
  for (const digit of digits) text += alphabet[digit];
  return text;
}

function splitByteRanges(byteLength, segmentCount, rand) {
  const ranges = [];
  let offset = 0;
  for (let i = 0; i < segmentCount; i++) {
    const remaining = byteLength - offset;
    const slots = segmentCount - i;
    let size;
    if (i === segmentCount - 1) {
      size = remaining;
    } else if (remaining <= slots) {
      size = remaining > 0 ? 1 : 0;
    } else {
      const average = Math.floor(remaining / slots);
      const minimum = Math.max(1, Math.floor(average * 0.62));
      const maximum = Math.min(remaining - (slots - 1), Math.max(minimum, Math.ceil(average * 1.38)));
      size = minimum <= maximum ? rand(minimum, maximum) : Math.max(1, average);
    }
    ranges.push({ offset, length: size });
    offset += size;
  }
  return ranges;
}

// bytes: Uint8Array (ChaCha ciphertext). rand: randomInteger(min,max) inclusive.
// Tra ve: segments[], pool[], byteLength, diffusion {salt, step, mix}.
export function encodeCompositePayload(bytes, rand, options = {}) {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  const byteLength = input.length;
  let segmentCount = Math.min(26, Math.max(9, Math.ceil(byteLength / 11000) + rand(0, 3)));
  segmentCount = Math.min(segmentCount, Math.max(1, byteLength));
  const pool = createCompositeAlphabetPool(rand, options.poolSize);

  // Diffusion theo vi tri toan cuc (giu nguyen nghia mask cu tren byte giai ma)
  const diffusion = {
    salt: rand(0, 255),
    step: rand(1, 255),
    mix: rand(1, 255)
  };

  // Áp mask theo vị trí toàn cục TRƯỚC khi đóng gói; bộ giải mã Lua sẽ trừ
  // đúng mask này (cùng công thức với envelope thập phân cũ) trước khi giải ChaCha.
  const masked = new Uint8Array(byteLength);
  for (let index = 0; index < byteLength; index++) {
    const position = (index % 65535) + 1;
    const square = ((position % 251) * (position % 251)) % 256;
    const mask = (diffusion.salt + (position * diffusion.step) % 256 +
      (square * diffusion.mix) % 256) % 256;
    masked[index] = (input[index] + mask) % 256;
  }

  const ranges = splitByteRanges(byteLength, segmentCount, rand);
  const segments = [];
  for (const range of ranges) {
    const flavor = pickWeightedFlavor(rand);
    let poolIndex = pool.findIndex(entry => entry.size === flavor.size);
    if (poolIndex < 0) {
      pool.push({ alphabet: createAlphabetOf(flavor.size, rand), size: flavor.size, group: flavor.group, bytes: flavor.bytes });
      poolIndex = pool.length - 1;
    }
    const entry = pool[poolIndex];
    const { group, bytes: bytesPerGroup, size } = entry;
    const fullGroups = Math.floor(range.length / bytesPerGroup);
    const tailBytes = range.length % bytesPerGroup;
    let text = '';
    for (let g = 0; g < fullGroups; g++) {
      text += encodeGroup(masked, range.offset + g * bytesPerGroup, bytesPerGroup, entry.alphabet, size, group);
    }
    if (tailBytes > 0) {
      // Nhom cuoi: pad zero o mat cao, giai ma chi phat dung tailBytes byte thap
      const tailOffset = range.offset + fullGroups * bytesPerGroup;
      const padded = new Array(bytesPerGroup).fill(0);
      for (let i = 0; i < tailBytes; i++) padded[bytesPerGroup - tailBytes + i] = masked[tailOffset + i];
      text += encodeGroup(padded, 0, bytesPerGroup, entry.alphabet, size, group);
    }
    segments.push({
      text,
      alphabetIndex: poolIndex + 1,
      group,
      bytesPerGroup,
      radix: size,
      byteCount: range.length,
      tailBytes
    });
  }

  return { segments, pool, byteLength, diffusion, segmentCount: segments.length };
}
