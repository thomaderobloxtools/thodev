import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obfuscateLua, createPayloadRegionAuthentication } from '../obfuscator.js';
import { obfuscateSimpleLua, SIMPLE_OBFUSCATOR_MAX_BYTES } from '../simple-obfuscator.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { normalizeInputCode } from '../input-normalizer.js';
import { formatOutputSize } from '../output-format.js';
import {
  LIGHT_JOB_LIMIT_BYTES,
  MEDIUM_JOB_LIMIT_BYTES,
  canStartJob,
  classifyJobSize,
  createRandomOutputFilename,
  workerResourceLimitsFor,
  parseMemoryGuardMb
} from '../bot-runtime-policy.js';

const luaBin = process.env.LUA_BIN || 'lua5.1';

const botSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const obfuscatorSource = await readFile(new URL('../obfuscator.js', import.meta.url), 'utf8');
assert.equal((botSource.match(/\.setName\('obfuscate'\)/g) || []).length, 1, 'there must be exactly one /obfuscate command');
assert.equal((botSource.match(/\.setName\('obfuscate-simple'\)/g) || []).length, 1, 'there must be exactly one /obfuscate-simple command');
assert.ok(botSource.includes("const MAX_SIMPLE_SOURCE_BYTES = 500 * 1024"), 'simple upload limit must be 500 KB');
assert.ok(botSource.includes("setLabel('Stop Obfuscate')"), 'active progress messages must expose the stop button');
assert.ok(botSource.includes('ButtonStyle.Danger'), 'the stop button must be red');
assert.ok(botSource.includes("'Stop Process Obfuscate'"), 'stopped jobs must use the requested embed title');
assert.ok(botSource.includes("'• You stopped obfuscate in ' + stoppedAt + '%'"), 'stopped jobs must show the last progress percentage as a bullet');
assert.ok(botSource.includes('worker.terminate()'), 'the stop action must terminate the worker');
assert.ok(botSource.includes('createStopButtonRow(interaction.id)'), 'the stop button must remain on progress updates');
assert.ok(!botSource.includes('.addSubcommand('), 'the /obfuscate command must not use subcommands');
assert.ok(!botSource.includes(".setName('mode')"), 'the /obfuscate command must not expose a mode field');
assert.ok(botSource.includes(".setName('option')"), 'the command must expose one choice field');
assert.ok(botSource.includes("{ name: 'Upload File', value: 'file' }"), 'Upload File choice missing');
assert.ok(botSource.includes("{ name: 'Input Code', value: 'input' }"), 'Input Code choice missing');
assert.ok(botSource.includes('interaction.showModal(createInputModal(mode))'), 'Input Code must open the mode-specific modal');
assert.ok(botSource.includes('TDEV_MEMORY_GUARD_MB'), 'bot must guard total RSS before hosting memory exhaustion');
assert.equal(parseMemoryGuardMb(undefined), 440, 'memory guard must default to 440 MB');
assert.equal(parseMemoryGuardMb('0'), 0, 'zero must disable the RSS memory guard');
assert.equal(parseMemoryGuardMb('150'), 150, 'memory guard must accept explicit limits');
assert.equal(parseMemoryGuardMb('5000'), 4096, 'memory guard must clamp unsafe large values');
assert.equal(parseMemoryGuardMb('-5'), 0, 'negative memory guard values must clamp to zero');
assert.equal(parseMemoryGuardMb('invalid'), 440, 'invalid memory guard values must use the default');
assert.ok(!obfuscatorSource.includes('__regionHasNativeBits'), 'region authentication must not downgrade when native bit operations are missing');
assert.ok(!obfuscatorSource.includes('__verifyFastPayloadRegions'), 'legacy runtimes must use the HMAC-SHA256 region verifier');
assert.ok(botSource.includes('GatewayIntentBits.MessageContent'), 'the +obfvf text command must be enabled with Message Content intent');
assert.ok(botSource.includes("message.content.trim().toLowerCase() !== TOS_COMMAND"), 'the +obfvf command must be handled from guild messages');
assert.ok(botSource.includes('hasAcceptedTerms(message.author.id)'), 'already verified +obfvf users must be recognized');
assert.ok(botSource.includes("content: 'You have already verified.'"), 'already verified users must receive the requested reply');
assert.ok(botSource.includes('requireAcceptedTerms(interaction)'), 'slash commands and modal submissions must require accepted ToS');
assert.ok(botSource.includes('createRandomOutputFilename()'), 'each output attachment must use a generated filename');
assert.ok(botSource.includes("interaction.commandName === 'obfuscate-simple' ? 'simple' : 'standard'"), 'the two slash commands must route to separate obfuscation modes');
assert.ok(botSource.includes('The file is quite large, please wait a moment...'), 'large files must show the requested progress embed');
assert.ok(botSource.includes('The process will be improved in the near future.'), 'large-file completion embed text is missing');
assert.ok(botSource.includes('TDEV_MAX_QUEUED_JOBS'), 'the processing queue must be configurable');
assert.ok(botSource.includes("setCustomId(TOS_BUTTON_PREFIX + ':accept:' + userId)"), 'Accept must be bound to the ToS requester');
assert.ok(botSource.includes("setCustomId(TOS_BUTTON_PREFIX + ':decline:' + userId)"), 'Decline must be bound to the ToS requester');
assert.ok(botSource.includes("TOS_DECLINE_COLOR = 0xD94B4B"), 'Decline embed must use a red color');
assert.ok(botSource.includes("TOS_ACCEPT_COLOR = 0x2EAD66"), 'Accept embed must use a green color');
assert.ok(botSource.includes("ERROR_COLOR = 0x393A41"), 'error embeds must use the requested gray color');
assert.ok(botSource.includes('LARGE_FILE_EMBED_THRESHOLD = 1024 * 1024'), 'large-file embed threshold must be one MiB');
assert.ok(botSource.includes('revokeTermsAcceptance(interaction.user.id)'), 'Decline must revoke an earlier acceptance');
assert.equal(classifyJobSize(LIGHT_JOB_LIMIT_BYTES), 'light');
assert.equal(classifyJobSize(LIGHT_JOB_LIMIT_BYTES + 1), 'medium');
assert.equal(classifyJobSize(MEDIUM_JOB_LIMIT_BYTES + 1), 'large');
assert.equal(canStartJob('light', 1, 0, 2), true, 'a second light job should run alongside a light job');
assert.equal(canStartJob('medium', 1, 0, 2), false, 'medium jobs must wait for light jobs to finish');
assert.equal(canStartJob('light', 2, 0, 2), false, 'light concurrency must respect its cap');
assert.equal(canStartJob('large', 0, 1, 2), false, 'large jobs must run exclusively');
assert.deepEqual(workerResourceLimitsFor(1000), { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16, stackSizeMb: 8 });
assert.deepEqual(workerResourceLimitsFor(500000), { maxOldGenerationSizeMb: 160, maxYoungGenerationSizeMb: 24, stackSizeMb: 8 });
assert.deepEqual(workerResourceLimitsFor(2000000), { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 8 });
for (let i = 0; i < 10; i++) {
  assert.match(createRandomOutputFilename(), /^\d{20}\.txt$/, 'output filenames must contain exactly 20 digits');
}

assert.ok(botSource.includes('result.outputBytes instanceof Uint8Array'), 'bot must receive transferred output bytes');
assert.ok(botSource.includes("status: 'idle'"), 'bot presence must use Discord idle status');
assert.ok(botSource.includes("Wait Process...\\n[' + bar + '] ' + normalized + '%';"), 'progress must show the Wait Process label, ten-cell bar and percentage');
assert.ok(botSource.includes('Math.max(0, Math.min(100, Math.round(Number(percent) || 0)))'), 'progress percentage must be clamped to 0-100');
assert.ok((botSource.split('allowedMentions: { parse: [] }').length - 1) >= 3, 'all user-derived error replies must disable mention parsing');
assert.ok(!botSource.includes("status: 'online'"), 'bot presence must not use online status');
assert.ok(botSource.includes("interaction.options.getString('option', true)"), 'choice must be required');
assert.ok(botSource.includes("rawSource.length >= INPUT_CODE_MAX_LENGTH"), 'modal must warn at Discord’s hard character limit');
assert.ok(botSource.includes("normalizeInputCode(rawSource)"), 'modal source must be normalized before parsing');
assert.ok(botSource.includes("use Upload File for the full source."), 'modal must explain the full-file path for long scripts');
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);
const BOM = String.fromCharCode(0xfeff);
assert.equal(normalizeInputCode(BOM + 'local a = 1' + CR + LF + 'print(a)'), 'local a = 1' + LF + 'print(a)', 'BOM and CRLF should be normalized');
assert.equal(formatOutputSize(950), '950 B', 'small output sizes must stay in bytes');
assert.equal(formatOutputSize(1024), '1.02 KB', 'kilobyte display must use decimal units');
assert.equal(formatOutputSize(1005650), '1.01 MB', 'a file over one million bytes must display in MB');
assert.equal(formatOutputSize(1650000), '1.65 MB', 'megabyte display must preserve decimal MB values');
assert.equal(normalizeInputCode('local a = 1' + CR + 'print(a)'), 'local a = 1' + LF + 'print(a)', 'lone CR should be normalized');
const fence = String.fromCharCode(96).repeat(3);
assert.equal(normalizeInputCode(fence + 'lua' + CR + LF + 'print("ok")' + CR + LF + fence), 'print("ok")', 'outer Markdown code fences should be removed');


const regionProbePayload = 'R'.repeat(70000);
const regionProbeKeys = {
  bytecodeKey: 23, operandKey: 31, payloadFirstKey: 47, payloadSecondKey: 53,
  firstKey: 11, secondKey: 17, flowKeyA: 59, flowKeyB: 61,
  integrity: {
    hashModulus: 2147483629, payloadModulusA: 2147483587, payloadModulusB: 2147483563,
    payloadMultiplierA: 65599, payloadMultiplierB: 131071, payloadPositionModulus: 65521
  }
};
const regionProbe = createPayloadRegionAuthentication(regionProbePayload, regionProbeKeys);
assert.ok(regionProbe.regionSize >= 16384 && regionProbe.regionSize <= 65536 && regionProbe.regionSize % 8192 === 0,
  'region authentication must randomize its bounded region size');
assert.equal(regionProbe.tags.length, Math.ceil(regionProbePayload.length / regionProbe.regionSize),
  'region authentication must create a tag for every payload region');
assert.equal(regionProbe.key.length, 32, 'region authentication key must be 256 bits');
assert.equal(regionProbe.buildId.length, 16, 'region authentication build ID must be 128 bits');
assert.ok(regionProbe.domain.length > Buffer.byteLength('TDEV_REGION_AUTH_V1\0', 'ascii'),
  'region authentication domain must include per-build random bytes');
const regionDomain = Buffer.from(regionProbe.domain);

for (let index = 0; index < regionProbe.tags.length; index++) {
  const chunk = Buffer.from(regionProbePayload.slice(index * regionProbe.regionSize, (index + 1) * regionProbe.regionSize), 'ascii');
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32BE(index + 1, 0);
  header.writeUInt32BE(chunk.length, 4);
  const expected = createHmac('sha256', Buffer.from(regionProbe.key))
    .update(regionDomain).update(Buffer.from(regionProbe.buildId)).update(header).update(chunk).digest();
  assert.ok(timingSafeEqual(expected, Buffer.from(regionProbe.tags[index])),
    'region authentication tag must bind the region bytes, order, length and per-build domain');
}

const modifiedRegion = Buffer.from(regionProbePayload, 'ascii');
modifiedRegion[regionProbe.regionSize + 3] ^= 1;
const modifiedChunk = modifiedRegion.subarray(regionProbe.regionSize, Math.min(regionProbe.regionSize * 2, modifiedRegion.length));
const modifiedHeader = Buffer.allocUnsafe(8);
modifiedHeader.writeUInt32BE(2, 0);
modifiedHeader.writeUInt32BE(modifiedChunk.length, 4);
const modifiedTag = createHmac('sha256', Buffer.from(regionProbe.key))
  .update(regionDomain).update(Buffer.from(regionProbe.buildId)).update(modifiedHeader).update(modifiedChunk).digest();
assert.ok(!timingSafeEqual(modifiedTag, Buffer.from(regionProbe.tags[1])),
  'changing a byte in a region must invalidate its HMAC authentication tag');
process.stdout.write('PASS payload-region-hmac | randomized regions | tamper-detected\n');

