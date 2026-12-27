(() => {
  'use strict';

  const authControls = document.getElementById('auth-controls');
  const loginButtons = [...document.querySelectorAll('[data-auth-login]')];
  const logoutButtons = [...document.querySelectorAll('[data-auth-logout]')];
  const authUsers = [...document.querySelectorAll('[data-auth-user]')];
  const authNames = [...document.querySelectorAll('[data-auth-name]')];
  const authAvatars = [...document.querySelectorAll('[data-auth-avatar]')];
  const modal = document.getElementById('login-modal');
  const error = document.getElementById('login-error');
  const discordButton = document.querySelector('[data-login-discord]');
  const startButton = document.querySelector('.start-button');
  const startFeedback = document.getElementById('start-feedback');
  const params = new URLSearchParams(location.search);
  const requiresLogin = params.get('login') === 'required';

  function requestedNextPath() {
    const value = params.get('next') || '';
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
    modal.hidden = true;
    document.body.classList.remove('login-open');
  }

  async function refreshSession() {
    try {
      const response = await fetch('/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!response.ok) throw new Error('Could not check the sign-in session.');
      const data = await response.json();
      const authenticated = data.authenticated === true;

      loginButtons.forEach(button => { button.hidden = authenticated; });
      authUsers.forEach(user => { user.hidden = !authenticated; });
      authNames.forEach(name => {
        name.textContent = data.user?.globalName || data.user?.username || '';
      });
      authAvatars.forEach(avatar => {
        const url = data.user?.avatarUrl || '';
        avatar.hidden = !authenticated || !url;
        if (url) avatar.src = url;
      });
      if (discordButton) discordButton.disabled = !data.loginEnabled;

      if (!data.loginEnabled && modal && !modal.hidden && error) {
        error.textContent = 'Sign-in is currently unavailable. Please try again later.';
      }
      if (authenticated && modal && requiresLogin) {
        modal.hidden = true;
        document.body.classList.remove('login-open');
      } else if (!authenticated && requiresLogin) {
        openLogin('Sign in with Discord to access the editor.');
      }
    } catch {
      loginButtons.forEach(button => { button.hidden = false; });
      authUsers.forEach(user => { user.hidden = true; });
      if (requiresLogin) openLogin('Sign in with Discord to access the editor.');
    } finally {
      if (authControls) authControls.dataset.authReady = 'true';
    }
  }

  loginButtons.forEach(button => button.addEventListener('click', () => openLogin()));
  startButton?.addEventListener('click', async event => {
    event.preventDefault();
    if (startButton.dataset.checking === 'true') return;
    startButton.dataset.checking = 'true';
    startButton.setAttribute('aria-busy', 'true');
    if (startFeedback) {
      startFeedback.hidden = true;
      startFeedback.textContent = '';
    }
    try {
      const response = await fetch('/auth/session', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Session check failed.');
      const data = await response.json();
      if (data.authenticated === true) {
        location.assign('/editor/');
        return;
      }
      if (startFeedback) {
        startFeedback.textContent = 'Sign in with Discord to access the editor.';
        startFeedback.hidden = false;
      }
    } catch {
      if (startFeedback) {
        startFeedback.textContent = 'Sign in with Discord to access the editor.';
        startFeedback.hidden = false;
      }
    } finally {
      delete startButton.dataset.checking;
      startButton.removeAttribute('aria-busy');
    }
  });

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
        const response = await fetch('/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        if (!response.ok) throw new Error('Sign-out request failed.');
      } catch {
        // Reloading also causes the server-side session check to run again.
      } finally {
        location.replace('/');
      }
    });
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && modal && !modal.hidden) closeLogin();
  });

  const errors = {
    oauth_not_configured: 'Sign-in is currently unavailable. Please try again later.',
    oauth_invalid_state: 'Your sign-in session expired. Please try again.',
    oauth_invalid_code: 'Sign-in could not be completed. Please try again.',
    oauth_exchange_failed: 'Sign-in could not be completed. Please try again.',
    oauth_user_failed: 'Sign-in could not be completed. Please try again.',
    oauth_service_unavailable: 'Sign-in is temporarily unavailable. Please try again later.'
  };

  if (params.has('login_error')) openLogin(errors[params.get('login_error')] || 'Sign-in was unsuccessful.');
  void refreshSession();
})();
