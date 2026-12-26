import { SUPER_BINARY_NAMES, VM_OPCODE_NAMES, VM_POLYMORPHIC_BASE, VM_STACK_BASE, encodeBootstrapLiteral, encodeNumberExpression, encodeRuntimeByteStream, getArxConstants, luaByteStringLiteral, luaQuotedStringLiteral, randomInteger, streamBlock } from './04-keys-serialize.js';
import { createHmac } from 'node:crypto';
import { randomFillSync } from 'node:crypto';
export * from './04-keys-serialize.js';
function luaErrBytes(s) {
  return `__fail(${encodeBootstrapLiteral(String(s))},0)`;
}

function splitPayloadString(value, count) {
  const parts = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const remaining = value.length - offset;
    const slots = count - i;
    const average = Math.max(1, Math.floor(remaining / slots));
    const minimum = Math.max(1, Math.floor(average * 0.68));
    const maximum = i === count - 1 ? remaining : Math.min(remaining - (slots - 1), Math.max(minimum, Math.ceil(average * 1.32)));
    const size = i === count - 1 ? remaining : randomInteger(minimum, maximum);
    parts.push(value.slice(offset, offset + size));
    offset += size;
  }
  return parts;
}

// ---------- biểu đồ bucket cho dispatch ----------
function assignOpcodeBuckets(opcodeMap) {
  const names = Object.keys(opcodeMap);
  const buckets = {};
  const counts = [0, 0, 0];
  for (const n of names) {
    const b = randomInteger(1, 3);
    buckets[n] = b;
    counts[b - 1]++;
  }
  for (let b = 0; b < 3; b++) {
    if (counts[b] === 0) {
      const donorIdx = [0, 1, 2].filter(i => i !== b && counts[i] > 1)[0];
      if (donorIdx !== undefined) {
        const donorName = names.find(n => buckets[n] === donorIdx + 1);
        if (donorName) { buckets[donorName] = b + 1; counts[donorIdx]--; counts[b]++; }
      }
    }
  }
  return buckets;
}

function buildWeightedDispatchTree(entries, fallback) {
  const sorted = entries.slice().sort((a, b) => a.num - b.num);

  const build = (lo, hi) => {
    if (lo > hi) return fallback;

    let totalWeight = 0;
    for (let i = lo; i <= hi; i++) totalWeight += Math.max(1, sorted[i].w || 1);

    let accumulatedWeight = 0;
    let pivot = lo;
    for (let i = lo; i <= hi; i++) {
      accumulatedWeight += Math.max(1, sorted[i].w || 1);
      pivot = i;
      if (accumulatedWeight * 2 >= totalWeight) break;
    }

    if (pivot > lo && randomInteger(0, 1) === 1) pivot--;
    else if (pivot < hi && randomInteger(0, 1) === 1) pivot++;

    const entry = sorted[pivot];
    const left = build(lo, pivot - 1);
    const right = build(pivot + 1, hi);
    return `if __op==${entry.num} then ${entry.body} elseif __op<${entry.num} then ${left} else ${right} end`;
  };

  return build(0, sorted.length - 1);
}

