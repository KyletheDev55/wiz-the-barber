import { getSupabaseClient } from './supabase-client.js';

const loginForm = document.getElementById('barber-login-form');
const emailInput = document.getElementById('email-input');
const passwordInput = document.getElementById('password-input');
const modeToggle = document.getElementById('auth-mode-toggle');
const submitButton = document.getElementById('auth-submit-button');
const submitLabel = document.getElementById('auth-submit-label');
const authFeedback = document.getElementById('auth-feedback');
const signedInNotice = document.getElementById('auth-status');
const logoutButton = document.getElementById('auth-logout');
const passwordToggle = document.getElementById('toggle-password-btn');
const passwordIcon = document.getElementById('toggle-password-icon');
const loginHeading = document.getElementById('login-heading');
const loginDescription = document.getElementById('login-description');
const logoutControls = document.querySelectorAll('[data-auth-logout]');
const sidebarToggle = document.getElementById('sidebar-toggle');
const dashboardSidebar = document.getElementById('dashboard-sidebar');

if (sidebarToggle && dashboardSidebar) {
  const mobileViewport = window.matchMedia('(max-width: 1023px)');
  const syncSidebarScrollLock = () => {
    const shouldLockScroll =
      mobileViewport.matches && !dashboardSidebar.classList.contains('hidden');
    document.documentElement.classList.toggle('barber-sidebar-open', shouldLockScroll);
    document.body.classList.toggle('barber-sidebar-open', shouldLockScroll);
  };

  sidebarToggle.addEventListener('click', () => window.requestAnimationFrame(syncSidebarScrollLock));
  window.addEventListener('resize', syncSidebarScrollLock);
  syncSidebarScrollLock();
}

let supabase;
let signUpMode = false;

function showFeedback(message, isError = false) {
  if (authFeedback) {
    authFeedback.textContent = message;
    authFeedback.classList.toggle('text-dark-error', isError);
    authFeedback.classList.toggle('text-dark-on-surface-variant', !isError);
    authFeedback.hidden = false;
    authFeedback.setAttribute('role', isError ? 'alert' : 'status');
    return;
  }

  let feedback = document.getElementById('auth-global-feedback');
  if (!feedback) {
    feedback = document.createElement('p');
    feedback.id = 'auth-global-feedback';
    feedback.className =
      'fixed top-4 right-4 z-50 max-w-md rounded border border-dark-error bg-dark-surface-container p-gutter-md text-dark-error shadow-lg';
    feedback.setAttribute('role', 'alert');
    document.body.prepend(feedback);
  }
  feedback.textContent = message;
}

function setSignedInUser(user) {
  if (signedInNotice) {
    signedInNotice.hidden = !user;
    if (user) {
      signedInNotice.textContent = `Signed in as ${user.email}.`;
    }
  }
  if (logoutButton) {
    logoutButton.hidden = !user;
  }
  if (user && authFeedback) {
    authFeedback.hidden = true;
  }
}

function setSignUpMode(enabled) {
  signUpMode = enabled;
  if (!loginForm) return;

  loginHeading.textContent = enabled ? 'Create a barber account' : 'Sign in to your dashboard';
  loginDescription.textContent = enabled
    ? 'Create an account to access the Wiz the Barber studio portal.'
    : 'Exclusively for Wiz the Barber studio management. Clients book without logging in.';
  submitLabel.textContent = enabled ? 'Create Account' : 'Log In to Studio';
  modeToggle.textContent = enabled
    ? 'Already have an account? Sign in'
    : 'Need an account? Sign up';
  passwordInput.autocomplete = enabled ? 'new-password' : 'current-password';
  if (authFeedback) authFeedback.hidden = true;
}

async function restoreSession() {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    showFeedback(
      'Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to .env.local, then restart npm run dev.',
      true,
    );
    return;
  }

  try {
    supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    setSignedInUser(data.session?.user ?? null);
    supabase.auth.onAuthStateChange((_event, session) => {
      setSignedInUser(session?.user ?? null);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown Supabase error.';
    showFeedback(`Could not restore your Supabase session: ${message}`, true);
    console.error('Could not restore the Supabase session.', error);
  }
}

if (passwordToggle && passwordInput && passwordIcon) {
  passwordToggle.addEventListener('click', () => {
    const isPassword = passwordInput.type === 'password';
    passwordInput.type = isPassword ? 'text' : 'password';
    passwordIcon.textContent = isPassword ? 'visibility_off' : 'visibility';
    passwordToggle.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
  });
}

if (modeToggle) {
  modeToggle.addEventListener('click', () => setSignUpMode(!signUpMode));
}

async function signOut(event) {
  event.preventDefault();
  if (!supabase) {
    showFeedback('Unable to sign out because Supabase is not configured.', true);
    return;
  }

  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    if (event.currentTarget === logoutButton) return;
    window.location.assign('/barber/login.html');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown Supabase error.';
    showFeedback(`Could not sign out: ${message}`, true);
    console.error('Could not sign out of Supabase.', error);
  }
}

logoutControls.forEach((control) => control.addEventListener('click', signOut));
logoutButton?.addEventListener('click', signOut);

if (loginForm) {
  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabase) {
      showFeedback('Unable to authenticate because Supabase is not configured.', true);
      return;
    }

    submitButton.disabled = true;
    if (authFeedback) authFeedback.hidden = true;
    try {
      const email = emailInput.value.trim();
      const password = passwordInput.value;
      if (signUpMode) {
        const { data, error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
        if (data.session) {
          setSignedInUser(data.session.user);
          window.location.assign('/barber/settings.html?connect=start');
        } else {
          setSignedInUser(null);
          showFeedback('Check your email to confirm your account, then sign in.');
        }
      } else {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        if (!data.session) {
          throw new Error('Sign-in completed without an active session. Please try again.');
        }
        setSignedInUser(data.session.user);
        window.location.assign(sessionStorage.getItem('wiz-connect-callback')
          ? '/barber/settings.html'
          : '/barber/dashboard.html');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown Supabase error.';
      showFeedback(message, true);
      console.error('Supabase authentication request failed.', error);
    } finally {
      submitButton.disabled = false;
    }
  });
}

restoreSession();
