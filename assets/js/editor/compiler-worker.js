const MAX_OUTPUT_CHARS = 1000000;
let outputChars = 0;

function sendOutput(values) {
  const text = values.map(value => {
    if (value === null || value === undefined) return 'nil';
    if (typeof value === 'object') {
      try { return JSON.stringify(value); } catch { return String(value); }
    }
    return String(value);
  }).join('\t');

  outputChars += text.length;
  if (outputChars > MAX_OUTPUT_CHARS) {
    postMessage({ type: 'error', message: 'Output exceeded the 1 MB console limit.' });
    close();
    return;
  }
  postMessage({ type: 'output', text });
}

async function runLua(source, version) {
  const packageName = version === '5.1'
    ? 'wasmoon-lua5.1@1.18.13'
    : 'wasmoon@1.16.0';
  const { LuaFactory } = await import('https://esm.sh/' + packageName);
  const factory = new LuaFactory();
  const lua = await factory.createEngine();

  try {
    lua.global.set('print', (...values) => sendOutput(values));
    lua.global.set('warn', (...values) => sendOutput(values));
    await lua.doString(source);
  } finally {
    lua.global.close();
  }
}

async function runLuau(source) {
  const { LuauState } = await import(
    'https://cdn.jsdelivr.net/gh/xNasuni/luau-web@v1.5.1/dist/luauweb.min.js'
  );
  const state = await LuauState.createAsync({
    print: (...values) => sendOutput(values),
    warn: (...values) => sendOutput(values)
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

    if (data.runtime === 'lua51') await runLua(data.source, '5.1');
    else if (data.runtime === 'lua54') await runLua(data.source, '5.4');
    else if (data.runtime === 'luau') await runLuau(data.source);
    else throw new Error('This runtime is not available in the browser compiler.');

    postMessage({ type: 'done' });
  } catch (error) {
    postMessage({ type: 'error', message: error?.message || String(error) });
  }
};