// ---------- biến thể thân lệnh (VM mutation) ----------
function buildDispatchBodies(maxRegister, buckets, opcodeMap, noiseModulus) {
  let tmpCounter = 0;
  const tmp = () => '__t' + (++tmpCounter) + 'q';
  const junk = () => {
    if (randomInteger(0, 9) >= 5) return '';
    const rr = randomInteger(1, Math.max(1, Math.min(maxRegister, 2048)));
    const u = tmp();
    const kind = randomInteger(0, 2);
    if (kind === 0) return `local ${u}=__get(__r,${rr});`;
    // type-guard: register có thể chứa table/string/boolean — chỉ tính toán khi là number
    if (kind === 1) return `local ${u}=type(__get(__r,${rr}))=="number" and __floor(__get(__r,${rr})*1.0)%11 or 3;`;
    return `local ${u}=__x32((__get(__r,${rr}) and 1 or 0),${randomInteger(0, 255)});`;
  };

  const binV = opExpr => [
    `__set(__r,__a,${opExpr('__get(__r,__b)', '__get(__r,__c)')});`,
    t => { const x = t(), y = t(); return `local ${x}=__get(__r,__b);local ${y}=__get(__r,__c);__set(__r,__a,${opExpr(x, y)});`; }
  ];
  const unaV = opExpr => [
    `__set(__r,__a,${opExpr('__get(__r,__b)')});`,
    t => { const x = t(); return `local ${x}=__get(__r,__b);__set(__r,__a,${opExpr(x)});`; }
  ];

  const CALL_BODY = 'local __fn=__get(__r,__a);local __args={["n"]=0};for __i=1,__b-1 do __args.n=__args.n+1;__args[__args.n]=__get(__r,__a+__i) end;local __res=__pack(__fn(__unpack(__args,1,__args.n)));if __c==65535 then __set(__r,__a,{[__VARARG_TAG]=true,["values"]=__res}) elseif __c>0 then for __i=1,__c do __set(__r,__a+__i-1,__res[__i]) end end;';
  const CALLVAR_BODY = 'local __fn=__get(__r,__a);local __args={["n"]=0};local __n=__b-1;for __i=1,__n do local __v=__get(__r,__a+__i);if __i==__n and type(__v)==__typeTable and __v[__VARARG_TAG] then local __vv=__v.values;for __j=1,__vv.n do __args.n=__args.n+1;__args[__args.n]=__vv[__j] end else __args.n=__args.n+1;__args[__args.n]=__v end end;local __res=__pack(__fn(__unpack(__args,1,__args.n)));if __c==65535 then __set(__r,__a,{[__VARARG_TAG]=true,["values"]=__res}) elseif __c>0 then for __i=1,__c do __set(__r,__a+__i-1,__res[__i]) end end;';
  const CLOSURE_BODY = 'local __ch=__p[12][__b];local __cap={};for __i=1,#__ch[5] do local __d=__ch[5][__i];if __d[1]==0 then local __cell=__r[__d[2]];if not __cell then __cell={};__r[__d[2]]=__cell end;__cap[__i]=__cell else __cap[__i]=__up[__d[2]] end end;__set(__r,__a,function(...) return __VM(__ch,{...},__cap,...) end);';
  const FORPREP_BODY = 'local __stv=__get(__r,__c);if __stv==0 then ' + luaErrBytes("'for' step is zero") + ' end;__set(__r,__a,__get(__r,__a)-__stv);';
  const SETLIST_BODY = 'local __v=__get(__r,__c);local __t=__get(__r,__a);if __v and __v[__VARARG_TAG] then local __values=__v.values;for __i=1,__values.n do __t[__b+__i-1]=__values[__i] end;__t.n=__values.n else __t[__b]=__v end;';

  const V = {
    LOADK: ['__set(__r,__a,__read(__p,__b));', t => { const x = t(); return `local ${x}=__read(__p,__b);__set(__r,__a,${x});`; }],
    MOVE: ['__set(__r,__a,__get(__r,__b));', t => { const x = t(); return `local ${x}=__get(__r,__b);__set(__r,__a,${x});`; }],
    LOADNIL: ['__set(__r,__a,nil);', t => { const x = t(); return `local ${x}=nil;__set(__r,__a,${x});`; }],
    LOADBOOL: ['__set(__r,__a,__b~=0);', t => { const x = t(); return `local ${x}=(0~=__b);__set(__r,__a,${x});`; }],
    JMP: ['__pc=__a;', t => { const x = t(); return `local ${x}=__a;__pc=${x};`; }],
    JMPIF: ['if __get(__r,__a) then __pc=__b end;', t => { const x = t(); return `local ${x}=__get(__r,__a);if ${x} then __pc=__b end;`; }],
    JMPIFNOT: ['if not __get(__r,__a) then __pc=__b end;', t => { const x = t(); return `local ${x}=__get(__r,__a);if not ${x} then __pc=__b end;`; }],
    TEST: ['if (not not __get(__r,__a))~=(__b~=0) then __pc=__pc+1 end;'],
    TESTSET: ['if (not not __get(__r,__b))==(__c~=0) then __set(__r,__a,__get(__r,__b)) else __pc=__pc+1 end;'],
    CALL: [CALL_BODY],
    CALLVAR: [CALLVAR_BODY],
    RETURN: ['local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;return __unpack(__vs,1,__b);'],
    RETURNVAR: ['local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;for __i=1,__varargCount do __vs[__b+__i]=__varargs[__i] end;return __unpack(__vs,1,__b+__varargCount);'],
    RETURNMULTI: ['local __vs={};for __i=0,__b-1 do __vs[__i+1]=__get(__r,__a+__i) end;local __tail=__get(__r,__c);if __tail and __tail[__VARARG_TAG] then __tail=__tail.values end;local __count=__tail and (__tail.n or #__tail) or 0;for __i=1,__count do __vs[__b+__i]=__tail[__i] end;return __unpack(__vs,1,__b+__count);'],
    GETGLOBAL: ['__set(__r,__a,__env[__read(__p,__b)]);', t => { const x = t(); return `local ${x}=__read(__p,__b);__set(__r,__a,__env[${x}]);`; }],
    SETGLOBAL: ['__env[__read(__p,__b)]=__get(__r,__a);', t => { const x = t(); return `local ${x}=__get(__r,__a);__env[__read(__p,__b)]=${x};`; }],
    GETTABLE: ['__set(__r,__a,__get(__r,__b)[__get(__r,__c)]);', t => { const x = t(), y = t(); return `local ${x}=__get(__r,__b);local ${y}=__get(__r,__c);__set(__r,__a,${x}[${y}]);`; }],
    SETTABLE: ['__get(__r,__a)[__get(__r,__b)]=__get(__r,__c);', t => { const x = t(), y = t(), z = t(); return `local ${x}=__get(__r,__a);local ${y}=__get(__r,__b);local ${z}=__get(__r,__c);${x}[${y}]=${z};`; }],
    NEWTABLE: ['__set(__r,__a,{});', t => { const x = t(); return `local ${x}={};__set(__r,__a,${x});`; }],
    NEWBOX: ['__r[__a]={};'],
    SELF: ['local __o=__get(__r,__b);__set(__r,__a,__o[__get(__r,__c)]);__set(__r,__a+1,__o);'],
    CLOSURE: [CLOSURE_BODY],
    VARARG: ['for __i=0,__b-1 do __set(__r,__a+__i,__varargs[__i+1]) end;'],
    VARARGTABLE: ['__set(__r,__a,{[__VARARG_TAG]=true,["values"]=__varargs});'],
    SETLIST: [SETLIST_BODY],
    FORPREP: [FORPREP_BODY],
    FORLOOP: ['local __s=__get(__r,__c);local __n=__get(__r,__a)+__s;if __p[15][__a] then __r[__a]={__n} else __set(__r,__a,__n) end;if (__s>=0 and __n<=__get(__r,__b)) or (__s<0 and __n>=__get(__r,__b)) then __pc=__d end;'],
    TFORPREP: ['__set(__r,__a,__get(__r,__a)-__get(__r,__c));'],
    TFORLOOP: ['local __it=__get(__r,__a);local __st=__get(__r,__a+1);local __ct=__get(__r,__a+2);local __vs={__it(__st,__ct)};__set(__r,__a+2,__vs[1]);if __vs[1]~=nil then for __i=1,__b do local __ri=__a+2+__i;if __p[15][__ri] then __r[__ri]={__vs[__i]} else __set(__r,__ri,__vs[__i]) end end;__pc=__c end;'],
    TOSTRING: ['__set(__r,__a,__to(__get(__r,__b)));'],
    GENFORPREP: [`local __v=__get(__r,__a);local __mt=__getmeta and __getmeta(__v);local __it=type(__mt)=="table" and __mt.__iter;if __it then local __f,__s,__c=__it(__v);__set(__r,__a,__f);__set(__r,__a+1,__s);__set(__r,__a+2,__c) elseif type(__v)=="table" then local __limit=#__v;local __index=0;local __cursor=nil;local function __tableIter()__index=__index+1;if __index<=__limit and __v[__index]~=nil then return __index,__v[__index] end;while true do local __key,__value=__next(__v,__cursor);__cursor=__key;if __key==nil then return nil end;if type(__key)~="number" or __key%1~=0 or __key<1 or __key>__limit then return __key,__value end end end;__set(__r,__a,__tableIter);__set(__r,__a+1,nil);__set(__r,__a+2,nil) elseif type(__v)~="function" then ${luaErrBytes('Luau generalized iteration requires a table, function, or __iter') } end;`],
    NOP: ['', 'do end;'],
    HALT: ['return;'],
    GETUPVAL: ['__set(__r,__a,__up[__b] and __up[__b][1]);', t => { const x = t(); return `local ${x}=__up[__b] and __up[__b][1];__set(__r,__a,${x});`; }],
    SETUPVAL: ['if __up[__b] then __up[__b][1]=__get(__r,__a) end;'],
    GHOST_MIX: [`local __gx=__get(__r,__b);local __gy=__get(__r,__c);if type(__gx)=="number" and type(__gy)=="number" then __set(__r,__a,(__gx*257.0+__gy*17.0)%${noiseModulus}.0) else __set(__r,__a,__gx) end;`],
    GHOST_FOLD: [`local __gx=__get(__r,__b);local __gy=__get(__r,__c);if type(__gx)=="number" and type(__gy)=="number" then __set(__r,__a,(__gx+__gy*31.0)%${noiseModulus}.0) else __set(__r,__a,__gy) end;`],
    GHOST_ROUTE: [`local __gx=__get(__r,__a);local __gy=__get(__r,__b);if type(__gx)=="number" and type(__gy)=="number" then local __gz=(__gx*3.0+__gy*5.0)%${noiseModulus}.0 end;`]
  };
  V.ADD = binV((x, y) => `(${x}+${y})`);
  V.SUB = binV((x, y) => `(${x}-${y})`);
  V.MUL = binV((x, y) => `(${x}*${y})`);
  V.DIV = binV((x, y) => `(${x}/${y})`);
  V.IDIV = binV((x, y) => `__idiv(${x},${y})`);
  V.MOD = binV((x, y) => `(${x}%${y})`);
  V.POW = binV((x, y) => `(${x}^${y})`);
  V.CONCAT = binV((x, y) => `(${x}..${y})`);
  V.EQ = binV((x, y) => `(${x}==${y})`);
  V.NEQ = binV((x, y) => `(${x}~=${y})`);
  V.LT = binV((x, y) => `(${x}<${y})`);
  V.LE = binV((x, y) => `(${x}<=${y})`);
  V.GT = binV((x, y) => `(${x}>${y})`);
  V.GE = binV((x, y) => `(${x}>=${y})`);
  V.BAND = binV((x, y) => `__band(${x},${y})`);
  V.BOR = binV((x, y) => `__bor(${x},${y})`);
  V.BXOR = binV((x, y) => `__x32(${x},${y})`);
  V.SHL = binV((x, y) => `__shl(${x},${y})`);
  V.SHR = binV((x, y) => `__shr(${x},${y})`);
  V.UNM = unaV(x => `(-${x})`);
  V.LEN = unaV(x => `(#${x})`);
  V.NOT = unaV(x => `(not ${x})`);
  V.BNOT = unaV(x => `__bitnot(${x})`);

  const binaryExpressions = {
    ADD:(x,y)=>'('+x+'+'+y+')', SUB:(x,y)=>'('+x+'-'+y+')',
    MUL:(x,y)=>'('+x+'*'+y+')', DIV:(x,y)=>'('+x+'/'+y+')',
    IDIV:(x,y)=>'__idiv('+x+','+y+')', MOD:(x,y)=>'('+x+'%'+y+')',
    POW:(x,y)=>'('+x+'^'+y+')', CONCAT:(x,y)=>'('+x+'..'+y+')',
    EQ:(x,y)=>'('+x+'=='+y+')', NEQ:(x,y)=>'('+x+'~='+y+')',
    LT:(x,y)=>'('+x+'<'+y+')', LE:(x,y)=>'('+x+'<='+y+')',
    GT:(x,y)=>'('+x+'>'+y+')', GE:(x,y)=>'('+x+'>='+y+')',
    BAND:(x,y)=>'__band('+x+','+y+')', BOR:(x,y)=>'__bor('+x+','+y+')',
    BXOR:(x,y)=>'__x32('+x+','+y+')', SHL:(x,y)=>'__shl('+x+','+y+')',
    SHR:(x,y)=>'__shr('+x+','+y+')'
  };
  for (const [name, expr] of Object.entries(binaryExpressions)) {
    V['MUT_'+name] = V[name].concat([
      t => { const x=t(),y=t(),z=t(); return 'local '+x+'=__get(__r,__b);local '+y+'=__get(__r,__c);local '+z+'='+expr(x,y)+';__set(__r,__a,'+z+');'; }
    ]);
    V['STACK_'+name] = V[name];
  }
  const unaryExpressions = {
    UNM:x=>'(-'+x+')', LEN:x=>'(#'+x+')',
    NOT:x=>'(not '+x+')', BNOT:x=>'__bitnot('+x+')'
  };
  for (const [name, expr] of Object.entries(unaryExpressions)) {
    V['MUT_'+name] = V[name].concat([
      t => { const x=t(),y=t(); return 'local '+x+'=__get(__r,__b);local '+y+'='+expr(x)+';__set(__r,__a,'+y+');'; }
    ]);
    V['STACK_'+name] = V[name];
  }
  V.MUT_GETTABLE = V.GETTABLE.concat([
    t => { const x=t(),y=t(),z=t(); return 'local '+x+'=__get(__r,__b);local '+y+'=__get(__r,__c);local '+z+'='+x+'['+y+'];__set(__r,__a,'+z+');'; }
  ]);
  V.STACK_GETTABLE = V.GETTABLE;
  V.MUT_SETTABLE = V.SETTABLE.concat([
    t => { const x=t(),y=t(),z=t(); return 'local '+x+'=__get(__r,__a);local '+y+'=__get(__r,__b);local '+z+'=__get(__r,__c);'+x+'['+y+']='+z+';'; }
  ]);
  V.STACK_SETTABLE = V.SETTABLE;
  V.MUT_MOVE = V.MOVE.concat([
    t => { const x=t(),y=t(); return 'local '+x+'=__get(__r,__b);local '+y+'='+x+';__set(__r,__a,'+y+');'; }
  ]);
  V.MUT_LOADK = V.LOADK.concat([
    t => { const x=t(),y=t(); return 'local '+x+'=__read(__p,__b);local '+y+'='+x+';__set(__r,__a,'+y+');'; }
  ]);


  const buildSuperoperatorTree = entries => {
    if (!entries.length) return luaErrBytes('Invalid superoperator');
    const middle = Math.floor(entries.length / 2);
    const entry = entries[middle];
    const left = buildSuperoperatorTree(entries.slice(0, middle));
    const right = buildSuperoperatorTree(entries.slice(middle + 1));
    return 'if __sop==' + entry.index + ' then __sv=' + entry.expression('__sl','__sr') +
      ' elseif __sop<' + entry.index + ' then ' + left + ' else ' + right + ' end';
  };
  const superoperatorEntries = SUPER_BINARY_NAMES.map((name,index) => ({
    index,
    expression: binaryExpressions[name]
  }));
  const superoperatorTree = buildSuperoperatorTree(superoperatorEntries);
  V.SUPER_MOVE = [
    'local __sl=__get(__r,__b);local __sr=__get(__r,__c);local __sop=__d%32;local __dst=__floor(__d/32);local __sv=nil;' +
    superoperatorTree + ';' +
    '__set(__r,__a,__sv);__set(__r,__dst,__sv);'
  ];

  // Chọn biến thể + rác cho từng opcode
  // Handler nóng: KHÔNG chèn rác (chạy mỗi iteration trong loop) + sắp theo tần suất
  const HOT_OPS = new Set(['MOVE','JMP','JMPIF','JMPIFNOT','FORLOOP','FORPREP','TFORLOOP','CALL','CALLVAR','RETURN','RETURNVAR','RETURNMULTI','VARARG','TEST','TESTSET','GETUPVAL','SETUPVAL','ADD','SUB','MUL','EQ','NEQ','LT','LE','GT','GE',...Object.keys(VM_POLYMORPHIC_BASE),...Object.keys(VM_STACK_BASE),'SUPER_MOVE']);
  const FREQ = { MOVE: 100, ADD: 80, SUB: 70, GETGLOBAL: 75, CALL: 75, LOADK: 70, GETTABLE: 65, SETTABLE: 55, JMPIF: 55, JMPIFNOT: 55, FORLOOP: 60, MUL: 50, CONCAT: 45, EQ: 45, LT: 45, LE: 45, CLOSURE: 30, NEWTABLE: 30, SELF: 35, RETURN: 50, SETGLOBAL: 35, GETUPVAL: 40, SETLIST: 25 };
  const handlerOf = {};
  for (const name of VM_OPCODE_NAMES) {
    const vs = V[name];
    if (!vs) throw new Error('Thiếu handler: ' + name);
    const v = vs[randomInteger(0, vs.length - 1)];
    const text = typeof v === 'function' ? v(tmp) : v;
    handlerOf[name] = (HOT_OPS.has(name) ? '' : junk()) + text;
  }

  // Phân bucket và tạo chuỗi dispatch (xáo trộn trong bucket nhưng ưu tiên tần suất)
  const byBucket = { 1: [], 2: [], 3: [] };
  for (const name of VM_OPCODE_NAMES) byBucket[buckets[name]].push(name);
  const chains = {};
  for (const bk of [1, 2, 3]) {
    const entries = byBucket[bk].map(n => ({ n, num: opcodeMap[n], body: handlerOf[n], w: FREQ[n] || 20 }));
    chains[bk] = buildWeightedDispatchTree(entries, '__invalidOpcode()');
  }
  return chains;
}

