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
    inputWordWrap: false,
    verificationResolve: null,
    verificationSiteKey: '',
    turnstileWidget: null,
    turnstileScriptPromise: null,
    maxSourceBytes: 20 * 1024 * 1024
  };
  state.activeId = state.files[0].id;

  const elements = {
    fileTabs: $('file-tabs'),
    addFile: $('add-file-button'),
    menuBar: $('menu-bar'),
    openFileInput: $('open-file-input'),
    editorStage: $('editor-stage'),
    verificationOverlay: $('verification-overlay'),
    verificationMessage: $('verification-message'),
    verificationWidget: $('turnstile-widget'),
    verificationRetry: $('verification-retry'),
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
    statusLanguage: $('status-language'),
    statusLines: $('status-lines'),
    statusSize: $('status-size'),
    outputStats: $('output-stats'),
    statTime: $('stat-time'),
    statInputSize: $('stat-input-size'),
    statOutputSize: $('stat-output-size'),
    compilerButton: $('compiler-output')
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

  function playTabRipple(button, event) {
    const rect = button.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'tab-ripple';
    ripple.style.left = `${event.clientX - rect.left}px`;
    ripple.style.top = `${event.clientY - rect.top}px`;
    button.appendChild(ripple);
    window.setTimeout(() => ripple.remove(), 650);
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
    const outputMode = state.view === 'output';
    state.suppressChange = true;
    elements.editorStage.classList.toggle('output-mode', outputMode);
    elements.fallback.classList.toggle('output-mode', outputMode);
    if (state.editor) {
      state.editor.updateOptions({
        readOnly: !!readOnly,
        domReadOnly: !!readOnly,
        wordWrap: outputMode || state.inputWordWrap ? 'on' : 'off',
        wrappingIndent: 'same',
        scrollBeyondLastColumn: outputMode ? 0 : 50,
        fontSize: outputMode ? 13 : 12
      });
      if (state.monaco) state.monaco.editor.setTheme(outputMode ? 'tdev-output' : 'tdev-dark');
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
    const existing = new Map(
      [...elements.fileTabs.querySelectorAll('.file-tab')].map(tab => [tab.dataset.fileId, tab])
    );

    for (const file of state.files) {
      let tab = existing.get(file.id);
      if (tab) {
        existing.delete(file.id);
      } else {
        tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'file-tab';
        tab.dataset.fileId = file.id;

        const name = document.createElement('span');
        name.className = 'file-tab-name';
        tab.append(name);

        tab.addEventListener('click', event => {
          playTabRipple(tab, event);
          state.activeId = tab.dataset.fileId;
          state.view = 'input';
          render();
        });
        tab.addEventListener('contextmenu', event => {
          event.preventDefault();
          if (!state.busy) openContextMenu(tab.dataset.fileId, event.clientX, event.clientY);
        });
      }

      tab.classList.toggle('active', file.id === state.activeId);
      tab.disabled = state.busy;
      tab.title = file.name;
      tab.querySelector('.file-tab-name').textContent = file.name;
      elements.fileTabs.insertBefore(tab, elements.addFile);
    }

    for (const staleTab of existing.values()) staleTab.remove();

    elements.fileTabs.append(elements.addFile);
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
    const wrapCheck = $('word-wrap-check');
    if (wrapCheck) wrapCheck.classList.toggle('active', state.inputWordWrap);
    elements.compilerButton.hidden = inputMode || !file || !file.output;
    window.__tdevCurrentOutput = file && file.output ? file.output : '';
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
    const activeTab = [...elements.fileTabs.querySelectorAll('.file-tab')].find(tab => tab.dataset.fileId === file.id);
    activeTab?.scrollIntoView({ block: 'nearest', inline: 'end' });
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

  function openWorkspaceDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('thodev-obf-workspace', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('sessions')) request.result.createObjectStore('sessions');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Không thể mở bộ nhớ workspace.'));
    });
  }

  async function saveWorkspace() {
    let database;
    try {
      database = await openWorkspaceDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction('sessions', 'readwrite');
        transaction.objectStore('sessions').put({
          files: state.files.map(file => ({ id: file.id, name: file.name, source: file.source, output: file.output, stats: file.stats })),
          activeId: state.activeId, view: state.view, savedAt: Date.now()
        }, 'current');
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error('Không thể lưu workspace.'));
        transaction.onabort = () => reject(transaction.error || new Error('Lưu workspace đã bị hủy.'));
      });
      showToast('File đã được lưu trong trình duyệt này.');
    } catch (error) {
      showToast(error?.message || 'Không thể lưu file trong trình duyệt.', true);
    } finally {
      database?.close();
    }
  }

  async function restoreWorkspace() {
    let database;
    try {
      database = await openWorkspaceDatabase();
      const saved = await new Promise((resolve, reject) => {
        const transaction = database.transaction('sessions', 'readonly');
        const request = transaction.objectStore('sessions').get('current');
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error('Không thể đọc workspace.'));
      });
      if (!saved || !Array.isArray(saved.files) || saved.files.length > 50) return;
      const restored = saved.files.filter(file =>
        file && typeof file.id === 'string' && typeof file.name === 'string' &&
        file.name.length <= 64 && typeof file.source === 'string' && typeof file.output === 'string'
      ).map(file => ({
        id: file.id, name: file.name, source: file.source, output: file.output,
        stats: file.stats && typeof file.stats === 'object' ? file.stats : null
      }));
      state.files = restored;
      state.activeId = restored.some(file => file.id === saved.activeId) ? saved.activeId : (restored[0]?.id || null);
      state.view = saved.view === 'output' ? 'output' : 'input';
      render();
    } catch {
      // Workspace restore is optional; the editor remains usable without browser storage.
    } finally {
      database?.close();
    }
  }

  function downloadCurrentFile() {
    const file = activeFile();
    if (!file) {
      showToast('Không có file để tải xuống.', true);
      return;
    }
    const useOutput = state.view === 'output' && !!file.output;
    const content = useOutput ? file.output : file.source;
    if (!content) {
      showToast('File đang trống.', true);
      return;
    }
    const base = file.name.replace(/\.(lua|luau)$/i, '');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = useOutput ? `${base}.obfuscated.lua` : file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function openLocalFile(event) {
    const picked = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!picked) return;
    if (state.files.length >= 50) {
      showToast('Bạn đã đạt giới hạn 50 file.', true);
      return;
    }
    if (picked.size > state.maxSourceBytes) {
      showToast(`File vượt giới hạn ${formatSize(state.maxSourceBytes)}.`, true);
      return;
    }
    try {
      const source = await picked.text();
      let name = normalizeFileName(picked.name) || 'Untitled.lua';
      if (state.files.some(file => file.name.toLowerCase() === name.toLowerCase())) {
        const base = name.replace(/\.(lua|luau)$/i, '');
        const extension = /\.luau$/i.test(name) ? '.luau' : '.lua';
        let index = 2;
        while (state.files.some(file => file.name.toLowerCase() === `${base} ${index}${extension}`.toLowerCase())) index += 1;
        name = `${base} ${index}${extension}`;
      }
      const file = { id: makeId(), name, source, output: '', stats: null };
      state.files.push(file);
      state.activeId = file.id;
      state.view = 'input';
      render();
      const activeTab = [...elements.fileTabs.querySelectorAll('.file-tab')].find(tab => tab.dataset.fileId === file.id);
      activeTab?.scrollIntoView({ block: 'nearest', inline: 'end' });
      showToast('Đã mở ' + name + '.');
    } catch {
      showToast('Không thể đọc file đã chọn.', true);
    }
  }

  function renderRecentFiles() {
    const recent = $('recent-files-menu');
    recent.replaceChildren();
    const files = state.files.slice().reverse().slice(0, 8);
    if (!files.length) {
      const empty = document.createElement('button');
      empty.type = 'button';
      empty.textContent = 'No recent files';
      empty.disabled = true;
      recent.append(empty);
      return;
    }
    for (const file of files) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = 'activate-file';
      button.dataset.fileId = file.id;
      button.textContent = file.name;
      recent.append(button);
    }
  }

  function closeMenus() {
    for (const trigger of elements.menuBar.querySelectorAll('[data-menu-trigger]')) trigger.setAttribute('aria-expanded', 'false');
    for (const menu of elements.menuBar.querySelectorAll('.menu-dropdown')) menu.hidden = true;
    $('recent-files-menu').hidden = true;
  }

  function toggleMenu(name, trigger) {
    const menu = $('menu-' + name);
    const shouldOpen = menu.hidden;
    closeMenus();
    if (shouldOpen) {
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
    }
  }

  async function handleMenuAction(action, fileId = '') {
    if (action === 'open-recent') {
      renderRecentFiles();
      $('recent-files-menu').hidden = !$('recent-files-menu').hidden;
      return;
    }
    closeMenus();
    if (action === 'new-file') createFile();
    else if (action === 'open-file') elements.openFileInput.click();
    else if (action === 'save-file') await saveWorkspace();
    else if (action === 'download-file') downloadCurrentFile();
    else if (action === 'copy-output') await copyOutput();
    else if (action === 'toggle-wrap') {
      state.inputWordWrap = !state.inputWordWrap;
      renderToolbar();
      if (state.view === 'input') syncStage();
    } else if (action === 'clear-output') {
      const file = activeFile();
      if (file) {
        file.output = '';
        file.stats = null;
        state.view = 'output';
        render();
      }
    } else if (action === 'reset-file') {
      const file = activeFile();
      if (file && window.confirm('Xóa source và output của file hiện tại?')) {
        file.source = '';
        file.output = '';
        file.stats = null;
        state.view = 'input';
        render();
      }
    } else if (action === 'activate-file') {
      const file = state.files.find(item => item.id === fileId);
      if (file) {
        state.activeId = file.id;
        state.view = 'input';
        render();
      }
    }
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
  }

  function hideProgress() {
    elements.progressOverlay.hidden = true;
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

  async function loadTurnstileScript() {
    if (window.turnstile) return;
    if (state.turnstileScriptPromise) return state.turnstileScriptPromise;
    state.turnstileScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Không tải được dịch vụ xác minh. Hãy thử lại.'));
      document.head.appendChild(script);
    }).catch(error => {
      state.turnstileScriptPromise = null;
      throw error;
    });
    return state.turnstileScriptPromise;
  }

  async function mountTurnstileChallenge() {
    elements.verificationMessage.textContent = 'Verifying...';
    elements.verificationRetry.hidden = true;
    try {
      await loadTurnstileScript();
      if (state.turnstileWidget !== null && window.turnstile) {
        window.turnstile.remove(state.turnstileWidget);
        state.turnstileWidget = null;
      }
      elements.verificationWidget.replaceChildren();
      state.turnstileWidget = window.turnstile.render(elements.verificationWidget, {
        sitekey: state.verificationSiteKey,
        action: 'thodev_obfuscate',
        theme: 'dark',
        callback: async token => {
          elements.verificationMessage.textContent = 'Verifying...';
          try {
            const response = await fetch('/api/turnstile-verify', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token })
            });
            let result = {};
            try { result = await response.json(); } catch {}
            if (!response.ok || !result.ok) throw new Error(result.error || 'Xác minh chưa thành công.');
            elements.verificationOverlay.hidden = true;
            elements.verificationWidget.replaceChildren();
            if (state.turnstileWidget !== null) window.turnstile.remove(state.turnstileWidget);
            state.turnstileWidget = null;
            const resolve = state.verificationResolve;
            state.verificationResolve = null;
            if (resolve) resolve();
          } catch (error) {
            elements.verificationMessage.textContent = 'Verification failed. Please try again.';
            showToast(error?.message || 'Xác minh thất bại.', true);
            if (state.turnstileWidget !== null) window.turnstile.reset(state.turnstileWidget);
          }
        },
        'expired-callback': () => {
          elements.verificationMessage.textContent = 'Verification expired. Please try again.';
        },
        'error-callback': () => {
          elements.verificationMessage.textContent = 'Verification could not be completed. Retry the check.';
          elements.verificationRetry.hidden = false;
          return true;
        }
      });
    } catch (error) {
      elements.verificationMessage.textContent = error?.message || 'Verification is temporarily unavailable.';
      elements.verificationRetry.hidden = false;
    }
  }

  async function ensureHumanVerification() {
    const response = await fetch('/api/turnstile-config', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    });
    let config = {};
    try { config = await response.json(); } catch {}
    if (!response.ok || !config.enabled || !config.siteKey) {
      throw new Error(config.error || 'Máy chủ chưa cấu hình xác minh bảo mật.');
    }
    if (config.verified) return;

    elements.verificationOverlay.hidden = false;
    elements.verificationMessage.textContent = 'Verifying...';
    state.verificationSiteKey = config.siteKey;
    await new Promise(resolve => {
      state.verificationResolve = resolve;
      void mountTurnstileChallenge();
    });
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
    let completed = false;

    try {
      await ensureHumanVerification();
      showProgress();
      const startedAt = performance.now();
      const requestBody = JSON.stringify({
        source: file.source,
        language: file.name.toLowerCase().endsWith('.luau') ? 'luau' : 'auto'
      });
      let response = await fetch('/api/obfuscate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: requestBody
      });

      if (!response.ok) {
        let payload = {};
        try { payload = await response.json(); } catch {}
        if (response.status === 403 && payload.code === 'verification_required') {
          await ensureHumanVerification();
          response = await fetch('/api/obfuscate', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: requestBody
          });
        } else {
          throw new Error(payload.error || `Request failed (${response.status}).`);
        }
      }
      if (!response.ok) {
        let payload = {};
        try { payload = await response.json(); } catch {}
        throw new Error(payload.error || `Request failed (${response.status}).`);
      }

      let failure = null;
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
      const editorTheme = {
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
      };
      state.monaco.editor.defineTheme('tdev-dark', editorTheme);
      state.monaco.editor.defineTheme('tdev-output', {
        ...editorTheme,
        colors: { ...editorTheme.colors, 'editor.background': '#000000' }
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
        smoothScrolling: false,
        cursorBlinking: 'blink',
        cursorSmoothCaretAnimation: 'off',
        renderLineHighlight: 'none',
        renderWhitespace: 'none',
        largeFileOptimizations: true,
        maxTokenizationLineLength: 20000,
        wordWrap: 'off',
        padding: { top: 17, bottom: 17 },
        bracketPairColorization: { enabled: true },
        guides: { bracketPairs: true, indentation: true },
        readOnly: false,
        domReadOnly: false
      });
      state.editor.onMouseDown(mouseEvent => {
        const browserEvent = mouseEvent.event && mouseEvent.event.browserEvent;
        const contentTarget = state.monaco.editor.MouseTargetType.CONTENT_TEXT;
        if (state.view === 'output' && browserEvent && browserEvent.button === 0 && browserEvent.detail === 1 && mouseEvent.target && mouseEvent.target.type === contentTarget) {
          mouseEvent.event.preventDefault();
        }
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

  elements.menuBar.addEventListener('click', event => {
    const trigger = event.target.closest('[data-menu-trigger]');
    if (trigger) {
      toggleMenu(trigger.dataset.menuTrigger, trigger);
      return;
    }
    const action = event.target.closest('[data-action]');
    if (action) void handleMenuAction(action.dataset.action, action.dataset.fileId || '');
  });
  elements.openFileInput.addEventListener('change', openLocalFile);
  elements.verificationRetry.addEventListener('click', () => {
    if (state.turnstileWidget !== null && window.turnstile) {
      elements.verificationRetry.hidden = true;
      elements.verificationMessage.textContent = 'Verifying...';
      window.turnstile.reset(state.turnstileWidget);
    } else {
      state.turnstileScriptPromise = null;
      void mountTurnstileChallenge();
    }
  });
  elements.addFile.addEventListener('click', createFile);
  $('empty-create-button').addEventListener('click', createFile);
  elements.obfuscate.addEventListener('click', runObfuscation);
  elements.inputTab.addEventListener('click', event => {
    playTabRipple(elements.inputTab, event);
    setView('input');
  });
  elements.outputTab.addEventListener('click', event => {
    playTabRipple(elements.outputTab, event);
    setView('output');
  });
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
    if (!elements.menuBar.contains(event.target)) closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (!elements.verificationOverlay.hidden) {
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      closeContextMenu();
      closeRenameDialog();
      closeMenus();
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'n' && !event.shiftKey) {
      event.preventDefault();
      createFile();
    } else if (key === 'o' && !event.shiftKey) {
      event.preventDefault();
      elements.openFileInput.click();
    } else if (key === 's' && event.shiftKey) {
      event.preventDefault();
      downloadCurrentFile();
    } else if (key === 's') {
      event.preventDefault();
      void saveWorkspace();
    }
  });
  window.addEventListener('resize', closeContextMenu);

  const sourceLimit = 20 * 1024 * 1024;
  $('source-limit').textContent = formatSize(sourceLimit);
  render();
  initializeMonaco();
  void restoreWorkspace();
  fetch('/api/health').then(response => response.ok ? response.json() : null).then(status => {
    if (!status || !status.ok) return;
    state.maxSourceBytes = Math.max(32768, Number(status.maxSourceBytes) || state.maxSourceBytes);
    $('source-limit').textContent = formatSize(state.maxSourceBytes);
  }).catch(() => {});
})();
