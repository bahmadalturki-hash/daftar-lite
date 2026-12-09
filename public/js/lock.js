// The 6-digit lock screen: asked every time the app is opened or comes back from the background.
// It is separate from the login password; the server refuses every data request until it is entered.
import { $, esc, api, getCsrf } from './ui.js';
import { T } from './i18n.js';

let open = null; // the lock screen currently shown, if any

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'forgot', '0', 'del'];

/**
 * Show the lock screen and resolve once the session is open again.
 * mode: 'unlock' | 'setup' (first time) | 'reset' (forgot PIN: password + new PIN)
 */
export function pinGate({ mode = 'unlock', needPassword = false, username = '', cancelable = false } = {}) {
  if (open) return open.promise;
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  const el = document.createElement('div');
  el.className = 'lock';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  document.body.appendChild(el);
  document.documentElement.classList.add('locked');
  open = { promise };

  let step = mode === 'unlock' ? 'unlock' : 'new';
  let pin = '', first = '', password = '', busy = false;
  const askPassword = mode === 'reset' || (mode === 'setup' && needPassword);

  const titles = {
    unlock: T('اكتب رمز الدخول'),
    new: mode === 'reset' ? T('اختر رمز جديد') : T('اختر رمز من ٦ أرقام'),
    confirm: T('أعد كتابة الرمز'),
  };
  const subs = {
    unlock: username ? `${T('أهلاً')} ${esc(username)}` : '',
    new: T('يُطلب كل ما تفتح البرنامج. غير كلمة المرور.'),
    confirm: '',
  };

  function render(msg = '', shake = false) {
    el.innerHTML = `<div class="lock-in">
      <div class="lock-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg></div>
      <h2>${titles[step]}</h2>
      <p class="lock-sub">${subs[step]}</p>
      ${askPassword && step === 'new' && !password ? `<form class="lock-pass"><input type="password" name="p" placeholder="${T('كلمة المرور')}" autocomplete="current-password" maxlength="128" required><button class="btn">${T('متابعة')}</button></form>` : `
      <div class="dots${shake ? ' shake' : ''}" aria-label="${pin.length} ${T('من ٦')}">${[0, 1, 2, 3, 4, 5].map((i) => `<i class="${i < pin.length ? 'on' : ''}"></i>`).join('')}</div>
      <p class="lock-err">${esc(msg)}</p>
      <div class="pad">${KEYS.map((k) => k === 'forgot'
        ? (step === 'unlock' ? `<button class="k txt" data-k="forgot">${T('نسيت؟')}</button>` : '<span></span>')
        : k === 'del' ? `<button class="k txt" data-k="del" aria-label="${T('مسح')}">⌫</button>`
        : `<button class="k" data-k="${k}">${k}</button>`).join('')}</div>`}
      ${cancelable ? `<button class="lock-out" data-cancel>${T('إلغاء')}</button>` : `<button class="lock-out" data-out>${T('تسجيل خروج')}</button>`}
    </div>`;
    const form = el.querySelector('.lock-pass');
    if (form) {
      form.querySelector('input').focus();
      form.addEventListener('submit', (e) => { e.preventDefault(); password = form.p.value; render(); });
    }
  }

  async function submit() {
    busy = true;
    try {
      if (step === 'unlock') {
        await api('POST', '/api/pin/unlock', { pin });
        return done();
      }
      if (step === 'new') { first = pin; pin = ''; step = 'confirm'; busy = false; return render(); }
      if (pin !== first) { pin = ''; first = ''; step = 'new'; busy = false; return render(T('الرمزين مو نفس بعض'), true); }
      await api('POST', '/api/pin/set', { pin, ...(askPassword ? { password } : {}) });
      return done();
    } catch (err) {
      pin = '';
      if (err.code === 'BAD_LOGIN') password = '';
      if (err.code === 'PIN_WEAK' || err.code === 'PIN_FORMAT' || err.code === 'BAD_LOGIN') { first = ''; step = 'new'; }
      busy = false;
      if (err.status === 401 && err.code === 'AUTH') { close(); return; }
      render(err.message, true);
    }
  }

  function done() { close(); resolve(true); }
  function close() {
    el.remove();
    document.documentElement.classList.remove('locked');
    open = null;
  }

  el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-cancel]')) { close(); resolve(false); return; }
    if (e.target.closest('[data-out]')) {
      try { await api('POST', '/api/logout', {}); } catch { /* */ }
      close(); location.hash = ''; location.reload();
      return;
    }
    const b = e.target.closest('[data-k]');
    if (!b || busy) return;
    const k = b.dataset.k;
    if (k === 'forgot') { close(); pinGate({ mode: 'reset', username }).then(resolve); return; }
    if (k === 'del') { pin = pin.slice(0, -1); return render(); }
    if (pin.length < 6) pin += k;
    render();
    if (pin.length === 6) setTimeout(submit, 120);
  });
  // a hardware keyboard works too
  el.tabIndex = -1;
  el.addEventListener('keydown', (e) => {
    if (busy || el.querySelector('.lock-pass')) return;
    if (/^[0-9٠-٩]$/.test(e.key)) { el.querySelector(`[data-k="${'٠١٢٣٤٥٦٧٨٩'.includes(e.key) ? '٠١٢٣٤٥٦٧٨٩'.indexOf(e.key) : e.key}"]`)?.click(); }
    else if (e.key === 'Backspace') el.querySelector('[data-k="del"]')?.click();
  });
  render();
  el.focus();
  return promise;
}

export const isLocked = () => !!open;

/** Lock now on the server (works while the page is being hidden or closed). */
export function lockNow() {
  try {
    fetch('/api/pin/lock', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'X-Requested-With': 'daftar', 'X-CSRF': getCsrf(), 'Content-Type': 'application/json' }, body: '{}' });
  } catch { /* */ }
}

/** Blank the screen (so the app switcher shows nothing) and lock whenever the app leaves the foreground. */
export function watchBackground({ isSignedIn, onUnlocked, username }) {
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (!isSignedIn()) return;
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      document.documentElement.classList.add('shield');
      lockNow();
    } else if (hiddenAt) {
      hiddenAt = 0;
      document.documentElement.classList.remove('shield');
      pinGate({ mode: 'unlock', username: username() }).then(onUnlocked);
    }
  });
  window.addEventListener('pagehide', () => { if (isSignedIn()) lockNow(); });
}