// ---------- sinh runtime hoàn chỉnh ----------
// 1.0.1: region lớn hơn (32-128 KiB, bước 16 KiB) => ít tag HMAC hơn và ít
// overhead per-region; kết hợp envelope Base94 (1.25 char/byte thay vì 3) làm
// giảm ~2.4x lượng dữ liệu phải xác thực HMAC-SHA256 lúc khởi động.
const PAYLOAD_REGION_AUTH_MIN_BYTES = 32768;
const PAYLOAD_REGION_AUTH_MAX_BYTES = 131072;
const PAYLOAD_REGION_AUTH_STEP_BYTES = 16384;
const PAYLOAD_REGION_AUTH_DOMAIN = Buffer.from('TDEV_REGION_AUTH_V1\0', 'ascii');
const REGION_SHA256_K = [1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580,3835390401,4022224774,264347078,604807628,770255983,1249150122,1555081692,1996064986,2554220882,2821834349,2952996808,3210313671,3336571891,3584528711,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,2177026350,2456956037,2730485921,2820302411,3259730800,3345764771,3516065817,3600352804,4094571909,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,2227730452,2361852424,2428436474,2756734187,3204031479,3329325298];
const REGION_SHA256_INITIAL = [1779033703,3144134277,1013904242,2773480762,1359893119,2600822924,528734635,1541459225];

