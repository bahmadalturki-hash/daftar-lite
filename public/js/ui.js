import { T } from './i18n.js';
// Small UI helpers: escaping, API calls, icons, toasts, action sheets, bottom sheets, drag-to-reorder.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let csrf = '';
export const setCsrf = (c) => { csrf = c || ''; };
export const getCsrf = () => csrf;
export async function api(method, url, body) {
  const res = await fetch(url, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: { 'X-Requested-With': 'daftar', ...(csrf ? { 'X-CSRF': csrf } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const err = new Error(T(data?.error?.message || '') || (res.status === 429 ? T('محاولات كثيرة، جرّب بعد شوي') : res.status === 403 ? T('طلب مرفوض') : T('صار خطأ في الاتصال')));
    err.status = res.status; err.code = data?.error?.code;
    if (res.status === 401 && err.code === 'AUTH') window.dispatchEvent(new CustomEvent('auth-lost'));
    if (err.code === 'PIN_LOCKED' || err.code === 'PIN_SETUP') window.dispatchEvent(new CustomEvent('pin-needed', { detail: err.code }));
    throw err;
  }
  return data;
}

const P = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
export const ICON = {
  undo: P('<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  menu: P('<path d="M4 7h16M4 12h16M4 17h10"/>'),
  plus: P('<path d="M12 5v14M5 12h14"/>'),
  back: P('<path d="M9 6l6 6-6 6"/>'),
  more: P('<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>'),
  folder: P('<path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/>'),
  projects: P('<path d="M5 6h14M7 3h10"/><rect x="3" y="9" width="18" height="12" rx="2.5"/>'),
  wave: P('<path d="M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4"/>'),
  play: P('<path d="M8 5l11 7-11 7z" fill="currentColor"/>'),
  pause: P('<path d="M8 5v14M16 5v14"/>'),
  close: P('<path d="M6 6l12 12M18 6L6 18"/>'),
  share: P('<path d="M12 15V4M8 8l4-4 4 4"/><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>'),
  mic: P('<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  send: P('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  grip: P('<path d="M5 9h14M5 15h14"/>'),
  chev: P('<path d="M6 9l6 6 6-6"/>'),
  pin: P('<path d="M12 17v5M8 3h8l-1 6 3 4H6l3-4z"/>'),
  check: P('<path d="M5 12l5 5 9-10"/>'),
  chat: P('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 21l1.9-5.4A8 8 0 1 1 21 12z"/>'),
  gear: P('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  users: P('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>'),
  table: P('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/>'),
  box: P('<path d="M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8"/>'),
  money: P('<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 10v4M18 10v4"/>'),
  book: P('<path d="M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3z"/><path d="M4 17a3 3 0 0 1 3-3h11"/>'),
  note: P('<path d="M5 4h14v12l-4 4H5z"/><path d="M15 20v-4h4M9 9h6M9 13h4"/>'),
  logout: P('<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10"/>'),
  key: P('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M14 9l2 2"/>'),
  calc: P('<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M8.5 7h7M8.5 11h.01M12 11h.01M15.5 11h.01M8.5 14.5h.01M12 14.5h.01M15.5 14.5v3M8.5 18h.01M12 18h.01"/>'),
  palette: P('<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.5-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-4-4-7.6-9-7.6z"/><circle cx="7.5" cy="11" r="1.2" fill="currentColor"/><circle cx="10.5" cy="7" r="1.2" fill="currentColor"/><circle cx="15" cy="7.5" r="1.2" fill="currentColor"/>'),
  shield: P('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>'),
};

export function toast(msg, ms = 2200) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** iOS-style action sheet. options: [{ label, value, danger }] → resolves with value or null. */
export function actionSheet(title, options) {
  return new Promise((resolve) => {
    const scrim = document.createElement('div');
    scrim.className = 'modal-scrim';
    scrim.innerHTML = `<div class="actions"><div class="group">${title ? `<div class="head">${esc(title)}</div>` : ''}${options.map((o, i) => `<button class="row${o.danger ? ' danger' : ''}" data-i="${i}">${esc(o.label)}</button>`).join('')}</div><button class="row cancel" data-i="-1">${T('إلغاء')}</button></div>`;
    const done = (v) => { scrim.remove(); resolve(v); };
    scrim.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) return done(+b.dataset.i >= 0 ? options[+b.dataset.i].value : null);
      if (e.target === scrim) done(null);
    });
    document.body.appendChild(scrim);
  });
}

/** Bottom sheet with a form. build(sheetEl, close) wires it up; resolves when closed with the value passed to close(). */
export function bottomSheet({ title, html, okLabel = T('تم'), onOk, onMount }) {
  return new Promise((resolve) => {
    const scrim = document.createElement('div');
    scrim.className = 'modal-scrim';
    scrim.innerHTML = `<div class="sheet"><div class="sheet-grip"></div><div class="sheet-head"><button class="nav-btn" data-x>${T('إلغاء')}</button><div class="t">${esc(title)}</div><button class="nav-btn" data-ok><b>${esc(okLabel)}</b></button></div>${html}<div class="err-box" data-err></div></div>`;
    const sheet = scrim.firstElementChild;
    const close = (v) => { scrim.remove(); resolve(v); };
    scrim.addEventListener('click', (e) => { if (e.target === scrim || e.target.closest('[data-x]')) close(null); });
    sheet.querySelector('[data-ok]').addEventListener('click', async () => {
      const errBox = sheet.querySelector('[data-err]');
      errBox.textContent = '';
      try { const v = onOk ? await onOk(sheet) : true; if (v !== false) close(v); } catch (e) { errBox.textContent = e.message; }
    });
    document.body.appendChild(scrim);
    onMount?.(sheet, close);
    const first = sheet.querySelector('input:not([type=hidden]),textarea');
    if (first) setTimeout(() => first.focus(), 250);
  });
}

export function confirmSheet(title, label = T('حذف')) {
  return actionSheet(title, [{ label, value: true, danger: true }]).then((v) => !!v);
}

/** Apply colours from data-bg / data-fg attributes (inline style attributes are blocked by the CSP). */
export function paint(root = document) {
  for (const el of root.querySelectorAll('[data-bg]')) el.style.background = el.dataset.bg;
  for (const el of root.querySelectorAll('[data-fg]')) el.style.color = el.dataset.fg;
}

/**
 * Drag to reorder: children of `list` with [data-id] move when dragged by their [data-handle].
 * onDone(ids) is called with the new order.
 */
export function makeSortable(list, onDone) {
  if (!list) return;
  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-handle]');
    if (!handle || !list.contains(handle)) return;
    const el = handle.closest('[data-id]');
    if (!el || el.parentElement !== list) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    let startY = e.clientY;
    el.classList.add('dragging');
    navigator.vibrate?.(8);
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    const move = (ev) => {
      let dy = ev.clientY - startY;
      const prev = el.previousElementSibling, next = el.nextElementSibling;
      if (dy < 0 && prev && -dy > prev.offsetHeight / 2) { list.insertBefore(el, prev); startY -= prev.offsetHeight + gap; dy = ev.clientY - startY; }
      else if (dy > 0 && next && dy > next.offsetHeight / 2) { list.insertBefore(next, el); startY += next.offsetHeight + gap; dy = ev.clientY - startY; }
      el.style.transform = `translateY(${dy}px) scale(1.02)`;
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      el.classList.remove('dragging');
      el.style.transform = '';
      onDone([...list.children].filter((c) => c.dataset.id).map((c) => Number(c.dataset.id)));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

// ------------------------------------------------------------------ show / hide password
// Every password box gets an eye button beside it, wherever it appears (login, first run, settings, lock screen).
const EYE = P('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>');
const EYE_OFF = P('<path d="M3 3l18 18"/><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6C3.6 8.5 2 12 2 12s3.6 7 10 7c1.6 0 3-.4 4.3-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>');
function addEye(input) {
  if (input.dataset.eye) return;
  input.dataset.eye = '1';
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'eye'; b.innerHTML = EYE;
  b.setAttribute('aria-label', T('إظهار كلمة المرور')); b.setAttribute('aria-pressed', 'false');
  b.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    b.innerHTML = show ? EYE_OFF : EYE;
    b.setAttribute('aria-pressed', String(show));
    b.setAttribute('aria-label', show ? T('إخفاء كلمة المرور') : T('إظهار كلمة المرور'));
    input.focus();
  });
  input.after(b);
}
const scanEyes = (root) => { if (root.querySelectorAll) root.querySelectorAll('input[type="password"]').forEach(addEye); };
if (typeof document !== 'undefined') {
  new MutationObserver((list) => { for (const m of list) m.addedNodes.forEach((n) => { if (n.nodeType === 1) { if (n.matches?.('input[type="password"]')) addEye(n); scanEyes(n); } }); })
    .observe(document.documentElement, { childList: true, subtree: true });
  scanEyes(document);
}
