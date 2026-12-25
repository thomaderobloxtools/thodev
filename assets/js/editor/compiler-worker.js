const MAX_OUTPUT_CHARS = 1000000;
let outputChars = 0;

function sendOutput(chunk) {
  const value = typeof chunk === 'string' ? chunk : String(chunk ?? '');
  outputChars += value.length;
  if (outputChars > MAX_OUTPUT_CHARS) {
    postMessage({ type: 'error', message: 'Output exceeded the 1 MB console limit.' });
    close();
    return;
  }
  postMessage({ type: 'output', text: value });
}

async function runLua(source, version) {
  const runtimeModule = await import('https://cdn.jsdelivr.net/npm/omnilua@0.7.6/index.mjs');
  const { lua } = await runtimeModule.loadLuaRs(runtimeModule.luaRsWasmUrl, {
    version,
    onStdout: sendOutput
  });

  lua.setLimits({
    maxInstructions: 30000000,
    maxMemory: 64 * 1024 * 1024,
    strict: true
  });

  const result = lua.tryExec(source);
  if (!result.ok) {
    const limit = lua.lastTrip();
    const reason = limit === 'instructions'
      ? 'Instruction budget exceeded.'
      : limit === 'memory'
        ? 'Memory limit exceeded.'
        : (result.error || 'Lua runtime error.');
    throw new Error(reason);
  }
}

async function runLuau(source) {
  const { LuauState } = await import(
    'https://cdn.jsdelivr.net/gh/xNasuni/luau-web@32fe49f100dae9326ba7f11d3a477b820d153f23/dist/luauweb.min.js'
  );
  const state = await LuauState.createAsync({
    print: (...values) => sendOutput(values.map(String).join('\t')),
    warn: (...values) => sendOutput(values.map(String).join('\t'))
  });

  try {
    const execute = state.loadstring(source, 'thodev-output.luau', true);
    if (typeof execute !== 'function') {
      throw new Error(String(execute || 'Luau compilation failed.'));
    }
    await execute();
  } finally {
    state.destroy?.();
  }
}

self.onmessage = async event => {
  try {
    const data = event.data || {};
    if (typeof data.source !== 'string' || !data.source.length) {
      throw new Error('No obfuscated source was provided.');
    }
    if (data.source.length > 8 * 1024 * 1024) {
      throw new Error('Output is larger than the 8 MB browser compiler limit.');
    }

    if (/^5\.[1-5]$/.test(data.runtime)) await runLua(data.source, data.runtime);
    else if (data.runtime === 'luau') await runLuau(data.source);
    else if (data.runtime === 'luajit') throw new Error('LuaJIT is not available in this browser compiler yet.');
    else throw new Error('Unsupported compiler runtime.');

    postMessage({ type: 'done' });
  } catch (error) {
    postMessage({ type: 'error', message: error?.message || String(error) });
  }
};