export function createPayloadRegionAuthentication(encodedPayload, keys) {
  if (typeof encodedPayload !== 'string' || encodedPayload.length === 0 || !keys || !keys.integrity) {
    throw new TypeError('Region authentication requires a payload and integrity keys.');
  }
  const key = Buffer.alloc(32);
  const buildId = Buffer.alloc(16);
  const domainSuffix = Buffer.alloc(12);
  randomFillSync(key);
  randomFillSync(buildId);
  randomFillSync(domainSuffix);
  const domain = Buffer.concat([PAYLOAD_REGION_AUTH_DOMAIN, domainSuffix]);
  const regionSize = randomInteger(
    PAYLOAD_REGION_AUTH_MIN_BYTES / PAYLOAD_REGION_AUTH_STEP_BYTES,
    PAYLOAD_REGION_AUTH_MAX_BYTES / PAYLOAD_REGION_AUTH_STEP_BYTES
  ) * PAYLOAD_REGION_AUTH_STEP_BYTES;
  const tags = [];
  for (let offset = 0, index = 1; offset < encodedPayload.length; offset += regionSize, index++) {
    const region = Buffer.from(encodedPayload.slice(offset, offset + regionSize), 'ascii');
    const header = Buffer.allocUnsafe(8);
    header.writeUInt32BE(index, 0);
    header.writeUInt32BE(region.length, 4);
    const authenticatedHeader = Buffer.concat([domain, buildId, header]);
    const tag = createHmac('sha256', key)
      .update(authenticatedHeader)
      .update(region)
      .digest();
    tags.push(Array.from(tag));
  }
  return {
    key: Array.from(key),
    buildId: Array.from(buildId),
    domain: Array.from(domain),
    tags,
    regionSize,
    roundMask: randomInteger(1, 4294967295)
  };
}

