// obf/vm-defs.js - VM opcode tables, operand fields, VM kind maps and invariant guard
import { LuaToolError } from './front-core.js';

export const VM_OPCODE_NAMES = [
  'LOADK','MOVE','LOADNIL','LOADBOOL','ADD','SUB','MUL','DIV','IDIV','MOD','POW','UNM',
  'CONCAT','LEN','NOT','EQ','NEQ','LT','LE','GT','GE','JMP','TEST','TESTSET','CALL','CALLVAR',
  'RETURN','RETURNVAR','RETURNMULTI','GETGLOBAL','SETGLOBAL','GETTABLE','SETTABLE','NEWTABLE','SELF','CLOSURE',
  'VARARG','VARARGTABLE','FORPREP','FORLOOP','TFORLOOP','TFORPREP','NOP','HALT','GETUPVAL',
  'SETUPVAL','JMPIF','JMPIFNOT','BAND','BOR','BXOR','SHL','SHR','BNOT','SETLIST',
  'GHOST_MIX','GHOST_FOLD','GHOST_ROUTE','TOSTRING','GENFORPREP','NEWBOX',
  'MUT_ADD',
  'MUT_SUB',
  'MUT_MUL',
  'MUT_DIV',
  'MUT_IDIV',
  'MUT_MOD',
  'MUT_POW',
  'MUT_CONCAT',
  'MUT_EQ',
  'MUT_NEQ',
  'MUT_LT',
  'MUT_LE',
  'MUT_GT',
  'MUT_GE',
  'MUT_BAND',
  'MUT_BOR',
  'MUT_BXOR',
  'MUT_SHL',
  'MUT_SHR',
  'MUT_UNM',
  'MUT_LEN',
  'MUT_NOT',
  'MUT_BNOT',
  'MUT_GETTABLE',
  'MUT_SETTABLE',
  'MUT_MOVE',
  'MUT_LOADK',
  'STACK_ADD',
  'STACK_SUB',
  'STACK_MUL',
  'STACK_DIV',
  'STACK_IDIV',
  'STACK_MOD',
  'STACK_POW',
  'STACK_CONCAT',
  'STACK_EQ',
  'STACK_NEQ',
  'STACK_LT',
  'STACK_LE',
  'STACK_GT',
  'STACK_GE',
  'STACK_BAND',
  'STACK_BOR',
  'STACK_BXOR',
  'STACK_SHL',
  'STACK_SHR',
  'STACK_UNM',
  'STACK_LEN',
  'STACK_NOT',
  'STACK_BNOT',
  'STACK_GETTABLE',
  'STACK_SETTABLE',
  'SUPER_MOVE'
];

export const OP_FIELD_MAP = {
  LOADK:['a'], MOVE:['a','b'], LOADNIL:['a'], LOADBOOL:['a'],
  ADD:['a','b','c'], SUB:['a','b','c'], MUL:['a','b','c'], DIV:['a','b','c'], IDIV:['a','b','c'], MOD:['a','b','c'], POW:['a','b','c'],
  UNM:['a','b'], CONCAT:['a','b','c'], LEN:['a','b'], NOT:['a','b'], BNOT:['a','b'],
  EQ:['a','b','c'], NEQ:['a','b','c'], LT:['a','b','c'], LE:['a','b','c'], GT:['a','b','c'], GE:['a','b','c'],
  BAND:['a','b','c'], BOR:['a','b','c'], BXOR:['a','b','c'], SHL:['a','b','c'], SHR:['a','b','c'],
  JMPIF:['a'], JMPIFNOT:['a'], TEST:['a'], TESTSET:['a','b'],
  CALL:['a'], CALLVAR:['a'], RETURN:['a'], RETURNVAR:['a'], RETURNMULTI:['a','c'],
  GETGLOBAL:['a'], SETGLOBAL:['a'], GETTABLE:['a','b','c'], SETTABLE:['a','b','c'],
  NEWTABLE:['a'], SELF:['a','b','c'], CLOSURE:['a'], VARARG:['a'], VARARGTABLE:['a'],
  FORPREP:['a','b','c'], FORLOOP:['a','b','c'], TFORLOOP:['a'],
  GETUPVAL:['a'], SETUPVAL:['a'], SETLIST:['a','c'], TOSTRING:['a','b'], GENFORPREP:['a'], NEWBOX:['a'],
  GHOST_MIX:['a','b','c'], GHOST_FOLD:['a','b','c'], GHOST_ROUTE:['a','b'],
  MUT_ADD:['a','b','c'], MUT_SUB:['a','b','c'], MUT_MUL:['a','b','c'], MUT_DIV:['a','b','c'], MUT_IDIV:['a','b','c'], MUT_MOD:['a','b','c'], MUT_POW:['a','b','c'], MUT_CONCAT:['a','b','c'],
  MUT_EQ:['a','b','c'], MUT_NEQ:['a','b','c'], MUT_LT:['a','b','c'], MUT_LE:['a','b','c'], MUT_GT:['a','b','c'], MUT_GE:['a','b','c'], MUT_BAND:['a','b','c'], MUT_BOR:['a','b','c'], MUT_BXOR:['a','b','c'], MUT_SHL:['a','b','c'], MUT_SHR:['a','b','c'],
  MUT_UNM:['a','b'], MUT_LEN:['a','b'], MUT_NOT:['a','b'], MUT_BNOT:['a','b'], MUT_GETTABLE:['a','b','c'], MUT_SETTABLE:['a','b','c'], MUT_MOVE:['a','b'], MUT_LOADK:['a'],
  STACK_ADD:['a','b','c'], STACK_SUB:['a','b','c'], STACK_MUL:['a','b','c'], STACK_DIV:['a','b','c'], STACK_IDIV:['a','b','c'], STACK_MOD:['a','b','c'], STACK_POW:['a','b','c'], STACK_CONCAT:['a','b','c'],
  STACK_EQ:['a','b','c'], STACK_NEQ:['a','b','c'], STACK_LT:['a','b','c'], STACK_LE:['a','b','c'], STACK_GT:['a','b','c'], STACK_GE:['a','b','c'], STACK_BAND:['a','b','c'], STACK_BOR:['a','b','c'], STACK_BXOR:['a','b','c'], STACK_SHL:['a','b','c'], STACK_SHR:['a','b','c'],
  STACK_UNM:['a','b'], STACK_LEN:['a','b'], STACK_NOT:['a','b'], STACK_BNOT:['a','b'], STACK_GETTABLE:['a','b','c'], STACK_SETTABLE:['a','b','c'], SUPER_MOVE:['a','b','c']
};