const cases = [
  {
    name: 'long-bracket-level-markers',
    source: 'local text = [==[long string containing ]] and ]=] safely]==]; print(text)',
    expected: 'long string containing ]] and ]=] safely',
    language: 'auto'
  },
  {
    name: 'string-and-table-call-sugar',
    source: 'local function echo(value) return value end; local text = echo "sugar"; local values = echo { 1, 2, 3 }; print(text, values[2])',
    expected: 'sugar\t2',
    language: 'auto'
  },
  {
    name: 'chained-string-methods',
    source: 'local result = ("hello"):upper():sub(1, 3); print(result)',
    expected: 'HEL',
    language: 'auto'
  },
  {
    name: 'metatable-arithmetic',
    source: 'local mt = { __add = function(a, b) return a.value + b.value end }; local left = setmetatable({ value = 19 }, mt); local right = setmetatable({ value = 23 }, mt); print(left + right)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'luau-type-alias-and-function-annotations',
    source: 'type Point = { x: number, y: number }; local function total(point: Point): number return point.x + point.y end; local point: Point = { x = 19, y = 23 }; print(total(point))',
    expected: '42',
    language: 'luau'
  },
  {
    name: 'luau-const-attributes-and-type-functions',
    source: 'const function double<T>(value: T): T\n  return value + value\nend\ntype function Identity<T>(value: type<T>)\n  return value\nend\nexport type function ExportedIdentity<T>(value: type<T>)\n  return value\nend\ntype NumberAlias = Identity<number>\nconst base: NumberAlias = 21\n@native function nativeFunction(value: number): number\n  return value + 1\nend\nlocal mapped = @[native, deprecated("superseded")] function(value: number): number\n  return value * 2\nend\nprint(double(base), mapped(21), nativeFunction(41))',
    expected: '42\t42\t42',
    language: 'auto'
  },
  {
    name: 'luau-interpolation',
    source: 'local name = "world"; print(`Hello, {name}! Sum: {1 + 2}`)',
    expected: 'Hello, world! Sum: 3',
    language: 'luau'
  },
  {
    name: 'luau-continue-compound-and-if-expression',
    source: 'local total = 0; for i = 1, 5 do if i % 2 == 0 then continue end; total += i end; local label = if total > 0 then "pos" else "nonpos"; print(label, total)',
    expected: 'pos\t9',
    language: 'luau'
  },
  {
    name: 'luau-generalized-table-iteration',
    source: 'local values = { 10, 20, 12 }; local total = 0; for _, value in values do total += value end; print(total)',
    expected: '42',
    language: 'luau'
  },
  {
    name: 'lua55-named-varargs',
    source: 'local function namedVarargFn(a, b, ...rest) local total = a + b; for _, value in ipairs(rest) do total = total + value end; return total end; print(namedVarargFn(1, 2, 3, 4, 5))',
    expected: '15',
    language: 'lua55'
  },
  {
    name: 'lua55-named-varargs-count-and-capture',
    source: 'local function make(...rest) return function() return rest.n, rest[1], rest[2] end end; local read = make(7, 8); print(read())',
    expected: '2\t7\t8',
    language: 'lua55'
  },
  {
    name: 'lua55-named-varargs-empty',
    source: 'local function count(...rest) return rest.n end; print(count())',
    expected: '0',
    language: 'lua55'
  },
  {
    name: 'lua55-named-varargs-table-mutable',
    source: 'local function change(...rest) rest[1] = 42; return rest[1], rest.n end; print(change(7, 8))',
    expected: '42\t2',
    language: 'lua55'
  },
  {
    name: 'luajit-ffi-long-string-call',
    source: 'local ffi = { cdef = function(value) return value end, typeof = function(value) return value end }; ffi.cdef[[typedef struct { int x; } Point;]]; local pointType = ffi.typeof("Point"); print(pointType)',
    expected: 'Point',
    language: 'luajit'
  },
  {
    name: 'plain-lua',
    source: 'print("hello")',
    expected: 'hello',
    language: 'auto'
  },
  {
    name: 'symbols-and-strings',
    source: 'local value = "@#$%^&*()-_=+[]{}|;:,.<>/?~"; print(value)',
    expected: '@#$%^&*()-_=+[]{}|;:,.<>/?~',
    language: 'auto'
  },
  {
    name: 'luau-type-annotation',
    source: '--!strict\nlocal answer: number = 42\nprint(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'table-and-arithmetic',
    source: 'local values = { left = 19, right = 23 }; print(values.left + values.right)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'lua53-bitwise-and-floor-division',
    source: 'local value = (29 // 5) + (7 & 3); print(value)',
    expected: '8',
    language: 'auto'
  },
  {
    name: 'lua53-floor-division-by-zero-error',
    source: 'local ok = pcall(function() return 1 // 0 end); print(ok)',
    expected: 'false',
    language: 'lua53',
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua53-modulo-by-zero-error',
    source: 'local ok = pcall(function() return 1 % 0 end); print(ok)',
    expected: 'false',
    language: 'lua53',
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua53-floating-division-by-zero',
    source: 'local ok, value = pcall(function() return 1 / 0 end); print(ok, value == math.huge)',
    expected: 'true\ttrue',
    language: 'lua53',
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua54-const-local',
    source: 'local answer<const> = 42; print(answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'luajit-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'luajit'
  },
  {
    name: 'lua55-basic',
    source: 'local value = 19 + 23; print(value)',
    expected: '42',
    language: 'lua55'
  },
  {
    name: 'roblox-getservice-style',
    source: '--!strict\nlocal game = {}\nfunction game:GetService(name: string)\n  return { Name = name }\nend\nlocal service = game:GetService("Players")\nprint(service.Name)',
    expected: 'Players',
    language: 'luau'
  },
  {
    name: 'captured-nil-and-false-registers',
    source: 'local function build() local missing; local flag = false; return function(value) if missing == nil and flag == false then missing = value; flag = true end; return missing, flag end end; local run = build(); print(run("first")); print(run("second"))',
    expected: 'first\ttrue\nfirst\ttrue',
    language: 'auto'
  },
  {
    name: 'deep-nested-upvalue-boxes',
    source: 'local function outer() local total = 4; return function() return function(delta) total = total + delta; return total end end end; local update = outer()(); print(update(2), update(3))',
    expected: '6\t9',
    language: 'auto'
  },
  {
    name: 'nested-closure-upvalue',
    source: 'local function build(base) local total = base; return function(delta) total = total + delta; return total end end; local add = build(19); print(add(23))',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'numeric-for-loop',
    source: 'local sum = 0; for i = 1, 5 do sum = sum + i end; print(sum)',
    expected: '15',
    language: 'auto'
  },
  {
    name: 'vararg-and-multiple-results',
    source: 'local function values(...) local a,b,c = ...; return a,b,c end; local a,b,c = values("alpha", 7, true); print(a,b,c)',
    expected: 'alpha\t7\ttrue',
    language: 'auto'
  },
  {
    name: 'unicode-string',
    source: 'print("Xin chào 🌌")',
    expected: 'Xin chào 🌌',
    language: 'auto'
  },
  {
    name: 'nested-table-access',
    source: 'local data = { nested = { answer = 42 } }; print(data.nested.answer)',
    expected: '42',
    language: 'auto'
  },
  {
    name: 'literal-secrecy-sentinel',
    source: 'local protectedValue = "THODEV_STATIC_SCAN_SENTINEL_7F3B9A"; print(protectedValue)',
    expected: 'THODEV_STATIC_SCAN_SENTINEL_7F3B9A',
    language: 'auto'
  },
  {
    name: 'bytewise-unicode-string-order',
    source: 'print("" < "𐀀", "" > "𐀀")',
    language: 'auto',
    differential: true
  },
  {
    name: 'numeric-concat-runtime-format',
    source: 'print(1.0 .. "", 1.5 .. "", 1e20 .. "")',
    language: 'auto',
    differential: true
  },
  {
    name: 'float-constant-folding-keeps-runtime-kind',
    source: 'print((1.0 + 2.0) .. "", (1 / 2) .. "", (-1.0) .. "")',
    language: 'auto',
    differential: true
  },
  {
    name: 'hex-integer-folding-keeps-integer-kind',
    source: 'print((0xDEAD + 1) .. "")',
    language: 'auto',
    differential: true
  },
  {
    name: 'hex-float-serialization-keeps-float-kind',
    source: 'print(0x1p3 .. "")',
    language: 'lua53',
    differential: true,
    onlyRuntime: 'lua5.3'
  },
  {
    name: 'lua53-wide-integer-literals',
    source: 'local left = 9007199254740993; local right = 9007199254740992; print(left == right, left - right)',
    language: 'lua53',
    differential: true
  },
  {
    name: 'closure-per-iteration-capture',
    source: 'local callbacks = {}; for i = 1, 3 do local value = i; callbacks[i] = function() return value end end; print(callbacks[1](), callbacks[2](), callbacks[3]())',
    language: 'auto',
    differential: true
  },
  {
    name: 'metatable-index-side-effects',
    source: 'local log = {}; local object = setmetatable({}, { __index = function(_, key) log[#log + 1] = "get:" .. key; return 40 end, __newindex = function(t, key, value) log[#log + 1] = "set:" .. key; rawset(t, key, value) end }); object.answer = 42; local value = object.missing; print(value, table.concat(log, ","))',
    language: 'auto',
    differential: true
  },
  {
    name: 'coroutine-yield-multiple-values',
    source: 'local co = coroutine.create(function(seed) local sent = coroutine.yield(seed + 1, nil, seed + 3); return sent * 2 end); local ok, first, middle, last = coroutine.resume(co, 10); local done, final = coroutine.resume(co, 21); print(ok, first, middle == nil, last, done, final)',
    language: 'auto',
    differential: true
  },
  {
    name: 'multi-assignment-evaluates-extra-values',
    source: 'local calls = 0; local function nextValue(value) calls = calls + 1; return value end; local a, b = nextValue(1), nextValue(2), nextValue(3); print(a, b, calls)',
    language: 'auto',
    differential: true
  },
  {
    name: 'dispatch-heavy-arithmetic-loop',
    source: 'local total = 0; for i = 1, 2500 do local value = (i * 7 + 13) % 23; if value < 8 then total = total + value * 3 - 1 else total = total + value / 2 end end; print(total)',
    language: 'auto',
    differential: true
  },
];


function countDecimalEscapesInLuaStrings(source) {
  let quote = null;
  let count = 0;
  for (let i = 0; i < source.length; i++) {
    const character = source[i];
    if (!quote) {
      if (character === "'" || character === '"') quote = character;
      continue;
    }
    if (character === quote) {
      quote = null;
      continue;
    }
    if (character !== String.fromCharCode(92)) continue;
    const next = source[i + 1] || '';
    if (next === String.fromCharCode(92) || next === quote) {
      i++;
      continue;
    }
    if (/^[0-9]$/.test(next)) {
      count++;
      let digits = 0;
      while (digits < 3 && /^[0-9]$/.test(source[i + 1] || '')) {
        i++;
        digits++;
      }
      continue;
    }
    i++;
  }
  return count;
}