function buildPayloadRegionAuthRuntime(metadata) {
  const xorMultiplier = randomInteger(0, 127) * 2 + 1;
  const xorOffset = randomInteger(0, 255);
  const andMultiplier = randomInteger(0, 127) * 2 + 1;
  const andOffset = randomInteger(0, 255);
  const maskedRoundConstants = REGION_SHA256_K.map(value => ((value ^ metadata.roundMask) >>> 0));
  const maskedInitialState = REGION_SHA256_INITIAL.map(value => ((value ^ metadata.roundMask) >>> 0));
  const testKey = Array(20).fill(0x0b);
  const testDigest = Array.from(Buffer.from('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7', 'hex'));
  const tagEntries = metadata.tags.map(tag => luaByteStringLiteral(tag)).join(',');
  const nativeBitProgram = encodeBootstrapLiteral(
    'return {function(a,b)return (a ~ b) & 4294967295 end,function(a,b)return (a & b) & 4294967295 end,function(a,b)return (a | b) & 4294967295 end}'
  );
  return [
    'local __regionKey=' + luaByteStringLiteral(metadata.key),
    'local __regionBuildId=' + luaByteStringLiteral(metadata.buildId),
    'local __regionDomain=' + luaByteStringLiteral(metadata.domain),
    'local __regionTags={' + tagEntries + '}',
    'local __regionSize=' + encodeNumberExpression(metadata.regionSize),
    'local __regionRoundMask=' + encodeNumberExpression(metadata.roundMask),
    'local __regionRoundEncoded={' + maskedRoundConstants.join(',') + '}',
    'local __regionInitialEncoded={' + maskedInitialState.join(',') + '}',
    'local __regionBitFactory=__loadstring or __load;local __regionNativeOps=nil;if __regionBitFactory then local __regionChunk=__regionBitFactory(' + nativeBitProgram + ');if __regionChunk then local __regionCandidate=__regionChunk();if type(__regionCandidate)==' + luaQuotedStringLiteral('table') + ' and type(__regionCandidate[1])==' + luaQuotedStringLiteral('function') + ' and type(__regionCandidate[2])==' + luaQuotedStringLiteral('function') + ' and type(__regionCandidate[3])==' + luaQuotedStringLiteral('function') + ' then __regionNativeOps=__regionCandidate end end end',
    'local __regionXorLut={};local __regionAndLut={};for __ri=0,255 do local __ra=__floor(__ri/16);local __rb=__ri%16;local __rx,__ry=__ra,__rb;local __x,__a,__p=0,0,1;for __bi=1,4 do local __bx=__rx%2;local __by=__ry%2;if __bx~=__by then __x=__x+__p end;if __bx==1 and __by==1 then __a=__a+__p end;__rx=__floor(__rx/2);__ry=__floor(__ry/2);__p=__p*2 end;__regionXorLut[(__ri*' + xorMultiplier + '+' + xorOffset + ')%256+1]=__x;__regionAndLut[(__ri*' + andMultiplier + '+' + andOffset + ')%256+1]=__a end',
    'local __regionLookupReady=true',

    // 1.0.1: bỏ đường nibble per-call (~130 ops/phép); thay bằng byte-pair LUT
    // 65536 mục build lazily 1 lần (~15 ops/phép XOR/AND trên đường pure-Lua).
    'local __rXL=nil;local __rAL=nil;local __regionEnsureByteLuts=function()if __rXL then return end;__rXL={};__rAL={};for __ba=0,255 do local __bah=__floor(__ba/16);local __bal=__ba%16;for __bb=0,255 do local __bbh=__floor(__bb/16);local __bbl=__bb%16;local __bidx=__ba*256+__bb;__rXL[__bidx]=__regionXorLut[((__bah*16+__bbh)*' + xorMultiplier + '+' + xorOffset + ')%256+1]*16+__regionXorLut[((__bal*16+__bbl)*' + xorMultiplier + '+' + xorOffset + ')%256+1];__rAL[__bidx]=__regionAndLut[((__bah*16+__bbh)*' + andMultiplier + '+' + andOffset + ')%256+1]*16+__regionAndLut[((__bal*16+__bbl)*' + andMultiplier + '+' + andOffset + ')%256+1] end end;__regionXorLut=nil;__regionAndLut=nil end',
    'local __regionXor=function(a,b)if __regionNativeOps then return __u32(__regionNativeOps[1](a,b))end;if __bitlib and __bitlib.bxor then return __u32(__bitlib.bxor(a,b))end;if not __rXL then __regionEnsureByteLuts() end;a=__u32(a);b=__u32(b);local a0=a%256;local a1=__floor(a/256)%256;local a2=__floor(a/65536)%256;local a3=__floor(a/16777216)%256;local b0=b%256;local b1=__floor(b/256)%256;local b2=__floor(b/65536)%256;local b3=__floor(b/16777216)%256;return __rXL[a0*256+b0]+__rXL[a1*256+b1]*256+__rXL[a2*256+b2]*65536+__rXL[a3*256+b3]*16777216 end',
    'local __regionAnd=function(a,b)if __regionNativeOps then return __u32(__regionNativeOps[2](a,b))end;if __bitlib and __bitlib.band then return __u32(__bitlib.band(a,b))end;if not __rXL then __regionEnsureByteLuts() end;a=__u32(a);b=__u32(b);local a0=a%256;local a1=__floor(a/256)%256;local a2=__floor(a/65536)%256;local a3=__floor(a/16777216)%256;local b0=b%256;local b1=__floor(b/256)%256;local b2=__floor(b/65536)%256;local b3=__floor(b/16777216)%256;return __rAL[a0*256+b0]+__rAL[a1*256+b1]*256+__rAL[a2*256+b2]*65536+__rAL[a3*256+b3]*16777216 end',
    'local __regionOr=function(a,b)if __regionNativeOps then return __u32(__regionNativeOps[3](a,b))end;if __bitlib and __bitlib.bor then return __u32(__bitlib.bor(a,b))end;return (__u32(a)+__u32(b)-__regionAnd(a,b))%4294967296 end',
    'local __regionXor3=function(a,b,c)return __regionXor(__regionXor(a,b),c)end',
    'local __regionNot=function(a)return 4294967295-__u32(a)end',
    'local __regionRotR=function(v,n)local power=2^n;local low=v%power;return __floor(v/power)+low*2^(32-n)end',
    'local __regionShiftR=function(v,n)return __floor(v/2^n)end',
    'local __regionK={};local __regionInitial={};for i=1,64 do __regionK[i]=__regionXor(__regionRoundEncoded[i],__regionRoundMask)end;for i=1,8 do __regionInitial[i]=__regionXor(__regionInitialEncoded[i],__regionRoundMask)end',
    'local function __regionU32be(v)return __char(__floor(v/16777216)%256,__floor(v/65536)%256,__floor(v/256)%256,v%256)end',
    'local function __regionSha256(message)',
    'local messageLength=#message;local bitLength=messageLength*8;local padding=(56-((messageLength+1)%64))%64;local zeros={};for i=1,padding do zeros[i]=__char(0)end',
    'local data=message..__char(128)..__concat(zeros)..__regionU32be(__floor(bitLength/4294967296))..__regionU32be(bitLength%4294967296)',
    'local state={__regionInitial[1],__regionInitial[2],__regionInitial[3],__regionInitial[4],__regionInitial[5],__regionInitial[6],__regionInitial[7],__regionInitial[8]};local schedule={}',
    'for chunkStart=1,#data,64 do',
    'for i=1,16 do local p=chunkStart+(i-1)*4;schedule[i]=__byte(data,p)*16777216+__byte(data,p+1)*65536+__byte(data,p+2)*256+__byte(data,p+3)end',
    'for i=17,64 do local x=schedule[i-15];local y=schedule[i-2];local s0=__regionXor3(__regionRotR(x,7),__regionRotR(x,18),__regionShiftR(x,3));local s1=__regionXor3(__regionRotR(y,17),__regionRotR(y,19),__regionShiftR(y,10));schedule[i]=(schedule[i-16]+s0+schedule[i-7]+s1)%4294967296 end',
    'local a,b,c,d,e,f,g,h=state[1],state[2],state[3],state[4],state[5],state[6],state[7],state[8]',
    'for i=1,64 do local s1=__regionXor3(__regionRotR(e,6),__regionRotR(e,11),__regionRotR(e,25));local choice=__regionXor(__regionAnd(e,f),__regionAnd(__regionNot(e),g));local t1=(h+s1+choice+__regionK[i]+schedule[i])%4294967296;local s0=__regionXor3(__regionRotR(a,2),__regionRotR(a,13),__regionRotR(a,22));local majority=__regionXor3(__regionAnd(a,b),__regionAnd(a,c),__regionAnd(b,c));local t2=(s0+majority)%4294967296;h=g;g=f;f=e;e=(d+t1)%4294967296;d=c;c=b;b=a;a=(t1+t2)%4294967296 end',
    'state[1]=(state[1]+a)%4294967296;state[2]=(state[2]+b)%4294967296;state[3]=(state[3]+c)%4294967296;state[4]=(state[4]+d)%4294967296;state[5]=(state[5]+e)%4294967296;state[6]=(state[6]+f)%4294967296;state[7]=(state[7]+g)%4294967296;state[8]=(state[8]+h)%4294967296',
    'end',
    'local output={};for i=1,8 do local v=state[i];output[i]=__char(__floor(v/16777216)%256,__floor(v/65536)%256,__floor(v/256)%256,v%256)end;return __concat(output)',
    'end',
    'local function __regionHmac(key,data)local inner,outer={},{};if #key>64 then key=__regionSha256(key)end;for i=1,64 do local b=__byte(key,i)or 0;inner[i]=__char(__regionXor(b,54));outer[i]=__char(__regionXor(b,92))end;return __regionSha256(__concat(outer)..__regionSha256(__concat(inner)..data))end',
    'local function __regionEqual(a,b)if #a~=#b then return false end;local diff=0;for i=1,#a do diff=__regionOr(diff,__regionXor(__byte(a,i),__byte(b,i)))end;return diff==0 end',
    'local function __verifyHmacPayloadRegions(payload)local count=__floor((#payload+__regionSize-1)/__regionSize);if count~=#__regionTags then __fail(' + encodeBootstrapLiteral('Payload region count mismatch') + ',0)end;for i=1,count do local first=(i-1)*__regionSize+1;local length=#payload-first+1;if length>__regionSize then length=__regionSize end;local chunk=__sub(payload,first,first+length-1);local signed=__regionDomain..__regionBuildId..__regionU32be(i)..__regionU32be(length)..chunk;local actual=__regionHmac(__regionKey,signed);if not __regionEqual(actual,__regionTags[i])then __fail(' + encodeBootstrapLiteral('Payload region authentication failed') + ',0)end end end',
    'if not __regionEqual(__regionHmac(' + luaByteStringLiteral(testKey) + ',' + luaQuotedStringLiteral('Hi There') + '),' + luaByteStringLiteral(testDigest) + ')then __fail(' + encodeBootstrapLiteral('Region authentication self-test failed') + ',0)end;__verifyHmacPayloadRegions(__PAYL)',
    '__regionKey=nil;__regionBuildId=nil;__regionDomain=nil;__regionTags=nil;__regionRoundEncoded=nil;__regionInitialEncoded=nil;__regionXorLut=nil;__regionAndLut=nil;__regionRoundMask=nil;__regionK=nil;__regionInitial=nil;__regionSha256=nil;__regionHmac=nil;__regionEqual=nil;__verifyHmacPayloadRegions=nil;__regionNativeOps=nil;__rXL=nil;__rAL=nil;__regionEnsureByteLuts=nil;__regionXor=nil;__regionAnd=nil;__regionOr=nil;__regionXor3=nil;__regionNot=nil;__regionRotR=nil;__regionShiftR=nil'
  ].join(' ');
}

