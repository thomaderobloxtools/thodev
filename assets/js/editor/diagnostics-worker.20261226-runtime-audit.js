import { findStaticLuaWarnings, getDiagnosticPosition } from './diagnostics-core.20261226-runtime-audit.js';

const MAX_DIAGNOSTIC_BYTES = 2 * 1024 * 1024;
const LUA_VERSIONS = new Set(['5.1', '5.2', '5.3', '5.4', '5.5']);
const luaStates = new Map();
let luaModulePromise = null;
let luauModulePromise = null;

async function getLuaModule() {
  if (!luaModulePromise) {
    luaModulePromise = import('https://cdn.jsdelivr.net/npm/omnilua@0.7.6/index.mjs');
  }
  return luaModulePromise;
}

async function getLuaState(version) {
  if (luaStates.has(version)) return luaStates.get(version);
  const module = await getLuaModule();
  const { lua } = await module.loadLuaRs(module.luaRsWasmUrl, { version });
  lua.setLimits({
    maxInstructions: 5000000,
    maxMemory: 64 * 1024 * 1024,
    strict: false
  });
  luaStates.set(version, lua);
  return lua;
}

function makeLuaLongStringLiteral(source) {
  let equals = '';
  while (source.includes(']' + equals + ']')) equals += '=';
  const open = '[' + equals + '[';
  const close = ']' + equals + ']';
  // A newline immediately after a Lua long-bracket opener is discarded by Lua.
  // Adding one here preserves the input byte-for-byte, including an initial newline.
  return open + '\n' + source + close;
}

async function checkLua(source, version) {
  const lua = await getLuaState(version);
  const literal = makeLuaLongStringLiteral(source);
  // Compile the user's chunk, but do not execute it in the diagnostics worker.
  const result = lua.tryExec(
    'local compile = loadstring or load; ' +
    'local chunk, syntaxError = compile(' + literal + '); ' +
    'if not chunk then error(syntaxError or "Lua syntax error", 0) end; ' +
    'return true'
  );
  if (!result || result.ok !== true) {
    throw new Error(result && result.error ? String(result.error) : 'Lua syntax error.');
  }
}

let luauStatePromise = null;

async function getLuauState() {
  if (!luauStatePromise) {
    luauStatePromise = getLuauModule().then(module => module.LuauState.createAsync({}));
  }
  return luauStatePromise;
}

async function checkLuau(source) {
  const state = await getLuauState();
  const compiled = state.loadstring(source, 'thodev-input.luau', true);
  if (typeof compiled !== 'function') {
    throw new Error(String(compiled || 'Luau syntax error.'));
  }
}

async function getLuauModule() {
  if (!luauModulePromise) {
    luauModulePromise = import(
      'https://cdn.jsdelivr.net/gh/xNasuni/luau-web@32fe49f100dae9326ba7f11d3a477b820d153f23/dist/luauweb.min.js'
    );
  }
  return luauModulePromise;
}

function makeSyntaxError(error, source, language) {
  const message = error && error.message ? error.message : String(error || 'Syntax error.');
  const position = getDiagnosticPosition(message, source);
  return {
    kind: 'error',
    ...position,
    message: (language === 'luau' ? 'Luau' : 'Lua ' + language) + ' syntax error: ' + message
  };
}

self.onmessage = async event => {
  const data = event.data || {};
  const source = typeof data.source === 'string' ? data.source : '';
  const fileId = String(data.fileId || '');
  const sequence = Number(data.sequence) || 0;
  const requestedMode = String(data.mode || 'auto');

  if (!source) {
    postMessage({ type: 'result', fileId, sequence, diagnostics: [], mode: requestedMode });
    return;
  }
  if (new TextEncoder().encode(source).byteLength > MAX_DIAGNOSTIC_BYTES) {
    postMessage({
      type: 'result',
      fileId,
      sequence,
      mode: requestedMode,
      diagnostics: [{
        kind: 'warning',
        line: 1,
        column: 1,
        endColumn: 2,
        message: 'Live syntax checks are paused for files larger than 2 MB to keep the editor responsive. Obfuscate still validates the full input on the server.'
      }]
    });
    return;
  }

  let mode = requestedMode;
  let syntaxError = null;
  const isAuto = mode === 'auto';

  if (isAuto && /\.luau$/i.test(String(data.fileName || ''))) {
    mode = 'luau';
  }

  if (isAuto && mode !== 'luau') {
    let accepted = false;
    let latestError = null;
    for (const version of ['5.5', '5.4', '5.3', '5.2', '5.1']) {
      try {
        await checkLua(source, version);
        mode = version;
        accepted = true;
        break;
      } catch (error) {
        if (!latestError) latestError = error;
      }
    }
    if (!accepted) {
      mode = '5.x';
      syntaxError = makeSyntaxError(latestError || new Error('Lua syntax error.'), source, mode);
    }
  } else {
    try {
      if (mode === 'luau') await checkLuau(source);
      else if (LUA_VERSIONS.has(mode)) await checkLua(source, mode);
      else throw new Error('Unsupported syntax mode.');
    } catch (error) {
      syntaxError = makeSyntaxError(error, source, mode);
    }
  }

  const warnings = syntaxError ? [] : findStaticLuaWarnings(source);
  const diagnostics = syntaxError ? [syntaxError] : warnings;
  postMessage({ type: 'result', fileId, sequence, mode, diagnostics });
};
