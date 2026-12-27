(() => {
  'use strict';
  const STORAGE_KEY = 'thodev.editor.preferences.v1';
  const runtime = document.getElementById('compiler-runtime');
  const runtimeTrigger = document.getElementById('compiler-runtime-trigger');
  const runtimeLabel = document.getElementById('compiler-runtime-current');
  const runtimeMenu = document.getElementById('compiler-runtime-menu');
  let restoring = false;

  function readPreferences() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const value = raw ? JSON.parse(raw) : null;
      return value && value.version === 1 ? value : null;
    } catch { return null; }
  }
  function currentPreferences() {
    const sidebar = document.getElementById('sidebar-toggle');
    const wrap = document.getElementById('word-wrap-check');
    const warning = document.querySelector('[data-diagnostic-toggle="warning"]');
    const error = document.querySelector('[data-diagnostic-toggle="error"]');
    const syntax = document.getElementById('syntax-mode');
    return {
      version: 1,
      syntaxMode: syntax?.value || 'auto',
      warningPoints: warning?.getAttribute('aria-pressed') !== 'false',
      errorPoints: error?.getAttribute('aria-pressed') !== 'false',
      inputWordWrap: !!wrap?.classList.contains('active'),
      sidebarCollapsed: sidebar?.dataset.collapsed === 'true'
    };
  }
  function savePreferences() {
    if (restoring) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(currentPreferences())); } catch {}
  }
  function restorePreferences() {
    const saved = readPreferences();
    if (!saved) return;
    restoring = true;
    try {
      const mode = String(saved.syntaxMode || 'auto');
      const syntaxOption = document.querySelector('[data-syntax-option="' + CSS.escape(mode) + '"]');
      if (syntaxOption && document.getElementById('syntax-mode')?.value !== mode) syntaxOption.click();
      for (const [kind, value] of [['warning', saved.warningPoints], ['error', saved.errorPoints]]) {
        if (typeof value !== 'boolean') continue;
        const button = document.querySelector('[data-diagnostic-toggle="' + kind + '"]');
        if (button && (button.getAttribute('aria-pressed') === 'true') !== value) button.click();
      }
      const wrap = document.getElementById('word-wrap-check');
      if (typeof saved.inputWordWrap === 'boolean' && wrap && wrap.classList.contains('active') !== saved.inputWordWrap) {
        document.querySelector('[data-menu-trigger="tools"]')?.click();
        document.querySelector('[data-action="toggle-wrap"]')?.click();
      }
      const sidebar = document.getElementById('sidebar-toggle');
      if (typeof saved.sidebarCollapsed === 'boolean' && sidebar &&
          (sidebar.dataset.collapsed === 'true') !== saved.sidebarCollapsed) sidebar.click();
    } catch {}
    restoring = false;
    savePreferences();
  }
  document.addEventListener('click', () => { if (!restoring) window.setTimeout(savePreferences, 0); });
  window.addEventListener('beforeunload', savePreferences);
  window.addEventListener('storage', event => { if (event.key === STORAGE_KEY) window.setTimeout(restorePreferences, 0); });

  if (runtime && runtimeTrigger && runtimeLabel && runtimeMenu) {
    const options = [...runtimeMenu.querySelectorAll('[data-compiler-runtime-option]')];
    function closeRuntimeMenu() {
      runtimeMenu.hidden = true;
      runtimeTrigger.setAttribute('aria-expanded', 'false');
    }
    function syncRuntimePicker() {
      const selected = runtime?.selectedOptions?.[0];
      if (!selected) return;
      runtimeLabel.textContent = selected.dataset.label || selected.textContent.trim();
      runtimeTrigger.disabled = runtime.disabled;
      options.forEach(option => {
        const active = option.dataset.compilerRuntimeOption === runtime.value;
        option.classList.toggle('selected', active);
        option.setAttribute('aria-selected', String(active));
      });
    }
    runtimeTrigger.addEventListener('click', () => {
      if (runtimeTrigger.disabled) return;
      const open = runtimeMenu.hidden;
      runtimeMenu.hidden = !open;
      runtimeTrigger.setAttribute('aria-expanded', String(open));
      if (open) runtimeMenu.querySelector('[aria-selected="true"]:not(:disabled)')?.focus();
    });
    options.forEach(option => option.addEventListener('click', () => {
      const value = option.dataset.compilerRuntimeOption;
      const nativeOption = [...runtime.options].find(item => item.value === value);
      if (!nativeOption || nativeOption.disabled || runtime.disabled) return;
      runtime.value = value;
      runtime.dispatchEvent(new Event('change', { bubbles: true }));
      syncRuntimePicker();
      closeRuntimeMenu();
      runtimeTrigger.focus();
    }));
    document.addEventListener('click', event => {
      if (!runtimeMenu.hidden && !event.target.closest('#compiler-picker')) closeRuntimeMenu();
    });
    document.addEventListener('keydown', event => {
      if (runtimeMenu.hidden) return;
      if (event.key === 'Escape') {
        closeRuntimeMenu();
        runtimeTrigger.focus();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        const selected = runtimeMenu.querySelector('[aria-selected="true"]:not(:disabled)');
        const enabled = options.filter(option => !option.disabled);
        const index = enabled.indexOf(selected);
        enabled[Math.min(index + 1, enabled.length - 1)]?.focus();
      }
    });
    new MutationObserver(syncRuntimePicker).observe(runtime, { attributes: true, attributeFilter: ['disabled'] });
    document.getElementById('compiler-run')?.addEventListener('click', () => window.setTimeout(syncRuntimePicker, 0));
    document.getElementById('compiler-stop')?.addEventListener('click', () => window.setTimeout(syncRuntimePicker, 0));
    syncRuntimePicker();
  }
  requestAnimationFrame(restorePreferences);
})();