// 1.0.1: envelope vận chuyển mới — Base94 gộp nhóm (4 byte -> 5 ký tự) thay vì
// envelope thập phân 3 ký tự/byte. Chuỗi vận chuyển nhỏ hơn ~2.4x nên phần decode,
// ChaCha và xác thực HMAC-SHA256 theo region lúc tải đều giảm tương ứng. Cấu trúc
// lớp giữ nguyên: ChaCha20 (mật mã chính) -> mask diffusion theo vị trí ->
// ARX stream -> pack Base94 bằng bảng chữ cái xáo trộn per-build (94 ký tự in
// được, kết hợp nhiều lớp ký tự thay vì một dãy số liền mạch).
export function transportPositionMask(salt, step, mix, position) {
  const square = ((position % 251) * (position % 251)) % 256;
  return (salt + (position * step) % 256 + (square * mix) % 256) % 256;
}

export function decodePayloadBase94(text, seeds, alphabet, length, salt, step, mix) {
  if (typeof text !== 'string' || !Array.isArray(seeds) || seeds.length !== 4 ||
      typeof alphabet !== 'string' || alphabet.length !== 94) {
    throw new TypeError('Invalid transport envelope parameters.');
  }
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new TypeError('Invalid transport byte length.');
  }
  const groups = Math.ceil(length / 4);
  if (text.length !== groups * 5) {
    throw new TypeError('Transport text length mismatch.');
  }
  const digitIndex = new Map(Array.from(alphabet, (character, index) => [character, index]));
  const cipher = new Array(groups * 4).fill(0);
  for (let group = 0; group < groups; group++) {
    let value = 0;
    for (let digit = 0; digit < 5; digit++) {
      const index = digitIndex.get(text[group * 5 + digit]);
      if (index === undefined) throw new TypeError('Transport digit is outside the alphabet.');
      value = value * 94 + index;
    }
    if (value > 0xffffffff) throw new TypeError('Transport group overflow.');
    cipher[group * 4] = Math.floor(value / 16777216) % 256;
    cipher[group * 4 + 1] = Math.floor(value / 65536) % 256;
    cipher[group * 4 + 2] = Math.floor(value / 256) % 256;
    cipher[group * 4 + 3] = value % 256;
  }
  const rc = getArxConstants();
  const output = new Uint8Array(length);
  let blockIndex = -1;
  let keystream = null;
  for (let index = 0; index < length; index++) {
    const block = Math.floor(index / 16);
    if (block !== blockIndex) {
      keystream = streamBlock(seeds[0], seeds[1], seeds[2], seeds[3], block);
      blockIndex = block;
    }
    const streamed = (cipher[index] - keystream[index % 16] + 256) % 256;
    const position = (index % 65535) + 1;
    output[index] = (streamed - transportPositionMask(salt, step, mix, position) + 256) % 256;
  }
  return output;
}