function stripLuaStringLiterals(source) {
  const code = [];
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const character = source[i];
    if (quote) {
      if (character === String.fromCharCode(92)) {
        i++;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      code.push(' ');
      continue;
    }
    if (character === '[') {
      const opening = source.slice(i).match(/^\[(=*)\[/);
      if (opening) {
        const closing = ']' + opening[1] + ']';
        const closingIndex = source.indexOf(closing, i + opening[0].length);
        if (closingIndex === -1) break;
        i = closingIndex + closing.length - 1;
        code.push(' ');
        continue;
      }
    }
    code.push(character);
  }
  return code.join('');
}

function mutateLongestLuaStringLiteral(source) {
  let best = null;
  for (let i = 0; i < source.length; i++) {
    const quote = source[i];
    if (quote !== "'" && quote !== '"') continue;
    const positions = [];
    let j = i + 1;
    while (j < source.length) {
      const character = source[j];
      if (character === String.fromCharCode(92)) {
        const next = source[j + 1] || '';
        if (/^[0-9]$/.test(next)) {
          let digits = 0;
          while (digits < 3 && /^[0-9]$/.test(source[j + 1] || '')) {
            j++;
            digits++;
          }
          j++;
        } else {
          j += 2;
        }
        continue;
      }
      if (character === quote) break;
      if (/^[A-Za-z0-9]$/.test(character)) positions.push(j);
      j++;
    }
    if (j < source.length && positions.length > 32 &&
        (!best || positions.length > best.positions.length)) {
      best = { positions };
    }
    i = j;
  }
  if (!best) throw new Error('No sufficiently large encoded string literal was found for the tamper test.');
  const position = best.positions[Math.floor(best.positions.length / 2)];
  const replacement = source[position] === 'A' ? 'B' : 'A';
  return source.slice(0, position) + replacement + source.slice(position + 1);
}

function makeTamperRegressionSource() {
  const statements = ['local total = 0'];
  let expected = 0;
  for (let i = 1; i <= 80; i++) {
    const value = 'THODEV_TAMPER_SENTINEL_' + String(i).padStart(3, '0');
    statements.push('local item' + i + ' = ' + JSON.stringify(value));
    statements.push('total = total + #item' + i);
    expected += value.length;
  }
  statements.push('print(total)');
  return { source: statements.join('\n'), expected: String(expected) };
}

async function assertHookedPrimitiveRejected(luaBin, temporaryDirectory, output, name, overrides) {
  const hookPath = join(temporaryDirectory, 'hook-' + name + '.lua');
  const hookSource = [
    'local __base = getfenv(0)',
    'local __env = { _G = {} }',
    ...overrides,
    'setmetatable(__env, { __index = __base })',
    'local __ran = false',
    '__env.print = function() __ran = true end',
    'local __run = function(...)',
    output,
    'end',
    'setfenv(__run, __env)',
    'local __ok = pcall(__run)',
    'if __ran then error("Hooked primitive was not rejected: ' + name + '") end'
  ].join('\n');
  await writeFile(hookPath, hookSource, 'utf8');
  execFileSync(luaBin, [hookPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  process.stdout.write('PASS ' + luaBin + ' primitive-hook-integrity-' + name + '\n');
}
async function runWorker(source, language, mode = 'standard') {
  const sourceBytes = Uint8Array.from(Buffer.from(source, 'utf8'));
  return await new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../obfuscate-worker.js', import.meta.url), {
      workerData: { sourceBytes, language, mode },
      transferList: [sourceBytes.buffer],
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 8
      }
    });
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      reject(new Error('Worker regression test timed out.'));
    }, 180000);
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(result);
    };
    worker.on('message', message => {
      if (message && message.type === 'result') finish(null, message);
    });
    worker.once('error', error => finish(error));
    worker.once('exit', code => {
      if (!settled) finish(new Error('Worker exited before returning a result: ' + code));
    });
  });
}

if (luaBin === 'lua5.1') {
  const sourceUrl = 'https://raw.githubusercontent.com/thodev-212/thohub/a0861f379c4e99f62a3ae8f20092fd1fa9f7c2f2/script.lua';
  const response = await fetch(sourceUrl);
  assert.ok(response.ok, 'Could not retrieve the pinned Roblox parser regression source');
  const robloxSource = await response.text();
  assert.ok(robloxSource.length > 100000, 'Pinned Roblox regression source is unexpectedly short');

  for (const language of ['auto', 'luau']) {
    const result = await runWorker(robloxSource, language);
    assert.equal(result.ok, true,
      'full Roblox source must pass through the same Worker path as the Discord bot (' +
      language + '): ' + (result.message || 'unknown worker error'));
    assert.ok(result.outputBytes instanceof Uint8Array && result.outputBytes.byteLength > 1000,
      'Worker must transfer complete obfuscator output bytes (' + language + ')');
    const workerOutput = new TextDecoder().decode(result.outputBytes);
    assert.ok(workerOutput.startsWith('--// Obfuscator by thodev 1.0'),
      'Transferred Worker output must preserve the expected obfuscator header (' + language + ')');
    process.stdout.write('PASS full-roblox-script worker ' + language + '\n');
  }
}

await assert.rejects(
  () => obfuscateLua('goto finish\n::finish::', { language: 'lua52' }),
  error => error && /goto\/label/.test(error.message),
  'goto/labels must be rejected explicitly until VM jump semantics are implemented'
);
await assert.rejects(
  () => obfuscateLua('local resource <close> = {}', { language: 'lua54' }),
  error => error && /<close>/.test(error.message),
  'Lua 5.4 close attributes must not be silently compiled without unwinding semantics'
);
await assert.rejects(
  () => obfuscateLua('global explicitGlobal', { language: 'lua55' }),
  error => error && /explicit global declarations/.test(error.message),
  'Lua 5.5 explicit globals must be rejected until their scope semantics are implemented'
);
await assert.rejects(
  () => obfuscateLua('const immutable: number = 1; immutable = 2', { language: 'luau' }),
  error => error && /Không thể gán lại biến/.test(error.message),
  'Luau const bindings must be read-only after initialization'
);
await assert.rejects(
  () => obfuscateLua('const function immutable() return 1 end; immutable = function() return 2 end', { language: 'luau' }),
  error => error && /Không thể gán lại biến/.test(error.message),
  'Luau const function bindings must be read-only after initialization'
);
await assert.rejects(
  () => obfuscateLua('local function immutable(...rest) rest = {} end', { language: 'lua55' }),
  error => error && /Không thể gán lại biến/.test(error.message),
  'Lua 5.5 named vararg binding must be read-only'
);

const temporaryDirectory = await mkdtemp(join(tmpdir(), 'tdev-vm-smoke-'));

