(() => {
  'use strict';

  const loginButton = document.querySelector('[data-auth-login]');
  const logoutButtons = [...document.querySelectorAll('[data-auth-logout]')];
  const modal = document.getElementById('login-modal');
  const error = document.getElementById('login-error');
  const discordButton = document.querySelector('[data-login-discord]');
  const authUser = document.querySelector('[data-auth-user]');
  const authName = document.querySelector('[data-auth-name]');
  const authAvatar = document.querySelector('[data-auth-avatar]');

  function requestedNextPath() {
    const value = new URLSearchParams(location.search).get('next') || '';
    return value.startsWith('/') && !value.startsWith('//') ? value : '/editor/';
  }

  function openLogin(message = '') {
    if (!modal) return;
    if (error) error.textContent = message;
    modal.hidden = false;
    document.body.classList.add('login-open');
    discordButton?.focus();
  }

  function closeLogin() {
    if (!modal) return;
    if (new URLSearchParams(location.search).get('login') === 'required') return;
    modal.hidden = true;
    document.body.classList.remove('login-open');
  }

  async function refreshSession() {
    try {
      const response = await fetch('/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      const data = await response.json();
      if (loginButton) loginButton.hidden = !!data.authenticated;
      if (authUser) authUser.hidden = !data.authenticated;
      if (authName) authName.textContent = data.user?.globalName || data.user?.username || '';
      if (authAvatar) {
        authAvatar.hidden = !data.user?.avatarUrl;
        if (data.user?.avatarUrl) authAvatar.src = data.user.avatarUrl;
      }
      if (discordButton) discordButton.disabled = !data.loginEnabled;
      if (!data.loginEnabled && modal && !modal.hidden && error) {
        error.textContent = 'Discord OAuth chưa được cấu hình trên máy chủ.';
      }
      if (data.authenticated && modal && new URLSearchParams(location.search).get('login') === 'required') {
        modal.hidden = true;
        document.body.classList.remove('login-open');
      }
    } catch {
      if (loginButton) loginButton.hidden = false;
    }
  }

  loginButton?.addEventListener('click', () => openLogin());
  document.querySelectorAll('[data-login-close]').forEach(button => {
    button.addEventListener('click', closeLogin);
  });
  discordButton?.addEventListener('click', () => {
    location.assign('/auth/discord?next=' + encodeURIComponent(requestedNextPath()));
  });

  logoutButtons.forEach(button => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await fetch('/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
      } finally {
        location.replace('/');
      }
    });
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && modal && !modal.hidden) closeLogin();
  });

  const params = new URLSearchParams(location.search);
  const errors = {
    oauth_not_configured: 'Discord OAuth chưa được cấu hình. Kiểm tra Client ID, Client Secret và Session Secret.',
    oauth_invalid_state: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Hãy thử lại.',
    oauth_invalid_code: 'Mã đăng nhập Discord không hợp lệ.',
    oauth_exchange_failed: 'Discord không chấp nhận mã đăng nhập.',
    oauth_user_failed: 'Không thể đọc hồ sơ Discord.',
    oauth_service_unavailable: 'Discord tạm thời không phản hồi. Hãy thử lại.'
  };

  if (params.get('login') === 'required') openLogin('Bạn cần đăng nhập Discord để vào Editor.');
  if (params.has('login_error')) openLogin(errors[params.get('login_error')] || 'Đăng nhập chưa thành công.');
  void refreshSession();
})();