export function encodePayloadBase94(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  const salt = randomInteger(0, 255);
  const step = randomInteger(1, 255);
  const mix = randomInteger(1, 255);

  const masked = new Uint8Array(input.length);
  for (let index = 0; index < input.length; index++) {
    const position = (index % 65535) + 1;
    masked[index] = (input[index] + transportPositionMask(salt, step, mix, position)) % 256;
  }

  const stream = encodeRuntimeByteStream(masked);
  const packet = {
    text: stream.encoded,
    seeds: stream.seeds,
    alphabet: stream.alphabet,
    length: stream.length,
    salt,
    step,
    mix,
    byteLength: input.length
  };

  // Tự kiểm tra phía generator: giải ngược bằng đúng cơ chế runtime sẽ dùng,
  // bắt lỗi envelope trước khi phát hành output tới người dùng.
  const roundTrip = decodePayloadBase94(packet.text, packet.seeds, packet.alphabet, packet.length, salt, step, mix);
  for (let index = 0; index < input.length; index++) {
    if (roundTrip[index] !== (input[index] & 255)) {
      throw new Error('Payload transport self-check failed before runtime generation.');
    }
  }
  return packet;
}

export { luaErrBytes, splitPayloadString, assignOpcodeBuckets, buildWeightedDispatchTree, buildDispatchBodies, PAYLOAD_REGION_AUTH_MIN_BYTES, PAYLOAD_REGION_AUTH_MAX_BYTES, PAYLOAD_REGION_AUTH_STEP_BYTES, PAYLOAD_REGION_AUTH_DOMAIN, REGION_SHA256_K, REGION_SHA256_INITIAL, buildPayloadRegionAuthRuntime };
