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

  const layer1 = [
    'local __floor=function(v)v=__tonumber(v) or 0;return v-(v%1) end',
    'local __max=function(a,b)if a>b then return a else return b end end',
    `local __bitlib=__G[${luaEncodedIdentifierLiteral('bit32')}] or __G[${luaEncodedIdentifierLiteral('bit')}]`,
    'local __u32=function(v)return __floor(v)%4294967296 end',
    'local __fb=function(mode,a,b)a=__u32(a);b=__u32(b);local r,p=0,1;for i=1,32 do local x=a%2;local y=b%2;local z;if mode==1 then z=x~=y elseif mode==2 then z=x==1 and y==1 else z=x==1 or y==1 end;if z then r=r+p end;a=__floor(a/2);b=__floor(b/2);p=p*2 end;return r end',
    'local __bxor=__bitlib and __bitlib.bxor;local __bandf=__bitlib and __bitlib.band;local __borf=__bitlib and __bitlib.bor;local __lshift=__bitlib and __bitlib.lshift;local __rshift=__bitlib and __bitlib.rshift',
    'local __x32=function(a,b)if __bxor then return __u32(__bxor(__u32(a),__u32(b))) end;return __fb(1,a,b) end',
    `local __RASH=${encodeNumberExpression(runtimeAlphabetShift, runtimeProtection)};local __RAST=${encodeNumberExpression(runtimeAlphabetStep, runtimeProtection)};local __AE={${runtimeAlphabetEncoded.join(',')}};local __AC={};for __i=1,#__AE do __AC[__i]=__char((__AE[__i]-__RASH-__i*__RAST)%256) end;local __ALPHA=__concat(__AC);__AE=nil;__AC=nil;__RASH=nil;__RAST=nil`,
    'local __K=function(t)local z={}for i=1,#t do z[i]=__sub(__ALPHA,t[i],t[i])end return __concat(z) end',
    'local __fail=__error',
    'local __band=function(a,b)if __bandf then return __u32(__bandf(__u32(a),__u32(b))) end;return __fb(2,a,b) end',
    'local __bor=function(a,b)if __borf then return __u32(__borf(__u32(a),__u32(b))) end;return __fb(3,a,b) end',
    'local __bitnot=function(a)return -(__floor(__tonumber(a) or 0)+1) end',
     'local __idiv=function(a,b)if b==0 then __fail("attempt to divide by zero",0)end;return __floor(a/b)end',
    'local __POW={}do local p=1.0 for i=1,33 do __POW[i]=p;p=p*2.0 end end',
    `local __shf=function(a,b,left)local n=__floor(__tonumber(b) or 0);local v=__u32(a);if n<0 then n=-n;left=not left end;if n>=${encodeNumberExpression(32, runtimeProtection)} then return 0 end;if left and __lshift then return __u32(__lshift(v,n)) elseif not left and __rshift then return __u32(__rshift(v,n)) end;if left then for i=1,n do v=(v*2.0)%4294967296 end else for i=1,n do v=__floor(v/2) end end;return v end`,
    'local __shl=function(a,b)return __shf(a,b,true) end',
    'local __shr=function(a,b)return __shf(a,b,false) end',
    'local __rotl=function(v,n)n=n%32;v=__u32(v);if n==0 then return v end;local p=__POW[33-n];local hi=__floor(v/p);local lo=v-hi*p;return lo*__POW[n+1]+hi end',
    'local __half=function(w0,w1,w2,w3,rc1,rc2)w0=(w0+w1+rc1)%4294967296.0;w3=__rotl(__x32(w3,w0),16);w2=(w2+w3+rc2)%4294967296.0;w1=__rotl(__x32(w1,w2),12);return w0,w1,w2,w3 end',
    // canary: kiểm tra tính nguyên vẹn của string.byte trước khi giải mật
    `local __cs=0;for __i=1,#__cA do __cs=(__cs+__byte(__cA,__i)*__i)%${encodeNumberExpression(keys.puzzles.checksumModulus, runtimeProtection)} end;if __cs~=${encodeNumberExpression(canSum, runtimeProtection)} then ${luaErrBytes('Canary mismatch')} end;local __roundTrip=__char(__byte(__cB,1,#__cB));if __roundTrip~=__cB or #__sub(__cB,2,#__cB-1)~=(#__cB-2) then ${luaErrBytes('Primitive integrity mismatch')} end`,
    'local __KC={}for __i=1,9 do __KC[__i]=__byte(__KM,__i) end',
    `local __capm=function(idx)local w0,w1,w2,w3=__half(__sA*1.0,__sB*1.0,(__sC+idx*1.0)%4294967296.0,__sD*1.0,${encodeNumberExpression(getArxConstants().A1, runtimeProtection)},${encodeNumberExpression(getArxConstants().A2, runtimeProtection)});w0,w1,w2,w3=__half(w0,w1,(w2+idx*1.0)%4294967296.0,w3,${encodeNumberExpression(getArxConstants().B1, runtimeProtection)},${encodeNumberExpression(getArxConstants().B2, runtimeProtection)});return __floor(w0+__floor(w1)*3.0+__floor(w2)*5.0+__floor(w3)*7.0)%256 end`,
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => `local __K${i}=__x32(__KC[${i}],__capm(${i}))`),
    '__KC=nil;__KM=nil;__capm=nil',
    // debug removed,
    'local __INNER=function(...)'
  ];
  const flowGuardSetup = 'local __FG={' + keys.flowGuard.table.map(value => encodeNumberExpression(value, runtimeProtection)).join(',') + '}';
  const integritySetup = 'local __IP={' + Object.values(keys.integrity).map(value => encodeNumberExpression(value, runtimeProtection)).join(',') + '}';
  layer1.splice(layer1.length - 1, 0, flowGuardSetup, integritySetup);
  const flowGuardSlots = keys.flowGuard.slots;
  // 1.0.1: biểu thức flow-guard tham chiếu các slot __FG đã hoist thành local
  // (__fg0..__fg8, được gắn trong __selfGuard) — bỏ 9 lần tra bảng mỗi lệnh.
  const flowGuardRuntimeExpression = (opcode, a, b, c, d, position) =>
    '((' + opcode + '*__fg0+(' + a + '%__fg8)*__fg1+(' + b + '%__fg8)*__fg2+(' + c + '%__fg8)*__fg3+(' + d + '%__fg8)*__fg4+(' + position + '%__fg8)*__fg5+__K8*__fg6+__K9*__fg7)%__fg8)';
  for (const assignment of payloadAssignments.filter((_, index) => index % 3 === 1)) {
    layer1.splice(randomInteger(8, layer1.length - 1), 0, assignment);
  }

  const layer2 = [
    '__K=nil;__ALPHA=nil;__AE=nil;__AC=nil',
    `local __typeTable=${luaEncodedIdentifierLiteral('table')};local type=__typer`,
    'local __pack=function(...)return {["n"]=__select(\'#\',...),...} end',
    'local __VARARG_TAG={}',
    'local __env=__G',
    `if type(__G)~=__typeTable then ${luaErrBytes('Global env error')} end`,
    'local __decode=function(chunks,ci)local o={};local bi=0;for pi=1,#chunks do local pt=chunks[pi];for j=1,#pt do bi=bi+1;local b=__byte(pt,j);local m1=(__K1+((ci%256)*43)%256+((bi%256)*29)%256)%256;local m2=__x32(__K2,(((ci%128)*19+(bi%128)*71))%256);local m3=(__K1+__K2+((((ci%251)*(bi%251))%251)*13)%251+ci%97)%256;o[#o+1]=__char(__x32(__x32(__x32(b,m1),m2),m3)) end end;local value=__concat(o);for i=#o,1,-1 do o[i]=nil end;return value end',
    'local function __get(r,idx)local c=r[idx];if c then return c[1] end;return nil end',
    'local function __set(r,idx,v)local c=r[idx];if c then c[1]=v else r[idx]={v} end end',
    'local function __read(p,idx)local it=p[11][idx];if not it then return nil end;local k=it[1];if k==4 then return it[2] end;if k==1 then local v=__decode(it[2],idx);it[1]=4;it[2]=v;return v elseif k==2 or k==3 then return it[2] end;return nil end',
    ...payloadAssignments.filter((_, index) => index % 3 === 2),
    'local __PAYL=__concat(__BLOB);__BLOB=nil',
    `local __payloadSalt=${encodeNumberExpression(transportPayload.salt, runtimeProtection)};local __payloadStep=${encodeNumberExpression(transportPayload.step, runtimeProtection)};local __payloadMix=${encodeNumberExpression(transportPayload.mix, runtimeProtection)};local __payloadByteLength=${transportPayload.byteLength}`,
    'local __ph1=' + seedExpr + ';local __ph2=' + ph2Expr,
    // 1.0.1: giải envelope Base94 bằng decoder ARX đã kiểm chứng (__BDEC từ layer0),
    // rồi một lượt duy nhất gỡ mask diffusion theo vị trí + gộp luôn 2 checksum.
    `local __CT=__BDEC(__PAYL,${transportPayload.seeds.join(',')},${transportPayload.length},${luaQuotedStringLiteral(transportPayload.alphabet)},${getArxConstants().A1},${getArxConstants().A2},${getArxConstants().B1},${getArxConstants().B2});__PAYL=nil`,
    'local __dec={};local __pi=0',
    `for __i=1,#__CT do local __pos=((__i-1)%65535)+1;local __sq=(__pos%251)*(__pos%251)%256;local __plain=(__byte(__CT,__i)-(__payloadSalt+(__pos*__payloadStep)%256+(__sq*__payloadMix)%256))%256;__pi=__i;__dec[__pi]=__char(__plain);__ph1=(__ph1*__IP[4]+__plain+__K1+((__pi%251)*__K2))%__IP[2];__ph2=(__ph2*__IP[5]+(__plain+1.0)*((__pi%__IP[6])+1.0)+__K9+((__pi%251)*__K6))%__IP[3] end`,
    `if __pi~=${transportPayload.byteLength} or #__CT~=__payloadByteLength then ${luaErrBytes('Transport payload size mismatch')} end`,
    'local __raw=__concat(__dec);local __cur=1;__dec=nil;__CT=nil;__payloadSalt=nil;__payloadStep=nil;__payloadMix=nil;__payloadByteLength=nil',
    payloadChaChaRuntime,
    `local function __rv()local v=0;local s=1;while true do local b=__byte(__raw,__cur);if not b then ${luaErrBytes('Truncated payload')} end;__cur=__cur+1;v=v+(b%128)*s;if b<${encodeNumberExpression(128, runtimeProtection)} then return v end;s=s*${encodeNumberExpression(128, runtimeProtection)};if s>${encodeNumberExpression(9007199254740992, runtimeProtection)} then ${luaErrBytes('Invalid integer')} end end end`,
    `local function __rb()local n=__rv();if n>#__raw-__cur+1 then ${luaErrBytes('Truncated payload')} end;local v=__sub(__raw,__cur,__cur+n-1);__cur=__cur+n;return v end`,
    'local function __rp()',
    'local p={__rv(),__rv(),__rv(),__rv()~=0,{},{},{},{},{},{},{},{},{},{},{}};p[16]={}',
    `local uc=__rv();if uc>${encodeNumberExpression(65535, runtimeProtection)} then ${luaErrBytes('Invalid upvalue count')} end`,
    'for i=1,uc do p[5][i]={__rv(),__rv()} end',
    `local fr=__rv();if fr>${encodeNumberExpression(65535, runtimeProtection)} then ${luaErrBytes('Invalid fresh register')} end`,
    'for i=1,fr do p[15][__rv()]=true end',
    `p[14]=__rv();if p[14]~=1 and p[14]~=2 then ${luaErrBytes('Invalid VM family')} end`,
    `local ic=__rv();if ic>${encodeNumberExpression(1000000, runtimeProtection)} then ${luaErrBytes('Invalid instruction count')} end`,
    'for j=1,4 do p[16][j]=__rv() end;local __layoutSeen={};for j=1,4 do local slot=p[16][j];if slot<1 or slot>4 or __layoutSeen[slot] then '+luaErrBytes('Invalid operand layout')+' end;__layoutSeen[slot]=true end',
    'local __layoutMix=(p[16][1]*17+p[16][2]*31+p[16][3]*47+p[16][4]*61+p[3]*3+p[14]*11)%256',
    'local __oroll=(__K7*29+__K4*17+__K8*13+p[2]*7+p[1]*19+p[3]*3+p[14]*11+__layoutMix)%256',
    'for i=1,ic do local op=__rv();p[6][i]=op;for lane=0,3 do local ev=__rv();local logical=p[16][lane+1];local mask=__x32(__K3,((i*37+__K4+(lane+1)*53+i*lane*7+__oroll)%256));p[6+logical][i]=__x32(ev,mask);__oroll=(__oroll*33+(ev%256)+op+(lane+1)*17+i)%256 end end',
    `local cc=__rv();if cc>${encodeNumberExpression(1000000, runtimeProtection)} then ${luaErrBytes('Invalid constant count')} end`,
    'for i=1,cc do local k=__rv()',
    'if k==1 then local nc=__rv();local chs={}for z=1,nc do chs[z]=__rb() end;p[11][i]={1,chs}',
    `elseif k==2 then local nb=__rb();local numericText=__decode({nb},i);local num=__tonumber(numericText);if num==nil then ${luaErrBytes('Invalid number')} end;p[11][i]={2,num,numericText}`,
    'elseif k==3 then local bv=__rv();local ci=i;local bi=1;local m1=(__K1+((ci%256)*43)%256+((bi%256)*29)%256)%256;local m2=__x32(__K2,(((ci%128)*19+(bi%128)*71))%256);local m3=(__K1+__K2+((((ci%251)*(bi%251))%251)*13)%251+ci%97)%256;p[11][i]={3,__x32(__x32(__x32(bv,m1),m2),m3)~=0}',
    'elseif k==0 then p[11][i]={0}',
    `else ${luaErrBytes('Invalid constant type')} end end`,
    `local fc=__rv();if fc>${encodeNumberExpression(65535, runtimeProtection)} then ${luaErrBytes('Invalid function count')} end`,
    'for i=1,fc do p[12][i]=__rp() end',
    `local gc=__rv();if gc~=#p[6] then ${luaErrBytes('Invalid flow guard count')} end`,
    'for i=1,gc do p[13][i]=__rv() end',
    'return p end',
    'local __PROGRAM=__rp()',
    `if __cur<=#__raw then ${luaErrBytes('Trailing data')} end`,
    'local function __hash(p,h)local m=__IP[1];local function add(v)h=(h*33.0+((v%m)+m)%m)%m end;add(p[1]);add(p[2]);add(p[3]);add(p[4] and 1 or 0);add(p[14]);for i=1,#__FG do add(__FG[i]) end;for i=1,#__IP do add(__IP[i]) end;for i=1,4 do add(p[16][i]) end;for i=1,#p[5] do add(p[5][i][1]);add(p[5][i][2]) end;local fr=0;for reg=1,p[2] do if p[15][reg] then fr=fr+1 end end;add(fr);for reg=1,p[2] do if p[15][reg] then add(reg) end end;for i=1,#p[6] do local v6=p[6][i];h=(h*33.0+((v6%m)+m)%m)%m;local v7=p[7][i];h=(h*33.0+((v7%m)+m)%m)%m;local v8=p[8][i];h=(h*33.0+((v8%m)+m)%m)%m;local v9=p[9][i];h=(h*33.0+((v9%m)+m)%m)%m;local v10=p[10][i];h=(h*33.0+((v10%m)+m)%m)%m end;for i=1,#p[11] do local it=p[11][i];add(it[1]);if it[1]==1 then for pc2=1,#it[2] do local pt=it[2][pc2];for bi=1,#pt do add(__byte(pt,bi)) end end elseif it[1]==2 then for bi=1,#it[3] do add(__byte(it[3],bi)) end elseif it[1]==3 then add(it[2] and 1 or 0) end end;for i=1,#p[12] do h=__hash(p[12][i],h) end;return h end',
    `if __hash(__PROGRAM,5381.0)~=${encodeNumberExpression(integrityHash, runtimeProtection)} then ${luaErrBytes('Bytecode integrity failed')} end`,
    `if __ph1~=${encodeNumberExpression(payloadChecksumA, runtimeProtection)} or __ph2~=${encodeNumberExpression(payloadChecksumB, runtimeProtection)} then ${luaErrBytes('Payload integrity failed')} end`,
    '__K6=nil',
    `local __route={};local __routeBytes=${routeBytesEncoded};for __i=1,#__routeBytes,2 do __route[__byte(__routeBytes,__i)]=__byte(__routeBytes,__i+1) end;__routeBytes=nil;local __knownVMOps={};local __knownOpsBytes=${validOpsEncoded};for __i=1,#__knownOpsBytes do __knownVMOps[__byte(__knownOpsBytes,__i)]=true end;__knownOpsBytes=nil;local __vmRegisterFields={};local __registerBytes=${registerFieldsEncoded};local __ri=1;while __ri<=#__registerBytes do local __op=__byte(__registerBytes,__ri);__ri=__ri+1;local __count=__byte(__registerBytes,__ri);__ri=__ri+1;local __fields={};for __fi=1,__count do __fields[__fi]=__byte(__registerBytes,__ri);__ri=__ri+1 end;__vmRegisterFields[__op]=__fields end;__registerBytes=nil;local __OPAL_OPS={};local __opalMapBytes=${opalMapEncoded};for __i=1,#__opalMapBytes do __OPAL_OPS[__i]=__byte(__opalMapBytes,__i) end;__opalMapBytes=nil;local __ONYX_OPS={};local __onyxMapBytes=${onyxMapEncoded};for __i=1,#__onyxMapBytes do __ONYX_OPS[__i]=__byte(__onyxMapBytes,__i) end;__onyxMapBytes=nil`,
    'local function __validInteger(v,lo,hi)return type(v)=="number" and v%1==0 and v>=lo and v<=hi end',
    'local function __selfGuard(p,d,parentMax,parentUpvalues)',
    `d=(d or 0)+1;if d>${encodeNumberExpression(128, runtimeProtection)} or type(p)~=__typeTable or not __validInteger(p[1],0,${encodeNumberExpression(65535, runtimeProtection)}) or not __validInteger(p[2],0,${encodeNumberExpression(1000000, runtimeProtection)}) or not __validInteger(p[3],0,p[2]) or p[2]<p[3]+p[1] or type(p[4])~="boolean" or (p[14]~=1 and p[14]~=2) then ${luaErrBytes('Runtime structure check failed')} end`,
    `for j=5,13 do if type(p[j])~=__typeTable then ${luaErrBytes('Runtime array check failed')} end end;if type(p[15])~=__typeTable or type(p[16])~=__typeTable then ${luaErrBytes('Runtime array check failed')} end`,
    `local n=#p[6];if n>${encodeNumberExpression(1000000, runtimeProtection)} or #p[7]~=n or #p[8]~=n or #p[9]~=n or #p[10]~=n or #p[5]>${encodeNumberExpression(65535, runtimeProtection)} or #p[11]>${encodeNumberExpression(1000000, runtimeProtection)} or #p[12]>${encodeNumberExpression(65535, runtimeProtection)} or #p[13]~=n then ${luaErrBytes('Invalid array size')} end`,
    `for i=1,#p[5] do local u=p[5][i];if type(u)~=__typeTable or not __validInteger(u[1],0,1) or not __validInteger(u[2],1,9007199254740991) then ${luaErrBytes('Invalid upvalue index')} end;if u[1]==0 and (not parentMax or u[2]>parentMax) then ${luaErrBytes('Invalid upvalue index')} end;if u[1]==1 and (not parentUpvalues or u[2]>parentUpvalues) then ${luaErrBytes('Invalid upvalue index')} end end`,
    `for reg,flag in __pairs(p[15]) do if not __validInteger(reg,1,p[2]) or flag~=true then ${luaErrBytes('Invalid fresh register map')} end end`,
    `for i=1,#p[11] do local c=p[11][i];if type(c)~=__typeTable or not __validInteger(c[1],0,3) then ${luaErrBytes('Invalid constant type')} end;if c[1]==1 then if type(c[2])~=__typeTable then ${luaErrBytes('Invalid string constant')} end;for z=1,#c[2] do if type(c[2][z])~="string" then ${luaErrBytes('Invalid string constant')} end end elseif c[1]==2 and (type(c[2])~="number" or type(c[3])~="string") then ${luaErrBytes('Invalid number constant')} elseif c[1]==3 and type(c[2])~="boolean" then ${luaErrBytes('Invalid boolean constant')} end end`,
    `local __layoutSeen={};for j=1,4 do local slot=p[16][j];if not __validInteger(slot,1,4) or __layoutSeen[slot] then ${luaErrBytes('Invalid operand layout')} end;__layoutSeen[slot]=true end;local __layoutMix=(p[16][1]*17+p[16][2]*31+p[16][3]*47+p[16][4]*61+p[3]*3+p[14]*11)%256;local __fg0,__fg1,__fg2,__fg3,__fg4,__fg5,__fg6,__fg7,__fg8=__FG[${flowGuardSlots[0]}],__FG[${flowGuardSlots[1]}],__FG[${flowGuardSlots[2]}],__FG[${flowGuardSlots[3]}],__FG[${flowGuardSlots[4]}],__FG[${flowGuardSlots[5]}],__FG[${flowGuardSlots[6]}],__FG[${flowGuardSlots[7]}],__FG[${flowGuardSlots[8]}];for i=1,n do local raw=p[6][i];if not __validInteger(raw,0,255) then ${luaErrBytes('Invalid opcode')} end;for j=7,10 do if not __validInteger(p[j][i],0,9007199254740991) then ${luaErrBytes('Invalid operand')} end end;local storedGuard=p[13][i];if not __validInteger(storedGuard,0,__fg8-1) then ${luaErrBytes('Flow integrity check')} end;local key=__x32(__K3,((i*53+__K4*7+storedGuard+__layoutMix)%256));local op=__x32(raw,key);if not __knownVMOps[op] then ${luaErrBytes('Invalid opcode')} end;local guard=${flowGuardRuntimeExpression('op','p[7][i]','p[8][i]','p[9][i]','p[10][i]','i')};if storedGuard~=guard then ${luaErrBytes('Flow integrity check')} end;local fields=__vmRegisterFields[op];if fields then for z=1,#fields do local v=p[6+fields[z]][i];if v>p[2] then ${luaErrBytes('Invalid register')} end end end`,
    `local om=p[14]==1 and __OPAL_OPS or __ONYX_OPS;if op==om[${opcodeSlot.JMP}] then local t=p[7][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end elseif op==om[${opcodeSlot.JMPIF}] or op==om[${opcodeSlot.JMPIFNOT}] then local t=p[8][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end elseif op==om[${opcodeSlot.FORLOOP}] then local t=p[10][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end elseif op==om[${opcodeSlot.TFORLOOP}] then local t=p[9][i];if t<1 or t>n+1 then ${luaErrBytes('Invalid jump')} end end`,
    `if op==om[${opcodeSlot.SUPER_MOVE}] then local packed=p[10][i];local opId=packed%32;local dest=__floor(packed/32);if opId>${encodeNumberExpression(18, runtimeProtection)} or dest<1 or dest>p[2] or packed>${encodeNumberExpression(32000018, runtimeProtection)} then ${luaErrBytes('Invalid superoperator descriptor')} end end`,
    `if op==om[${opcodeSlot.LOADK}] then local k=p[8][i];if k<1 or k>#p[11] then ${luaErrBytes('Invalid constant index')} end elseif op==om[${opcodeSlot.GETGLOBAL}] or op==om[${opcodeSlot.SETGLOBAL}] then local k=p[8][i];if k<1 or k>#p[11] or p[11][k][1]~=1 then ${luaErrBytes('Invalid global key')} end elseif op==om[${opcodeSlot.CLOSURE}] then local k=p[8][i];if k<1 or k>#p[12] then ${luaErrBytes('Invalid closure index')} end elseif op==om[${opcodeSlot.GETUPVAL}] or op==om[${opcodeSlot.SETUPVAL}] then if p[8][i]<1 or p[8][i]>#p[5] then ${luaErrBytes('Invalid upvalue index')} end end`,
    `if op==om[${opcodeSlot.CALL}] or op==om[${opcodeSlot.CALLVAR}] then local a=p[7][i];local b=p[8][i];local c=p[9][i];if b<1 or a+b-1>p[2] or (c~=65535 and c>0 and a+c-1>p[2]) then ${luaErrBytes('Invalid call range')} end elseif op==om[${opcodeSlot.RETURN}] or op==om[${opcodeSlot.RETURNVAR}] or op==om[${opcodeSlot.VARARG}] then local a=p[7][i];local b=p[8][i];if b>0 and a+b-1>p[2] then ${luaErrBytes('Invalid register range')} end elseif op==om[${opcodeSlot.RETURNMULTI}] then local a=p[7][i];local b=p[8][i];if b>0 and a+b-1>p[2] then ${luaErrBytes('Invalid register range')} end elseif op==om[${opcodeSlot.SELF}] then if p[7][i]+1>p[2] then ${luaErrBytes('Invalid register range')} end elseif op==om[${opcodeSlot.TFORLOOP}] then if p[7][i]+2+p[8][i]>p[2] then ${luaErrBytes('Invalid register range')} end end;p[6][i]=op`,
    'end',
    'for i=1,#p[12] do __selfGuard(p[12][i],d,p[2],#p[5]) end',
    'end',
    '__selfGuard(__PROGRAM)',
    '__rv=nil;__rb=nil;__rp=nil;__raw=nil;__cur=nil',
    '__routeReady=true',
    `local __invalidOpcode=function()${luaErrBytes('Invalid virtual instruction')} end`,
    'local function __VM(__p,__arguments,__up,...)',
        vmRegisterSetup,
    'local __argCount=__select(\'#\',...);local __varargCount=__max(0,__argCount-__p[1]);local __varargs={["n"]=__varargCount};for __i=1,__varargCount do __varargs[__i]=__select(__i+__p[1],...) end;__up=__up or {}',
    'for __i=1,__p[1] do __set(__r,__i+__p[3],__arguments[__i]) end',
    'local __OPS6,__OPS7,__OPS8,__OPS9,__OPS10=__p[6],__p[7],__p[8],__p[9],__p[10]',
    'while true do',
    'local __pcIdx=__pc;local __opRaw=__OPS6[__pcIdx];if not __opRaw then return end;__pc=__pc+1',
    'local __op=__opRaw;local __a=__OPS7[__pcIdx] or 0;local __b=__OPS8[__pcIdx] or 0;local __c=__OPS9[__pcIdx] or 0;local __d=__OPS10[__pcIdx] or 0',
    'local __bk=__route[__op]',
    `if __p[14]==1 then if __bk==1 then ${chainsOPAL[1]} else if __bk==2 then ${chainsOPAL[2]} else ${chainsOPAL[3]} end end else if __bk==1 then ${chainsONYX[1]} else if __bk==2 then ${chainsONYX[2]} else ${chainsONYX[3]} end end end`,
    'end end',
    `local __sealMod=${encodeNumberExpression(sealModulus, runtimeProtection)};local __sealExpected=${encodeNumberExpression(sealExpected, runtimeProtection)};local __sealRotation=${encodeNumberExpression(sealRotation, runtimeProtection)};local __sealCharMix=0;for __sealTailIndex=1,${sealCount} do local __sealSlot=__sealOrder[__sealTailIndex];__sealCharMix=(__sealCharMix+__byte(__sealText,__sealTailIndex)*__sealWeights[__sealSlot]+__sealTailIndex*__sealRotation)%__sealMod end;local __sealKeyMix=(__K1*113+__K2*127+__K3*139+__K4*151)%__sealMod;if #__sealText~=${sealCount} or (__sealBase+__sealCharMix+__sealKeyMix)%__sealMod~=__sealExpected then ${luaErrBytes('Runtime build seal mismatch')} end`,
    `return __VM(__PROGRAM,{}, {}, ...)`
  ];
  if (runtimeProtection) {
    const payloadIndex = layer2.indexOf('local __PAYL=__concat(__BLOB);__BLOB=nil');
    if (payloadIndex < 0) throw new Error('Unable to install payload region authentication.');
    layer2.splice(payloadIndex + 1, 0, buildPayloadRegionAuthRuntime(regionAuthentication));
  }

  if (runtimeProtection) {
    const vmPrologueIndex = layer2.findIndex(line =>
      typeof line === 'string' &&
      (line.startsWith('local __cache=__p[17];') || line.startsWith('local __boxed={};'))
    );
    if (vmPrologueIndex < 0) {
      throw new Error('Unable to install the runtime primitive snapshot check.');
    }
    layer2.splice(vmPrologueIndex + 1, 0, `if __typer(__G)~='table' or __typer(__byte)~='function' or __typer(__char)~='function' or __typer(__sub)~='function' or __typer(__tonumber)~='function' or __typer(__concat)~='function' or __typer(__select)~='function' or __typer(__pairs)~='function' or __typer(__next)~='function' or __typer(__getmeta)~='function' or __typer(__unpack)~='function' or __typer(__to)~='function' then ${luaErrBytes('Runtime primitive snapshot failed')} end;local __runtimeMid=(#__cB-#__cB%2)/2;if __concat({__sub(__cB,1,__runtimeMid),__sub(__cB,__runtimeMid+1,#__cB)})~=__cB or __char(__byte(__cB,1,#__cB))~=__cB then ${luaErrBytes('Runtime primitive behavior changed')} end`);
  }

  layer0.splice(2, 0, encodeBootstrapLiteralPool(bootstrapLiteralPool));
  reportProgress(94);


  const primitiveProbeNumber = randomInteger(12000, 90000);
  const bootstrapCapsule = `local __CAPSULE=function(__F)local __S="";local __E=nil;if __F then local __G=__F(1);if __G then __E=__G end end;if not __E then __E=_ENV or _G end;if not __E then return nil end;local __T=__E${luaFragmentedKey('string')};if not __T then return nil end;local __C=__T${luaFragmentedKey('char')};local __B=__T${luaFragmentedKey('byte')};local __ERR=__E${luaFragmentedKey('error')};if not __C or not __B or not __ERR then return nil end;local __SUB=__T${luaFragmentedKey('sub')};local __NUM=__E${luaFragmentedKey('tonumber')};if not __SUB or not __NUM then return nil end;${bootstrapWordPrelude};local __D=function(s,a,b,c,d,n,f,r1,r2,r3,r4)local __floor=function(v)return v-(v%1) end;local __BITS=32;local function __xor(x,y)local r,p=0,1;for z=1,__BITS do local q=x%2;local w=y%2;if q~=w then r=r+p end;x=__floor(x/2);y=__floor(y/2);p=p*2 end;return r end;local function __rot(x,k)local p=2^(__BITS-k);local h=__floor(x/p);local l=x%p;return (l*2^k+h)%4294967296 end;local function __stream(i)local w0,w1,w2,w3=a,b,(c+i*65579)%4294967296,d;w0=(w0+w1+r1)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r2)%4294967296;w1=__rot(__xor(w1,w2),12);w0=(w0+w1+r3)%4294967296;w3=__rot(__xor(w3,w0),16);w2=(w2+w3+r4)%4294967296;w1=__rot(__xor(w1,w2),12);return {w0%256,__floor(w0/256)%256,__floor(w0/65536)%256,__floor(w0/16777216)%256,w1%256,__floor(w1/256)%256,__floor(w1/65536)%256,__floor(w1/16777216)%256,w2%256,__floor(w2/256)%256,__floor(w2/65536)%256,__floor(w2/16777216)%256,w3%256,__floor(w3/256)%256,__floor(w3/65536)%256,__floor(w3/16777216)%256}end;local __index={};for z=1,#f do __index[__B(f,z)]=z-1 end;local __groups=__floor((n+3)/4);if #f~=94 or #s~=__groups*5 then __ERR(${luaQuotedStringLiteral(getBootstrapErrorCodes().E1)},0) end;local __cipher={};for g=0,__groups-1 do local v=0;for z=1,5 do local digit=__index[__B(s,g*5+z)];if digit==nil then __ERR(${luaQuotedStringLiteral(getBootstrapErrorCodes().E2)},0) end;v=v*94+digit end;if v>4294967295 then __ERR(${luaQuotedStringLiteral(getBootstrapErrorCodes().E3)},0) end;local p=g*4;__cipher[p+1]=__floor(v/16777216)%256;__cipher[p+2]=__floor(v/65536)%256;__cipher[p+3]=__floor(v/256)%256;__cipher[p+4]=v%256 end;local __acc="";local __cache=-1;local __ks;for p=0,n-1 do local block=__floor(p/16);if block~=__cache then __ks=__stream(block);__cache=block end;local value=(__cipher[p+1]-__ks[p%16+1])%256;__acc=__acc..__C(value)end;return __acc end;local __TYPE=__E[${luaEncodedBootstrapKey('type')}];local __TABLE=__E[${luaEncodedBootstrapKey('table')}];local __CONCAT=__TABLE and __TABLE[${luaEncodedBootstrapKey('concat')}];local __SELECT=__E[${luaEncodedBootstrapKey('select')}];local __PAIRS=__E[${luaEncodedBootstrapKey('pairs')}];local __NEXT=__E[${luaEncodedBootstrapKey('next')}];local __GETMETA=__E[${luaEncodedBootstrapKey('getmetatable')}];local __TO=__E[${luaEncodedBootstrapKey('tostring')}];local __PCALL=__E[${luaEncodedBootstrapKey('pcall')}];local __UNPACK=(__TABLE and __TABLE[${luaEncodedBootstrapKey('unpack')}]) or __E[${luaEncodedBootstrapKey('unpack')}];local __PROBE=${luaEncodedBootstrapKey(canaries[1])};local __LS=__E[${luaEncodedBootstrapKey('loadstring')}];local __LOAD=__E[${luaEncodedBootstrapKey('load')}];if not __SUB or not __TYPE or not __NUM or not __CONCAT or not __SELECT or not __PAIRS or not __NEXT or not __GETMETA or not __TO or not __PCALL or not __UNPACK then return nil end;if __TYPE(__B)~='function' or __TYPE(__C)~='function' or __TYPE(__SUB)~='function' or __TYPE(__ERR)~='function' or __TYPE(__TYPE)~='function' or __TYPE(__NUM)~='function' or __TYPE(__CONCAT)~='function' or __TYPE(__SELECT)~='function' or __TYPE(__PAIRS)~='function' or __TYPE(__NEXT)~='function' or __TYPE(__GETMETA)~='function' or __TYPE(__TO)~='function' or __TYPE(__PCALL)~='function' or __TYPE(__UNPACK)~='function' or __TYPE(__E)~='table' or __TYPE(__TABLE)~='table' then return nil end;if __TYPE(__PROBE)~='string' or #__PROBE<8 then return nil end;local __MID=(#__PROBE-#__PROBE%2)/2;local __LEFT=__SUB(__PROBE,1,__MID);local __RIGHT=__SUB(__PROBE,__MID+1,#__PROBE);if __CONCAT({__LEFT,__RIGHT})~=__PROBE then return nil end;if __C(__B(__PROBE,1,#__PROBE))~=__PROBE then return nil end;if __NUM(${luaQuotedStringLiteral(String(primitiveProbeNumber))})~=${primitiveProbeNumber} or __TO(${primitiveProbeNumber})~=${luaQuotedStringLiteral(String(primitiveProbeNumber))} then return nil end;local __pcallOk,__pcallValue=__PCALL(function()return ${primitiveProbeNumber} end);if not __pcallOk or __pcallValue~=${primitiveProbeNumber} then return nil end;local __errorOk=__PCALL(function()__ERR('thodev probe')end);if __errorOk then return nil end;if __SELECT('#','a','b')~=2 or __SELECT(2,'a','b')~='b' then return nil end;local __probeKey={};local __probeTable={};__probeTable[__probeKey]=${primitiveProbeNumber};local __nextKey,__nextValue=__NEXT(__probeTable);if __nextKey~=__probeKey or __nextValue~=${primitiveProbeNumber} then return nil end;local __iterator,__state,__control=__PAIRS(__probeTable);local __pairKey,__pairValue=__iterator(__state,__control);if __pairKey~=__probeKey or __pairValue~=${primitiveProbeNumber} then return nil end;if __GETMETA({})~=nil then return nil end;local __unpackA,__unpackB=__UNPACK({${primitiveProbeNumber},${primitiveProbeNumber+1}});if __unpackA~=${primitiveProbeNumber} or __unpackB~=${primitiveProbeNumber+1} then return nil end;if (__LS and __TYPE(__LS)~='function') or (__LOAD and __TYPE(__LOAD)~='function') then return nil end;return {__B,__C,__SUB,__F,__LS,__LOAD,__ERR,__TYPE,__NUM,__TABLE,__CONCAT,__SELECT,__PAIRS,__NEXT,__GETMETA,__UNPACK,__TO,${u32Name},${u32FloatName},${u32MaxName},${u32MaxFloatName}} end`;
  const runtimeSrc = [
    bootstrapCapsule,
    ...layer0,
    ...layer1,
    ...layer2,
    'end;return __INNER(...)',
    'end;return __MIDDLE(...)',
    'end;return __OUTER(__CAPSULE(function(level) local __GETENV=getfenv;if __GETENV then return __GETENV(level) end end),...)'
  ].join(' ');

  let runtimeWithAliases = replaceLuaNumericLiteral(runtimeSrc, '4294967296.0', u32FloatName);
  runtimeWithAliases = replaceLuaNumericLiteral(runtimeWithAliases, '4294967295.0', u32MaxFloatName);
  runtimeWithAliases = replaceLuaNumericLiteral(runtimeWithAliases, '4294967296', u32Name);
  runtimeWithAliases = replaceLuaNumericLiteral(runtimeWithAliases, '4294967295', u32MaxName);
  const typeFixedSrc = replaceTypeCalls(sealPrefix + ' ' + runtimeWithAliases);
  const renamedRuntime = renameSymbols(typeFixedSrc);
  const finalOutput = '--// Obfuscator by thodev 1.0.1 [thodev.site]\n\nreturn(function(...) ' + renamedRuntime + ' end)(...)';
  reportProgress(100);
  return finalOutput;
  } finally {
    delete buildContext.bootstrapLiteralPool;
  }
}

// ============================================================
// SYMBOL RENAMER — đổi toàn bộ định danh thành tên rác
// ============================================================
// FIX lộ tên global: thay toàn bộ lời gọi builtin `type(...)` thành `__typer(...)`
// (được lấy qua bảng global bằng tên mã hoá ở layer2) — string-aware, bỏ qua chuỗi/comment.
export { generateLuaRuntime };
