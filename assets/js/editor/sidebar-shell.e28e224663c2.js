(() => {
  'use strict';
  const button = document.getElementById('sidebar-toggle');
  const layout = document.querySelector('.app-layout');
  if (!button || !layout || button.dataset.shellBound === 'true') return;
  button.dataset.shellBound = 'true';

  document.addEventListener('click', event => {
    const target = event.target;
    const toggle = target && target.closest ? target.closest('#sidebar-toggle') : null;
    if (!toggle) return;

    event.preventDefault();
    const collapsed = !layout.classList.contains('sidebar-collapsed');
    layout.classList.toggle('sidebar-collapsed', collapsed);
    toggle.textContent = collapsed ? '›' : '‹';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
    toggle.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    toggle.dataset.collapsed = String(collapsed);

    window.dispatchEvent(new Event('resize'));
    window.setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
  }, true);
})();