try {
  const previousDataDirectory = process.env.TDEV_DATA_DIR;
  process.env.TDEV_DATA_DIR = join(temporaryDirectory, 'tos-data');
  const {
    hasAcceptedTerms: hasAcceptedTermsTest,
    recordTermsAcceptance: recordTermsAcceptanceTest,
    revokeTermsAcceptance: revokeTermsAcceptanceTest,
    TOS_VERSION
  } = await import('../tos-store.js?smoke-test');
  const tosTestUser = '123456789012345678';
  assert.equal(await hasAcceptedTermsTest(tosTestUser), false, 'new users must not have accepted ToS');
  await Promise.all([
    recordTermsAcceptanceTest(tosTestUser),
    recordTermsAcceptanceTest('123456789012345679'),
    recordTermsAcceptanceTest('123456789012345680')
  ]);
  assert.equal(await hasAcceptedTermsTest(tosTestUser), true, 'accepted ToS must be persisted');
  const tosRecords = JSON.parse(await readFile(join(temporaryDirectory, 'tos-data', 'tos-acceptances.json'), 'utf8'));
  assert.equal(tosRecords[tosTestUser].version, TOS_VERSION, 'accepted ToS version must be stored');
  assert.equal(Object.keys(tosRecords).length, 3, 'concurrent ToS writes must not overwrite other users');
  await revokeTermsAcceptanceTest(tosTestUser);
  assert.equal(await hasAcceptedTermsTest(tosTestUser), false, 'declining ToS must revoke an earlier acceptance');
  if (previousDataDirectory === undefined) delete process.env.TDEV_DATA_DIR;
  else process.env.TDEV_DATA_DIR = previousDataDirectory;

  const simpleSource = 'local answer = 19 + 23; print(answer, "simple payload 🌌")';
  const simpleProgress = [];
  const simpleOutput = obfuscateSimpleLua(simpleSource, {
    onProgress(value) {
      simpleProgress.push(value);
    }
  });
  assert.ok(simpleOutput.startsWith('local '), 'simple output must start with local declarations, not a top-level return wrapper');
  assert.ok(!/^return\b/.test(simpleOutput), 'simple output must not use a top-level return wrapper');
  assert.ok(!simpleOutput.includes('simple payload'), 'simple output must not expose source strings in plaintext');
  assert.ok(simpleOutput.includes('@') && simpleOutput.includes('
  assert.ok((simpleOutput.match(/\\[0-9]{3}/g) || []).length > 20, 'simple payload must use three-digit numeric escapes');
  const simpleLetterCount = (simpleOutput.match(/[A-Za-z]/g) || []).length;
  assert.ok(simpleLetterCount < simpleOutput.length / 2, 'simple output should contain fewer letters than non-letter characters');
  assert.deepEqual(simpleProgress, [18, 86, 100], 'simple mode must report monotonic progress stages');
  assert.equal(SIMPLE_OBFUSCATOR_MAX_BYTES, 500 * 1024, 'simple mode limit must be exactly 500 KiB');
  assert.throws(
    () => obfuscateSimpleLua('x'.repeat(SIMPLE_OBFUSCATOR_MAX_BYTES + 1)),
    /500 KB/,
    'simple obfuscator must reject sources over 500 KB'
  );

  const simpleWorkerResult = await runWorker(simpleSource, 'auto', 'simple');
  assert.equal(simpleWorkerResult.ok, true, 'Worker must support the simple obfuscation mode: ' + simpleWorkerResult.message);
  assert.ok(simpleWorkerResult.outputBytes instanceof Uint8Array, 'simple worker must transfer output bytes');
  const simpleWorkerOutput = new TextDecoder().decode(simpleWorkerResult.outputBytes);
  assert.ok(simpleWorkerOutput.startsWith('local '), 'simple worker output must use local declarations');

  const simpleOutputPath = join(temporaryDirectory, 'simple-obfuscator-smoke.lua');
  await writeFile(simpleOutputPath, simpleWorkerOutput, 'utf8');
  const simpleExecution = execFileSync(luaBin, [simpleOutputPath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(simpleExecution.trim(), '42\tsimple payload 🌌', 'simple output must decode and execute the original source');
  process.stdout.write('PASS ' + luaBin + ' simple-numeric-payload-control-flow\n');

  for (const testCase of cases) {
    if (testCase.onlyRuntime && testCase.onlyRuntime !== luaBin) continue;
    const progressValues = [];
    const output = await obfuscateLua(testCase.source, {
      runtimeProtection: true,
      language: testCase.language,
      onProgress(value) {
        progressValues.push(value);
      }
    });

    assert.ok(progressValues.length >= 5, testCase.name + ': progress stages were not reported');
    assert.equal(progressValues.at(-1), 100, testCase.name + ': progress did not complete');
    assert.ok(progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1]), testCase.name + ': progress must be monotonic');

    assert.equal(typeof output, 'string', testCase.name + ': output must be a string');
    assert.ok(output.length > 100, testCase.name + ': output is unexpectedly short');
    if (luaBin === 'lua5.1' && testCase.name === 'plain-lua') {
      const sealVectorMatch = output.match(/return \(function\(\.\.\.\) local [A-Za-z_][A-Za-z0-9_]*=\{[0-9,]+\};local [A-Za-z_][A-Za-z0-9_]*=\{\[\d+\]=(\d+)/);
      assert.ok(sealVectorMatch, 'output must include a randomized prefix vector linked to the VM tail');
      const sealMatchStart = output.indexOf(sealVectorMatch[0]);
      const sealValueStart = sealMatchStart + sealVectorMatch[0].lastIndexOf(sealVectorMatch[1]);
      const tamperedValue = String(Number(sealVectorMatch[1]) + 1);
      const tamperedSealOutput = output.slice(0, sealValueStart) + tamperedValue + output.slice(sealValueStart + sealVectorMatch[1].length);
      const tamperedSealPath = join(temporaryDirectory, 'runtime-build-seal-tampered.lua');
      await writeFile(tamperedSealPath, tamperedSealOutput, 'utf8');
      let sealTamperRejected = false;
      try {
        execFileSync(luaBin, [tamperedSealPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
      } catch {
        sealTamperRejected = true;
      }
      assert.ok(sealTamperRejected, 'changing a prefix seal value must be rejected by the closing VM integrity check');
      process.stdout.write('PASS runtime-build-seal-tamper\n');
    }

    const runtimeCodeWithoutStrings = stripLuaStringLiterals(output);
    assert.equal(countDecimalEscapesInLuaStrings(output), 0,
      testCase.name + ': decimal byte escapes must not be emitted in Lua string literals');
    for (const oldRoundConstant of ['2654435769', '2246822519', '3040145981', '2722418392']) {
      assert.ok(!output.includes(oldRoundConstant),
        testCase.name + ': fixed ARX round constant leaked into generated output');
    }
    assert.ok(!output.includes('0123456789abcdefghijklmnopqrstuv'),
      testCase.name + ': internal 32-bit XOR width marker should not be emitted');
    assert.ok(!/(?:__ERR|error)\s*\(\s*["']E4[123]["']\s*,\s*0\s*\)/.test(output),
      testCase.name + ': fixed bootstrap failure marker leaked into a decoder error branch');
    assert.ok(!/\berror\s*\(/.test(runtimeCodeWithoutStrings),
      testCase.name + ': bootstrap decoder must use the captured error function, not a global lookup');
    assert.ok(!/\b[A-Za-z_][A-Za-z0-9_]*\s*\(\s*getfenv\s*\)/.test(runtimeCodeWithoutStrings),
      testCase.name + ': getfenv must not be passed directly as the capsule argument');
    assert.ok(!/_ENV\s+or\s+_G\s+or\s*\{\s*\}/.test(runtimeCodeWithoutStrings),
      testCase.name + ': empty global environment fallback must not be emitted');
    assert.ok(!/\bmath\s*\.\s*floor\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': direct math.floor runtime dependency must not be emitted');
    assert.ok(!/\btable\s*\.\s*concat\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': table.concat must not be exposed as a plaintext runtime pattern');
    assert.ok(!/\*31\s*\+\s*\([^)]*%65521\)\*17/.test(runtimeCodeWithoutStrings),
      testCase.name + ': fixed flow-integrity formula signature must not be emitted');
    assert.ok(!runtimeCodeWithoutStrings.includes('__runtimeSeed') && !runtimeCodeWithoutStrings.includes('__envText'),
      testCase.name + ': environment identity must not depend on tostring-based fingerprinting');
    for (const fixedIntegrityValue of ['65521', '99991', '2147483647', '2147483629']) {
      assert.ok(!new RegExp('(?:^|[^0-9])' + fixedIntegrityValue + '(?:[^0-9]|$)').test(runtimeCodeWithoutStrings),
        testCase.name + ': fixed integrity constant ' + fixedIntegrityValue + ' leaked into runtime');
    }
    if (testCase.name === 'literal-secrecy-sentinel') {
      assert.ok(!output.includes(testCase.expected),
        testCase.name + ': plaintext string constant leaked into generated output');
    }

    const outputLines = output.split(/\r?\n/);
    assert.equal(outputLines.length, 2, testCase.name + ': expected exactly one header line and one runtime line');
    // Keep this exact header in sync with the branded output generated by obfuscator.js.
    assert.equal(outputLines[0], '--// Obfuscator by thodev 1.0 [thodev.site]', testCase.name + ': incorrect output header');
    assert.ok(!outputLines[0].includes('https\\://'), testCase.name + ': output header must not escape the URL scheme');
    assert.ok(/^return\s+\(function\(/.test(outputLines[1]), testCase.name + ': outer return wrapper is missing');
    assert.ok(/end\)\(\.\.\.\)$/.test(outputLines[1]), testCase.name + ': outer return wrapper is not closed correctly');
    const runtimeLineWithoutStrings = stripLuaStringLiterals(outputLines[1]);
    assert.ok(!runtimeLineWithoutStrings.includes('getfenv,loadstring,load,') && !runtimeLineWithoutStrings.includes('().byte'), testCase.name + ': raw bootstrap primitive list is still exposed');
    assert.equal((runtimeLineWithoutStrings.match(/\bgetfenv\b/g) || []).length, 1, testCase.name + ': bootstrap must capture the active environment through one getfenv reference');
    assert.ok(!/\b(?:loadstring|load|string|char|byte|error)\b/.test(runtimeLineWithoutStrings), testCase.name + ': bootstrap API names remain visible in generated code');
    assert.ok(outputLines[1].length > 0, testCase.name + ': missing code line');
    assert.ok(!/\[\s+\d+\s+\]\s*=/.test(runtimeCodeWithoutStrings), testCase.name + ': opcode tables contain artificial token spacing');
    assert.ok(!/Invalid Base94 payload|Truncated payload|Bytecode integrity failed/.test(output), testCase.name + ': internal decoder messages are exposed in the source');
    assert.ok(!/['"][0-9a-f]{48,}['"]/i.test(output), testCase.name + ': long hexadecimal payload literal found');

    const outputPath = join(temporaryDirectory, testCase.name + '.lua');
    await writeFile(outputPath, output, 'utf8');
    const sourcePath = join(temporaryDirectory, testCase.name + '-source.lua');
    if (testCase.differential) {
      await writeFile(sourcePath, testCase.source, 'utf8');
    }

    let execution;
    try {
      execution = execFileSync(luaBin, [outputPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      process.stderr.write('Runtime: ' + luaBin + '\n');
      process.stderr.write('Generated output for ' + testCase.name + ':\n' + output + '\n');
      throw error;
    }

    if (testCase.differential) {
      const sourceExecution = execFileSync(luaBin, [sourcePath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(execution.trim(), sourceExecution.trim(),
        testCase.name + ': obfuscated execution differs from original source execution');
    } else {
      assert.equal(execution.trim(), testCase.expected, testCase.name + ': Lua runtime output mismatch');
    }
    process.stdout.write('PASS ' + luaBin + ' ' + testCase.name + '\n');

    const supportsEnvironmentSandbox = luaBin === 'lua5.1' || luaBin === 'luajit' || /(^|[\\/])luau(?:\.exe)?$/.test(luaBin);
    if (testCase.name === 'plain-lua' && supportsEnvironmentSandbox) {
      const sandboxPath = join(temporaryDirectory, 'plain-lua-roblox-environment.lua');
      const sandboxSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, { __index = __base })',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(sandboxPath, sandboxSource, 'utf8');
      const sandboxExecution = execFileSync(luaBin, [sandboxPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(sandboxExecution.trim(), testCase.expected,
        testCase.name + ': output must work when Roblox-style _G is a separate shared table');
      process.stdout.write('PASS ' + luaBin + ' plain-lua-roblox-environment\n');

      const guardPath = join(temporaryDirectory, 'plain-lua-custom-environment-tostring.lua');
      const guardSource = [
        'local __base = getfenv(0)',
        'local __calls = 0',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = __base,',
        '  __tostring = function() __calls = __calls + 1; return "environment-" .. __calls end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        'local __ok, __error = pcall(__run)',
        'if not __ok then error("Custom environment tostring broke protected output: " .. tostring(__error)) end',
        'if __calls ~= 0 then error("Protected runtime must not stringify the environment") end'
      ].join('\n');
      await writeFile(guardPath, guardSource, 'utf8');
      const customEnvironmentExecution = execFileSync(luaBin, [guardPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(customEnvironmentExecution.trim(), testCase.expected,
        testCase.name + ': custom environment tostring must not affect valid execution');
      process.stdout.write('PASS ' + luaBin + ' custom-environment-tostring\n');
      const noMathPath = join(temporaryDirectory, 'plain-lua-without-math-global.lua');
      const noMathSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = function(_, key)',
        '    if key == "math" then error("unexpected math global lookup") end',
        '    return __base[key]',
        '  end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(noMathPath, noMathSource, 'utf8');
      const noMathExecution = execFileSync(luaBin, [noMathPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(noMathExecution.trim(), testCase.expected,
        testCase.name + ': runtime must not depend on the math global');
      assert.ok(!/local __E=_ENV or _G or \{\}/.test(output),
        testCase.name + ': bootstrap must not fabricate an empty global environment');
      process.stdout.write('PASS ' + luaBin + ' runtime-without-math-global\n');
      if (luaBin === 'lua5.1') {
        const noBitApiPath = join(temporaryDirectory, 'plain-lua-without-bit-apis.lua');
        const noBitApiSource = [
          'local __base = getfenv(0)',
          'local __env = setmetatable({ _G = {} }, {',
          '  __index = function(_, key)',
          '    if key == "loadstring" or key == "load" or key == "bit" or key == "bit32" then return nil end',
          '    return __base[key]',
          '  end',
          '})',
          'local __run = function(...)',
          output,
          'end',
          'setfenv(__run, __env)',
          '__run()'
        ].join('\n');
        await writeFile(noBitApiPath, noBitApiSource, 'utf8');
        const noBitApiExecution = execFileSync(luaBin, [noBitApiPath], {
          encoding: 'utf8',
          timeout: 30000,
          maxBuffer: 4 * 1024 * 1024
        });
        assert.equal(noBitApiExecution.trim(), testCase.expected,
          testCase.name + ': HMAC integrity must work without load/loadstring/bit/bit32');
        process.stdout.write('PASS ' + luaBin + ' hmac-without-bit-apis\n');
      }
      const hookCases = [
        ['string-byte', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.byte = function() return 0 end; __env.string = __string']],
        ['string-char', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.char = function() return "" end; __env.string = __string']],
        ['string-sub', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.sub = function() return "" end; __env.string = __string']],
        ['table-concat', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.concat = function() return "" end; __env.table = __table']],
        ['tonumber', ['__env.tonumber = function() return 0 end']],
        ['type', ['__env.type = function() return "table" end']],
        ['select', ['__env.select = function() return 0 end']],
        ['pairs', ['__env.pairs = function() return function() return nil end, {}, nil end']],
        ['next', ['__env.next = function() return nil end']],
        ['getmetatable', ['__env.getmetatable = function() return {} end']],
        ['unpack', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.unpack = function() return nil end; __env.table = __table; __env.unpack = function() return nil end']],
        ['tostring', ['__env.tostring = function() return "hooked" end']],
        ['pcall', ['__env.pcall = function() return true, 1 end']],
        ['error', ['__env.error = function() return nil end']]
      ];
      for (const [hookName, overrides] of hookCases) {
        await assertHookedPrimitiveRejected(luaBin, temporaryDirectory, output, hookName, overrides);
      }

    }
  if (testCase.name === 'plain-lua' && ['lua5.2', 'lua5.3', 'lua5.4', 'lua'].includes(luaBin)) {
    const loadEnvironmentPath = join(temporaryDirectory, 'plain-lua-load-environment.lua');
    const loadEnvironmentSource = [
      'local __env = setmetatable({}, { __index = _G })',
      'local __run = assert(loadfile(' + JSON.stringify(outputPath) + ', "t", __env))',
      '__run()'
    ].join('\n');
    await writeFile(loadEnvironmentPath, loadEnvironmentSource, 'utf8');
    const loadEnvironmentExecution = execFileSync(luaBin, [loadEnvironmentPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(loadEnvironmentExecution.trim(), testCase.expected,
      testCase.name + ': output must use the _ENV supplied to loadfile on Lua 5.2+');
    process.stdout.write('PASS ' + luaBin + ' loadfile-custom-environment\n');
  }
  }
  if (luaBin === 'lua5.1') {
  const largePayloadBytes = 384 * 1024;
  const largePayloadSource = 'local payload = "' + 'L'.repeat(largePayloadBytes) + '"; print(#payload)';
  const largePayloadStartedAt = process.hrtime.bigint();
  const largePayloadOutput = await obfuscateLua(largePayloadSource, { language: 'lua51', runtimeProtection: true });
  const largePayloadElapsedMs = Number(process.hrtime.bigint() - largePayloadStartedAt) / 1000000;
  assert.ok(largePayloadOutput.length > largePayloadBytes * 1.4,
    'large string payload must remain substantially encoded, not collapse to a tiny output');
  const largePayloadPath = join(temporaryDirectory, 'large-payload-performance.lua');
  await writeFile(largePayloadPath, largePayloadOutput, 'utf8');
  const largePayloadExecution = execFileSync(luaBin, [largePayloadPath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(largePayloadExecution.trim(), String(largePayloadBytes),
    'large payload must decode and execute with the original semantics');
  process.stdout.write('PASS large-payload-startup | input=' + largePayloadBytes +
    'B | output=' + Buffer.byteLength(largePayloadOutput, 'utf8') +
    'B | generation=' + largePayloadElapsedMs.toFixed(1) + 'ms\n');
  }

  const randomizedSource = [
    'local total = 0',
    'for i = 1, 120 do',
    '  if i % 3 == 0 then total = total + i * 2 else total = total + i end',
    'end',
    'local marker = "THODEV_RANDOMIZED_BUILD_SENTINEL_9C71"',
    'print(total, #marker)'
  ].join('\n');
  let randomizedExpectedTotal = 0;
  for (let i = 1; i <= 120; i++) randomizedExpectedTotal += i % 3 === 0 ? i * 2 : i;
  const randomizedExpected = randomizedExpectedTotal + '\t' + 'THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'.length;
  const randomizedOutputs = new Set();
  let randomizedOutputBytes = 0;
  const randomizedGenerationSamples = [];
  const randomizedExecutionSamples = [];
  const medianMs = samples => {
    const sorted = samples.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  for (let iteration = 0; iteration < 5; iteration++) {
    const generationStartedAt = process.hrtime.bigint();
    const randomizedOutput = await obfuscateLua(randomizedSource, { language: 'lua51', runtimeProtection: true });
    randomizedGenerationSamples.push(Number(process.hrtime.bigint() - generationStartedAt) / 1000000);
    randomizedOutputs.add(randomizedOutput);
    randomizedOutputBytes += Buffer.byteLength(randomizedOutput, 'utf8');
    assert.ok(!randomizedOutput.includes('THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'), 'randomized string sentinel must remain encrypted');
    const randomizedPath = join(temporaryDirectory, 'randomized-build-' + iteration + '.lua');
    await writeFile(randomizedPath, randomizedOutput, 'utf8');
    const runStartedAt = process.hrtime.bigint();
    const randomizedExecution = execFileSync(luaBin, [randomizedPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    randomizedExecutionSamples.push(Number(process.hrtime.bigint() - runStartedAt) / 1000000);
    assert.equal(randomizedExecution.trim(), randomizedExpected, 'randomized build ' + iteration + ' changed source behavior');
  }
  assert.ok(randomizedOutputs.size > 1, 'independent builds must produce polymorphic outputs');
  process.stdout.write('PASS randomized-obfuscation x5 | outputs=' + randomizedOutputs.size + '/5 | avg-output=' + (randomizedOutputBytes / 5).toFixed(0) + 'B | median-generation=' + medianMs(randomizedGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(randomizedExecutionSamples).toFixed(1) + 'ms\n');
  const cffStatements = ['local total = 0'];
  let cffExpectedTotal = 0;
  for (let i = 1; i <= 48; i++) {
    const value = i * 7 + 13;
    cffStatements.push('do local value' + i + ' = ' + value + '; if value' + i + ' % 3 == 0 then total = total + value' + i + ' * 2 else total = total - value' + i + ' end end');
    cffExpectedTotal += value % 3 === 0 ? value * 2 : -value;
  }
  cffStatements.push('print(total)');
  const cffStressSource = cffStatements.join('\n');
  const cffSourcePath = join(temporaryDirectory, 'cff-stress-source.lua');
  await writeFile(cffSourcePath, cffStressSource, 'utf8');
  const cffSourceExecution = execFileSync(luaBin, [cffSourcePath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(cffSourceExecution.trim(), String(cffExpectedTotal), 'CFF stress source produced an unexpected result');
  const cffGenerationSamples = [];
  const cffExecutionSamples = [];
  let cffOutputBytes = 0;
  for (let iteration = 0; iteration < 3; iteration++) {
    const cffGenerationStartedAt = process.hrtime.bigint();
    const cffOutput = await obfuscateLua(cffStressSource, { language: 'lua51', runtimeProtection: true });
    cffGenerationSamples.push(Number(process.hrtime.bigint() - cffGenerationStartedAt) / 1000000);
    cffOutputBytes += Buffer.byteLength(cffOutput, 'utf8');
    const cffOutputPath = join(temporaryDirectory, 'cff-stress-' + iteration + '.lua');
    await writeFile(cffOutputPath, cffOutput, 'utf8');
    const cffRunStartedAt = process.hrtime.bigint();
    const cffExecution = execFileSync(luaBin, [cffOutputPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    cffExecutionSamples.push(Number(process.hrtime.bigint() - cffRunStartedAt) / 1000000);
    assert.equal(cffExecution.trim(), cffSourceExecution.trim(),
      'CFF stress output ' + iteration + ' changed multi-branch control-flow behavior');
  }
  process.stdout.write('PASS control-flow-stress x3 | branches=48 | avg-output=' + (cffOutputBytes / 3).toFixed(0) + 'B | median-generation=' + medianMs(cffGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(cffExecutionSamples).toFixed(1) + 'ms\n');
  if (luaBin === 'lua5.1') {
    const tamperCase = makeTamperRegressionSource();
    const tamperOutput = await obfuscateLua(tamperCase.source, {
      runtimeProtection: true,
      language: 'lua51'
    });
    assert.ok(!tamperOutput.includes('THODEV_TAMPER_SENTINEL_'),
      'tamper regression source literals must not appear in clear text');
    const intactPath = join(temporaryDirectory, 'payload-integrity-intact.lua');
    await writeFile(intactPath, tamperOutput, 'utf8');
    const intactExecution = execFileSync(luaBin, [intactPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(intactExecution.trim(), tamperCase.expected,
      'large obfuscated payload must execute before tampering');

    const tamperedPath = join(temporaryDirectory, 'payload-integrity-tampered.lua');
    await writeFile(tamperedPath, mutateLongestLuaStringLiteral(tamperOutput), 'utf8');
    let tamperRejected = false;
    try {
      execFileSync(luaBin, [tamperedPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch {
      tamperRejected = true;
    }
    assert.ok(tamperRejected, 'modified encoded payload must be rejected by runtime integrity checks');
    process.stdout.write('PASS ' + luaBin + ' payload-tamper-integrity\n');
  }

} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
) && simpleOutput.includes('~'), 'the numeric matrix should contain the requested marker characters');
  assert.ok(['\\\\', '"', "'", '[', ']', '~', '@', '
  assert.ok((simpleOutput.match(/\\[0-9]{3}/g) || []).length > 20, 'simple payload must use three-digit numeric escapes');
  const simpleLetterCount = (simpleOutput.match(/[A-Za-z]/g) || []).length;
  assert.ok(simpleLetterCount < simpleOutput.length / 2, 'simple output should contain fewer letters than non-letter characters');
  assert.deepEqual(simpleProgress, [18, 86, 100], 'simple mode must report monotonic progress stages');
  assert.equal(SIMPLE_OBFUSCATOR_MAX_BYTES, 500 * 1024, 'simple mode limit must be exactly 500 KiB');
  assert.throws(
    () => obfuscateSimpleLua('x'.repeat(SIMPLE_OBFUSCATOR_MAX_BYTES + 1)),
    /500 KB/,
    'simple obfuscator must reject sources over 500 KB'
  );

  const simpleWorkerResult = await runWorker(simpleSource, 'auto', 'simple');
  assert.equal(simpleWorkerResult.ok, true, 'Worker must support the simple obfuscation mode: ' + simpleWorkerResult.message);
  assert.ok(simpleWorkerResult.outputBytes instanceof Uint8Array, 'simple worker must transfer output bytes');
  const simpleWorkerOutput = new TextDecoder().decode(simpleWorkerResult.outputBytes);
  assert.ok(simpleWorkerOutput.startsWith('local '), 'simple worker output must use local declarations');

  const simpleOutputPath = join(temporaryDirectory, 'simple-obfuscator-smoke.lua');
  await writeFile(simpleOutputPath, simpleWorkerOutput, 'utf8');
  const simpleExecution = execFileSync(luaBin, [simpleOutputPath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(simpleExecution.trim(), '42\tsimple payload 🌌', 'simple output must decode and execute the original source');
  process.stdout.write('PASS ' + luaBin + ' simple-numeric-payload-control-flow\n');

  for (const testCase of cases) {
    if (testCase.onlyRuntime && testCase.onlyRuntime !== luaBin) continue;
    const progressValues = [];
    const output = await obfuscateLua(testCase.source, {
      runtimeProtection: true,
      language: testCase.language,
      onProgress(value) {
        progressValues.push(value);
      }
    });

    assert.ok(progressValues.length >= 5, testCase.name + ': progress stages were not reported');
    assert.equal(progressValues.at(-1), 100, testCase.name + ': progress did not complete');
    assert.ok(progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1]), testCase.name + ': progress must be monotonic');

    assert.equal(typeof output, 'string', testCase.name + ': output must be a string');
    assert.ok(output.length > 100, testCase.name + ': output is unexpectedly short');
    if (luaBin === 'lua5.1' && testCase.name === 'plain-lua') {
      const sealVectorMatch = output.match(/return \(function\(\.\.\.\) local [A-Za-z_][A-Za-z0-9_]*=\{[0-9,]+\};local [A-Za-z_][A-Za-z0-9_]*=\{\[\d+\]=(\d+)/);
      assert.ok(sealVectorMatch, 'output must include a randomized prefix vector linked to the VM tail');
      const sealMatchStart = output.indexOf(sealVectorMatch[0]);
      const sealValueStart = sealMatchStart + sealVectorMatch[0].lastIndexOf(sealVectorMatch[1]);
      const tamperedValue = String(Number(sealVectorMatch[1]) + 1);
      const tamperedSealOutput = output.slice(0, sealValueStart) + tamperedValue + output.slice(sealValueStart + sealVectorMatch[1].length);
      const tamperedSealPath = join(temporaryDirectory, 'runtime-build-seal-tampered.lua');
      await writeFile(tamperedSealPath, tamperedSealOutput, 'utf8');
      let sealTamperRejected = false;
      try {
        execFileSync(luaBin, [tamperedSealPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
      } catch {
        sealTamperRejected = true;
      }
      assert.ok(sealTamperRejected, 'changing a prefix seal value must be rejected by the closing VM integrity check');
      process.stdout.write('PASS runtime-build-seal-tamper\n');
    }

    const runtimeCodeWithoutStrings = stripLuaStringLiterals(output);
    assert.equal(countDecimalEscapesInLuaStrings(output), 0,
      testCase.name + ': decimal byte escapes must not be emitted in Lua string literals');
    for (const oldRoundConstant of ['2654435769', '2246822519', '3040145981', '2722418392']) {
      assert.ok(!output.includes(oldRoundConstant),
        testCase.name + ': fixed ARX round constant leaked into generated output');
    }
    assert.ok(!output.includes('0123456789abcdefghijklmnopqrstuv'),
      testCase.name + ': internal 32-bit XOR width marker should not be emitted');
    assert.ok(!/(?:__ERR|error)\s*\(\s*["']E4[123]["']\s*,\s*0\s*\)/.test(output),
      testCase.name + ': fixed bootstrap failure marker leaked into a decoder error branch');
    assert.ok(!/\berror\s*\(/.test(runtimeCodeWithoutStrings),
      testCase.name + ': bootstrap decoder must use the captured error function, not a global lookup');
    assert.ok(!/\b[A-Za-z_][A-Za-z0-9_]*\s*\(\s*getfenv\s*\)/.test(runtimeCodeWithoutStrings),
      testCase.name + ': getfenv must not be passed directly as the capsule argument');
    assert.ok(!/_ENV\s+or\s+_G\s+or\s*\{\s*\}/.test(runtimeCodeWithoutStrings),
      testCase.name + ': empty global environment fallback must not be emitted');
    assert.ok(!/\bmath\s*\.\s*floor\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': direct math.floor runtime dependency must not be emitted');
    assert.ok(!/\btable\s*\.\s*concat\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': table.concat must not be exposed as a plaintext runtime pattern');
    assert.ok(!/\*31\s*\+\s*\([^)]*%65521\)\*17/.test(runtimeCodeWithoutStrings),
      testCase.name + ': fixed flow-integrity formula signature must not be emitted');
    assert.ok(!runtimeCodeWithoutStrings.includes('__runtimeSeed') && !runtimeCodeWithoutStrings.includes('__envText'),
      testCase.name + ': environment identity must not depend on tostring-based fingerprinting');
    for (const fixedIntegrityValue of ['65521', '99991', '2147483647', '2147483629']) {
      assert.ok(!new RegExp('(?:^|[^0-9])' + fixedIntegrityValue + '(?:[^0-9]|$)').test(runtimeCodeWithoutStrings),
        testCase.name + ': fixed integrity constant ' + fixedIntegrityValue + ' leaked into runtime');
    }
    if (testCase.name === 'literal-secrecy-sentinel') {
      assert.ok(!output.includes(testCase.expected),
        testCase.name + ': plaintext string constant leaked into generated output');
    }

    const outputLines = output.split(/\r?\n/);
    assert.equal(outputLines.length, 2, testCase.name + ': expected exactly one header line and one runtime line');
    // Keep this exact header in sync with the branded output generated by obfuscator.js.
    assert.equal(outputLines[0], '--// Obfuscator by thodev 1.0 [thodev.site]', testCase.name + ': incorrect output header');
    assert.ok(!outputLines[0].includes('https\\://'), testCase.name + ': output header must not escape the URL scheme');
    assert.ok(/^return\s+\(function\(/.test(outputLines[1]), testCase.name + ': outer return wrapper is missing');
    assert.ok(/end\)\(\.\.\.\)$/.test(outputLines[1]), testCase.name + ': outer return wrapper is not closed correctly');
    const runtimeLineWithoutStrings = stripLuaStringLiterals(outputLines[1]);
    assert.ok(!runtimeLineWithoutStrings.includes('getfenv,loadstring,load,') && !runtimeLineWithoutStrings.includes('().byte'), testCase.name + ': raw bootstrap primitive list is still exposed');
    assert.equal((runtimeLineWithoutStrings.match(/\bgetfenv\b/g) || []).length, 1, testCase.name + ': bootstrap must capture the active environment through one getfenv reference');
    assert.ok(!/\b(?:loadstring|load|string|char|byte|error)\b/.test(runtimeLineWithoutStrings), testCase.name + ': bootstrap API names remain visible in generated code');
    assert.ok(outputLines[1].length > 0, testCase.name + ': missing code line');
    assert.ok(!/\[\s+\d+\s+\]\s*=/.test(runtimeCodeWithoutStrings), testCase.name + ': opcode tables contain artificial token spacing');
    assert.ok(!/Invalid Base94 payload|Truncated payload|Bytecode integrity failed/.test(output), testCase.name + ': internal decoder messages are exposed in the source');
    assert.ok(!/['"][0-9a-f]{48,}['"]/i.test(output), testCase.name + ': long hexadecimal payload literal found');

    const outputPath = join(temporaryDirectory, testCase.name + '.lua');
    await writeFile(outputPath, output, 'utf8');
    const sourcePath = join(temporaryDirectory, testCase.name + '-source.lua');
    if (testCase.differential) {
      await writeFile(sourcePath, testCase.source, 'utf8');
    }

    let execution;
    try {
      execution = execFileSync(luaBin, [outputPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      process.stderr.write('Runtime: ' + luaBin + '\n');
      process.stderr.write('Generated output for ' + testCase.name + ':\n' + output + '\n');
      throw error;
    }

    if (testCase.differential) {
      const sourceExecution = execFileSync(luaBin, [sourcePath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(execution.trim(), sourceExecution.trim(),
        testCase.name + ': obfuscated execution differs from original source execution');
    } else {
      assert.equal(execution.trim(), testCase.expected, testCase.name + ': Lua runtime output mismatch');
    }
    process.stdout.write('PASS ' + luaBin + ' ' + testCase.name + '\n');

    const supportsEnvironmentSandbox = luaBin === 'lua5.1' || luaBin === 'luajit' || /(^|[\\/])luau(?:\.exe)?$/.test(luaBin);
    if (testCase.name === 'plain-lua' && supportsEnvironmentSandbox) {
      const sandboxPath = join(temporaryDirectory, 'plain-lua-roblox-environment.lua');
      const sandboxSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, { __index = __base })',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(sandboxPath, sandboxSource, 'utf8');
      const sandboxExecution = execFileSync(luaBin, [sandboxPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(sandboxExecution.trim(), testCase.expected,
        testCase.name + ': output must work when Roblox-style _G is a separate shared table');
      process.stdout.write('PASS ' + luaBin + ' plain-lua-roblox-environment\n');

      const guardPath = join(temporaryDirectory, 'plain-lua-custom-environment-tostring.lua');
      const guardSource = [
        'local __base = getfenv(0)',
        'local __calls = 0',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = __base,',
        '  __tostring = function() __calls = __calls + 1; return "environment-" .. __calls end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        'local __ok, __error = pcall(__run)',
        'if not __ok then error("Custom environment tostring broke protected output: " .. tostring(__error)) end',
        'if __calls ~= 0 then error("Protected runtime must not stringify the environment") end'
      ].join('\n');
      await writeFile(guardPath, guardSource, 'utf8');
      const customEnvironmentExecution = execFileSync(luaBin, [guardPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(customEnvironmentExecution.trim(), testCase.expected,
        testCase.name + ': custom environment tostring must not affect valid execution');
      process.stdout.write('PASS ' + luaBin + ' custom-environment-tostring\n');
      const noMathPath = join(temporaryDirectory, 'plain-lua-without-math-global.lua');
      const noMathSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = function(_, key)',
        '    if key == "math" then error("unexpected math global lookup") end',
        '    return __base[key]',
        '  end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(noMathPath, noMathSource, 'utf8');
      const noMathExecution = execFileSync(luaBin, [noMathPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(noMathExecution.trim(), testCase.expected,
        testCase.name + ': runtime must not depend on the math global');
      assert.ok(!/local __E=_ENV or _G or \{\}/.test(output),
        testCase.name + ': bootstrap must not fabricate an empty global environment');
      process.stdout.write('PASS ' + luaBin + ' runtime-without-math-global\n');
      if (luaBin === 'lua5.1') {
        const noBitApiPath = join(temporaryDirectory, 'plain-lua-without-bit-apis.lua');
        const noBitApiSource = [
          'local __base = getfenv(0)',
          'local __env = setmetatable({ _G = {} }, {',
          '  __index = function(_, key)',
          '    if key == "loadstring" or key == "load" or key == "bit" or key == "bit32" then return nil end',
          '    return __base[key]',
          '  end',
          '})',
          'local __run = function(...)',
          output,
          'end',
          'setfenv(__run, __env)',
          '__run()'
        ].join('\n');
        await writeFile(noBitApiPath, noBitApiSource, 'utf8');
        const noBitApiExecution = execFileSync(luaBin, [noBitApiPath], {
          encoding: 'utf8',
          timeout: 30000,
          maxBuffer: 4 * 1024 * 1024
        });
        assert.equal(noBitApiExecution.trim(), testCase.expected,
          testCase.name + ': HMAC integrity must work without load/loadstring/bit/bit32');
        process.stdout.write('PASS ' + luaBin + ' hmac-without-bit-apis\n');
      }
      const hookCases = [
        ['string-byte', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.byte = function() return 0 end; __env.string = __string']],
        ['string-char', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.char = function() return "" end; __env.string = __string']],
        ['string-sub', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.sub = function() return "" end; __env.string = __string']],
        ['table-concat', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.concat = function() return "" end; __env.table = __table']],
        ['tonumber', ['__env.tonumber = function() return 0 end']],
        ['type', ['__env.type = function() return "table" end']],
        ['select', ['__env.select = function() return 0 end']],
        ['pairs', ['__env.pairs = function() return function() return nil end, {}, nil end']],
        ['next', ['__env.next = function() return nil end']],
        ['getmetatable', ['__env.getmetatable = function() return {} end']],
        ['unpack', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.unpack = function() return nil end; __env.table = __table; __env.unpack = function() return nil end']],
        ['tostring', ['__env.tostring = function() return "hooked" end']],
        ['pcall', ['__env.pcall = function() return true, 1 end']],
        ['error', ['__env.error = function() return nil end']]
      ];
      for (const [hookName, overrides] of hookCases) {
        await assertHookedPrimitiveRejected(luaBin, temporaryDirectory, output, hookName, overrides);
      }

    }
  if (testCase.name === 'plain-lua' && ['lua5.2', 'lua5.3', 'lua5.4', 'lua'].includes(luaBin)) {
    const loadEnvironmentPath = join(temporaryDirectory, 'plain-lua-load-environment.lua');
    const loadEnvironmentSource = [
      'local __env = setmetatable({}, { __index = _G })',
      'local __run = assert(loadfile(' + JSON.stringify(outputPath) + ', "t", __env))',
      '__run()'
    ].join('\n');
    await writeFile(loadEnvironmentPath, loadEnvironmentSource, 'utf8');
    const loadEnvironmentExecution = execFileSync(luaBin, [loadEnvironmentPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(loadEnvironmentExecution.trim(), testCase.expected,
      testCase.name + ': output must use the _ENV supplied to loadfile on Lua 5.2+');
    process.stdout.write('PASS ' + luaBin + ' loadfile-custom-environment\n');
  }
  }
  if (luaBin === 'lua5.1') {
  const largePayloadBytes = 384 * 1024;
  const largePayloadSource = 'local payload = "' + 'L'.repeat(largePayloadBytes) + '"; print(#payload)';
  const largePayloadStartedAt = process.hrtime.bigint();
  const largePayloadOutput = await obfuscateLua(largePayloadSource, { language: 'lua51', runtimeProtection: true });
  const largePayloadElapsedMs = Number(process.hrtime.bigint() - largePayloadStartedAt) / 1000000;
  assert.ok(largePayloadOutput.length > largePayloadBytes * 1.4,
    'large string payload must remain substantially encoded, not collapse to a tiny output');
  const largePayloadPath = join(temporaryDirectory, 'large-payload-performance.lua');
  await writeFile(largePayloadPath, largePayloadOutput, 'utf8');
  const largePayloadExecution = execFileSync(luaBin, [largePayloadPath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(largePayloadExecution.trim(), String(largePayloadBytes),
    'large payload must decode and execute with the original semantics');
  process.stdout.write('PASS large-payload-startup | input=' + largePayloadBytes +
    'B | output=' + Buffer.byteLength(largePayloadOutput, 'utf8') +
    'B | generation=' + largePayloadElapsedMs.toFixed(1) + 'ms\n');
  }

  const randomizedSource = [
    'local total = 0',
    'for i = 1, 120 do',
    '  if i % 3 == 0 then total = total + i * 2 else total = total + i end',
    'end',
    'local marker = "THODEV_RANDOMIZED_BUILD_SENTINEL_9C71"',
    'print(total, #marker)'
  ].join('\n');
  let randomizedExpectedTotal = 0;
  for (let i = 1; i <= 120; i++) randomizedExpectedTotal += i % 3 === 0 ? i * 2 : i;
  const randomizedExpected = randomizedExpectedTotal + '\t' + 'THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'.length;
  const randomizedOutputs = new Set();
  let randomizedOutputBytes = 0;
  const randomizedGenerationSamples = [];
  const randomizedExecutionSamples = [];
  const medianMs = samples => {
    const sorted = samples.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  for (let iteration = 0; iteration < 5; iteration++) {
    const generationStartedAt = process.hrtime.bigint();
    const randomizedOutput = await obfuscateLua(randomizedSource, { language: 'lua51', runtimeProtection: true });
    randomizedGenerationSamples.push(Number(process.hrtime.bigint() - generationStartedAt) / 1000000);
    randomizedOutputs.add(randomizedOutput);
    randomizedOutputBytes += Buffer.byteLength(randomizedOutput, 'utf8');
    assert.ok(!randomizedOutput.includes('THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'), 'randomized string sentinel must remain encrypted');
    const randomizedPath = join(temporaryDirectory, 'randomized-build-' + iteration + '.lua');
    await writeFile(randomizedPath, randomizedOutput, 'utf8');
    const runStartedAt = process.hrtime.bigint();
    const randomizedExecution = execFileSync(luaBin, [randomizedPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    randomizedExecutionSamples.push(Number(process.hrtime.bigint() - runStartedAt) / 1000000);
    assert.equal(randomizedExecution.trim(), randomizedExpected, 'randomized build ' + iteration + ' changed source behavior');
  }
  assert.ok(randomizedOutputs.size > 1, 'independent builds must produce polymorphic outputs');
  process.stdout.write('PASS randomized-obfuscation x5 | outputs=' + randomizedOutputs.size + '/5 | avg-output=' + (randomizedOutputBytes / 5).toFixed(0) + 'B | median-generation=' + medianMs(randomizedGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(randomizedExecutionSamples).toFixed(1) + 'ms\n');
  const cffStatements = ['local total = 0'];
  let cffExpectedTotal = 0;
  for (let i = 1; i <= 48; i++) {
    const value = i * 7 + 13;
    cffStatements.push('do local value' + i + ' = ' + value + '; if value' + i + ' % 3 == 0 then total = total + value' + i + ' * 2 else total = total - value' + i + ' end end');
    cffExpectedTotal += value % 3 === 0 ? value * 2 : -value;
  }
  cffStatements.push('print(total)');
  const cffStressSource = cffStatements.join('\n');
  const cffSourcePath = join(temporaryDirectory, 'cff-stress-source.lua');
  await writeFile(cffSourcePath, cffStressSource, 'utf8');
  const cffSourceExecution = execFileSync(luaBin, [cffSourcePath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(cffSourceExecution.trim(), String(cffExpectedTotal), 'CFF stress source produced an unexpected result');
  const cffGenerationSamples = [];
  const cffExecutionSamples = [];
  let cffOutputBytes = 0;
  for (let iteration = 0; iteration < 3; iteration++) {
    const cffGenerationStartedAt = process.hrtime.bigint();
    const cffOutput = await obfuscateLua(cffStressSource, { language: 'lua51', runtimeProtection: true });
    cffGenerationSamples.push(Number(process.hrtime.bigint() - cffGenerationStartedAt) / 1000000);
    cffOutputBytes += Buffer.byteLength(cffOutput, 'utf8');
    const cffOutputPath = join(temporaryDirectory, 'cff-stress-' + iteration + '.lua');
    await writeFile(cffOutputPath, cffOutput, 'utf8');
    const cffRunStartedAt = process.hrtime.bigint();
    const cffExecution = execFileSync(luaBin, [cffOutputPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    cffExecutionSamples.push(Number(process.hrtime.bigint() - cffRunStartedAt) / 1000000);
    assert.equal(cffExecution.trim(), cffSourceExecution.trim(),
      'CFF stress output ' + iteration + ' changed multi-branch control-flow behavior');
  }
  process.stdout.write('PASS control-flow-stress x3 | branches=48 | avg-output=' + (cffOutputBytes / 3).toFixed(0) + 'B | median-generation=' + medianMs(cffGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(cffExecutionSamples).toFixed(1) + 'ms\n');
  if (luaBin === 'lua5.1') {
    const tamperCase = makeTamperRegressionSource();
    const tamperOutput = await obfuscateLua(tamperCase.source, {
      runtimeProtection: true,
      language: 'lua51'
    });
    assert.ok(!tamperOutput.includes('THODEV_TAMPER_SENTINEL_'),
      'tamper regression source literals must not appear in clear text');
    const intactPath = join(temporaryDirectory, 'payload-integrity-intact.lua');
    await writeFile(intactPath, tamperOutput, 'utf8');
    const intactExecution = execFileSync(luaBin, [intactPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(intactExecution.trim(), tamperCase.expected,
      'large obfuscated payload must execute before tampering');

    const tamperedPath = join(temporaryDirectory, 'payload-integrity-tampered.lua');
    await writeFile(tamperedPath, mutateLongestLuaStringLiteral(tamperOutput), 'utf8');
    let tamperRejected = false;
    try {
      execFileSync(luaBin, [tamperedPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch {
      tamperRejected = true;
    }
    assert.ok(tamperRejected, 'modified encoded payload must be rejected by runtime integrity checks');
    process.stdout.write('PASS ' + luaBin + ' payload-tamper-integrity\n');
  }

} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
].every(character => simpleOutput.includes(character)), 'simple output must include every requested symbol');
  assert.ok((simpleOutput.match(/\\[0-9]{3}/g) || []).length > 20, 'simple payload must use three-digit numeric escapes');
  const simpleLetterCount = (simpleOutput.match(/[A-Za-z]/g) || []).length;
  assert.ok(simpleLetterCount < simpleOutput.length / 2, 'simple output should contain fewer letters than non-letter characters');
  assert.deepEqual(simpleProgress, [18, 86, 100], 'simple mode must report monotonic progress stages');
  assert.equal(SIMPLE_OBFUSCATOR_MAX_BYTES, 500 * 1024, 'simple mode limit must be exactly 500 KiB');
  assert.throws(
    () => obfuscateSimpleLua('x'.repeat(SIMPLE_OBFUSCATOR_MAX_BYTES + 1)),
    /500 KB/,
    'simple obfuscator must reject sources over 500 KB'
  );

  const simpleWorkerResult = await runWorker(simpleSource, 'auto', 'simple');
  assert.equal(simpleWorkerResult.ok, true, 'Worker must support the simple obfuscation mode: ' + simpleWorkerResult.message);
  assert.ok(simpleWorkerResult.outputBytes instanceof Uint8Array, 'simple worker must transfer output bytes');
  const simpleWorkerOutput = new TextDecoder().decode(simpleWorkerResult.outputBytes);
  assert.ok(simpleWorkerOutput.startsWith('local '), 'simple worker output must use local declarations');

  const simpleOutputPath = join(temporaryDirectory, 'simple-obfuscator-smoke.lua');
  await writeFile(simpleOutputPath, simpleWorkerOutput, 'utf8');
  const simpleExecution = execFileSync(luaBin, [simpleOutputPath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(simpleExecution.trim(), '42\tsimple payload 🌌', 'simple output must decode and execute the original source');
  process.stdout.write('PASS ' + luaBin + ' simple-numeric-payload-control-flow\n');

  for (const testCase of cases) {
    if (testCase.onlyRuntime && testCase.onlyRuntime !== luaBin) continue;
    const progressValues = [];
    const output = await obfuscateLua(testCase.source, {
      runtimeProtection: true,
      language: testCase.language,
      onProgress(value) {
        progressValues.push(value);
      }
    });

    assert.ok(progressValues.length >= 5, testCase.name + ': progress stages were not reported');
    assert.equal(progressValues.at(-1), 100, testCase.name + ': progress did not complete');
    assert.ok(progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1]), testCase.name + ': progress must be monotonic');

    assert.equal(typeof output, 'string', testCase.name + ': output must be a string');
    assert.ok(output.length > 100, testCase.name + ': output is unexpectedly short');
    if (luaBin === 'lua5.1' && testCase.name === 'plain-lua') {
      const sealVectorMatch = output.match(/return \(function\(\.\.\.\) local [A-Za-z_][A-Za-z0-9_]*=\{[0-9,]+\};local [A-Za-z_][A-Za-z0-9_]*=\{\[\d+\]=(\d+)/);
      assert.ok(sealVectorMatch, 'output must include a randomized prefix vector linked to the VM tail');
      const sealMatchStart = output.indexOf(sealVectorMatch[0]);
      const sealValueStart = sealMatchStart + sealVectorMatch[0].lastIndexOf(sealVectorMatch[1]);
      const tamperedValue = String(Number(sealVectorMatch[1]) + 1);
      const tamperedSealOutput = output.slice(0, sealValueStart) + tamperedValue + output.slice(sealValueStart + sealVectorMatch[1].length);
      const tamperedSealPath = join(temporaryDirectory, 'runtime-build-seal-tampered.lua');
      await writeFile(tamperedSealPath, tamperedSealOutput, 'utf8');
      let sealTamperRejected = false;
      try {
        execFileSync(luaBin, [tamperedSealPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
      } catch {
        sealTamperRejected = true;
      }
      assert.ok(sealTamperRejected, 'changing a prefix seal value must be rejected by the closing VM integrity check');
      process.stdout.write('PASS runtime-build-seal-tamper\n');
    }

    const runtimeCodeWithoutStrings = stripLuaStringLiterals(output);
    assert.equal(countDecimalEscapesInLuaStrings(output), 0,
      testCase.name + ': decimal byte escapes must not be emitted in Lua string literals');
    for (const oldRoundConstant of ['2654435769', '2246822519', '3040145981', '2722418392']) {
      assert.ok(!output.includes(oldRoundConstant),
        testCase.name + ': fixed ARX round constant leaked into generated output');
    }
    assert.ok(!output.includes('0123456789abcdefghijklmnopqrstuv'),
      testCase.name + ': internal 32-bit XOR width marker should not be emitted');
    assert.ok(!/(?:__ERR|error)\s*\(\s*["']E4[123]["']\s*,\s*0\s*\)/.test(output),
      testCase.name + ': fixed bootstrap failure marker leaked into a decoder error branch');
    assert.ok(!/\berror\s*\(/.test(runtimeCodeWithoutStrings),
      testCase.name + ': bootstrap decoder must use the captured error function, not a global lookup');
    assert.ok(!/\b[A-Za-z_][A-Za-z0-9_]*\s*\(\s*getfenv\s*\)/.test(runtimeCodeWithoutStrings),
      testCase.name + ': getfenv must not be passed directly as the capsule argument');
    assert.ok(!/_ENV\s+or\s+_G\s+or\s*\{\s*\}/.test(runtimeCodeWithoutStrings),
      testCase.name + ': empty global environment fallback must not be emitted');
    assert.ok(!/\bmath\s*\.\s*floor\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': direct math.floor runtime dependency must not be emitted');
    assert.ok(!/\btable\s*\.\s*concat\b/.test(runtimeCodeWithoutStrings),
      testCase.name + ': table.concat must not be exposed as a plaintext runtime pattern');
    assert.ok(!/\*31\s*\+\s*\([^)]*%65521\)\*17/.test(runtimeCodeWithoutStrings),
      testCase.name + ': fixed flow-integrity formula signature must not be emitted');
    assert.ok(!runtimeCodeWithoutStrings.includes('__runtimeSeed') && !runtimeCodeWithoutStrings.includes('__envText'),
      testCase.name + ': environment identity must not depend on tostring-based fingerprinting');
    for (const fixedIntegrityValue of ['65521', '99991', '2147483647', '2147483629']) {
      assert.ok(!new RegExp('(?:^|[^0-9])' + fixedIntegrityValue + '(?:[^0-9]|$)').test(runtimeCodeWithoutStrings),
        testCase.name + ': fixed integrity constant ' + fixedIntegrityValue + ' leaked into runtime');
    }
    if (testCase.name === 'literal-secrecy-sentinel') {
      assert.ok(!output.includes(testCase.expected),
        testCase.name + ': plaintext string constant leaked into generated output');
    }

    const outputLines = output.split(/\r?\n/);
    assert.equal(outputLines.length, 2, testCase.name + ': expected exactly one header line and one runtime line');
    // Keep this exact header in sync with the branded output generated by obfuscator.js.
    assert.equal(outputLines[0], '--// Obfuscator by thodev 1.0 [thodev.site]', testCase.name + ': incorrect output header');
    assert.ok(!outputLines[0].includes('https\\://'), testCase.name + ': output header must not escape the URL scheme');
    assert.ok(/^return\s+\(function\(/.test(outputLines[1]), testCase.name + ': outer return wrapper is missing');
    assert.ok(/end\)\(\.\.\.\)$/.test(outputLines[1]), testCase.name + ': outer return wrapper is not closed correctly');
    const runtimeLineWithoutStrings = stripLuaStringLiterals(outputLines[1]);
    assert.ok(!runtimeLineWithoutStrings.includes('getfenv,loadstring,load,') && !runtimeLineWithoutStrings.includes('().byte'), testCase.name + ': raw bootstrap primitive list is still exposed');
    assert.equal((runtimeLineWithoutStrings.match(/\bgetfenv\b/g) || []).length, 1, testCase.name + ': bootstrap must capture the active environment through one getfenv reference');
    assert.ok(!/\b(?:loadstring|load|string|char|byte|error)\b/.test(runtimeLineWithoutStrings), testCase.name + ': bootstrap API names remain visible in generated code');
    assert.ok(outputLines[1].length > 0, testCase.name + ': missing code line');
    assert.ok(!/\[\s+\d+\s+\]\s*=/.test(runtimeCodeWithoutStrings), testCase.name + ': opcode tables contain artificial token spacing');
    assert.ok(!/Invalid Base94 payload|Truncated payload|Bytecode integrity failed/.test(output), testCase.name + ': internal decoder messages are exposed in the source');
    assert.ok(!/['"][0-9a-f]{48,}['"]/i.test(output), testCase.name + ': long hexadecimal payload literal found');

    const outputPath = join(temporaryDirectory, testCase.name + '.lua');
    await writeFile(outputPath, output, 'utf8');
    const sourcePath = join(temporaryDirectory, testCase.name + '-source.lua');
    if (testCase.differential) {
      await writeFile(sourcePath, testCase.source, 'utf8');
    }

    let execution;
    try {
      execution = execFileSync(luaBin, [outputPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      process.stderr.write('Runtime: ' + luaBin + '\n');
      process.stderr.write('Generated output for ' + testCase.name + ':\n' + output + '\n');
      throw error;
    }

    if (testCase.differential) {
      const sourceExecution = execFileSync(luaBin, [sourcePath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(execution.trim(), sourceExecution.trim(),
        testCase.name + ': obfuscated execution differs from original source execution');
    } else {
      assert.equal(execution.trim(), testCase.expected, testCase.name + ': Lua runtime output mismatch');
    }
    process.stdout.write('PASS ' + luaBin + ' ' + testCase.name + '\n');

    const supportsEnvironmentSandbox = luaBin === 'lua5.1' || luaBin === 'luajit' || /(^|[\\/])luau(?:\.exe)?$/.test(luaBin);
    if (testCase.name === 'plain-lua' && supportsEnvironmentSandbox) {
      const sandboxPath = join(temporaryDirectory, 'plain-lua-roblox-environment.lua');
      const sandboxSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, { __index = __base })',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(sandboxPath, sandboxSource, 'utf8');
      const sandboxExecution = execFileSync(luaBin, [sandboxPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(sandboxExecution.trim(), testCase.expected,
        testCase.name + ': output must work when Roblox-style _G is a separate shared table');
      process.stdout.write('PASS ' + luaBin + ' plain-lua-roblox-environment\n');

      const guardPath = join(temporaryDirectory, 'plain-lua-custom-environment-tostring.lua');
      const guardSource = [
        'local __base = getfenv(0)',
        'local __calls = 0',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = __base,',
        '  __tostring = function() __calls = __calls + 1; return "environment-" .. __calls end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        'local __ok, __error = pcall(__run)',
        'if not __ok then error("Custom environment tostring broke protected output: " .. tostring(__error)) end',
        'if __calls ~= 0 then error("Protected runtime must not stringify the environment") end'
      ].join('\n');
      await writeFile(guardPath, guardSource, 'utf8');
      const customEnvironmentExecution = execFileSync(luaBin, [guardPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(customEnvironmentExecution.trim(), testCase.expected,
        testCase.name + ': custom environment tostring must not affect valid execution');
      process.stdout.write('PASS ' + luaBin + ' custom-environment-tostring\n');
      const noMathPath = join(temporaryDirectory, 'plain-lua-without-math-global.lua');
      const noMathSource = [
        'local __base = getfenv(0)',
        'local __env = setmetatable({ _G = {} }, {',
        '  __index = function(_, key)',
        '    if key == "math" then error("unexpected math global lookup") end',
        '    return __base[key]',
        '  end',
        '})',
        'local __run = function(...)',
        output,
        'end',
        'setfenv(__run, __env)',
        '__run()'
      ].join('\n');
      await writeFile(noMathPath, noMathSource, 'utf8');
      const noMathExecution = execFileSync(luaBin, [noMathPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      assert.equal(noMathExecution.trim(), testCase.expected,
        testCase.name + ': runtime must not depend on the math global');
      assert.ok(!/local __E=_ENV or _G or \{\}/.test(output),
        testCase.name + ': bootstrap must not fabricate an empty global environment');
      process.stdout.write('PASS ' + luaBin + ' runtime-without-math-global\n');
      if (luaBin === 'lua5.1') {
        const noBitApiPath = join(temporaryDirectory, 'plain-lua-without-bit-apis.lua');
        const noBitApiSource = [
          'local __base = getfenv(0)',
          'local __env = setmetatable({ _G = {} }, {',
          '  __index = function(_, key)',
          '    if key == "loadstring" or key == "load" or key == "bit" or key == "bit32" then return nil end',
          '    return __base[key]',
          '  end',
          '})',
          'local __run = function(...)',
          output,
          'end',
          'setfenv(__run, __env)',
          '__run()'
        ].join('\n');
        await writeFile(noBitApiPath, noBitApiSource, 'utf8');
        const noBitApiExecution = execFileSync(luaBin, [noBitApiPath], {
          encoding: 'utf8',
          timeout: 30000,
          maxBuffer: 4 * 1024 * 1024
        });
        assert.equal(noBitApiExecution.trim(), testCase.expected,
          testCase.name + ': HMAC integrity must work without load/loadstring/bit/bit32');
        process.stdout.write('PASS ' + luaBin + ' hmac-without-bit-apis\n');
      }
      const hookCases = [
        ['string-byte', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.byte = function() return 0 end; __env.string = __string']],
        ['string-char', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.char = function() return "" end; __env.string = __string']],
        ['string-sub', ['local __string = {}; for k, v in pairs(__base.string) do __string[k] = v end; __string.sub = function() return "" end; __env.string = __string']],
        ['table-concat', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.concat = function() return "" end; __env.table = __table']],
        ['tonumber', ['__env.tonumber = function() return 0 end']],
        ['type', ['__env.type = function() return "table" end']],
        ['select', ['__env.select = function() return 0 end']],
        ['pairs', ['__env.pairs = function() return function() return nil end, {}, nil end']],
        ['next', ['__env.next = function() return nil end']],
        ['getmetatable', ['__env.getmetatable = function() return {} end']],
        ['unpack', ['local __table = {}; for k, v in pairs(__base.table) do __table[k] = v end; __table.unpack = function() return nil end; __env.table = __table; __env.unpack = function() return nil end']],
        ['tostring', ['__env.tostring = function() return "hooked" end']],
        ['pcall', ['__env.pcall = function() return true, 1 end']],
        ['error', ['__env.error = function() return nil end']]
      ];
      for (const [hookName, overrides] of hookCases) {
        await assertHookedPrimitiveRejected(luaBin, temporaryDirectory, output, hookName, overrides);
      }

    }
  if (testCase.name === 'plain-lua' && ['lua5.2', 'lua5.3', 'lua5.4', 'lua'].includes(luaBin)) {
    const loadEnvironmentPath = join(temporaryDirectory, 'plain-lua-load-environment.lua');
    const loadEnvironmentSource = [
      'local __env = setmetatable({}, { __index = _G })',
      'local __run = assert(loadfile(' + JSON.stringify(outputPath) + ', "t", __env))',
      '__run()'
    ].join('\n');
    await writeFile(loadEnvironmentPath, loadEnvironmentSource, 'utf8');
    const loadEnvironmentExecution = execFileSync(luaBin, [loadEnvironmentPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(loadEnvironmentExecution.trim(), testCase.expected,
      testCase.name + ': output must use the _ENV supplied to loadfile on Lua 5.2+');
    process.stdout.write('PASS ' + luaBin + ' loadfile-custom-environment\n');
  }
  }
  if (luaBin === 'lua5.1') {
  const largePayloadBytes = 384 * 1024;
  const largePayloadSource = 'local payload = "' + 'L'.repeat(largePayloadBytes) + '"; print(#payload)';
  const largePayloadStartedAt = process.hrtime.bigint();
  const largePayloadOutput = await obfuscateLua(largePayloadSource, { language: 'lua51', runtimeProtection: true });
  const largePayloadElapsedMs = Number(process.hrtime.bigint() - largePayloadStartedAt) / 1000000;
  assert.ok(largePayloadOutput.length > largePayloadBytes * 1.4,
    'large string payload must remain substantially encoded, not collapse to a tiny output');
  const largePayloadPath = join(temporaryDirectory, 'large-payload-performance.lua');
  await writeFile(largePayloadPath, largePayloadOutput, 'utf8');
  const largePayloadExecution = execFileSync(luaBin, [largePayloadPath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(largePayloadExecution.trim(), String(largePayloadBytes),
    'large payload must decode and execute with the original semantics');
  process.stdout.write('PASS large-payload-startup | input=' + largePayloadBytes +
    'B | output=' + Buffer.byteLength(largePayloadOutput, 'utf8') +
    'B | generation=' + largePayloadElapsedMs.toFixed(1) + 'ms\n');
  }

  const randomizedSource = [
    'local total = 0',
    'for i = 1, 120 do',
    '  if i % 3 == 0 then total = total + i * 2 else total = total + i end',
    'end',
    'local marker = "THODEV_RANDOMIZED_BUILD_SENTINEL_9C71"',
    'print(total, #marker)'
  ].join('\n');
  let randomizedExpectedTotal = 0;
  for (let i = 1; i <= 120; i++) randomizedExpectedTotal += i % 3 === 0 ? i * 2 : i;
  const randomizedExpected = randomizedExpectedTotal + '\t' + 'THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'.length;
  const randomizedOutputs = new Set();
  let randomizedOutputBytes = 0;
  const randomizedGenerationSamples = [];
  const randomizedExecutionSamples = [];
  const medianMs = samples => {
    const sorted = samples.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  for (let iteration = 0; iteration < 5; iteration++) {
    const generationStartedAt = process.hrtime.bigint();
    const randomizedOutput = await obfuscateLua(randomizedSource, { language: 'lua51', runtimeProtection: true });
    randomizedGenerationSamples.push(Number(process.hrtime.bigint() - generationStartedAt) / 1000000);
    randomizedOutputs.add(randomizedOutput);
    randomizedOutputBytes += Buffer.byteLength(randomizedOutput, 'utf8');
    assert.ok(!randomizedOutput.includes('THODEV_RANDOMIZED_BUILD_SENTINEL_9C71'), 'randomized string sentinel must remain encrypted');
    const randomizedPath = join(temporaryDirectory, 'randomized-build-' + iteration + '.lua');
    await writeFile(randomizedPath, randomizedOutput, 'utf8');
    const runStartedAt = process.hrtime.bigint();
    const randomizedExecution = execFileSync(luaBin, [randomizedPath], { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    randomizedExecutionSamples.push(Number(process.hrtime.bigint() - runStartedAt) / 1000000);
    assert.equal(randomizedExecution.trim(), randomizedExpected, 'randomized build ' + iteration + ' changed source behavior');
  }
  assert.ok(randomizedOutputs.size > 1, 'independent builds must produce polymorphic outputs');
  process.stdout.write('PASS randomized-obfuscation x5 | outputs=' + randomizedOutputs.size + '/5 | avg-output=' + (randomizedOutputBytes / 5).toFixed(0) + 'B | median-generation=' + medianMs(randomizedGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(randomizedExecutionSamples).toFixed(1) + 'ms\n');
  const cffStatements = ['local total = 0'];
  let cffExpectedTotal = 0;
  for (let i = 1; i <= 48; i++) {
    const value = i * 7 + 13;
    cffStatements.push('do local value' + i + ' = ' + value + '; if value' + i + ' % 3 == 0 then total = total + value' + i + ' * 2 else total = total - value' + i + ' end end');
    cffExpectedTotal += value % 3 === 0 ? value * 2 : -value;
  }
  cffStatements.push('print(total)');
  const cffStressSource = cffStatements.join('\n');
  const cffSourcePath = join(temporaryDirectory, 'cff-stress-source.lua');
  await writeFile(cffSourcePath, cffStressSource, 'utf8');
  const cffSourceExecution = execFileSync(luaBin, [cffSourcePath], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024
  });
  assert.equal(cffSourceExecution.trim(), String(cffExpectedTotal), 'CFF stress source produced an unexpected result');
  const cffGenerationSamples = [];
  const cffExecutionSamples = [];
  let cffOutputBytes = 0;
  for (let iteration = 0; iteration < 3; iteration++) {
    const cffGenerationStartedAt = process.hrtime.bigint();
    const cffOutput = await obfuscateLua(cffStressSource, { language: 'lua51', runtimeProtection: true });
    cffGenerationSamples.push(Number(process.hrtime.bigint() - cffGenerationStartedAt) / 1000000);
    cffOutputBytes += Buffer.byteLength(cffOutput, 'utf8');
    const cffOutputPath = join(temporaryDirectory, 'cff-stress-' + iteration + '.lua');
    await writeFile(cffOutputPath, cffOutput, 'utf8');
    const cffRunStartedAt = process.hrtime.bigint();
    const cffExecution = execFileSync(luaBin, [cffOutputPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    cffExecutionSamples.push(Number(process.hrtime.bigint() - cffRunStartedAt) / 1000000);
    assert.equal(cffExecution.trim(), cffSourceExecution.trim(),
      'CFF stress output ' + iteration + ' changed multi-branch control-flow behavior');
  }
  process.stdout.write('PASS control-flow-stress x3 | branches=48 | avg-output=' + (cffOutputBytes / 3).toFixed(0) + 'B | median-generation=' + medianMs(cffGenerationSamples).toFixed(1) + 'ms | median-execution=' + medianMs(cffExecutionSamples).toFixed(1) + 'ms\n');
  if (luaBin === 'lua5.1') {
    const tamperCase = makeTamperRegressionSource();
    const tamperOutput = await obfuscateLua(tamperCase.source, {
      runtimeProtection: true,
      language: 'lua51'
    });
    assert.ok(!tamperOutput.includes('THODEV_TAMPER_SENTINEL_'),
      'tamper regression source literals must not appear in clear text');
    const intactPath = join(temporaryDirectory, 'payload-integrity-intact.lua');
    await writeFile(intactPath, tamperOutput, 'utf8');
    const intactExecution = execFileSync(luaBin, [intactPath], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024
    });
    assert.equal(intactExecution.trim(), tamperCase.expected,
      'large obfuscated payload must execute before tampering');

    const tamperedPath = join(temporaryDirectory, 'payload-integrity-tampered.lua');
    await writeFile(tamperedPath, mutateLongestLuaStringLiteral(tamperOutput), 'utf8');
    let tamperRejected = false;
    try {
      execFileSync(luaBin, [tamperedPath], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch {
      tamperRejected = true;
    }
    assert.ok(tamperRejected, 'modified encoded payload must be rejected by runtime integrity checks');
    process.stdout.write('PASS ' + luaBin + ' payload-tamper-integrity\n');
  }

} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
