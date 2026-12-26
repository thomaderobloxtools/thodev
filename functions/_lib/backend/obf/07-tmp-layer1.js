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
