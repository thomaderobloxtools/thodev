import { BUILD_CONTEXT, OP_FIELD_MAP, VM_OPCODE_NAMES, buildDispatchBodies, buildPayloadRegionAuthRuntime, calculateHash, calculatePayloadChecksum, createMaskedWordSchedule, createPayloadRegionAuthentication, encodeBootstrapLiteral, encodeBootstrapLiteralPool, encodeNumberExpression, encodePayloadBase94, getArxConstants, getBootstrapErrorCodes, luaByteStringLiteral, luaEncodedBootstrapKey, luaEncodedIdentifierLiteral, luaErrBytes, luaFragmentedKey, luaQuotedStringLiteral, randomInteger, renameSymbols, replaceLuaNumericLiteral, replaceTypeCalls, serializePrototype, splitPayloadString } from './06-symbol-renamer.js';
import { chacha20Xor } from '../payload-cipher.js';
export * from './06-symbol-renamer.js';
async function generateLuaRuntime(prototype, opcodeMaps, keys, runtimeOptions = {}) {
  const runtimeProtection = runtimeOptions.runtimeProtection !== false;
  const reportProgress = typeof runtimeOptions.onProgress === 'function' ? runtimeOptions.onProgress : () => {};
  const packed = serializePrototype(prototype, opcodeMaps, keys);
  const encryptedPacked = chacha20Xor(Uint8Array.from(packed), keys.payloadCipher.key, keys.payloadCipher.nonce, 1);
  reportProgress(70);
  const transportPayload = encodePayloadBase94(encryptedPacked);
  const encodedPayload = transportPayload.text;
  const regionAuthentication = runtimeProtection ? createPayloadRegionAuthentication(encodedPayload, keys) : null;
  reportProgress(80);
  const buildContext = BUILD_CONTEXT.getStore();
  if (!buildContext) throw new Error('VM build context is unavailable.');
  const bootstrapLiteralPool = { values: [], ids: new Map() };
  buildContext.bootstrapLiteralPool = bootstrapLiteralPool;
  try {
  const payloadFragmentCount = Math.min(16, Math.max(8, Math.ceil(encodedPayload.length / 14000)));
  const payloadFragments = splitPayloadString(encodedPayload, payloadFragmentCount);
  const payloadAssignments = payloadFragments.map((fragment, index) => `__BLOB[${index + 1}]=${luaQuotedStringLiteral(fragment)}`);
  const cacheBoxedRegisterMetadata = encryptedPacked.length <= 256 * 1024;
  const vmRegisterSetup = cacheBoxedRegisterMetadata
    ? 'local __cache=__p[17];local __boxed=__cache or {};local __scanEnabled=1-(__p[18] or 0);for __i=1,__scanEnabled*__p[2] do if __p[15][__i] then __boxed[__i]=true end end;for __ci=1,__scanEnabled*#__p[12] do local __child=__p[12][__ci];for __ui=1,#__child[5] do local __descriptor=__child[5][__ui];if __descriptor[1]==0 then __boxed[__descriptor[2]]=true end end end;__p[17]=__boxed;__p[18]=1;local __get=function(r,idx)local c=r[idx];if __boxed[idx] then return c and c[1] end;return c end;local __set=function(r,idx,v)if __boxed[idx] then local c=r[idx];if c then c[1]=v else r[idx]={v} end else r[idx]=v end end;local __r={};local __pc=1'
    : 'local __boxed={};for __i=1,__p[2] do if __p[15][__i] then __boxed[__i]=true end end;for __ci=1,#__p[12] do local __child=__p[12][__ci];for __ui=1,#__child[5] do local __descriptor=__child[5][__ui];if __descriptor[1]==0 then __boxed[__descriptor[2]]=true end end end;local __get=function(r,idx)local c=r[idx];if __boxed[idx] then return c and c[1] end;return c end;local __set=function(r,idx,v)if __boxed[idx] then local c=r[idx];if c then c[1]=v else r[idx]={v} end else r[idx]=v end end;local __r={};local __pc=1';

  const integrityHash = calculateHash(prototype, opcodeMaps, keys);
  const [payloadChecksumA, payloadChecksumB] = calculatePayloadChecksum(encryptedPacked, keys);
  const { sA, sB, sC, sD } = keys.seeds;
  const { strings: canaries, values: puzzleValues } = keys.puzzles;
  const chachaKeyWords = Array.from({ length: 8 }, (_, index) => {
    const offset = index * 4;
    return (keys.payloadCipher.key[offset] |
      (keys.payloadCipher.key[offset + 1] << 8) |
      (keys.payloadCipher.key[offset + 2] << 16) |
      (keys.payloadCipher.key[offset + 3] << 24)) >>> 0;
  });
  const chachaNonceWords = Array.from({ length: 3 }, (_, index) => {
    const offset = index * 4;
    return (keys.payloadCipher.nonce[offset] |
      (keys.payloadCipher.nonce[offset + 1] << 8) |
      (keys.payloadCipher.nonce[offset + 2] << 16) |
      (keys.payloadCipher.nonce[offset + 3] << 24)) >>> 0;
  });
  const chachaLuaNumber = value => encodeNumberExpression(value, runtimeProtection);
  const chachaKeySchedule = createMaskedWordSchedule(chachaKeyWords);
  const chachaNonceSchedule = createMaskedWordSchedule(chachaNonceWords);
  const chachaSelfTestKeyWords = Array.from({ length: 8 }, (_, index) => {
    const offset = index * 4;
    return (index * 4) | ((index * 4 + 1) << 8) | ((index * 4 + 2) << 16) | ((index * 4 + 3) << 24);
  }).map(value => value >>> 0);
  const chachaSelfTestNonceWords = [0x09000000, 0x4a000000, 0];
  const chachaSelfTestOutput = Buffer.from(
    '10f1e7e4d13b5915500fdd1fa32071c4c7d1f4c733c068030422aa9ac3d46c4ed2826446079faa0914c2d705d98b02a2b5129cd1de164eb9cbd083e8a2503c4e',
    'hex'
  );
  const payloadChaChaRuntime = [
    'local __CCKM={' + chachaKeySchedule.masked.map(chachaLuaNumber).join(',') + '};local __CCKX={' + chachaKeySchedule.masks.map(chachaLuaNumber).join(',') + '};local __CCKO={' + chachaKeySchedule.order.map(chachaLuaNumber).join(',') + '};local __CCNM={' + chachaNonceSchedule.masked.map(chachaLuaNumber).join(',') + '};local __CCNX={' + chachaNonceSchedule.masks.map(chachaLuaNumber).join(',') + '};local __CCNO={' + chachaNonceSchedule.order.map(chachaLuaNumber).join(',') + '};local __CCK=nil;local __CCN=nil',
    'local __CCNIB=nil;local __CCXOR=__x32;if not (__bitlib and __bitlib.bxor) then __CCNIB={};for a=0,15 do local row={};for b=0,15 do local x,y,z,p=a,b,0,1;for q=1,4 do local u=x%2;local v=y%2;if u~=v then z=z+p end;x=__floor(x/2);y=__floor(y/2);p=p*2 end;row[b]=z end;__CCNIB[a]=row end;__CCXOR=function(a,b)a=__floor(a)%4294967296;b=__floor(b)%4294967296;if a<256 and b<256 then return __CCNIB[a%16][b%16]+16*__CCNIB[__floor(a/16)][__floor(b/16)] end;local z,p=0,1;for q=1,8 do z=z+__CCNIB[a%16][b%16]*p;a=__floor(a/16);b=__floor(b/16);p=p*16 end;return z end end',
    '__CCK={};for i=1,8 do __CCK[__CCKO[i]]=__CCXOR(__CCKM[i],__CCKX[i])end;__CCN={};for i=1,3 do __CCN[__CCNO[i]]=__CCXOR(__CCNM[i],__CCNX[i])end;__CCKM=nil;__CCKX=nil;__CCKO=nil;__CCNM=nil;__CCNX=nil;__CCNO=nil',
    'local function __CCQ(s,a,b,c,d)s[a]=(s[a]+s[b])%4294967296;s[d]=__rotl(__CCXOR(s[d],s[a]),16);s[c]=(s[c]+s[d])%4294967296;s[b]=__rotl(__CCXOR(s[b],s[c]),12);s[a]=(s[a]+s[b])%4294967296;s[d]=__rotl(__CCXOR(s[d],s[a]),8);s[c]=(s[c]+s[d])%4294967296;s[b]=__rotl(__CCXOR(s[b],s[c]),7)end',
    'local function __CCB(counter)local st={' +
      [1634760805,857760878,2036477234,1797285236].map(chachaLuaNumber).join(',') +
      ',__CCK[1],__CCK[2],__CCK[3],__CCK[4],__CCK[5],__CCK[6],__CCK[7],__CCK[8],counter,__CCN[1],__CCN[2],__CCN[3]};local w={};for i=1,16 do w[i]=st[i]end;for r=1,10 do __CCQ(w,1,5,9,13);__CCQ(w,2,6,10,14);__CCQ(w,3,7,11,15);__CCQ(w,4,8,12,16);__CCQ(w,1,6,11,16);__CCQ(w,2,7,12,13);__CCQ(w,3,8,9,14);__CCQ(w,4,5,10,15)end;local out={};for i=1,16 do local v=(w[i]+st[i])%4294967296;local p=(i-1)*4;out[p+1]=__char(v%256);out[p+2]=__char(__floor(v/256)%256);out[p+3]=__char(__floor(v/65536)%256);out[p+4]=__char(__floor(v/16777216)%256)end;return __concat(out)end',
    'local __CCSaveKey,__CCSaveNonce=__CCK,__CCN;__CCK={' + chachaSelfTestKeyWords.map(chachaLuaNumber).join(',') + '};__CCN={' + chachaSelfTestNonceWords.map(chachaLuaNumber).join(',') + '};local __CCSelfTest=__CCB(1);__CCK,__CCN=__CCSaveKey,__CCSaveNonce;__CCSaveKey=nil;__CCSaveNonce=nil;if __CCSelfTest~=' + luaByteStringLiteral(Array.from(chachaSelfTestOutput)) + ' then ' + luaErrBytes('Cipher primitive integrity failed') + ' end;__CCSelfTest=nil',
    'local function __CCX(data)local out={};local block=0;for offset=1,#data,64 do local pad=__CCB(block+1);local count=#data-offset+1;if count>64 then count=64 end;local part={};for j=1,count do part[j]=__char(__CCXOR(__byte(data,offset+j-1),__byte(pad,j)))end;out[#out+1]=__concat(part);block=block+1 end;return __concat(out)end',
    '__raw=__CCX(__raw);__CCK=nil;__CCN=nil;__CCNIB=nil;__CCXOR=nil;__CCQ=nil;__CCB=nil;__CCX=nil'
  ].join(';');

  // checksum canary (kiểm tra tính nguyên vẹn của string.byte/char)
  const canaryStr = canaries[0];
  let canSum = 0;
  for (let i = 1; i <= canaryStr.length; i++) canSum = (canSum + canaryStr.charCodeAt(i - 1) * i) % keys.puzzles.checksumModulus;

  const sealCount = 12;
  const sealOrder = Array.from({ length: sealCount }, (_, index) => index + 1);
  for (let index = sealOrder.length - 1; index > 0; index--) {
    const other = randomInteger(0, index);
    [sealOrder[index], sealOrder[other]] = [sealOrder[other], sealOrder[index]];
  }
  const sealEntries = Array.from({ length: sealCount }, () => ({
    value: randomInteger(200000, 999999),
    weight: randomInteger(17, 251)
  }));
  const sealTextPool = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789[]{}!@#$%^&*+-_=?:;,.';
  let sealText = '';
  for (let i = 0; i < sealCount; i++) sealText += sealTextPool[randomInteger(0, sealTextPool.length - 1)];
  const sealBytes = Array.from(sealText, ch => ch.charCodeAt(0));
  const sealRotation = randomInteger(7, 241);
  const sealSalt = randomInteger(1000, 50000);
  const sealModulus = randomInteger(1000003, 2000000000);
  let sealNumberMix = sealSalt;
  let sealCharacterMix = 0;
  for (let index = 0; index < sealCount; index++) {
    const slot = sealOrder[index];
    const entry = sealEntries[slot - 1];
    sealNumberMix += entry.value * entry.weight;
    sealCharacterMix = (sealCharacterMix + sealBytes[index] * entry.weight + (index + 1) * sealRotation) % sealModulus;
  }
  const sealKeyMix = (keys.firstKey * 113 + keys.secondKey * 127 + keys.bytecodeKey * 139 + keys.operandKey * 151) % sealModulus;
  const sealExpected = ((sealNumberMix % sealModulus) + sealCharacterMix + sealKeyMix) % sealModulus;
  const sealPrefix = [
    'local __sealOrder={' + sealOrder.join(',') + '}',
    'local __sealVector={' + sealEntries.map(entry => entry.value).join(',') + '}',
    'local __sealWeights={' + sealEntries.map(entry => entry.weight).join(',') + '}',
    'local __sealText=' + JSON.stringify(sealText),
    'local __sealBase=' + sealSalt + ';for __sealFrontIndex=1,' + sealCount + ' do local __sealSlot=__sealOrder[__sealFrontIndex];__sealBase=__sealBase+__sealVector[__sealSlot]*__sealWeights[__sealSlot] end'
  ].join(';');

  const chainsOPAL = buildDispatchBodies(prototype.maxRegister, keys.buckets.OPAL, opcodeMaps.OPAL, keys.flowGuard.modulus);
  const chainsONYX = buildDispatchBodies(prototype.maxRegister, keys.buckets.ONYX, opcodeMaps.ONYX, keys.flowGuard.modulus);
  const routeRecords = [];
  for (const [name, num] of Object.entries(opcodeMaps.OPAL)) routeRecords.push([num, keys.buckets.OPAL[name]]);
  for (const [name, num] of Object.entries(opcodeMaps.ONYX)) routeRecords.push([num, keys.buckets.ONYX[name]]);
  for (let i = routeRecords.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [routeRecords[i], routeRecords[j]] = [routeRecords[j], routeRecords[i]];
  }
  const routeBytesEncoded = luaByteStringLiteral(Uint8Array.from(routeRecords.flat()));
  const validOpsValues = [...Object.values(opcodeMaps.OPAL), ...Object.values(opcodeMaps.ONYX)];
  for (let i = validOpsValues.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [validOpsValues[i], validOpsValues[j]] = [validOpsValues[j], validOpsValues[i]];
  }
  const validOpsEncoded = luaByteStringLiteral(Uint8Array.from(validOpsValues));
  const fieldIndex = { a: 1, b: 2, c: 3, d: 4 };
  const registerFieldRecords = [];
  for (const map of [opcodeMaps.OPAL, opcodeMaps.ONYX]) {
    for (const [name, fields] of Object.entries(OP_FIELD_MAP)) registerFieldRecords.push([map[name], fields.map(field => fieldIndex[field])]);
  }
  for (let i = registerFieldRecords.length - 1; i > 0; i--) {
    const j = randomInteger(0, i);
    [registerFieldRecords[i], registerFieldRecords[j]] = [registerFieldRecords[j], registerFieldRecords[i]];
  }
  const registerFieldBytes = [];
  for (const [opcode, fields] of registerFieldRecords) registerFieldBytes.push(opcode, fields.length, ...fields);
  const registerFieldsEncoded = luaByteStringLiteral(Uint8Array.from(registerFieldBytes));
  const opalMapEncoded = luaByteStringLiteral(Uint8Array.from(VM_OPCODE_NAMES.map(name => opcodeMaps.OPAL[name])));
  const onyxMapEncoded = luaByteStringLiteral(Uint8Array.from(VM_OPCODE_NAMES.map(name => opcodeMaps.ONYX[name])));
  const opcodeSlot = Object.fromEntries(VM_OPCODE_NAMES.map((name, index) => [name, index + 1]));



  let runtimeAlphabetMultiplier;
  do { runtimeAlphabetMultiplier = randomInteger(1, 25); }
  while (runtimeAlphabetMultiplier % 2 === 0 || runtimeAlphabetMultiplier === 13);
  const runtimeAlphabetOffset = randomInteger(0, 25);
  const runtimeAlphabetChars = Array.from({ length: 26 }, (_, i) =>
    String.fromCharCode(97 + ((i * runtimeAlphabetMultiplier + runtimeAlphabetOffset) % 26))
  );
  const runtimeAlphabet = runtimeAlphabetChars.join('');
  const runtimeAlphabetShift = randomInteger(1, 255);
  const runtimeAlphabetStep = randomInteger(17, 113);
  const runtimeAlphabetEncoded = runtimeAlphabetChars.map((ch, index) => (ch.charCodeAt(0) + runtimeAlphabetShift + ((index + 1) * runtimeAlphabetStep)) % 256);
  const runtimeAlphabetIndex = new Map(runtimeAlphabetChars.map((ch, i) => [ch, i + 1]));
  const runtimeName = value => '__K({' + Array.from(value, ch => {
    const index = runtimeAlphabetIndex.get(ch);
    if (!index) throw new Error('Runtime key alphabet mismatch.');
    return index;
  }).join(',') + '})';

  const seedValue = (keys.bytecodeKey * 257 + keys.operandKey * 17 + keys.payloadFirstKey * 31 + keys.payloadSecondKey) % keys.integrity.payloadModulusA;
  const seedExpr = encodeNumberExpression(seedValue, runtimeProtection);
  const ph2Seed = (keys.firstKey * 4099 + keys.secondKey * 131 + keys.operandKey * 17 + keys.flowKeyA) % keys.integrity.payloadModulusB;
  const ph2Expr = encodeNumberExpression(ph2Seed, runtimeProtection);

  const u32Name = '__wordRange' + randomInteger(10000, 99999);
  const u32FloatName = '__wordFloat' + randomInteger(10000, 99999);
  const u32MaxName = '__wordMask' + randomInteger(10000, 99999);
  const u32MaxFloatName = '__wordFloatMask' + randomInteger(10000, 99999);
  const symbolAlphabetPool = Array.from('!#$%&()*+,-./:;<=>?@[]^_{}~');
  for (let i = symbolAlphabetPool.length - 1; i > 0; i--) { const j = randomInteger(0, i); [symbolAlphabetPool[i], symbolAlphabetPool[j]] = [symbolAlphabetPool[j], symbolAlphabetPool[i]]; }
  const symbolAlphabetChars = symbolAlphabetPool.slice(0, 16);
  const symbolAlphabet = symbolAlphabetChars.join('');
  const symbolSalt = randomInteger(1, 255);
  const symbolStep = randomInteger(7, 127);
  const wordTextPacket = ['4294967296', '4294967296.0', '4294967295', '4294967295.0'].join('|');
  const symbolPacket = Array.from(new TextEncoder().encode(wordTextPacket), (value, index) => { const mixed = (value + symbolSalt + (index + 1) * symbolStep) % 256; return symbolAlphabet[(mixed >>> 4) & 15] + symbolAlphabet[mixed & 15]; }).join('');
  const bootstrapWordPrelude = 'local __wdAlpha=' + luaQuotedStringLiteral(symbolAlphabet) + ';local __wdPacket=' + luaQuotedStringLiteral(symbolPacket) + ';local __wdSalt=' + symbolSalt + ';local __wdStep=' + symbolStep + ';local __wdIndex={};for __wdI=1,#__wdAlpha do __wdIndex[__B(__wdAlpha,__wdI)]=__wdI-1 end;local __wdText="";for __wdI=1,#__wdPacket,2 do local __wdHi=__wdIndex[__B(__wdPacket,__wdI)];local __wdLo=__wdIndex[__B(__wdPacket,__wdI+1)];if __wdHi==nil or __wdLo==nil then return nil end;local __wdValue=(__wdHi*16+__wdLo-__wdSalt-((__wdI+1)/2)*__wdStep)%256;__wdText=__wdText..__C(__wdValue) end;local __wdParts={};local __wdStart=1;for __wdI=1,#__wdText+1 do if __wdI>#__wdText or __B(__wdText,__wdI)==124 then __wdParts[#__wdParts+1]=__NUM(__SUB(__wdText,__wdStart,__wdI-1));__wdStart=__wdI+1 end end;local ' + u32Name + ',' + u32FloatName + ',' + u32MaxName + ',' + u32MaxFloatName + '=__wdParts[1],__wdParts[2],__wdParts[3],__wdParts[4];if not ' + u32Name + ' or not ' + u32FloatName + ' or not ' + u32MaxName + ' or not ' + u32MaxFloatName + ' then return nil end;__wdAlpha=nil;__wdPacket=nil;__wdIndex=nil;__wdText=nil;__wdParts=nil';

  const layer0 = [
    // Bootstrap chỉ tiếp tục khi lấy được environment hợp lệ; không tự tạo bảng _G rỗng.
    'local __OUTER=function(__BOOT,...) if not __BOOT then return end;local __byte,__char,__sub,__getfenv,__loadstring,__load,__error,__typer,__tonumber,__TAB,__concat,__select,__pairs,__next,__getmeta,__unpack,__to=__BOOT[1],__BOOT[2],__BOOT[3],__BOOT[4],__BOOT[5],__BOOT[6],__BOOT[7],__BOOT[8],__BOOT[9],__BOOT[10],__BOOT[11],__BOOT[12],__BOOT[13],__BOOT[14],__BOOT[15],__BOOT[16],__BOOT[17];local ' + u32Name + ',' + u32FloatName + ',' + u32MaxName + ',' + u32MaxFloatName + '=__BOOT[18],__BOOT[19],__BOOT[20],__BOOT[21];__BOOT=nil',
    `local __BDEC=function(s,a,b,c,d,n,f,r1,r2,r3,r4)local __floor=function(v)return v-(v%1) end;local __BITS=32;local function __xor(x,y)local r,p=0,1;for z=1,__BITS do local q=x%2;local w=y%2;if q~=w then r=r+p end;x=__floor(x/2);y=__floor(y/2);p=p*2 end;return r end;local function __rot(x,k)local p=2^(__BITS-k);local h=__floor(x/p);local l=x%p;return (l*2^k+h)%4294967296 end;local function __stream(i)local w0,w1,w2,w3=a,b,(c+i*65579)%4294967296,d;w0=(w0+w1+r1)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r2)%4294967296;w1=__rot(__xor(w1,w2),12);w0=(w0+w1+r3)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r4)%4294967296;w1=__rot(__xor(w1,w2),12);return {w0%256,__floor(w0/256)%256,__floor(w0/65536)%256,__floor(w0/16777216)%256,w1%256,__floor(w1/256)%256,__floor(w1/65536)%256,__floor(w1/16777216)%256,w2%256,__floor(w2/256)%256,__floor(w2/65536)%256,__floor(w2/16777216)%256,w3%256,__floor(w3/256)%256,__floor(w3/65536)%256,__floor(w3/16777216)%256}end;local __index={};for z=1,#f do __index[__byte(f,z)]=z-1 end;local __groups=__floor((n+3)/4);if #f~=94 or #s~=__groups*5 then __error(${luaQuotedStringLiteral(getBootstrapErrorCodes().E1)},0) end;local __cipher={};for g=0,__groups-1 do local v=0;for z=1,5 do local digit=__index[__byte(s,g*5+z)];if digit==nil then __error(${luaQuotedStringLiteral(getBootstrapErrorCodes().E2)},0) end;v=v*94+digit end;if v>4294967295 then __error(${luaQuotedStringLiteral(getBootstrapErrorCodes().E3)},0) end;local p=g*4;__cipher[p+1]=__floor(v/16777216)%256;__cipher[p+2]=__floor(v/65536)%256;__cipher[p+3]=__floor(v/256)%256;__cipher[p+4]=v%256 end;local __acc="";local __cache=-1;local __ks;for p=0,n-1 do local block=__floor(p/16);if block~=__cache then __ks=__stream(block);__cache=block end;local value=(__cipher[p+1]-__ks[p%16+1])%256;__acc=__acc..__char(value)end;return __acc end`,
    `local __GETFENV=__getfenv;local __G=nil;if __GETFENV then __G=__GETFENV(1) end;if not __G then __G=_ENV or _G end;if not __G then local __EVAL=__loadstring or __load;if __EVAL then local __f=__EVAL(${encodeBootstrapLiteral('return _ENV or _G')});if __f then __G=__f() end end end;if not __G or __typer(__G)~='table' then return end`,
    'local __BLOB={}',
    `local __cA=${luaByteStringLiteral(canaries[0])}`,
    `local __cB=${luaByteStringLiteral(canaries[1])}`,
    `local __cC=${luaByteStringLiteral(canaries[2])}`,
    `local __cD=${luaByteStringLiteral(canaries[3])}`,
    `local __sA=${encodeNumberExpression(puzzleValues[0], runtimeProtection)}`,
    `local __sB=${encodeNumberExpression(puzzleValues[1], runtimeProtection)}`,
    `local __sC=${encodeNumberExpression(puzzleValues[2], runtimeProtection)}`,
    `local __sD=${encodeNumberExpression(puzzleValues[3], runtimeProtection)}`,
    `local __KM=${luaByteStringLiteral(keys.capsule)}`,
    'local __MIDDLE=function(...)'
  ];
  const blobDeclIndex = layer0.indexOf('local __BLOB={}');
  for (const assignment of payloadAssignments.filter((_, index) => index % 3 === 0)) {
    // FIX: chỉ chèn payload fragment SAU khi __BLOB đã khai báo (tránh dùng global nil)
    layer0.splice(randomInteger(blobDeclIndex + 1, layer0.length - 1), 0, assignment);
  }
