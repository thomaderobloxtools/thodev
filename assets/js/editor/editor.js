(() => {
  const $ = id => document.getElementById(id);
  const sampleCode = `-- Basic example for testing
local Stream = {}
Stream.__index = Stream

function Stream.new(initial)
    return setmetatable({ buffer = initial and { tostring(initial) } or {} }, Stream)
end

function Stream.__concat(self, value)
    table.insert(self.buffer, tostring(value))
    return self
end

function Stream:__call(separator)
    return table.concat(self.buffer, separator or "")
end

local function wordIterator(list)
    local index = 0
    return function()
        index = index + 1
        return list[index]
    end
end

local function buildPipeline(words)
    return coroutine.wrap(function()
        local pipeline = Stream.new()
        for word in wordIterator(words) do
            pipeline = pipeline .. word
            coroutine.yield(word)
        end
        coroutine.yield(pipeline(" ")) -- Gọi đối tượng như một hàm qua __call
    end)
end

local tokens = { "Obfuscation", "In", "thodev.site" }
local nextStep = buildPipeline(tokens)

local finalResult
while true do
    local output = nextStep()
    if not output then break end
    finalResult = output
end

print(finalResult)`;

  const state = {
    files: [{ id: makeId(), name: 'Untitled.lua', source: sampleCode, output: '', stats: null }],
    activeId: null,
    view: 'input',
    editor: null,
    monaco: null,
    fallback: false,
    suppressChange: false,
    contextFileId: null,
    renameFileId: null,
    toastTimer: 0,
    busy: false,
    maxSourceBytes: 256 * 1024
  };
  state.activeId = state.files[0].id;

  const elements = {
    fileTabs: $('file-tabs'),
    addFile: $('add-file-button'),
    obfuscate: $('obfuscate-button'),
    inputTab: $('input-tab'),
    outputTab: $('output-tab'),
    outputActions: $('output-actions'),
    editorContainer: $('editor-container'),
    fallback: $('editor-fallback'),
    emptyState: $('empty-state'),
    outputPlaceholder: $('output-placeholder'),
    contextMenu: $('context-menu'),
    renameModal: $('rename-modal'),
    renameForm: $('rename-form'),
    renameInput: $('rename-input'),
    renameError: $('rename-error'),
    progressOverlay: $('progress-overlay'),
    progressStage: $('progress-stage'),
    progressFill: $('progress-fill'),
    progressPercent: $('progress-percent'),
    toast: $('toast'),
    workspaceTitle: $('workspace-title'),
    workspaceStatus: $('workspace-status-text'),
    statusLanguage: $('status-language'),
    statusLines: $('status-lines'),
    statusSize: $('status-size'),
    outputStats: $('output-stats'),
    statTime: $('stat-time'),
    statInputSize: $('stat-input-size'),
    statOutputSize: $('stat-output-size')
  };

  function makeId() {
    return window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function activeFile() {
    return state.files.find(file => file.id === state.activeId) || null;
  }

  function formatSize(value) {
    const bytes = Math.max(0, Number(value) || 0);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 2 : 1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(value) {
    const ms = Math.max(0, Number(value) || 0);
    if (ms < 1000) return `${Math.round(ms)} ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(2)} s`;
    if (ms < 3600000) return `${Math.floor(ms / 60000)}m ${(Math.floor(ms / 1000) % 60).toString().padStart(2, '0')}s`;
    return `${(ms / 3600000).toFixed(2)} h`;
  }

  function byteLength(value) {
    return new TextEncoder().encode(String(value || '')).byteLength;
  }

  function showToast(message, isError = false) {
    elements.toast.textContent = message;
    elements.toast.classList.toggle('error', isError);
    elements.toast.classList.add('show');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => elements.toast.classList.remove('show'), 3200);
  }

  function updateStatus() {
    const file = activeFile();
    const text = file && state.view === 'output' ? file.output : file ? file.source : '';
    const language = file && file.name.toLowerCase().endsWith('.luau') ? 'Luau' : 'Lua';
    const lines = text ? text.split('\n').length : 1;
    elements.workspaceTitle.textContent = file ? file.name : 'No file open';
    elements.statusLanguage.textContent = language;
    elements.statusLines.textContent = `${lines} ${lines === 1 ? 'line' : 'lines'}`;
    elements.statusSize.textContent = formatSize(byteLength(text));
  }

  function setEditorValue(value, readOnly) {
    const text = String(value || '');
    state.suppressChange = true;
    if (state.editor) {
      state.editor.updateOptions({ readOnly: !!readOnly, domReadOnly: !!readOnly });
      const model = state.editor.getModel();
      if (model && model.getValue() !== text) model.setValue(text);
      if (model && state.monaco) {
        const file = activeFile();
        const language = file && file.name.toLowerCase().endsWith('.luau') ? 'luau' : 'lua';
        state.monaco.editor.setModelLanguage(model, language);
      }
    } else {
      elements.fallback.readOnly = !!readOnly;
      elements.fallback.value = text;
    }
    state.suppressChange = false;
    updateStatus();
  }

  function syncStage() {
    const file = activeFile();
    const isInput = state.view === 'input';
    const hasContent = !!file && (isInput || !!file.output);
    elements.emptyState.hidden = !!file;
    elements.outputPlaceholder.hidden = !file || isInput || !!file.output;
    elements.editorContainer.hidden = !hasContent || state.fallback;
    elements.fallback.hidden = !hasContent || !state.fallback;
    if (!file) {
      setEditorValue('', false);
    } else if (isInput) {
      setEditorValue(file.source, false);
    } else if (file.output) {
      setEditorValue(file.output, true);
    } else {
      setEditorValue('', true);
    }
    elements.outputStats.hidden = isInput || !file || !file.stats;
    if (file && file.stats) {
      elements.statTime.textContent = formatTime(file.stats.time);
      elements.statInputSize.textContent = formatSize(file.stats.inputBytes);
      elements.statOutputSize.textContent = formatSize(file.stats.outputBytes);
    }
    updateStatus();
  }

  function renderTabs() {
    elements.fileTabs.replaceChildren();
    for (const file of state.files) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = `file-tab${file.id === state.activeId ? ' active' : ''}`;
      tab.dataset.fileId = file.id;
      tab.disabled = state.busy;
      tab.title = file.name;
      const dot = document.createElement('span');
      dot.className = 'file-tab-dot';
      const name = document.createElement('span');
      name.className = 'file-tab-name';
      name.textContent = file.name;
      tab.append(dot, name);
      tab.addEventListener('click', () => {
        state.activeId = file.id;
        state.view = 'input';
        render();
      });
      tab.addEventListener('contextmenu', event => {
        event.preventDefault();
        if (!state.busy) openContextMenu(file.id, event.clientX, event.clientY);
      });
      elements.fileTabs.append(tab);
    }
    elements.addFile.disabled = state.files.length >= 50 || state.busy;
  }

  function renderToolbar() {
    const inputMode = state.view === 'input';
    elements.fileTabs.hidden = !inputMode;
    elements.addFile.hidden = !inputMode;
    elements.outputActions.hidden = inputMode;
    elements.inputTab.classList.toggle('active', inputMode);
    elements.outputTab.classList.toggle('active', !inputMode);
    elements.inputTab.setAttribute('aria-selected', String(inputMode));
    elements.outputTab.setAttribute('aria-selected', String(!inputMode));
    const file = activeFile();
    $('copy-output').disabled = !file || !file.output;
    $('download-output').disabled = !file || !file.output;
    $('reobfuscate-output').disabled = !file || !file.source.trim() || state.busy;
    elements.obfuscate.disabled = state.busy || !file || !file.source.trim();
  }

  function render() {
    renderTabs();
    renderToolbar();
    syncStage();
  }

  function setView(view) {
    state.view = view === 'output' ? 'output' : 'input';
    closeContextMenu();
    render();
  }

  function uniqueFileName() {
    let index = 1;
    let name = 'Untitled.lua';
    const names = new Set(state.files.map(file => file.name.toLowerCase()));
    while (names.has(name.toLowerCase())) {
      index += 1;
      name = `Untitled ${index}.lua`;
    }
    return name;
  }

  function createFile() {
    if (state.files.length >= 50) {
      showToast('Bạn đã đạt giới hạn 50 file.', true);
      return;
    }
    const file = { id: makeId(), name: uniqueFileName(), source: '', output: '', stats: null };
    state.files.push(file);
    state.activeId = file.id;
    state.view = 'input';
    render();
    if (state.editor) state.editor.focus();
    else elements.fallback.focus();
  }

  function openContextMenu(fileId, x, y) {
    state.contextFileId = fileId;
    const left = Math.min(x, window.innerWidth - 154);
    const top = Math.min(y, window.innerHeight - 82);
    elements.contextMenu.style.left = `${Math.max(6, left)}px`;
    elements.contextMenu.style.top = `${Math.max(6, top)}px`;
    elements.contextMenu.hidden = false;
  }

  function closeContextMenu() {
    elements.contextMenu.hidden = true;
    state.contextFileId = null;
  }

  function openRenameDialog() {
    const file = state.files.find(item => item.id === state.contextFileId);
    if (!file) return;
    state.renameFileId = file.id;
    closeContextMenu();
    elements.renameInput.value = file.name;
    elements.renameError.hidden = true;
    elements.renameModal.hidden = false;
    window.setTimeout(() => {
      elements.renameInput.focus();
      elements.renameInput.select();
    }, 0);
  }

  function closeRenameDialog() {
    elements.renameModal.hidden = true;
    state.renameFileId = null;
  }

  function normalizeFileName(value) {
    let name = String(value || '').trim();
    if (!name) return null;
    if (/[\\/<>:"|?*]/.test(name) || name === '.' || name === '..') return null;
    if (!/\.(lua|luau)$/i.test(name)) name += '.lua';
    if (name.length > 64) return null;
    return name;
  }

  function renameActiveContextFile(value) {
    const file = state.files.find(item => item.id === state.renameFileId);
    if (!file) return false;
    const name = normalizeFileName(value);
    if (!name) {
      elements.renameError.textContent = 'Tên file không hợp lệ. Chỉ hỗ trợ .lua hoặc .luau.';
      elements.renameError.hidden = false;
      return false;
    }
    const duplicate = state.files.some(item => item.id !== file.id && item.name.toLowerCase() === name.toLowerCase());
    if (duplicate) {
      elements.renameError.textContent = 'Tên file này đã được sử dụng.';
      elements.renameError.hidden = false;
      return false;
    }
    file.name = name;
    closeRenameDialog();
    render();
    return true;
  }

  function deleteContextFile() {
    const fileId = state.contextFileId;
    const index = state.files.findIndex(item => item.id === fileId);
    if (index < 0) return;
    state.files.splice(index, 1);
    if (state.activeId === fileId) {
      const next = state.files[Math.min(index, state.files.length - 1)] || null;
      state.activeId = next ? next.id : null;
      state.view = 'input';
    }
    closeContextMenu();
    render();
  }

  function setProgress(value, stage) {
    const progress = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    elements.progressFill.style.width = `${progress}%`;
    elements.progressPercent.textContent = `${progress}%`;
    if (stage) elements.progressStage.textContent = stage;
  }

  function showProgress() {
    elements.progressOverlay.hidden = false;
    setProgress(0, 'Preparing source');
    elements.workspaceStatus.textContent = 'Obfuscating';
  }

  function hideProgress() {
    elements.progressOverlay.hidden = true;
    elements.workspaceStatus.textContent = 'Ready';
  }

  async function consumeEventStream(response, onEvent) {
    if (!response.body) throw new Error('Backend không trả về luồng tiến trình.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const result = await reader.read();
      buffer += decoder.decode(result.value || new Uint8Array(), { stream: !result.done });
      buffer = buffer.replace(/\r\n/g, '\n');
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = parseEventBlock(block);
        if (event) await onEvent(event.name, event.data);
      }
      if (result.done) break;
    }
    if (buffer.trim()) {
      const event = parseEventBlock(buffer);
      if (event) await onEvent(event.name, event.data);
    }
  }

  function parseEventBlock(block) {
    let name = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (!data.length) return null;
    try {
      return { name, data: JSON.parse(data.join('\n')) };
    } catch {
      return { name, data: { error: 'Backend gửi dữ liệu tiến trình không hợp lệ.' } };
    }
  }

  async function runObfuscation() {
    const file = activeFile();
    if (!file || !file.source.trim() || state.busy) {
      if (!file) showToast('Hãy tạo hoặc mở một file trước.', true);
      else if (!file.source.trim()) showToast('Source đang trống.', true);
      return;
    }
    const inputBytes = byteLength(file.source);
    const limitText = $('source-limit').textContent;
    if (inputBytes > state.maxSourceBytes) {
      showToast(`Source vượt giới hạn hiện tại (${limitText}).`, true);
      return;
    }

    closeContextMenu();
    state.busy = true;
    renderToolbar();
    showProgress();
    const startedAt = performance.now();
    let completed = false;
    let failure = null;

    try {
      const response = await fetch('/api/obfuscate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: file.source, language: file.name.toLowerCase().endsWith('.luau') ? 'luau' : 'auto' })
      });

      if (!response.ok) {
        let payload = {};
        try { payload = await response.json(); } catch {}
        throw new Error(payload.error || `Request failed (${response.status}).`);
      }

      await consumeEventStream(response, async (event, data) => {
        if (event === 'queued') {
          elements.progressStage.textContent = data.position > 1 ? `Waiting in queue · position ${data.position}` : 'Starting worker';
        } else if (event === 'progress') {
          setProgress(data.progress, data.stage);
        } else if (event === 'error') {
          failure = new Error(data.error || 'Obfuscation failed.');
          if (data.line) failure.message += ` (line ${data.line}, col ${data.column || 1})`;
        } else if (event === 'result') {
          const current = state.files.find(item => item.id === file.id);
          if (!current) throw new Error('File đã bị xóa trong khi đang xử lý.');
          current.output = String(data.output || '');
          current.stats = {
            time: Number(data.processingMs) || performance.now() - startedAt,
            inputBytes: Number(data.sourceBytes) || inputBytes,
            outputBytes: Number(data.outputBytes) || byteLength(data.output)
          };
          completed = true;
          setProgress(100, 'Completed');
        }
      });

      if (failure) throw failure;
      if (!completed) throw new Error('Backend kết thúc nhưng không trả kết quả obfuscate.');
      state.activeId = file.id;
      state.view = 'output';
      render();
      showToast('Obfuscation completed successfully.');
    } catch (error) {
      showToast(error?.message || 'Không thể obfuscate source.', true);
    } finally {
      state.busy = false;
      window.setTimeout(hideProgress, completed ? 220 : 0);
      renderToolbar();
    }
  }

  async function copyOutput() {
    const file = activeFile();
    if (!file || !file.output) return;
    try {
      await navigator.clipboard.writeText(file.output);
      showToast('Output copied to clipboard.');
    } catch {
      const temporary = document.createElement('textarea');
      temporary.value = file.output;
      temporary.style.position = 'fixed';
      temporary.style.opacity = '0';
      document.body.appendChild(temporary);
      temporary.select();
      const copied = document.execCommand('copy');
      temporary.remove();
      showToast(copied ? 'Output copied to clipboard.' : 'Không thể copy output.', !copied);
    }
  }

  function downloadOutput() {
    const file = activeFile();
    if (!file || !file.output) return;
    const base = file.name.replace(/\.(lua|luau)$/i, '');
    const blob = new Blob([file.output], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${base}.obfuscated.lua`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function registerLanguage(monaco, id, isLuau) {
    monaco.languages.register({ id });
    const keywords = ['and','break','do','else','elseif','end','false','for','function','if','in','local','nil','not','or','repeat','return','then','true','until','while'];
    if (isLuau) keywords.push('continue','type','export','typeof');
    const builtins = ['assert','collectgarbage','dofile','error','getmetatable','ipairs','load','loadfile','loadstring','next','pairs','pcall','print','rawequal','rawget','rawlen','rawset','select','setmetatable','tonumber','tostring','type','unpack','xpcall','game','workspace','script','task','warn','Instance','Vector3','CFrame','Color3','UDim2','Enum','math','string','table','coroutine','debug','os','utf8'];
    monaco.languages.setMonarchTokensProvider(id, {
      defaultToken: '',
      tokenPostfix: `.${id}`,
      keywords,
      builtins,
      operators: ['+','-','*','/','%','^','#','==','~=','<=','>=','<','>','=','..','...','+=','-=','*=','/=','%=','^=','..=','//','//=','::','->'],
      symbols: /[=><!~?:&|+\-*\/%\^#]+/,
      tokenizer: {
        root: [
          [/--\[\[/, 'comment', '@blockComment'],
          [/--.*$/, 'comment'],
          [/\[\[/, 'string', '@longString'],
          [/'/, 'string', '@singleString'],
          [/"/, 'string', '@doubleString'],
          [/[{}()[\]]/, '@brackets'],
          [/@symbols/, { cases: { '@operators': 'operator', '@default': '' } }],
          [/\d+\.\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?|\d+[eE][+-]?\d+|0[xX][0-9a-fA-F]+/, 'number'],
          [/[a-zA-Z_][\w]*/, { cases: { '@keywords': 'keyword', '@builtins': 'type.identifier', '@default': 'identifier' } }],
          [/[;,.]/, 'delimiter'],
          [/\s+/, 'white']
        ],
        blockComment: [[/--\]\]/, 'comment', '@pop'], [/./, 'comment']],
        longString: [[/\]\]/, 'string', '@pop'], [/./, 'string']],
        singleString: [[/[^\\']+/, 'string'], [/\\./, 'string.escape'], [/'/, 'string', '@pop']],
        doubleString: [[/[^\\"]+/, 'string'], [/\\./, 'string.escape'], [/"/, 'string', '@pop']]
      }
    });
  }

  function initializeMonaco() {
    if (!window.require) {
      activateFallback();
      return;
    }
    const base = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/';
    window.MonacoEnvironment = {
      getWorkerUrl() {
        const source = `self.MonacoEnvironment={baseUrl:'${base}'};importScripts('${base}vs/base/worker/workerMain.js');`;
        return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
      }
    };
    window.require.config({ paths: { vs: `${base}vs` } });
    window.require(['vs/editor/editor.main'], () => {
      state.monaco = window.monaco;
      registerLanguage(state.monaco, 'lua', false);
      registerLanguage(state.monaco, 'luau', true);
      state.monaco.editor.defineTheme('tdev-dark', {
        base: 'vs-dark',
        inherit: true,
        rules: [
          { token: 'keyword', foreground: '70B9F2' },
          { token: 'type.identifier', foreground: '75D8D1' },
          { token: 'string', foreground: 'A7D69A' },
          { token: 'string.escape', foreground: 'E4C17A' },
          { token: 'number', foreground: 'D9A7F2' },
          { token: 'comment', foreground: '657D96', fontStyle: 'italic' },
          { token: 'operator', foreground: '9BB8D2' }
        ],
        colors: {
          'editor.background': '#0A1421',
          'editor.foreground': '#D7E5F2',
          'editorLineNumber.foreground': '#4C647D',
          'editorLineNumber.activeForeground': '#9CB9D2',
          'editorCursor.foreground': '#62D1FF',
          'editor.selectionBackground': '#16456A88',
          'editor.lineHighlightBackground': '#122235',
          'editorIndentGuide.background1': '#1A2B3D',
          'editorIndentGuide.activeBackground1': '#31516B'
        }
      });
      state.editor = state.monaco.editor.create(elements.editorContainer, {
        value: '',
        language: 'lua',
        theme: 'tdev-dark',
        automaticLayout: true,
        fontFamily: 'JetBrains Mono, Consolas, monospace',
        fontSize: 12,
        lineHeight: 22,
        tabSize: 4,
        insertSpaces: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        cursorSmoothCaretAnimation: 'on',
        renderLineHighlight: 'line',
        renderWhitespace: 'selection',
        wordWrap: 'off',
        padding: { top: 17, bottom: 17 },
        bracketPairColorization: { enabled: true },
        guides: { bracketPairs: true, indentation: true },
        readOnly: false,
        domReadOnly: false
      });
      state.editor.onDidChangeModelContent(() => {
        if (state.suppressChange || state.view !== 'input') return;
        const file = activeFile();
        if (!file) return;
        file.source = state.editor.getValue();
        file.output = '';
        file.stats = null;
        updateStatus();
        renderToolbar();
      });
      state.fallback = false;
      render();
    }, () => activateFallback());
  }

  function activateFallback() {
    state.fallback = true;
    elements.editorContainer.hidden = true;
    elements.fallback.hidden = false;
    elements.fallback.addEventListener('input', () => {
      if (state.suppressChange || state.view !== 'input') return;
      const file = activeFile();
      if (!file) return;
      file.source = elements.fallback.value;
      file.output = '';
      file.stats = null;
      updateStatus();
      renderToolbar();
    });
    elements.fallback.addEventListener('keydown', event => {
      if (event.key !== 'Tab' || state.view !== 'input') return;
      event.preventDefault();
      const start = elements.fallback.selectionStart;
      const end = elements.fallback.selectionEnd;
      elements.fallback.setRangeText('    ', start, end, 'end');
      elements.fallback.dispatchEvent(new Event('input', { bubbles: true }));
    });
    render();
  }

  elements.addFile.addEventListener('click', createFile);
  $('empty-create-button').addEventListener('click', createFile);
  elements.obfuscate.addEventListener('click', runObfuscation);
  elements.inputTab.addEventListener('click', () => setView('input'));
  elements.outputTab.addEventListener('click', () => setView('output'));
  $('copy-output').addEventListener('click', copyOutput);
  $('download-output').addEventListener('click', downloadOutput);
  $('reobfuscate-output').addEventListener('click', runObfuscation);
  $('rename-file-button').addEventListener('click', openRenameDialog);
  $('delete-file-button').addEventListener('click', deleteContextFile);
  $('rename-close').addEventListener('click', closeRenameDialog);
  $('rename-cancel').addEventListener('click', closeRenameDialog);
  elements.renameForm.addEventListener('submit', event => {
    event.preventDefault();
    renameActiveContextFile(elements.renameInput.value);
  });
  elements.contextMenu.addEventListener('click', event => event.stopPropagation());
  elements.renameModal.addEventListener('click', event => {
    if (event.target === elements.renameModal) closeRenameDialog();
  });
  document.addEventListener('click', event => {
    if (!elements.contextMenu.hidden && !elements.contextMenu.contains(event.target)) closeContextMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      closeContextMenu();
      closeRenameDialog();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') event.preventDefault();
  });
  window.addEventListener('resize', closeContextMenu);

  const sourceLimit = 256 * 1024;
  $('source-limit').textContent = formatSize(sourceLimit);
  render();
  initializeMonaco();
  fetch('/api/health').then(response => response.ok ? response.json() : null).then(status => {
    if (!status || !status.ok) {
      elements.workspaceStatus.textContent = 'Backend offline';
      return;
    }
    state.maxSourceBytes = Math.max(32768, Number(status.maxSourceBytes) || state.maxSourceBytes);
    $('source-limit').textContent = formatSize(state.maxSourceBytes);
    elements.workspaceStatus.textContent = 'Ready';
  }).catch(() => {
    elements.workspaceStatus.textContent = 'Backend offline';
  });
})();
