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
        coroutine.yield(table.concat(pipeline.buffer, " "))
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
    files: [],
    activeId: null,
    workspaceReady: false,
    view: 'input',
    editor: null,
    monaco: null,
    fallback: false,
    fallbackInitialized: false,
    suppressChange: false,
    contextFileId: null,
    renameFileId: null,
    renameMode: 'rename',
    renameOriginalExtension: '.lua',
    renameExtensionTouched: false,
    rawLinkDeleteTarget: null,
    rawLinkDeleteAll: false,
    rawLinkDeleteBusy: false,
    toastTimer: 0,
    busy: false,
    inputWordWrap: false,
    rawLinkQuota: null,
    rawLinkQuotaLoading: true,
    rawLinkQuotaError: '',
    rawLinkQuotaTimer: null,
    rawLinkCreating: false,
    rawLinkUrl: '',
    rawLinkPending: null,
    rawLinkVerificationWidget: null,
    rawLinkCopyTimer: 0,
    rawLinkLoaderCopyTimer: 0,
    verificationResolve: null,
    verificationSiteKey: '',
    turnstileWidget: null,
    turnstileScriptPromise: null,
    maxSourceBytes: 20 * 1024 * 1024,
    syntaxMode: 'auto',
    warningPoints: true,
    errorPoints: true,
    diagnosticsWorker: null,
    diagnosticsTimer: 0,
    diagnosticsSequence: 0,
    diagnosticsFileId: null,
    diagnostics: [],
    diagnosticDecorations: []
  };
  state.activeId = null;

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
    renameExtension: $('rename-extension'),
    renameExtensionPicker: $('rename-extension-picker'),
    renameExtensionTrigger: $('rename-extension-trigger'),
    renameExtensionCurrent: $('rename-extension-current'),
    renameExtensionMenu: $('rename-extension-menu'),
    renameError: $('rename-error'),
    resetConfirmModal: $('reset-confirm-modal'),
    resetConfirmClose: $('reset-confirm-close'),
    resetConfirmCancel: $('reset-confirm-cancel'),
    resetConfirmAccept: $('reset-confirm-accept'),
    generateRawLink: $('generate-raw-link'),
    rawLinkCount: $('raw-link-count'),
    rawLinkHistoryButton: $('raw-link-history-button'),
    rawLinkHistoryOverlay: $('raw-link-history-overlay'),
    rawLinkHistoryList: $('raw-link-history-list'),
    rawLinkHistoryCount: $('raw-link-history-count'),
    rawLinkHistoryRefresh: $('raw-link-history-refresh'),
    rawLinkHistoryDeleteAll: $('raw-link-history-delete-all'),
    rawLinkHistoryClose: $('raw-link-history-close'),
    rawLinkDeleteOverlay: $('raw-link-delete-overlay'),
    rawLinkDeleteTitle: $('raw-link-delete-title'),
    rawLinkDeleteMessage: $('raw-link-delete-message'),
    rawLinkDeleteCancel: $('raw-link-delete-cancel'),
    rawLinkDeleteConfirm: $('raw-link-delete-confirm'),
    rawLinkDuplicateOverlay: $('raw-link-duplicate-overlay'),
    rawLinkDuplicateUrl: $('raw-link-duplicate-url'),
    rawLinkDuplicateOpen: $('raw-link-duplicate-open'),
    rawLinkDuplicateDate: $('raw-link-duplicate-date'),
    rawLinkDuplicateCancel: $('raw-link-duplicate-cancel'),
    rawLinkDuplicateConfirm: $('raw-link-duplicate-confirm'),
    rawLinkVerificationOverlay: $('raw-link-verification-overlay'),
    rawLinkVerificationMessage: $('raw-link-verification-message'),
    rawLinkTurnstileWidget: $('raw-link-turnstile-widget'),
    rawLinkVerificationRetry: $('raw-link-verification-retry'),
    rawLinkVerificationCancel: $('raw-link-verification-cancel'),
    rawLinkLoaderChoiceOverlay: $('raw-link-loader-choice-overlay'),
    rawLinkLoaderSkip: $('raw-link-loader-skip'),
    rawLinkLoaderContinue: $('raw-link-loader-continue'),
    rawLinkLoaderResult: $('raw-link-loader-result'),
    rawLinkLoaderCode: $('raw-link-loader-code'),
    copyRawLinkLoader: $('copy-raw-link-loader'),
    rawLinkOverlay: $('raw-link-overlay'),
    rawLinkModalMark: $('raw-link-modal-mark'),
    rawLinkTitle: $('raw-link-title'),
    rawLinkMessage: $('raw-link-message'),
    rawLinkSpinner: $('raw-link-spinner'),
    rawLinkResult: $('raw-link-result'),
    rawLinkUrl: $('raw-link-url'),
    rawLinkCopyStatus: $('raw-link-copy-status'),
    rawLinkLoaderCopyStatus: $('raw-link-loader-copy-status'),
    openRawLink: $('open-raw-link'),
    copyRawLink: $('copy-raw-link'),
    rawLinkClose: $('raw-link-close'),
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
    compilerButton: $('compiler-output'),
    syntaxTools: $('syntax-tools'),
    syntaxMode: $('syntax-mode'),
    syntaxPicker: $('syntax-picker'),
    syntaxPickerTrigger: $('syntax-picker-trigger'),
    syntaxPickerMenu: $('syntax-picker-menu'),
    syntaxModeCurrent: $('syntax-mode-current'),
    diagnosticsStatus: $('diagnostics-status'),
    sidebarToggle: $('sidebar-toggle'),
    appLayout: document.querySelector('.app-layout')
  };

  function makeId() {
    return window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function activeFile() {
    return state.files.find(file => file.id === state.activeId) || null;
  }

  function createSampleWorkspaceFile() {
    const file = { id: makeId(), name: 'Untitled.lua', source: sampleCode, output: '', stats: null };
    state.files = [file];
    state.activeId = file.id;
    state.view = 'input';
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

  function normalizeNotice(message) {
    const text = String(message || 'An unexpected error occurred.');
    if (/[À-ỹ]/.test(text)) {
      const location = text.match(/\(line \d+,\s*col \d+\)/i);
      return 'The source could not be processed. Check the reported line and column.' + (location ? ' ' + location[0] : '');
    }
    return text;
  }

  function showToast(message, isError = false) {
    elements.toast.textContent = normalizeNotice(message);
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

  function getDiagnosticMode() {
    // Keep "auto" intact so the diagnostics worker can detect Lua 5.1–5.5
    // and still switch to Luau automatically for .luau files.
    return state.syntaxMode;
  }

  function clearDiagnostics() {
    state.diagnostics = [];
    state.diagnosticsFileId = null;
    if (state.editor && state.monaco) {
      const model = state.editor.getModel();
      if (model) state.monaco.editor.setModelMarkers(model, 'thodev-diagnostics', []);
      state.diagnosticDecorations = state.editor.deltaDecorations(state.diagnosticDecorations, []);
    }
    elements.diagnosticsStatus.textContent = 'Syntax check';
  }

  function applyDiagnostics() {
    if (!state.editor || !state.monaco || state.view !== 'input') return;
    const file = activeFile();
    if (!file || state.diagnosticsFileId !== file.id) return;
    const visible = state.diagnostics.filter(item =>
      item.kind === 'error' ? state.errorPoints : state.warningPoints
    );
    const model = state.editor.getModel();
    if (!model) return;

    const markers = visible.map(item => ({
      severity: item.kind === 'error'
        ? state.monaco.MarkerSeverity.Error
        : state.monaco.MarkerSeverity.Warning,
      message: item.message,
      source: 'thodev',
      startLineNumber: item.line,
      startColumn: item.column,
      endLineNumber: item.line,
      endColumn: Math.max(item.column + 1, item.endColumn || item.column + 1)
    }));
    state.monaco.editor.setModelMarkers(model, 'thodev-diagnostics', markers);

    const decorations = visible.map(item => ({
      range: new state.monaco.Range(item.line, 1, item.line, 1),
      options: {
        glyphMarginClassName: item.kind === 'error' ? 'tdev-error-glyph' : 'tdev-warning-glyph',
        glyphMarginHoverMessage: [{ value: item.message }],
        hoverMessage: [{ value: item.message }]
      }
    }));
    state.diagnosticDecorations = state.editor.deltaDecorations(state.diagnosticDecorations, decorations);
    elements.diagnosticsStatus.textContent = visible.length
      ? visible.length + (visible.length === 1 ? ' issue' : ' issues')
      : 'No issues';
  }

  function ensureDiagnosticsWorker() {
    if (state.diagnosticsWorker) return state.diagnosticsWorker;
    const worker = new Worker('/assets/js/editor/diagnostics-worker.20261226-runtime-audit.js', {
      type: 'module',
      name: 'thodev-syntax-checker'
    });
    worker.addEventListener('message', event => {
      const data = event.data || {};
      if (data.type !== 'result' || data.sequence !== state.diagnosticsSequence) return;
      if (data.fileId !== state.activeId || state.view !== 'input') return;
      state.diagnosticsFileId = data.fileId;
      state.diagnostics = Array.isArray(data.diagnostics) ? data.diagnostics : [];
      elements.diagnosticsStatus.textContent = 'Checked · ' + data.mode;
      applyDiagnostics();
    });
    worker.addEventListener('error', () => {
      elements.diagnosticsStatus.textContent = 'Diagnostics unavailable';
      worker.terminate();
      if (state.diagnosticsWorker === worker) state.diagnosticsWorker = null;
    });
    state.diagnosticsWorker = worker;
    return worker;
  }

  function scheduleDiagnostics() {
    window.clearTimeout(state.diagnosticsTimer);
    const file = activeFile();
    if (state.view !== 'input' || !file) {
      clearDiagnostics();
      return;
    }

    const sequence = ++state.diagnosticsSequence;
    const source = file.source;
    const mode = getDiagnosticMode(file);
    const fileId = file.id;
    state.diagnosticsFileId = fileId;
    state.diagnostics = [];
    applyDiagnostics();
    elements.diagnosticsStatus.textContent = 'Checking...';

    state.diagnosticsTimer = window.setTimeout(() => {
      try {
        ensureDiagnosticsWorker().postMessage({ fileId, fileName: file.name, sequence, mode, source });
      } catch {
        elements.diagnosticsStatus.textContent = 'Diagnostics unavailable';
      }
    }, 550);
  }

  function closeSyntaxPicker() {
    if (!elements.syntaxPickerMenu || !elements.syntaxPickerTrigger) return;
    elements.syntaxPickerMenu.hidden = true;
    elements.syntaxPickerTrigger.setAttribute('aria-expanded', 'false');
  }

  function setSyntaxPickerOpen(open) {
    if (!elements.syntaxPickerMenu || !elements.syntaxPickerTrigger) return;
    elements.syntaxPickerMenu.hidden = !open;
    elements.syntaxPickerTrigger.setAttribute('aria-expanded', String(open));
    if (open) {
      const selected = elements.syntaxPickerMenu.querySelector('[aria-selected="true"]');
      selected?.focus();
    }
  }

  function selectSyntaxMode(mode) {
    const supported = ['auto', '5.1', '5.2', '5.3', '5.4', '5.5', 'luau'];
    if (!supported.includes(mode)) return;
    elements.syntaxMode.value = mode;
    elements.syntaxMode.dispatchEvent(new Event('change', { bubbles: true }));
    closeSyntaxPicker();
    elements.syntaxPickerTrigger.focus();
  }

  function updateDiagnosticToggle(button) {
    const kind = button.dataset.diagnosticToggle;
    if (kind === 'warning') state.warningPoints = !state.warningPoints;
    else if (kind === 'error') state.errorPoints = !state.errorPoints;
    const enabled = kind === 'warning' ? state.warningPoints : state.errorPoints;
    button.classList.toggle('active', enabled);
    button.setAttribute('aria-pressed', String(enabled));
    applyDiagnostics();
  }

  function setSidebarCollapsed(collapsed) {
    const next = Boolean(collapsed);
    elements.appLayout?.classList.toggle('sidebar-collapsed', next);
    elements.sidebarToggle.textContent = next ? '›' : '‹';
    elements.sidebarToggle.setAttribute('aria-expanded', String(!next));
    elements.sidebarToggle.setAttribute('aria-label', next ? 'Expand sidebar' : 'Collapse sidebar');
    elements.sidebarToggle.title = next ? 'Expand sidebar' : 'Collapse sidebar';
    elements.sidebarToggle.dataset.collapsed = String(next);
    const sidebar = elements.sidebarToggle.closest('.sidebar');
    if (sidebar) sidebar.dataset.collapsed = String(next);
    requestAnimationFrame(() => { if (state.editor) state.editor.layout(); });
  }

  // Keep sidebar behavior in the editor bundle so one local script owns its state.
  elements.sidebarToggle.addEventListener('click', event => {
    event.preventDefault();
    setSidebarCollapsed(elements.sidebarToggle.dataset.collapsed !== 'true');
    window.dispatchEvent(new Event('resize'));
    window.setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
  });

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
    elements.addFile.disabled = state.files.length >= 50 || state.busy || !state.workspaceReady;
    const newFileCommand = document.querySelector('[data-action="new-file"]');
    const openFileCommand = document.querySelector('[data-action="open-file"]');
    if (newFileCommand) newFileCommand.disabled = !state.workspaceReady || state.files.length >= 50 || state.busy;
    if (openFileCommand) openFileCommand.disabled = !state.workspaceReady || state.busy;
    elements.openFileInput.disabled = !state.workspaceReady || state.busy;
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
    elements.obfuscate.disabled = !state.workspaceReady || state.busy || !file || !file.source.trim();
    const wrapCheck = $('word-wrap-check');
    if (wrapCheck) wrapCheck.classList.toggle('active', state.inputWordWrap);
    elements.syntaxTools.hidden = !inputMode;
    elements.compilerButton.hidden = inputMode || !file || !file.output;
    window.__tdevCurrentOutput = file && file.output ? file.output : '';
    updateRawLinkControls();
  }

  function render() {
    renderTabs();
    renderToolbar();
    syncStage();
    if (state.view === 'input') scheduleDiagnostics();
    else clearDiagnostics();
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
    if (!state.workspaceReady) return;
    if (state.files.length >= 50) {
      showToast('You have reached the 50-file limit.', true);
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

  function syncExtensionPicker() {
    if (!elements.renameExtension || !elements.renameExtensionCurrent || !elements.renameExtensionMenu) return;
    const selected = elements.renameExtension.value || '.lua';
    elements.renameExtensionCurrent.textContent = selected;
    elements.renameExtensionMenu.querySelectorAll('[data-rename-extension]').forEach(option => {
      const active = option.dataset.renameExtension === selected;
      option.classList.toggle('selected', active);
      option.setAttribute('aria-selected', String(active));
    });
  }

  function closeExtensionPicker() {
    if (!elements.renameExtensionMenu || !elements.renameExtensionTrigger) return;
    elements.renameExtensionMenu.hidden = true;
    elements.renameExtensionTrigger.setAttribute('aria-expanded', 'false');
  }

  function showFileNameDialog(file, title) {
    if (!file) return;
    state.renameFileId = file.id;
    state.renameMode = title === 'Name file' ? 'name' : 'rename';
    const extension = file.name.match(/\.(lua|luau|txt)$/i);
    state.renameOriginalExtension = extension ? extension[0].toLowerCase() : '.lua';
    state.renameExtensionTouched = false;
    closeContextMenu();
    closeExtensionPicker();
    elements.renameInput.value = file.name.replace(/(?:\.(?:lua|luau|txt))+$/i, '');
    elements.renameInput.readOnly = title === 'Name file';
    const nameLabel = elements.renameForm.querySelector('label[for="rename-input"]');
    if (nameLabel) nameLabel.textContent = title === 'Name file' ? 'Current file name' : 'File name';
    elements.renameModal.classList.toggle('extension-only', title === 'Name file');
    elements.renameExtension.value = state.renameOriginalExtension;
    syncExtensionPicker();
    $('rename-title').textContent = title;
    elements.renameError.hidden = true;
    elements.renameModal.hidden = false;
    window.setTimeout(() => {
      if (elements.renameInput.readOnly) elements.renameExtensionTrigger.focus();
      else {
        elements.renameInput.focus();
        elements.renameInput.select();
      }
    }, 0);
  }

  function openRenameDialog() {
    const file = state.files.find(item => item.id === state.contextFileId);
    showFileNameDialog(file, 'Rename file');
  }

  function openNameFileDialog() {
    const file = activeFile();
    if (!file) {
      showToast('Create or open a file first.', true);
      return;
    }
    showFileNameDialog(file, 'Name file');
  }

  function closeRenameDialog() {
    elements.renameModal.hidden = true;
    closeExtensionPicker();
    elements.renameInput.readOnly = false;
    elements.renameModal.classList.remove('extension-only');
    const nameLabel = elements.renameForm.querySelector('label[for="rename-input"]');
    if (nameLabel) nameLabel.textContent = 'File name';
    state.renameFileId = null;
    state.renameMode = 'rename';
    state.renameOriginalExtension = '.lua';
    state.renameExtensionTouched = false;
  }

  function normalizeFileName(value) {
    let name = String(value || '').trim();
    if (!name) return null;
    if (/[\\/<>:"|?*]/.test(name) || name === '.' || name === '..') return null;
    const extensionMatch = name.match(/(?:\.(?:lua|luau|txt))+$/i);
    if (extensionMatch) {
      const extensions = extensionMatch[0].match(/\.(?:lua|luau|txt)/ig) || [];
      const finalExtension = extensions[extensions.length - 1] || '.lua';
      name = name.slice(0, extensionMatch.index) + finalExtension.toLowerCase();
    } else {
      name += '.lua';
    }
    if (name.length > 64) return null;
    return name;
  }

  function renameActiveContextFile(value) {
    const file = state.files.find(item => item.id === state.renameFileId);
    if (!file) return false;
    const name = normalizeFileName(value);
    if (!name) {
      elements.renameError.textContent = 'Invalid file name. Only .lua, .txt and .luau files are supported.';
      elements.renameError.hidden = false;
      return false;
    }
    const duplicate = state.files.some(item => item.id !== file.id && item.name.toLowerCase() === name.toLowerCase());
    if (duplicate) {
      elements.renameError.textContent = 'This file name is already in use.';
      elements.renameError.hidden = false;
      return false;
    }
    file.name = name;
    closeRenameDialog();
    render();
    return true;
  }

  async function deleteContextFile() {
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
    await saveWorkspace(false);
    render();
  }

  function openWorkspaceDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('thodev-obf-workspace', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('sessions')) request.result.createObjectStore('sessions');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open workspace storage.'));
    });
  }

  async function saveWorkspace(showNotice = true) {
    let database;
    try {
      database = await openWorkspaceDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction('sessions', 'readwrite');
        transaction.objectStore('sessions').put({
          files: state.files.map(file => ({ id: file.id, name: file.name, source: file.source })),
          activeId: state.activeId, savedAt: Date.now()
        }, 'current');
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error('Could not save the workspace.'));
        transaction.onabort = () => reject(transaction.error || new Error('Workspace saving was cancelled.'));
      });
      if (showNotice) showToast('Input files saved in this browser.');
    } catch (error) {
      if (showNotice) showToast(error?.message || 'Could not save files in this browser.', true);
    } finally {
      database?.close();
    }
  }

  async function restoreWorkspace() {
    let database;
    let saved = null;
    try {
      database = await openWorkspaceDatabase();
      saved = await new Promise((resolve, reject) => {
        const transaction = database.transaction('sessions', 'readonly');
        const request = transaction.objectStore('sessions').get('current');
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error('Could not read workspace.'));
      });
      if (saved && Array.isArray(saved.files) && saved.files.length <= 50) {
        const restored = saved.files.filter(file =>
          file && typeof file.id === 'string' && typeof file.name === 'string' &&
          file.name.length <= 64 && typeof file.source === 'string'
        ).map(file => ({
          id: file.id, name: file.name, source: file.source, output: '', stats: null
        }));
        state.files = restored;
        state.activeId = restored.some(file => file.id === saved.activeId) ? saved.activeId : (restored[0]?.id || null);
      } else if (!saved) {
        // A genuinely new browser workspace gets the example once. A saved empty
        // workspace is intentional and must never be repopulated with this sample.
        createSampleWorkspaceFile();
      } else {
        state.files = [];
        state.activeId = null;
      }
      state.view = 'input';
      // Persist the first-run sample before showing it or enabling actions.
      // This prevents a quick delete/rename from racing the initial write.
      if (!saved) await saveWorkspace(false);
      state.workspaceReady = true;
      render();
    } catch {
      // Storage can be unavailable in private/restricted browser contexts.
      if (!state.workspaceReady) {
        if (!state.files.length) createSampleWorkspaceFile();
        state.workspaceReady = true;
        render();
      }
    } finally {
      database?.close();
    }
  }

  function downloadCurrentFile() {
    const file = activeFile();
    if (!file) {
      showToast('There is no file to download.', true);
      return;
    }
    const useOutput = state.view === 'output' && !!file.output;
    const content = useOutput ? file.output : file.source;
    if (!content) {
      showToast('The file is empty.', true);
      return;
    }
    const base = file.name.replace(/\.(lua|luau|txt)$/i, '');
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
      showToast('You have reached the 50-file limit.', true);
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
        const base = name.replace(/\.(lua|luau|txt)$/i, '');
        const extension = (name.match(/\.(lua|luau|txt)$/i) || ['.lua'])[0].toLowerCase();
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
      showToast('Opened ' + name + '.');
    } catch {
      showToast('Could not read the selected file.', true);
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

  function openResetConfirm() { if (!activeFile()) return; elements.resetConfirmModal.hidden = false; elements.resetConfirmCancel.focus(); }
  function closeResetConfirm() { elements.resetConfirmModal.hidden = true; }
  function confirmResetCurrentFile() {
    const file = activeFile();
    closeResetConfirm();
    if (!file) return;
    file.source = ''; file.output = ''; file.stats = null; state.view = 'input'; render();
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
    else if (action === 'name-file') openNameFileDialog();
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
      openResetConfirm();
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
    if (!response.body) throw new Error('The server did not return a progress stream.');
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
      script.onerror = () => reject(new Error('Could not load the verification service. Please try again.'));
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
            if (!response.ok || !result.ok) throw new Error(result.error || 'Verification was unsuccessful.');
            elements.verificationOverlay.hidden = true;
            elements.verificationWidget.replaceChildren();
            if (state.turnstileWidget !== null) window.turnstile.remove(state.turnstileWidget);
            state.turnstileWidget = null;
            const resolve = state.verificationResolve;
            state.verificationResolve = null;
            if (resolve) resolve();
          } catch (error) {
            elements.verificationMessage.textContent = 'Verification failed. Please try again.';
            showToast(error?.message || 'Verification failed.', true);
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

  async function requestInvisibleTurnstileToken(action) {
    const response = await fetch('/api/turnstile-config', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    });
    let config = {};
    try { config = await response.json(); } catch {}
    if (!response.ok || !config.enabled || !config.siteKey) {
      throw new Error(config.error || 'Cloudflare verification is not configured.');
    }

    await loadTurnstileScript();
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:2147483000;pointer-events:auto;background:transparent;border:0;';
    document.body.appendChild(host);
    let widgetId = null;
    let timeoutId = 0;

    try {
      return await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error, token) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          if (error) reject(error);
          else if (token) resolve(token);
          else reject(new Error('Cloudflare did not return a verification token.'));
        };
        timeoutId = window.setTimeout(
          () => finish(new Error('Cloudflare verification timed out. Please retry.')),
          25000
        );
        try {
          widgetId = window.turnstile.render(host, {
            sitekey: config.siteKey,
            action,
            theme: 'auto',
            execution: 'execute',
            appearance: 'interaction-only',
            callback: token => finish(null, token),
            'expired-callback': () => finish(new Error('Cloudflare verification expired. Please retry.')),
            'error-callback': () => finish(new Error('Cloudflare verification could not be completed.'))
          });
          window.turnstile.execute(widgetId);
        } catch (error) {
          finish(error instanceof Error ? error : new Error('Cloudflare verification could not start.'));
        }
      });
    } finally {
      window.clearTimeout(timeoutId);
      if (widgetId !== null && window.turnstile) {
        try { window.turnstile.remove(widgetId); } catch {}
      }
      host.remove();
    }
  }

  async function ensureHumanVerification() {
    return requestInvisibleTurnstileToken('thodev_obfuscate');
  }

  async function runObfuscation() {
    const file = activeFile();
    if (!file || !file.source.trim() || state.busy) {
      if (!file) showToast('Create or open a file first.', true);
      else if (!file.source.trim()) showToast('The source is empty.', true);
      return;
    }
    const inputBytes = byteLength(file.source);
    const limitText = $('source-limit').textContent;
    if (inputBytes > state.maxSourceBytes) {
      showToast('Source exceeds the current size limit (' + limitText + ').', true);
      return;
    }

    closeContextMenu();
    state.busy = true;
    renderToolbar();
    let completed = false;

    try {
      let verificationToken = await ensureHumanVerification();
      showProgress();
      const startedAt = performance.now();
      const requestBody = JSON.stringify({
        source: file.source,
        language: file.name.toLowerCase().endsWith('.luau') ? 'luau' : 'auto'
      });
      const sendRequest = token => fetch('/api/obfuscate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Turnstile-Token': token
        },
        body: requestBody
      });
      let response = await sendRequest(verificationToken);

      if (!response.ok) {
        let payload = {};
        try { payload = await response.json(); } catch {}
        if (response.status === 403 &&
            ['verification_required', 'verification_failed'].includes(payload.code)) {
          verificationToken = await ensureHumanVerification();
          response = await sendRequest(verificationToken);
        } else {
          throw new Error(payload.error || 'Request failed (' + response.status + ').');
        }
      }
      if (!response.ok) {
        let payload = {};
        try { payload = await response.json(); } catch {}
        throw new Error(payload.error || 'Request failed (' + response.status + ').');
      }

      let failure = null;
      await consumeEventStream(response, async (event, data) => {
        if (event === 'queued') {
          elements.progressStage.textContent = data.position > 1
            ? 'Waiting in queue · position ' + data.position
            : 'Starting worker';
        } else if (event === 'progress') {
          setProgress(data.progress, data.stage);
        } else if (event === 'error') {
          failure = new Error(data.error || 'Obfuscation failed.');
          if (data.line) failure.message += ' (line ' + data.line + ', col ' + (data.column || 1) + ')';
        } else if (event === 'result') {
          const current = state.files.find(item => item.id === file.id);
          if (!current) throw new Error('The file was deleted while the request was running.');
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
      if (!completed) throw new Error('The server finished without returning an obfuscated result.');
      state.activeId = file.id;
      state.view = 'output';
      render();
      showToast('Obfuscation completed successfully.');
    } catch (error) {
      showToast(error?.message || 'Could not obfuscate the source.', true);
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
      showToast(copied ? 'Output copied to clipboard.' : 'Could not copy the output.', !copied);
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

  function updateRawLinkControls() {
    const file = activeFile();
    const quota = state.rawLinkQuota;
    const hasOutput = state.view === 'output' && !!file && !!file.output;
    if (elements.generateRawLink) {
      elements.generateRawLink.disabled = state.rawLinkQuotaLoading || state.rawLinkCreating ||
        !hasOutput || !quota;
    }
    if (elements.rawLinkCount) {
      elements.rawLinkCount.textContent = quota
        ? String(quota.remaining) + '/' + String(quota.limit || 100)
        : (state.rawLinkQuotaLoading ? '…/100' : '—/100');
    }
  }

  async function loadRawLinkQuota() {
    state.rawLinkQuotaLoading = true;
    state.rawLinkQuotaError = '';
    updateRawLinkControls();
    try {
      const response = await fetch('/api/paste-link/quota', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });
      let payload = {};
      try { payload = await response.json(); } catch {}
      if (!response.ok) throw new Error(payload.error || 'Could not load your raw link quota.');
      state.rawLinkQuota = payload;
    } catch (error) {
      state.rawLinkQuota = null;
      state.rawLinkQuotaError = error?.message || 'Raw link quota is temporarily unavailable.';
    } finally {
      state.rawLinkQuotaLoading = false;
      updateRawLinkControls();
      scheduleRawLinkQuotaRefresh();
    }
  }

  function scheduleRawLinkQuotaRefresh() {
    window.clearTimeout(state.rawLinkQuotaTimer);
    state.rawLinkQuotaTimer = null;
    const resetAt = Number(state.rawLinkQuota?.resetAt);
    if (!Number.isSafeInteger(resetAt) || resetAt <= Date.now()) return;
    const delay = Math.min(Math.max(250, resetAt - Date.now() + 300), 2147483647);
    state.rawLinkQuotaTimer = window.setTimeout(() => {
      state.rawLinkQuotaTimer = null;
      void loadRawLinkQuota();
    }, delay);
  }

  function showRawLinkModal(mode, message = '') {
    elements.rawLinkOverlay.hidden = false;
    elements.rawLinkResult.hidden = true;
    elements.rawLinkLoaderResult.hidden = true;
    elements.rawLinkSpinner.hidden = mode !== 'loading';
    elements.rawLinkClose.hidden = mode === 'loading';
    elements.rawLinkModalMark?.classList.toggle('error', mode === 'error');
    elements.rawLinkTitle.textContent = mode === 'loading'
      ? 'Generating raw link...'
      : mode === 'success'
        ? 'Raw link created'
        : 'Could not generate raw link';
    elements.rawLinkMessage.textContent = message || (mode === 'loading'
      ? 'Sending the exact obfuscated output to Pastefy.'
      : mode === 'success'
        ? 'Your output is now available as a direct raw URL.'
        : 'The request could not be completed. Your quota was not used if Pastefy did not create a paste.');
  }

  function closeRawLinkModal() {
    if (state.rawLinkCreating) return;
    elements.rawLinkOverlay.hidden = true;
  }

  async function fingerprintOutput(value) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function generateRawLink() {
    const file = activeFile();
    if (!file || !file.output || state.view !== 'output' || state.rawLinkCreating) return;
    if (!state.rawLinkQuota) {
      showToast('Your raw-link capacity is loading. Please retry in a moment.', true);
      await loadRawLinkQuota();
      return;
    }
    if (Number(state.rawLinkQuota.remaining) <= 0) {
      showToast('Your raw-link history is full (100/100). Delete saved links before creating another.', true);
      openRawLinkHistory();
      return;
    }

    state.rawLinkCreating = true;
    state.rawLinkUrl = '';
    state.rawLinkPending = {
      fileId: file.id,
      output: String(file.output),
      title: file.name.replace(/\.(lua|luau|txt)$/i, '') + '.obfuscated.lua',
      hash: '',
      allowDuplicate: false
    };
    updateRawLinkControls();

    try {
      state.rawLinkPending.hash = await fingerprintOutput(state.rawLinkPending.output);
      const response = await fetch('/api/paste-link/quota?hash=' + encodeURIComponent(state.rawLinkPending.hash), {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });
      let payload = {};
      try { payload = await response.json(); } catch {}
      if (!response.ok) throw new Error(payload.error || 'Could not check your raw-link history.');
      if (payload.duplicate) {
        state.rawLinkCreating = false;
        updateRawLinkControls();
        showRawLinkDuplicate(payload.duplicate);
        return;
      }
      await beginRawLinkVerification(false);
    } catch (error) {
      state.rawLinkCreating = false;
      state.rawLinkPending = null;
      updateRawLinkControls();
      showToast(error?.message || 'Could not prepare the raw-link request.', true);
    }
  }

  function isSafeRawLink(value) {
    try {
      const url = new URL(String(value || ''));
      return url.protocol === 'https:' && url.hostname === 'pastefy.app' &&
        !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith('/raw');
    } catch {
      return false;
    }
  }

  function showRawLinkDuplicate(previous) {
    if (!state.rawLinkPending || !previous || !isSafeRawLink(previous.url)) return;
    elements.rawLinkDuplicateUrl.value = previous.url;
    elements.rawLinkDuplicateOpen.href = previous.url;
    elements.rawLinkDuplicateDate.textContent = Number(previous.createdAt)
      ? 'Created: ' + new Date(Number(previous.createdAt)).toLocaleString()
      : '';
    elements.rawLinkDuplicateOverlay.hidden = false;
  }

  function closeRawLinkDuplicate() {
    elements.rawLinkDuplicateOverlay.hidden = true;
    state.rawLinkPending = null;
  }

  async function beginRawLinkVerification(allowDuplicate) {
    if (!state.rawLinkPending) return;
    state.rawLinkPending.allowDuplicate = allowDuplicate === true;
    state.rawLinkCreating = true;
    updateRawLinkControls();

    try {
      const token = await requestInvisibleTurnstileToken('thodev_raw_link');
      const pending = state.rawLinkPending;
      if (!pending) return;
      pending.turnstileToken = token;
      closeRawLinkVerification(false);
      if (pending.allowDuplicate) {
        void submitRawLink(pending, token, false);
        return;
      }
      elements.rawLinkLoaderChoiceOverlay.hidden = false;
      elements.rawLinkLoaderSkip.focus();
    } catch (error) {
      closeRawLinkVerification(true);
      showToast(error?.message || 'Cloudflare verification is temporarily unavailable.', true);
    }
  }

  function closeRawLinkVerification(cancel = false) {
    if (state.rawLinkVerificationWidget !== null && window.turnstile) {
      try { window.turnstile.remove(state.rawLinkVerificationWidget); } catch {}
    }
    state.rawLinkVerificationWidget = null;
    elements.rawLinkTurnstileWidget.replaceChildren();
    elements.rawLinkVerificationOverlay.hidden = true;
    if (cancel) {
      state.rawLinkCreating = false;
      state.rawLinkPending = null;
      updateRawLinkControls();
    }
  }

  function resolveRawLinkLoaderChoice(includeLoader) {
    const pending = state.rawLinkPending;
    const token = pending?.turnstileToken;
    elements.rawLinkLoaderChoiceOverlay.hidden = true;
    if (!pending || !token) { state.rawLinkCreating = false; state.rawLinkPending = null; updateRawLinkControls(); return; }
    void submitRawLink(pending, token, includeLoader === true);
  }
  async function submitRawLink(pending, token, includeLoader = false) {
    pending.includeLoader = includeLoader === true;
    showRawLinkModal('loading');
    elements.rawLinkClose.hidden = true;

    try {
      const response = await fetch('/api/paste-link/create', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
          'X-Paste-Title': encodeURIComponent(pending.title),
          'X-Turnstile-Token': token,
          'X-Allow-Duplicate': pending.allowDuplicate ? 'true' : 'false'
        },
        body: pending.output
      });
      let payload = {};
      try { payload = await response.json(); } catch {}
      if (payload.quota) state.rawLinkQuota = payload.quota;

      if (response.status === 409 && payload.code === 'duplicate_output' && payload.previous) {
        elements.rawLinkOverlay.hidden = true;
        state.rawLinkCreating = false;
        state.rawLinkPending = pending;
        updateRawLinkControls();
        showRawLinkDuplicate(payload.previous);
        return;
      }
      if (!response.ok || !payload.ok || typeof payload.url !== 'string' || !isSafeRawLink(payload.url)) {
        throw new Error(payload.error || 'Pastefy did not return a valid raw link.');
      }

      state.rawLinkUrl = payload.url;
      state.rawLinkPending = null;
      elements.rawLinkUrl.value = payload.url;
      elements.rawLinkLoaderCode.value = pending.includeLoader ? `loadstring(game:HttpGet("${payload.url}"))()` : '';
      elements.rawLinkLoaderResult.hidden = !pending.includeLoader;
      elements.openRawLink.href = payload.url;
      elements.openRawLink.hidden = false;
      elements.rawLinkResult.hidden = false;
      elements.rawLinkSpinner.hidden = true;
      elements.rawLinkClose.hidden = false;
      elements.rawLinkTitle.textContent = 'Raw link created';
      elements.rawLinkMessage.textContent = 'Your output is now available as a direct raw URL.';
      showToast('Raw link created successfully.');
    } catch (error) {
      elements.rawLinkSpinner.hidden = true;
      elements.rawLinkResult.hidden = true;
      elements.rawLinkClose.hidden = false;
      elements.rawLinkTitle.textContent = 'Could not generate raw link';
      elements.rawLinkMessage.textContent = error?.message || 'The request failed. Please try again.';
    } finally {
      state.rawLinkCreating = false;
      updateRawLinkControls();
      scheduleRawLinkQuotaRefresh();
    }
  }

  function showRawLinkCopyStatus(message, isError = false) {
    elements.rawLinkCopyStatus.textContent = message;
    elements.rawLinkCopyStatus.classList.toggle('error', isError);
    elements.rawLinkCopyStatus.classList.add('visible');
    window.clearTimeout(state.rawLinkCopyTimer);
    state.rawLinkCopyTimer = window.setTimeout(() => {
      elements.rawLinkCopyStatus.classList.remove('visible');
      window.setTimeout(() => {
        if (!elements.rawLinkCopyStatus.classList.contains('visible')) {
          elements.rawLinkCopyStatus.textContent = '';
        }
      }, 260);
    }, 2000);
  }

  function showRawLinkLoaderCopyStatus(message, isError = false) {
    elements.rawLinkLoaderCopyStatus.textContent = message;
    elements.rawLinkLoaderCopyStatus.classList.toggle('error', isError);
    elements.rawLinkLoaderCopyStatus.classList.add('visible');
    window.clearTimeout(state.rawLinkLoaderCopyTimer);
    state.rawLinkLoaderCopyTimer = window.setTimeout(() => {
      elements.rawLinkLoaderCopyStatus.classList.remove('visible');
      window.setTimeout(() => {
        if (!elements.rawLinkLoaderCopyStatus.classList.contains('visible')) {
          elements.rawLinkLoaderCopyStatus.textContent = '';
        }
      }, 260);
    }, 2000);
  }

  async function copyRawLink() {
    const value = state.rawLinkUrl || elements.rawLinkUrl.value;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      showRawLinkCopyStatus('Copied');
    } catch {
      elements.rawLinkUrl.focus();
      elements.rawLinkUrl.select();
      const copied = document.execCommand('copy');
      showRawLinkCopyStatus(copied ? 'Copied' : 'Copy failed', !copied);
    }
  }

  async function writeClipboardText(value) {
    const text = String(value || '');
    if (!text) return false;
    try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; } } catch {}
    const temporary = document.createElement('textarea');
    temporary.value = text; temporary.setAttribute('readonly', ''); temporary.style.position = 'fixed'; temporary.style.left = '-9999px'; temporary.style.opacity = '0';
    document.body.appendChild(temporary); temporary.select();
    let copied = false; try { copied = document.execCommand('copy'); } catch {}
    temporary.remove(); return copied;
  }
  async function copyRawLinkLoader() {
    const copied = await writeClipboardText(elements.rawLinkLoaderCode.value);
    showRawLinkLoaderCopyStatus(copied ? 'Loader copied' : 'Copy failed', !copied);
    if (copied) { elements.copyRawLinkLoader.dataset.copied = 'true'; window.setTimeout(() => delete elements.copyRawLinkLoader.dataset.copied, 1800); }
  }
  async function loadRawLinkHistory() {
    elements.rawLinkHistoryCount.textContent = 'Loading history...';
    elements.rawLinkHistoryList.replaceChildren();
    elements.rawLinkHistoryDeleteAll.disabled = true;
    try {
      const response = await fetch('/api/paste-link/quota?history=1', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });
      let payload = {};
      try { payload = await response.json(); } catch {}
      if (!response.ok || !Array.isArray(payload.items)) {
        throw new Error(payload.error || 'Could not load raw-link history.');
      }
      const items = payload.items.filter(item =>
        item && isSafeRawLink(item.url) && /^[A-Za-z0-9_-]{4,80}$/.test(String(item.pasteId || ''))
      );
      if (payload.quota) state.rawLinkQuota = payload.quota;
      elements.rawLinkHistoryCount.textContent = items.length
        ? String(items.length) + '/100 saved links'
        : 'No saved links yet';
      elements.rawLinkHistoryDeleteAll.disabled = items.length === 0 || state.rawLinkDeleteBusy;
      updateRawLinkControls();

      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'raw-link-history-empty';
        empty.textContent = 'Raw links you create will appear here.';
        elements.rawLinkHistoryList.appendChild(empty);
        return;
      }

      for (const item of items) {
        const row = document.createElement('article');
        row.className = 'raw-link-history-item';
        row.dataset.pasteId = item.pasteId;
        const head = document.createElement('div');
        head.className = 'raw-link-history-head';
        const meta = document.createElement('div');
        meta.className = 'raw-link-history-meta';
        const title = document.createElement('strong');
        title.textContent = String(item.title || 'obfuscated.lua');
        const date = document.createElement('span');
        date.textContent = Number(item.createdAt) ? new Date(Number(item.createdAt)).toLocaleString() : '';
        meta.append(title, date);

        const link = document.createElement('a');
        link.className = 'raw-link-history-open';
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Open';

        const remove = document.createElement('button');
        remove.className = 'raw-link-history-delete';
        remove.type = 'button';
        remove.title = 'Delete raw link';
        remove.setAttribute('aria-label', 'Delete raw link');
        remove.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v5m4-5v5"/></svg>';
        remove.addEventListener('click', () => openRawLinkDeleteConfirm(item.pasteId));
        head.append(meta, link, remove);

        const urlRow = document.createElement('div');
        urlRow.className = 'raw-link-history-url-row';
        const urlText = document.createElement('code');
        urlText.className = 'raw-link-history-url';
        urlText.textContent = item.url;
        const copy = document.createElement('button');
        copy.className = 'raw-link-history-copy';
        copy.type = 'button';
        copy.title = 'Copy raw URL';
        copy.setAttribute('aria-label', 'Copy raw URL');
        copy.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>';
        copy.addEventListener('click', async () => {
          const copied = await writeClipboardText(item.url);
          copy.dataset.copied = copied ? 'true' : 'false';
          copy.title = copied ? 'Copied' : 'Copy failed';
          copy.setAttribute('aria-label', copy.title);
          if (copied) window.setTimeout(() => {
            delete copy.dataset.copied;
            copy.title = 'Copy raw URL';
            copy.setAttribute('aria-label', 'Copy raw URL');
          }, 1800);
        });
        urlRow.append(urlText, copy);
        row.append(head, urlRow);
        elements.rawLinkHistoryList.appendChild(row);
      }
    } catch (error) {
      elements.rawLinkHistoryCount.textContent = 'History unavailable';
      const notice = document.createElement('p');
      notice.className = 'raw-link-history-empty error';
      notice.textContent = error?.message || 'Could not load raw-link history.';
      elements.rawLinkHistoryList.appendChild(notice);
    }
  }

  function openRawLinkDeleteConfirm(pasteId = null) {
    state.rawLinkDeleteAll = pasteId === null;
    state.rawLinkDeleteTarget = state.rawLinkDeleteAll ? null : String(pasteId);
    elements.rawLinkDeleteTitle.textContent = state.rawLinkDeleteAll ? 'Delete all raw links?' : 'Delete this raw link?';
    elements.rawLinkDeleteMessage.textContent = state.rawLinkDeleteAll
      ? 'This will delete every saved Pastefy link from your history. The action cannot be undone.'
      : 'This will delete the selected Pastefy link from your account and free one history slot.';
    elements.rawLinkDeleteConfirm.textContent = state.rawLinkDeleteAll ? 'Delete all links' : 'Delete link';
    elements.rawLinkDeleteConfirm.disabled = false;
    elements.rawLinkDeleteOverlay.hidden = false;
  }

  function closeRawLinkDeleteConfirm() {
    elements.rawLinkDeleteOverlay.hidden = true;
    state.rawLinkDeleteTarget = null;
    state.rawLinkDeleteAll = false;
    state.rawLinkDeleteBusy = false;
    elements.rawLinkDeleteConfirm.disabled = false;
  }

  async function confirmRawLinkDelete() {
    if (state.rawLinkDeleteBusy || (!state.rawLinkDeleteAll && !state.rawLinkDeleteTarget)) return;
    const deleteAll = state.rawLinkDeleteAll;
    const targetId = state.rawLinkDeleteTarget;
    state.rawLinkDeleteBusy = true;
    elements.rawLinkDeleteConfirm.disabled = true;
    elements.rawLinkDeleteConfirm.textContent = 'Deleting...';
    try {
      const token = await requestInvisibleTurnstileToken('thodev_raw_link');
      const response = await fetch('/api/paste-link/delete', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Turnstile-Token': token
        },
        body: JSON.stringify(deleteAll ? { all: true } : { pasteId: targetId })
      });
      let payload = {};
      try { payload = await response.json(); } catch {}
      if (!response.ok) throw new Error(payload.error || 'Could not delete the selected raw link.');
      if (payload.quota) state.rawLinkQuota = payload.quota;
      const deleted = Number(payload.deleted) || 0;
      const failed = Number(payload.failed) || 0;
      closeRawLinkDeleteConfirm();
      await Promise.all([loadRawLinkHistory(), loadRawLinkQuota()]);
      showToast(failed
        ? 'Deleted ' + deleted + ' link(s). ' + failed + ' could not be deleted.'
        : 'Deleted ' + deleted + ' raw link(s).');
    } catch (error) {
      state.rawLinkDeleteBusy = false;
      elements.rawLinkDeleteConfirm.disabled = false;
      elements.rawLinkDeleteConfirm.textContent = deleteAll ? 'Delete all links' : 'Delete link';
      showToast(error?.message || 'Could not delete the raw link.', true);
    }
  }

  function openRawLinkHistory() {
    elements.rawLinkHistoryOverlay.hidden = false;
    void loadRawLinkHistory();
  }

  function closeRawLinkHistory() {
    elements.rawLinkHistoryOverlay.hidden = true;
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
    if (typeof window.require !== 'function') {
      elements.diagnosticsStatus.textContent = 'Basic editor mode';
      return;
    }

    const base = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/';
    window.MonacoEnvironment = {
      getWorkerUrl() {
        const source = `self.MonacoEnvironment={baseUrl:'${base}'};importScripts('${base}vs/base/worker/workerMain.js');`;
        return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
      }
    };

    try {
      window.require.config({ paths: { vs: `${base}vs` } });
      window.require(['vs/editor/editor.main'], () => {
        try {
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
          state.fallback = false;
          elements.editorContainer.hidden = false;
          elements.fallback.hidden = true;
          const openingFile = activeFile();
          const openingValue = openingFile ? (state.view === 'output' ? openingFile.output : openingFile.source) : '';
          state.editor = state.monaco.editor.create(elements.editorContainer, {
            value: String(openingValue || ''),
            language: 'lua',
            theme: 'tdev-dark',
            automaticLayout: true,
            fontFamily: 'JetBrains Mono, Consolas, monospace',
            fontSize: 12,
            lineHeight: 22,
            tabSize: 4,
            insertSpaces: true,
            lineNumbersMinChars: 4,
            autoClosingBrackets: 'always',
            autoClosingQuotes: 'always',
            autoSurround: 'languageDefined',
            quickSuggestions: { other: true, comments: false, strings: false },
            wordBasedSuggestions: 'currentDocument',
            minimap: { enabled: false },
            glyphMargin: true,
            scrollBeyondLastLine: false,
            smoothScrolling: true,
            mouseWheelScrollSensitivity: 1.25,
            fastScrollSensitivity: 4,
            scrollbar: { useShadows: false, verticalScrollbarSize: 9, horizontalScrollbarSize: 9, alwaysConsumeMouseWheel: false },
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
            scheduleDiagnostics();
          });
          state.fallback = false;
          render();
          const syncMonacoLayout = () => {
            if (!state.editor) return;
            const currentFile = activeFile();
            const currentValue = currentFile ? (state.view === 'output' ? currentFile.output : currentFile.source) : '';
            const model = state.editor.getModel();
            if (model && model.getValue() !== String(currentValue || '')) model.setValue(String(currentValue || ''));
            state.editor.layout();
          };
          requestAnimationFrame(() => { syncMonacoLayout(); requestAnimationFrame(syncMonacoLayout); });
          window.setTimeout(() => {
            syncMonacoLayout();
            if (!state.editor) return;
            const node = state.editor.getDomNode();
            const bounds = node ? node.getBoundingClientRect() : null;
            const model = state.editor.getModel();
            const currentFile = activeFile();
            const expectedText = currentFile
              ? (state.view === 'output' ? currentFile.output : currentFile.source)
              : '';
            const renderedLines = node && node.querySelector('.view-lines');
            const hasUsableSurface = !!(
              bounds && bounds.width > 120 && bounds.height > 120 &&
              renderedLines && model &&
              model.getValue() === String(expectedText || '')
            );
            if (!hasUsableSurface) activateFallback();
          }, 2600);
        } catch {
          state.editor?.dispose();
          state.editor = null;
          state.monaco = null;
          activateFallback();
        }
      }, () => activateFallback());
    } catch {
      activateFallback();
    }
  }

  function loadMonacoAsync() {
    if (window.require) {
      initializeMonaco();
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs/loader.js';
    script.async = true;
    script.onload = () => initializeMonaco();
    script.onerror = () => {
      elements.diagnosticsStatus.textContent = 'Basic editor mode';
      showToast('Syntax highlighting could not be loaded. Basic editing and obfuscation are still available.', false);
    };
    document.head.appendChild(script);
  }

  function activateFallback() {
    const file = activeFile();
    if (state.editor) {
      const model = state.editor.getModel();
      if (file && model) {
        const currentValue = model.getValue();
        if (state.view === 'input') file.source = currentValue;
        else file.output = currentValue;
      }
      state.editor.dispose();
      state.editor = null;
      state.monaco = null;
    }

    state.fallback = true;
    elements.editorContainer.hidden = true;
    elements.fallback.hidden = false;

    if (!state.fallbackInitialized) {
      state.fallbackInitialized = true;
      elements.fallback.addEventListener('input', () => {
        if (state.suppressChange || state.view !== 'input') return;
        const currentFile = activeFile();
        if (!currentFile) return;
        currentFile.source = elements.fallback.value;
        currentFile.output = '';
        currentFile.stats = null;
        updateStatus();
        renderToolbar();
        scheduleDiagnostics();
      });
      elements.fallback.addEventListener('beforeinput', event => {
        if (
          state.view !== 'input' ||
          elements.fallback.readOnly ||
          event.inputType !== 'insertText' ||
          typeof event.data !== 'string'
        ) return;

        const pairs = { '(': ')', '[': ']', '{': '}', "'": "'", '"': '"' };
        if (!Object.prototype.hasOwnProperty.call(pairs, event.data)) return;

        event.preventDefault();
        const textarea = elements.fallback;
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const selected = textarea.value.slice(start, end);
        textarea.setRangeText(event.data + selected + pairs[event.data], start, end, 'end');
        const cursor = start + 1 + selected.length;
        textarea.setSelectionRange(cursor, cursor);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
      elements.fallback.addEventListener('keydown', event => {
        if (state.view !== 'input' || elements.fallback.readOnly) return;
        const textarea = elements.fallback;

        if (event.key === 'Tab') {
          event.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.setRangeText('    ', start, end, 'end');
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }

        if ([')', ']', '}', "'", '"'].includes(event.key) && textarea.value[textarea.selectionStart] === event.key) {
          event.preventDefault();
          const cursor = textarea.selectionStart + 1;
          textarea.setSelectionRange(cursor, cursor);
        }
      });
    }

    const currentText = file
      ? (state.view === 'output' ? file.output : file.source)
      : '';
    if (elements.fallback.value !== String(currentText || '')) {
      elements.fallback.value = String(currentText || '');
    }
    render();
  }

  elements.menuBar.addEventListener('click', event => {
    const syntaxTrigger = event.target.closest('[data-syntax-trigger]');
    if (syntaxTrigger) {
      const shouldOpen = elements.syntaxPickerMenu.hidden;
      closeMenus();
      closeSyntaxPicker();
      if (shouldOpen) setSyntaxPickerOpen(true);
      return;
    }
    const syntaxOption = event.target.closest('[data-syntax-option]');
    if (syntaxOption) {
      selectSyntaxMode(syntaxOption.dataset.syntaxOption);
      return;
    }
    const trigger = event.target.closest('[data-menu-trigger]');
    if (trigger) {
      closeSyntaxPicker();
      toggleMenu(trigger.dataset.menuTrigger, trigger);
      return;
    }
    const diagnosticToggle = event.target.closest('[data-diagnostic-toggle]');
    if (diagnosticToggle) {
      updateDiagnosticToggle(diagnosticToggle);
      return;
    }
    const action = event.target.closest('[data-action]');
    if (action) void handleMenuAction(action.dataset.action, action.dataset.fileId || '');
  });
  elements.syntaxMode.addEventListener('change', () => {
    state.syntaxMode = elements.syntaxMode.value;
    const selected = elements.syntaxMode.selectedOptions[0];
    elements.syntaxModeCurrent.textContent = selected?.dataset.label || selected?.textContent || 'Auto';
    elements.syntaxPickerMenu.querySelectorAll('[data-syntax-option]').forEach(option => {
      const active = option.dataset.syntaxOption === state.syntaxMode;
      option.setAttribute('aria-selected', String(active));
      option.classList.toggle('selected', active);
    });
    scheduleDiagnostics();
  });
  elements.syntaxPickerTrigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSyntaxPickerOpen(true);
    }
  });

  elements.openFileInput.addEventListener('change', openLocalFile);
  elements.renameExtensionTrigger.addEventListener('click', () => {
    const open = elements.renameExtensionMenu.hidden;
    elements.renameExtensionMenu.hidden = !open;
    elements.renameExtensionTrigger.setAttribute('aria-expanded', String(open));
    if (open) {
      syncExtensionPicker();
      elements.renameExtensionMenu.querySelector('[aria-selected="true"]')?.focus();
    }
  });
  elements.renameExtensionMenu.querySelectorAll('[data-rename-extension]').forEach(option => {
    option.addEventListener('click', () => {
      elements.renameExtension.value = option.dataset.renameExtension;
      state.renameExtensionTouched = true;
      syncExtensionPicker();
      closeExtensionPicker();
      elements.renameExtensionTrigger.focus();
    });
    option.addEventListener('keydown', event => {
      const options = [...elements.renameExtensionMenu.querySelectorAll('[data-rename-extension]')];
      const index = options.indexOf(option);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
        options[next]?.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeExtensionPicker();
        elements.renameExtensionTrigger.focus();
      }
    });
  });
  elements.renameExtensionTrigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      elements.renameExtensionTrigger.click();
    }
  });
  elements.resetConfirmClose.addEventListener('click', closeResetConfirm);
  elements.resetConfirmCancel.addEventListener('click', closeResetConfirm);
  elements.resetConfirmAccept.addEventListener('click', confirmResetCurrentFile);
  elements.resetConfirmModal.addEventListener('click', event => { if (event.target === elements.resetConfirmModal) closeResetConfirm(); });
  $('generate-raw-link').addEventListener('click', generateRawLink);
  elements.rawLinkHistoryButton.addEventListener('click', openRawLinkHistory);
  elements.rawLinkHistoryRefresh.addEventListener('click', () => void loadRawLinkHistory());
  elements.rawLinkHistoryDeleteAll.addEventListener('click', () => openRawLinkDeleteConfirm(null));
  elements.rawLinkHistoryClose.addEventListener('click', closeRawLinkHistory);
  elements.rawLinkDeleteCancel.addEventListener('click', closeRawLinkDeleteConfirm);
  elements.rawLinkDeleteConfirm.addEventListener('click', confirmRawLinkDelete);
  elements.rawLinkDeleteOverlay.addEventListener('click', event => {
    if (event.target === elements.rawLinkDeleteOverlay) closeRawLinkDeleteConfirm();
  });
  elements.rawLinkHistoryOverlay.addEventListener('click', event => {
    if (event.target === elements.rawLinkHistoryOverlay) closeRawLinkHistory();
  });
  elements.rawLinkDuplicateCancel.addEventListener('click', closeRawLinkDuplicate);
  elements.rawLinkDuplicateConfirm.addEventListener('click', () => {
    elements.rawLinkDuplicateOverlay.hidden = true;
    void beginRawLinkVerification(true);
  });
  elements.rawLinkDuplicateOverlay.addEventListener('click', event => {
    if (event.target === elements.rawLinkDuplicateOverlay) closeRawLinkDuplicate();
  });
  elements.rawLinkVerificationRetry.addEventListener('click', () => {
    void beginRawLinkVerification(state.rawLinkPending?.allowDuplicate === true);
  });
  elements.rawLinkVerificationCancel.addEventListener('click', () => closeRawLinkVerification(true));
  elements.rawLinkVerificationOverlay.addEventListener('click', event => {
    if (event.target === elements.rawLinkVerificationOverlay) closeRawLinkVerification(true);
  });
  elements.rawLinkClose.addEventListener('click', closeRawLinkModal);
  elements.copyRawLink.addEventListener('click', copyRawLink);
  elements.copyRawLinkLoader.addEventListener('click', copyRawLinkLoader);
  elements.rawLinkLoaderSkip.addEventListener('click', () => resolveRawLinkLoaderChoice(false));
  elements.rawLinkLoaderContinue.addEventListener('click', () => resolveRawLinkLoaderChoice(true));
  elements.rawLinkLoaderChoiceOverlay.addEventListener('click', event => { if (event.target === elements.rawLinkLoaderChoiceOverlay) resolveRawLinkLoaderChoice(false); });
  elements.rawLinkOverlay.addEventListener('click', event => {
    if (event.target === elements.rawLinkOverlay) closeRawLinkModal();
  });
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
    const baseName = elements.renameInput.value.trim().replace(/(?:\.(?:lua|luau|txt))+$/i, '');
    const selectedExtension = state.renameMode === 'name' && !state.renameExtensionTouched
      ? state.renameOriginalExtension
      : elements.renameExtension.value;
    renameActiveContextFile(baseName + selectedExtension);
  });
  elements.contextMenu.addEventListener('click', event => event.stopPropagation());
  elements.renameModal.addEventListener('click', event => {
    if (event.target === elements.renameModal) closeRenameDialog();
  });
  document.addEventListener('click', event => {
    if (!elements.renameExtensionPicker.contains(event.target)) closeExtensionPicker();
    if (!elements.contextMenu.hidden && !elements.contextMenu.contains(event.target)) closeContextMenu();
    if (!elements.menuBar.contains(event.target)) {
      closeMenus();
      closeSyntaxPicker();
    } else if (!elements.syntaxPicker.contains(event.target)) {
      closeSyntaxPicker();
    }
  });
  document.addEventListener('keydown', event => {
    if (!elements.verificationOverlay.hidden) {
      if (event.key === 'Escape') event.preventDefault();
      return;
    }
    if (!elements.rawLinkVerificationOverlay.hidden) {
      if (event.key === 'Escape') { event.preventDefault(); closeRawLinkVerification(true); }
      return;
    }
    if (!elements.rawLinkLoaderChoiceOverlay.hidden) {
      if (event.key === 'Escape') { event.preventDefault(); resolveRawLinkLoaderChoice(false); }
      return;
    }
    if (!elements.resetConfirmModal.hidden) {
      if (event.key === 'Escape') { event.preventDefault(); closeResetConfirm(); }
      return;
    }
    if (event.key === 'Escape') {
      if (!elements.rawLinkDeleteOverlay.hidden) closeRawLinkDeleteConfirm();
      if (!elements.rawLinkHistoryOverlay.hidden) closeRawLinkHistory();
      if (!elements.rawLinkDuplicateOverlay.hidden) closeRawLinkDuplicate();
      if (!elements.rawLinkOverlay.hidden) closeRawLinkModal();
      closeExtensionPicker();
      closeContextMenu();
      closeRenameDialog();
      closeMenus();
      closeSyntaxPicker();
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
  window.addEventListener('beforeunload', () => {
    window.clearTimeout(state.diagnosticsTimer);
    window.clearTimeout(state.rawLinkQuotaTimer);
    window.clearTimeout(state.rawLinkCopyTimer);
    state.diagnosticsWorker?.terminate();
  });

  const sourceLimit = 20 * 1024 * 1024;
  $('source-limit').textContent = formatSize(sourceLimit);
  state.warningPoints = true;
  state.errorPoints = true;
  document.querySelectorAll('[data-diagnostic-toggle]').forEach(button => {
    button.classList.add('active');
    button.setAttribute('aria-pressed', 'true');
  });
  elements.syntaxModeCurrent.textContent = 'Auto';
  elements.syntaxPickerMenu.querySelectorAll('[data-syntax-option]').forEach(option => {
    option.setAttribute('aria-selected', String(option.dataset.syntaxOption === 'auto'));
  });
  setSidebarCollapsed(false);
  activateFallback();
  void restoreWorkspace();
  void loadRawLinkQuota();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.rawLinkCreating) void loadRawLinkQuota();
  });
  window.addEventListener('focus', () => {
    if (!document.hidden && !state.rawLinkCreating) void loadRawLinkQuota();
  });
  syncExtensionPicker();
  loadMonacoAsync();
  fetch('/api/health').then(response => response.ok ? response.json() : null).then(status => {
    if (!status || !status.ok) return;
    state.maxSourceBytes = Math.max(32768, Number(status.maxSourceBytes) || state.maxSourceBytes);
    $('source-limit').textContent = formatSize(state.maxSourceBytes);
  }).catch(() => {});
})();
