(() => {
  'use strict';

  const openButton = document.getElementById('compiler-output');
  const modal = document.getElementById('compiler-modal');
  if (!openButton || !modal) return;

  const runtime = document.getElementById('compiler-runtime');
  const runButton = document.getElementById('compiler-run');
  const stopButton = document.getElementById('compiler-stop');
  const log = document.getElementById('compiler-log');
  const status = document.getElementById('compiler-status');
  let worker = null;
  let timeoutId = null;

  function appendLog(value, kind = 'output') {
    const prefix = kind === 'error' ? '[error] ' : kind === 'system' ? '[system] ' : '';
    const next = log.textContent + (log.textContent ? '\n' : '') + prefix + String(value);
    log.textContent = next.length > 1000000 ? next.slice(-1000000) : next;
    log.scrollTop = log.scrollHeight;
  }

  function setRunning(running) {
    runButton.disabled = running;
    stopButton.disabled = !running;
    runtime.disabled = running;
    status.textContent = running ? 'RUNNING' : 'IDLE';
  }

  function finish() {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = null;
    worker?.terminate();
    worker = null;
    setRunning(false);
  }

  function stop(message) {
    if (!worker) return;
    appendLog(message, 'system');
    finish();
  }

  function closeModal() {
    stop('Execution stopped because the compiler window was closed.');
    modal.hidden = true;
  }

  openButton.addEventListener('click', () => {
    if (!window.__tdevCurrentOutput) return;
    log.textContent = 'Ready. Select a runtime and press Run.';
    status.textContent = 'IDLE';
    modal.hidden = false;
  });

  modal.querySelectorAll('[data-compiler-close]').forEach(button => {
    button.addEventListener('click', closeModal);
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !modal.hidden) closeModal();
  });

  stopButton.addEventListener('click', () => stop('Execution terminated by user.'));

  runButton.addEventListener('click', () => {
    const source = String(window.__tdevCurrentOutput || '');
    if (!source) {
      appendLog('No obfuscated output found.', 'error');
      return;
    }
    if (source.length > 8 * 1024 * 1024) {
      appendLog('Output is larger than the 8 MB browser compiler limit.', 'error');
      return;
    }

    if (worker) finish();
    log.textContent = '';
    setRunning(true);
    appendLog('Starting isolated runtime: ' + runtime.value, 'system');

    worker = new Worker('/assets/js/editor/compiler-worker.js', {
      type: 'module',
      name: 'thodev-compiler'
    });

    worker.onmessage = event => {
      const data = event.data || {};
      if (data.type === 'output') appendLog(data.text);
      else if (data.type === 'done') {
        appendLog('Execution completed.', 'system');
        finish();
      } else if (data.type === 'error') {
        appendLog(data.message || 'Runtime error.', 'error');
        finish();
      }
    };

    worker.onerror = event => {
      appendLog(event.message || 'Compiler worker failed to load.', 'error');
      finish();
    };

    timeoutId = setTimeout(() => {
      appendLog('Execution time limit reached (6 seconds). Worker terminated.', 'error');
      finish();
    }, 6000);

    worker.postMessage({ source, runtime: runtime.value });
  });
})();