export const VM_OPCODE_SET = new Set(VM_OPCODE_NAMES);

export function vmInvariantFailure() {
  throw new LuaToolError('The compiled VM graph failed structural validation.', 1, 1);
}


export const VM_POLYMORPHIC_BASE = {
  MUT_ADD:'ADD', MUT_SUB:'SUB', MUT_MUL:'MUL', MUT_DIV:'DIV', MUT_IDIV:'IDIV',
  MUT_MOD:'MOD', MUT_POW:'POW', MUT_CONCAT:'CONCAT', MUT_EQ:'EQ', MUT_NEQ:'NEQ',
  MUT_LT:'LT', MUT_LE:'LE', MUT_GT:'GT', MUT_GE:'GE', MUT_BAND:'BAND', MUT_BOR:'BOR',
  MUT_BXOR:'BXOR', MUT_SHL:'SHL', MUT_SHR:'SHR', MUT_UNM:'UNM', MUT_LEN:'LEN',
  MUT_NOT:'NOT', MUT_BNOT:'BNOT', MUT_GETTABLE:'GETTABLE', MUT_SETTABLE:'SETTABLE',
  MUT_MOVE:'MOVE', MUT_LOADK:'LOADK'
};
export const VM_STACK_BASE = {
  STACK_ADD:'ADD', STACK_SUB:'SUB', STACK_MUL:'MUL', STACK_DIV:'DIV', STACK_IDIV:'IDIV',
  STACK_MOD:'MOD', STACK_POW:'POW', STACK_CONCAT:'CONCAT', STACK_EQ:'EQ', STACK_NEQ:'NEQ',
  STACK_LT:'LT', STACK_LE:'LE', STACK_GT:'GT', STACK_GE:'GE', STACK_BAND:'BAND',
  STACK_BOR:'BOR', STACK_BXOR:'BXOR', STACK_SHL:'SHL', STACK_SHR:'SHR',
  STACK_UNM:'UNM', STACK_LEN:'LEN', STACK_NOT:'NOT', STACK_BNOT:'BNOT',
  STACK_GETTABLE:'GETTABLE', STACK_SETTABLE:'SETTABLE'
};
export const VM_POLYMORPHIC_BY_BASE = Object.fromEntries(Object.entries(VM_POLYMORPHIC_BASE).map(([variant, base]) => [base, variant]));


export const VM_STACK_BY_BASE = Object.fromEntries(Object.entries(VM_STACK_BASE).map(([variant, base]) => [base, variant]));


export const SUPER_BINARY_NAMES = ['ADD','SUB','MUL','DIV','IDIV','MOD','POW','CONCAT','EQ','NEQ','LT','LE','GT','GE','BAND','BOR','BXOR','SHL','SHR'];
export const SUPER_BINARY_IDS = Object.fromEntries(SUPER_BINARY_NAMES.map((name,index)=>[name,index]));
