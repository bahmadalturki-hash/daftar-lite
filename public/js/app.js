// دفتر — the whole app on one screen. Hash routes so the iPhone back-swipe works:
//   #/            last session (or empty state)
//   #/s/12        a session          #/s/12/i/5   one item (صنف) inside it
//   #/messages    chat with الإدارة  #/settings   account
//   #/admin       users (admin)      #/admin/u/3  one user (admin)
import { $, $$, esc, api, setCsrf, ICON, toast, actionSheet, bottomSheet, confirmSheet, paint, makeSortable } from './ui.js';
import { pinGate, isLocked, watchBackground } from './lock.js';
import { parseEntry } from './parse.js';
import { T, LANGS, lang, setLang, LOC, LOCG, SPEECH } from './i18n.js';
import { evaluateSheet, colName } from './formula.js';
import { CURRENCIES, lineValue, profitCalc, ledgerTotals } from './calc.js';

const startHash = location.hash; // a shared-session link survives the login screen
const S = { user: null, config: null, pages: [], projects: [], page: null, tab: 'items', editing: false, drawerEdit: false, unread: 0, adminOnline: false, kindChip: 'auto', listUser: null };
const app = $('#app');

// never zoom: iOS Safari ignores user-scalable=no for pinch, so block its pinch gestures too
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

const KINDS = {
  accounts: { label: T('حسابات'), icon: ICON.book, color: '#5856d6' },
  order: { label: T('طلب'), icon: ICON.box, color: '#ff9500' },
  money: { label: T('فلوس'), icon: ICON.money, color: '#34c759' },
  topic: { label: T('موضوع'), icon: ICON.note, color: '#30b0c7' },
};
const ENTRY = {
  buy: { label: T('شراء'), short: T('ش#short'), cls: 'k-buy' },
  sale: { label: T('بيع / أخذ'), short: T('ب#short'), cls: 'k-sale' },
  pay: { label: T('دفع'), short: T('د#short'), cls: 'k-pay' },
  expense: { label: T('مصروف'), short: T('م#short'), cls: 'k-expense' },
  note: { label: T('ملاحظة'), short: '✎', cls: 'k-note' },
};
const COLORS = ['#34c759', '#ff9500', '#ff3b30', '#ffcc00', '#007aff', '#5856d6', '#af52de', '#ff2d55', '#30b0c7', '#a2845e', '#8e8e93', '#00c7be'];

// ------------------------------------------------------------------ formatting
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const fmt = (n) => nf.format(Number(n) || 0);
const sym = (cur) => T((CURRENCIES[cur] || CURRENCIES.COIN).sym);
const money = (n, cur, signed = false) => `<span class="money">${signed && n > 0 ? '+' : ''}${fmt(n)}</span><span class="cur">${esc(sym(cur))}</span>`;
const signCls = (n) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
const ago = (t) => {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return T('الآن');
  if (s < 3600) return T('قبل {0} د', Math.floor(s / 60));
  if (s < 86400) return T('قبل {0} س', Math.floor(s / 3600));
  return new Date(t).toLocaleDateString(LOC, { day: 'numeric', month: 'short' });
};
const dayOf = (d) => { try { return new Date(`${d}T12:00:00`).toLocaleDateString(LOCG, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return d; } };
const timeOf = (t) => new Date(t).toLocaleString(LOC, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const dateOf = (t) => new Date(t).toLocaleDateString(LOC, { day: 'numeric', month: 'short', year: 'numeric' });
const daysText = (n) => (n <= 0 ? T('أقل من يوم') : n === 1 ? T('يوم') : n === 2 ? T('يومين') : n <= 10 ? T('{0} أيام', n) : T('{0} يوم', n));
const pctText = (n) => `${fmt(n)}${T('٪')}`;
// a date input (YYYY-MM-DD) ⇄ a timestamp at local noon, so the day never shifts with the time zone
const toDateInput = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fromDateInput = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], 12).getTime() : Date.now(); };
const toNum = (v) => { const s = String(v ?? '').replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[٫,]/g, '.').replace(/[٪%\s]/g, ''); return s === '' ? null : Number(s); };

// ------------------------------------------------------------------ theme
// «classic» = the iOS look (auto/light/dark). The others are skins drawn over the light palette.
const THEMES = [
  { k: 'dark', label: T('داكن'), sub: T('الأساسي') },
  { k: 'light', label: T('فاتح'), sub: '' },
  { k: 'auto', label: T('تلقائي'), sub: T('حسب الجوال') },
  { k: 'white', label: T('أبيض'), sub: T('نظيف وبسيط') },
  { k: 'gray', label: T('رمادي'), sub: T('هادي') },
  { k: 'metal', label: T('ميتاليك'), sub: T('رمادي يلمع، 3D') },
  { k: 'pearl', label: T('لؤلؤي'), sub: T('يلمع بألوان') },
];
const SKINS = new Set(['white', 'gray', 'metal', 'pearl']);
const BAR_COLOR = { light: '#f2f2f7', dark: '#000000', white: '#ffffff', gray: '#e3e5e9', metal: '#1b1e23', pearl: '#f7f0fd' };
const media = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const pref = S.user?.theme || localStorage.getItem('theme') || 'dark'; // dark is the default
  const dark = pref === 'dark' || pref === 'metal' || (pref === 'auto' && media.matches); // the metal skin is a dark one
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  if (SKINS.has(pref)) root.dataset.skin = pref; else delete root.dataset.skin;
  // the phone's status bar takes the colour of the theme
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = BAR_COLOR[pref] || (m.media.includes('dark') ? '#000000' : '#f2f2f7'); });
}
media.addEventListener?.('change', applyTheme);
applyTheme();

// ------------------------------------------------------------------ boot
window.addEventListener('auth-lost', () => { S.user = null; renderAuth(); });
// the 6-digit lock: a data request refused because the app is locked brings the lock screen up
window.addEventListener('pin-needed', async (e) => {
  if (isLocked() || !S.user) return;
  await pinGate({ mode: e.detail === 'PIN_SETUP' ? 'setup' : 'unlock', username: S.user?.display_name || S.user?.username });
  afterUnlock();
});
async function afterUnlock() {
  try { const me = await api('GET', '/api/me'); S.user = me.user; setCsrf(me.csrf); applyTheme(); await loadPages(); route(); } catch { /* */ }
}
watchBackground({ isSignedIn: () => !!S.user, onUnlocked: afterUnlock, username: () => S.user?.display_name || S.user?.username || '' });

/** Make sure the session is open: ask for the PIN (or to choose one) before anything is shown. */
async function ensurePin(me, { fresh = false } = {}) {
  if (me.pin === 'setup') await pinGate({ mode: 'setup', needPassword: me.needPassword });
  else if (me.pin === 'locked') await pinGate({ mode: 'unlock', username: me.user.username });
  else if (!fresh) {
    // every time the app is opened: lock first, then ask
    await api('POST', '/api/pin/lock', {});
    await pinGate({ mode: 'unlock', username: me.user.display_name || me.user.username });
  }
  const now = await api('GET', '/api/me');
  S.user = now.user; setCsrf(now.csrf); applyTheme();
}

// the language picker (sign-in screen and Settings): the choice stays on this device
const langSeg = () => `<div class="seg lang-seg" role="group" aria-label="${T('اللغة')} / Language">${LANGS.map((l) => `<button type="button" data-lang="${l.k}" lang="${l.k}" class="${l.k === lang ? 'on' : ''}">${l.label}</button>`).join('')}</div>`;
document.addEventListener('click', (e) => { const b = e.target.closest('[data-lang]'); if (b) setLang(b.dataset.lang); });

async function boot() {
  try { S.config = await api('GET', '/api/config'); } catch { S.config = { registration: false }; }
  try {
    const me = await api('GET', '/api/me');
    S.user = me.user; setCsrf(me.csrf); applyTheme();
    await ensurePin(me);
    await loadPages();
    route();
    pollUnread();
  } catch { renderAuth(); }
}
window.addEventListener('hashchange', () => {
  // a sheet left open must not float over the next screen (iPhone back-swipe): cancel it
  for (const s of $$('.modal-scrim')) (s.querySelector('[data-x]') || s.querySelector('[data-i="-1"]'))?.click();
  if (S.user) route();
});

async function loadPages() {
  const r = await api('GET', '/api/pages');
  S.pages = r.pages; S.projects = r.projects;
}

// ------------------------------------------------------------------ auth screens
function renderAuth(mode = 'login', extra = {}) {
  renderFab();
  closeDrawer(true);
  // the very first time, the app has only the Admin account and it has no password yet: Admin chooses it here
  const first = !!S.config?.setup;
  const adminName = S.config?.adminName || 'Admin';
  if (first) mode = 'register';
  const tabs = [['login', T('دخول')], ...(S.config?.registration ? [['register', T('حساب جديد')]] : []), ['recover', T('نسيت كلمة المرور')]];
  app.innerHTML = `<div class="auth">
    ${langSeg()}
    <img class="logo" src="/icon-192.png" alt="">
    <h1>${T('دفتر ليو بيتا')}</h1>
    <p class="lead">${first ? `${T('أول دخول: اختر كلمة المرور للمدير')} <b>${esc(adminName)}</b>` : mode === 'recover' ? T('اكتب رقم الاستعادة اللي عطيناك إياه') : T('اسم المستخدم وكلمة المرور، وبس')}</p>
    ${first ? '' : `<div class="seg" id="authTabs">${tabs.map(([k, l]) => `<button data-mode="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>`}
    <form id="authForm" autocomplete="on">
      <div class="group-title"></div>
      <div class="group">
        <div class="field"><label>${T('المستخدم')}</label><input name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required maxlength="32" value="${esc(first ? adminName : extra.username || '')}"${first ? ' readonly' : ''}></div>
        ${mode === 'recover' ? `<div class="field"><label>${T('رقم الاستعادة')}</label><input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="0000-0000-0000-0000" required maxlength="24"></div>` : ''}
        <div class="field"><label>${mode === 'recover' ? T('كلمة جديدة') : T('كلمة المرور')}</label><input name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required maxlength="128" ${mode === 'login' ? '' : 'minlength="8"'}></div>
      </div>
      ${mode !== 'login' ? `<div class="note-box">${T('كلمة المرور ٨ أحرف أو أكثر. بعدها نعطيك')} <b>${T('رقم استعادة')}</b> ${T('من ١٦ رقم: اكتبه واحفظه، هو الطريقة الوحيدة لاسترجاع الحساب لو نسيت كلمة المرور.')}</div>` : ''}
      <div class="err-box" id="authErr"></div>
      <button class="btn" type="submit">${first ? T('حفظ كلمة المرور والدخول') : mode === 'login' ? T('دخول') : mode === 'register' ? T('إنشاء الحساب') : T('استعادة الحساب')}</button>
    </form>
    <div class="note-box center">🔒 ${T('بدون إيميل، بدون رقم جوال، بدون تتبّع أو موقع.')}</div>
  </div>`;
  $('#authTabs')?.addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) renderAuth(b.dataset.mode, { username: $('[name=username]').value }); });
  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; $('#authErr').textContent = '';
    try {
      const r = await api('POST', mode === 'login' ? '/api/login' : mode === 'register' ? '/api/register' : '/api/recover', f);
      S.user = r.user; setCsrf(r.csrf); applyTheme();
      if (r.recoveryCode) await showRecovery(r.recoveryCode, mode === 'recover');
      app.innerHTML = '';
      await ensurePin(await api('GET', '/api/me'), { fresh: true });
      S.config = await api('GET', '/api/config');
      await loadPages();
      location.hash = startHash.startsWith('#/share/') ? startHash : '#/';
      route();
      pollUnread();
    } catch (err) { $('#authErr').textContent = err.message; btn.disabled = false; }
  });
}

function showRecovery(code, renewed) {
  return new Promise((resolve) => {
    app.innerHTML = `<div class="auth">
      <div class="large-title centered">🔑</div>
      <h1>${renewed ? T('رقم استعادة جديد') : T('رقم الاستعادة')}</h1>
      <p class="lead">${T('دوّنه الحين في النوتة أو في أي مكان عندك.')} <b>${T('ما فيه أي طريقة ثانية لاسترجاع الحساب')}</b>${T('، والرقم ما راح يظهر مرة ثانية.')}</p>
      <div class="code-box">${esc(code)}</div>
      <div class="note-box">${T('لو نسيت كلمة المرور: اختر «نسيت كلمة المرور» واكتب هذا الرقم.')} ${renewed ? T('الرقم القديم ما عاد يشتغل.') : ''}</div>
      <button class="btn" id="saved">${T('حفظته')} ✓</button>
    </div>`;
    $('#saved').addEventListener('click', resolve);
  });
}

// ------------------------------------------------------------------ router
function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const parts = h.split('/').filter(Boolean);
  ensureDrawer();
  clearInterval(chatTimer); player.stop(); renderFab();
  if (parts[0] === 's' && parts[1]) return parts[2] === 'i' && parts[3] ? showItem(+parts[1], +parts[3]) : showPage(+parts[1]);
  if (parts[0] === 'messages') return showMessages();
  if (parts[0] === 'settings') return showSettings();
  if (parts[0] === 'notes') return showNotes();
  if (parts[0] === 'admin' && S.user.role === 'admin') return parts[1] === 'u' && parts[2] ? showAdminUser(+parts[2]) : showAdmin();
  if (parts[0] === 'chat' && S.user.role === 'admin' && parts[1]) return showMessages(+parts[1], parts[2] === 's' ? +parts[3] : 0);
  if (parts[0] === 'share' && parts[1] && parts[2]) {
    // a shared session: the admin lands in the chat with that user, the owner in the session itself
    if (S.user.role === 'admin') location.replace(`#/chat/${+parts[1]}/s/${+parts[2]}`);
    else location.replace(+parts[1] === S.user.id ? `#/s/${+parts[2]}` : '#/');
    return;
  }
  // the admin's home is the list of everyone
  if (S.user.role === 'admin' && !parts.length) { location.replace('#/admin'); return; }
  const last = Number(localStorage.getItem('lastPage'));
  const target = S.pages.find((p) => p.id === last) || S.pages.find((p) => !p.done) || S.pages[0];
  if (target) { location.replace(`#/s/${target.id}`); return; }
  showEmpty();
}
const go = (h) => { location.hash = h; };

function navBar({ left = '', right = '', title = '', large = '', sub = '' }) {
  return `<div class="nav" id="nav"><div class="nav-row">${right || '<span class="nav-btn"></span>'}<div class="nav-title" id="navTitle">${title}</div>${left || '<span class="nav-btn"></span>'}</div>${large ? `<div class="large-title">${large}</div>` : ''}${sub ? `<div class="large-sub">${sub}</div>` : ''}</div>`;
}
const menuBtn = () => `<button class="nav-btn" data-act="drawer" aria-label="${T('الجلسات')}">${ICON.menu}</button>`;
function watchScroll() {
  const nav = $('#nav');
  const onScroll = () => nav && nav.classList.toggle('scrolled', window.scrollY > 4);
  window.onscroll = onScroll; onScroll();
}

// ------------------------------------------------------------------ drawer (sessions list, like the Claude side bar)
let drawerEl, scrimEl;
function ensureDrawer() {
  if (drawerEl) return;
  scrimEl = document.createElement('div'); scrimEl.className = 'scrim';
  drawerEl = document.createElement('aside'); drawerEl.className = 'drawer';
  document.body.append(scrimEl, drawerEl);
  scrimEl.addEventListener('click', () => closeDrawer());
  drawerEl.addEventListener('click', onDrawerClick);
  // swipe the drawer closed
  let sx = null;
  drawerEl.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
  drawerEl.addEventListener('touchend', (e) => { if (sx !== null && sx - e.changedTouches[0].clientX > 60) closeDrawer(); sx = null; });
}
// swipe from the left edge opens it
let edgeX = null;
document.addEventListener('touchstart', (e) => { const x = e.touches[0].clientX; edgeX = x < 24 && S.user ? x : null; }, { passive: true });
document.addEventListener('touchend', (e) => { if (edgeX !== null && e.changedTouches[0].clientX - edgeX > 70) openDrawer(); edgeX = null; });

function openDrawer() { ensureDrawer(); renderDrawer(); drawerEl.classList.add('open'); scrimEl.classList.add('open'); }
function closeDrawer(remove) {
  if (!drawerEl) return;
  drawerEl.classList.remove('open'); scrimEl.classList.remove('open');
  S.drawerEdit = false;
  if (remove) { drawerEl.remove(); scrimEl.remove(); drawerEl = scrimEl = null; }
}

function pageRow(p) {
  const k = KINDS[p.kind] || KINDS.accounts;
  const active = S.page && S.page.id === p.id;
  return `<div class="drow${active ? ' active' : ''}${p.done ? ' done' : ''}" data-id="${p.id}">
    ${S.drawerEdit ? `<span class="dhandle" data-handle>${ICON.grip}</span>` : `<span class="dico" data-fg="${k.color}">${k.icon}</span>`}
    <button class="dlabel" data-open="${p.id}"><span class="title">${esc(p.name)}</span>${p.done ? `<span class="dtag">${T('منتهية')}</span>` : ''}</button>
    <button class="more" data-more="${p.id}" aria-label="${T('خيارات')}">${ICON.more}</button>
  </div>`;
}

function renderDrawer() {
  if (!drawerEl) return;
  const pinned = S.pages.filter((p) => p.pinned);
  const rest = S.pages.filter((p) => !p.pinned);
  const loose = rest.filter((p) => !p.project_id || !S.projects.some((pr) => pr.id === p.project_id));
  const u = S.user;
  drawerEl.innerHTML = `
    <div class="drawer-scroll">
      <div class="dtop">
        <button class="dnav" data-act="new">${ICON.plus}<span>${T('جلسة جديدة')}</span></button>
        <button class="dnav" data-act="projects">${ICON.projects}<span>${T('المشاريع')}</span></button>
      </div>
      ${pinned.length ? `<div class="dsec"><button class="dsec-h" data-act="none">${T('المثبّتة')}</button><div class="dlist" data-list="pinned">${pinned.map(pageRow).join('')}</div></div>` : ''}
      ${S.projects.map((pr) => {
        const list = rest.filter((p) => p.project_id === pr.id);
        return `<div class="dsec"><button class="dsec-h" data-collapse="${pr.id}">${esc(pr.name)} <span class="chev${pr.collapsed ? ' closed' : ''}">${ICON.chev}</span></button>
          ${pr.collapsed ? '' : `<div class="dlist" data-list="p${pr.id}">${list.map(pageRow).join('') || `<div class="dempty">${T('ما فيه جلسات')}</div>`}</div>`}</div>`;
      }).join('')}
      <div class="dsec">${S.projects.length || pinned.length ? `<div class="dsec-h static">${T('الجلسات')}</div>` : ''}<div class="dlist" data-list="loose">${loose.map(pageRow).join('') || (S.pages.length ? '' : `<div class="dempty">${T('اضغط «جلسة جديدة» وابدأ')}</div>`)}</div></div>
    </div>
    <div class="drawer-foot">
      ${S.drawerEdit ? `<button class="pill" data-act="doneEdit">${T('تم الترتيب')}</button>` : ''}
      <button class="account" data-act="account"><span class="avatar">${esc((u.display_name || u.username).slice(0, 1))}</span><span class="grow"><b>${esc(u.display_name || u.username)}</b>${u.role === 'admin' ? `<span class="sub"> · ${T('المدير')}</span>` : ''}</span>${S.unread ? `<span class="unread">${S.unread}</span>` : ''}<span class="chev">${ICON.chev}</span></button>
    </div>`;
  paint(drawerEl);
  for (const list of $$('.dlist', drawerEl)) makeSortable(list, async (ids) => {
    const all = [...$$('.dlist [data-id]', drawerEl)].map((el) => Number(el.dataset.id));
    S.pages.sort((a, b) => all.indexOf(a.id) - all.indexOf(b.id));
    try { await api('POST', '/api/pages/reorder', { ids: all }); } catch (e) { toast(e.message); }
  });
}

async function onDrawerClick(e) {
  const t = e.target.closest('[data-act],[data-open],[data-more],[data-collapse]');
  if (!t) return;
  if (t.dataset.open) { closeDrawer(); go(`#/s/${t.dataset.open}`); return; }
  if (t.dataset.collapse) {
    const pr = S.projects.find((p) => p.id === +t.dataset.collapse);
    pr.collapsed = !pr.collapsed; renderDrawer();
    api('PATCH', `/api/projects/${pr.id}`, { collapsed: pr.collapsed }).catch(() => {});
    return;
  }
  if (t.dataset.more) return pageMenu(S.pages.find((p) => p.id === +t.dataset.more));
  const act = t.dataset.act;
  if (act === 'new') { closeDrawer(); return newPage(); }
  if (act === 'projects') return projectsSheet();
  if (act === 'doneEdit') { S.drawerEdit = false; return renderDrawer(); }
  if (act === 'account') {
    const v = await actionSheet(S.user.display_name || S.user.username, [
      ...(S.user.role === 'admin' ? [{ label: T('المستخدمين'), value: 'admin' }] : [{ label: `${T('الرسائل مع الإدارة')}${S.unread ? ` (${S.unread})` : ''}`, value: 'messages' }]),
      { label: T('ملاحظاتي'), value: 'notes' },
      { label: T('ترتيب الجلسات'), value: 'sort' },
      { label: T('الإعدادات'), value: 'settings' },
      { label: T('تسجيل الخروج'), value: 'logout', danger: true },
    ]);
    if (v === 'sort') { S.drawerEdit = true; return renderDrawer(); }
    if (v === 'logout') return logout();
    if (v) { closeDrawer(); go(`#/${v}`); }
  }
}

async function pageMenu(p) {
  if (!p) return;
  const v = await actionSheet(`${p.name} · ${T('رقم')} ${p.code}`, [
    { label: p.pinned ? T('إلغاء التثبيت') : T('تثبيت'), value: 'pin' },
    { label: T('تغيير الاسم'), value: 'rename' },
    { label: T('نقل إلى مشروع'), value: 'move' },
    { label: p.done ? T('إعادة فتح الجلسة') : T('إنهاء الجلسة'), value: 'done' },
    { label: T('نسخ رقم المشاركة'), value: 'code' },
    ...(S.user.role === 'admin' ? [] : [{ label: T('مشاركة الجلسة مع الإدارة'), value: 'share' }]),
    { label: T('حذف الجلسة'), value: 'delete', danger: true },
  ]);
  if (!v) return;
  try {
    if (v === 'pin') await api('PATCH', `/api/pages/${p.id}`, { pinned: !p.pinned });
    if (v === 'done') await api('PATCH', `/api/pages/${p.id}`, { done: !p.done });
    if (v === 'rename') {
      const name = await bottomSheet({ title: T('اسم الجلسة'), html: `<div class="group"><div class="field"><input name="n" maxlength="60" value="${esc(p.name)}"></div></div>`, onOk: (s) => s.querySelector('[name=n]').value.trim() || false });
      if (!name) return;
      await api('PATCH', `/api/pages/${p.id}`, { name });
    }
    if (v === 'move') {
      const opts = [{ label: T('بدون مشروع'), value: 'none' }, ...S.projects.map((pr) => ({ label: pr.name, value: String(pr.id) })), { label: T('+ مشروع جديد'), value: 'new' }];
      let pv = await actionSheet(T('نقل إلى'), opts);
      if (!pv) return;
      if (pv === 'new') { const id = await newProject(); if (!id) return; pv = String(id); }
      await api('PATCH', `/api/pages/${p.id}`, { project_id: pv === 'none' ? null : Number(pv) });
    }
    if (v === 'share') return shareSession(p);
    if (v === 'code') { await copy(p.code); toast(`${T('انسخ الرقم')} ${p.code}`); return; }
    if (v === 'delete') {
      if (!(await confirmSheet(`${T('حذف')} «${p.name}» ${T('وكل اللي فيها؟')}`, T('حذف الجلسة')))) return;
      await api('DELETE', `/api/pages/${p.id}`);
      if (S.page?.id === p.id) { S.page = null; localStorage.removeItem('lastPage'); }
    }
    await loadPages(); renderDrawer();
    if (S.page?.id === p.id) showPage(p.id, true);
    else if (v === 'delete' && !S.page) route();
  } catch (e) { toast(e.message); }
}

async function copy(text) { try { await navigator.clipboard.writeText(text); } catch { /* not allowed: the toast still shows it */ } }

async function newProject() {
  const name = await bottomSheet({ title: T('مشروع جديد'), okLabel: T('إضافة'), html: `<div class="group"><div class="field"><input name="n" maxlength="40" placeholder="${T('اسم المشروع، مثلاً: موسم التمر')}"></div></div>`, onOk: (s) => s.querySelector('[name=n]').value.trim() || false });
  if (!name) return null;
  const r = await api('POST', '/api/projects', { name });
  await loadPages(); renderDrawer();
  return r.id;
}

async function projectsSheet() {
  const html = `<div class="group" id="projList">${S.projects.map((p) => `<div class="row" data-id="${p.id}"><span data-handle class="dhandle">${ICON.grip}</span><span class="grow title">${esc(p.name)}</span><span class="sub">${S.pages.filter((x) => x.project_id === p.id).length}</span><button class="more" data-pm="${p.id}">${ICON.more}</button></div>`).join('') || `<div class="row"><span class="sub">${T('ما عندك مشاريع. المشروع يجمع عدة جلسات تحت عنوان واحد.')}</span></div>`}</div>
    <div class="group-title"></div><div class="group"><button class="row center" data-newproj>+ ${T('مشروع جديد')}</button></div>`;
  await bottomSheet({
    title: T('المشاريع'), html, okLabel: T('تم'),
    onMount: (sheet, close) => {
      makeSortable($('#projList', sheet), (ids) => { api('POST', '/api/projects/reorder', { ids }).then(loadPages).then(renderDrawer).catch((e) => toast(e.message)); });
      sheet.addEventListener('click', async (e) => {
        if (e.target.closest('[data-newproj]')) { close(); await newProject(); return projectsSheet(); }
        const pm = e.target.closest('[data-pm]');
        if (!pm) return;
        const pr = S.projects.find((p) => p.id === +pm.dataset.pm);
        const v = await actionSheet(pr.name, [{ label: T('تغيير الاسم'), value: 'rename' }, { label: T('حذف المشروع (الجلسات تبقى)'), value: 'del', danger: true }]);
        if (!v) return;
        close();
        try {
          if (v === 'rename') {
            const name = await bottomSheet({ title: T('اسم المشروع'), html: `<div class="group"><div class="field"><input name="n" maxlength="40" value="${esc(pr.name)}"></div></div>`, onOk: (s) => s.querySelector('[name=n]').value.trim() || false });
            if (name) await api('PATCH', `/api/projects/${pr.id}`, { name });
          } else await api('DELETE', `/api/projects/${pr.id}`);
          await loadPages(); renderDrawer();
        } catch (err) { toast(err.message); }
        projectsSheet();
      });
    },
  });
}

async function newPage() {
  const cur = S.user.currency || 'SAR';
  const r = await bottomSheet({
    title: T('جلسة جديدة'), okLabel: T('إنشاء'),
    html: `<div class="group"><div class="field"><input name="name" maxlength="60" placeholder="${T('اسم الجلسة، مثلاً: تمر الخرج')}"></div></div>
      <div class="group-title">${T('نوع الجلسة')}</div>
      <div class="kinds" id="kinds">${Object.entries(KINDS).map(([k, v], i) => `<button type="button" class="kind-card${i === 0 ? ' on' : ''}" data-k="${k}"><span class="ico" data-bg="${v.color}">${v.icon}</span><b>${v.label}</b></button>`).join('')}</div>
      <div class="group-title">${T('العملة')}</div>
      <div class="group"><div class="field"><select name="currency">${Object.entries(CURRENCIES).map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(T(v.label))} — ${esc(T(v.sym))}</option>`).join('')}</select></div></div>
      ${S.projects.length ? `<div class="group-title">${T('المشروع')}</div><div class="group"><div class="field"><select name="project"><option value="">${T('بدون مشروع')}</option>${S.projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div></div>` : ''}`,
    onMount: (sheet) => {
      paint(sheet);
      sheet.querySelector('#kinds').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (!b) return; $$('.kind-card', sheet).forEach((x) => x.classList.toggle('on', x === b)); });
    },
    onOk: async (sheet) => {
      const name = sheet.querySelector('[name=name]').value.trim();
      if (!name) throw new Error(T('اكتب اسم الجلسة'));
      const kind = sheet.querySelector('.kind-card.on').dataset.k;
      const project_id = sheet.querySelector('[name=project]')?.value || null;
      return api('POST', '/api/pages', { name, kind, currency: sheet.querySelector('[name=currency]').value, project_id: project_id ? Number(project_id) : null });
    },
  });
  if (!r) return;
  await loadPages();
  S.tab = r.page.kind === 'topic' ? 'sheet' : 'items';
  go(`#/s/${r.page.id}`);
}

// ------------------------------------------------------------------ empty state
function showEmpty() {
  S.page = null;
  app.innerHTML = navBar({ left: menuBtn(), large: T('دفتر') }) + `<div class="content"><div class="empty"><div class="big">📒</div><b>${T('ما عندك جلسات')}</b><p>${T('الجلسة صفحة تحط فيها أصنافك (تمر، برتقال…) ومين أخذ ومين دفع، والبرنامج يحسب كل شي بنفسه.')}</p><button class="btn" data-act="new">${T('جلسة جديدة')}</button></div></div>`;
  app.onclick = (e) => { const a = e.target.closest('[data-act]')?.dataset.act; if (a === 'drawer') openDrawer(); if (a === 'new') newPage(); };
  watchScroll();
}

// ------------------------------------------------------------------ session (page)
async function showPage(id, keepScroll = false) {
  const y = window.scrollY;
  try { S.page = (await api('GET', `/api/pages/${id}`)).page; } catch (e) { toast(e.message); localStorage.removeItem('lastPage'); location.replace('#/'); return; }
  localStorage.setItem('lastPage', id);
  const tabs = tabsFor(S.page);
  if (!S.tabTouched || !tabs.some(([k]) => k === S.tab)) S.tab = tabs[0][0];
  renderPage();
  if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
}

function statsGrid(t, cur) {
  const cells = [
    [T('رأس المال'), money(t.capital, cur)], [T('المنصرف'), money(t.spent, cur)], [T('المبيعات'), money(t.soldValue, cur)],
    [T('اندفع'), `<span class="pos">${money(t.paid, cur)}</span>`], [T('المفروض يندفع'), `<span class="${t.due > 0 ? 'neg' : ''}">${money(t.due, cur)}</span>`], [T('قيمة الباقي'), money(t.stockValue, cur)],
  ];
  return `<div class="stats">${cells.map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('')}</div>`;
}

const tabsFor = (p) => (p.kind === 'topic' ? [['notes', T('الكلام')], ['sheet', T('الجدول')]] : [['items', p.kind === 'money' ? T('الحسابات') : T('الأصناف')], ['notes', T('الكلام')], ['sheet', T('الجدول')]]);
const undoBtn = () => `<button class="nav-btn" data-act="undo" aria-label="${T('تراجع')}">${ICON.undo}</button>`;

async function doUndo() {
  try {
    const r = await api('POST', '/api/undo', {});
    toast(`${T('تراجعت:')} ${T(r.label)}`);
    await loadPages(); renderDrawer();
    if (r.page_id && S.page && r.page_id !== S.page.id && location.hash.startsWith('#/s/')) return go(`#/s/${r.page_id}`);
    route();
  } catch (e) { toast(e.message); }
}

function renderPage() {
  const p = S.page;
  const k = KINDS[p.kind] || KINDS.accounts;
  const isOther = p.owner_id !== S.user.id;
  const sub = `<span class="badge-code">${T('رقم')} ${esc(p.code)}</span><span>${esc(k.label)} · ${esc(T(CURRENCIES[p.currency]?.label || ''))}</span>${p.done ? `<span class="dtag">${T('منتهية')}</span>` : ''}${isOther ? `<span>· ${esc(p.owner_name)}</span>` : ''}`;
  const right = `<span class="nav-group">${S.tab === 'items' ? `<button class="nav-btn" data-act="edit">${S.editing ? `<b>${T('تم')}</b>` : T('تعديل')}</button>` : `<button class="nav-btn" data-act="pagemenu">${ICON.more}</button>`}${undoBtn()}</span>`;
  const body = S.tab === 'items' ? itemsTab(p) : S.tab === 'notes' ? notesTab(p) : sheetTab(p);
  app.innerHTML = navBar({ left: menuBtn(), right, title: esc(p.name), large: `<span class="ico" data-bg="${k.color}">${k.icon}</span>${esc(p.name)}`, sub })
    + `<div class="content${S.editing ? ' editing' : ''}${S.tab === 'notes' ? ' chat-mode' : ''}">
      <div class="seg" id="tabs">${tabsFor(p).map(([key, l]) => `<button data-tab="${key}" class="${S.tab === key ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div id="tabBody">${body}</div>
    </div>${S.tab !== 'sheet' && !S.editing ? pageComposerHtml() : ''}`;
  paint(app);
  watchScroll();
  // the large title fades into the small one
  $('#navTitle').style.opacity = '0';
  window.onscroll = () => { $('#nav')?.classList.toggle('scrolled', window.scrollY > 4); const t = $('#navTitle'); if (t) t.style.opacity = window.scrollY > 40 ? '1' : '0'; };
  app.onclick = onPageClick;
  if (S.tab === 'items') makeSortable($('#items'), async (ids) => { try { await api('POST', `/api/pages/${p.id}/items/reorder`, { ids }); } catch (e) { toast(e.message); } });
  if (S.tab === 'sheet') mountSheet(p);
  if (S.tab !== 'sheet' && !S.editing) mountPageComposer(p);
  if (S.tab === 'notes') window.scrollTo(0, document.body.scrollHeight);
}

function itemsTab(p) {
  const t = p.totals;
  const hero = p.items.length ? `<div class="hero">
      <div class="hero-label">${t.profit >= 0 ? (t.partnerShare ? T('صافي الربح بعد القسمة') : T('الربح')) : T('الخسارة')}</div>
      <div class="hero-value ${signCls(t.profit)}">${money(t.profit, p.currency, true)}</div>
      ${t.partnerShare ? `<div class="hero-sub">${T('قبل القسمة')} ${money(t.grossProfit, p.currency)} · ${T('نصيب القسمة')} ${money(t.partnerShare, p.currency)}</div>` : ''}
      ${statsGrid(t, p.currency)}
    </div>` : '';
  const cards = p.items.map((it) => {
    const tt = it.totals;
    return `<div class="card" data-id="${it.id}">
      <span class="minus"><button class="minus-btn" data-delitem="${it.id}" aria-label="${T('حذف')}">−</button></span>
      <span class="stripe" data-bg="${esc(it.color)}"></span>
      <button class="body" data-item="${it.id}">
        <div class="name"><span>${esc(it.name)}</span><span class="chev">${S.editing ? '' : '‹'}</span></div>
        <div class="mini">
          <span>${T('الباقي')}<b class="num">${fmt(tt.remainingQty)} <small>${esc(T(it.unit))}</small></b></span>
          <span>${tt.profit >= 0 ? T('ربح') : T('خسارة')}<b class="${signCls(tt.profit)}">${money(tt.profit, p.currency)}</b></span>
          <span>${T('المفروض يندفع')}<b class="${tt.due > 0 ? 'neg' : ''}">${money(tt.due, p.currency)}</b></span>
        </div>
        <div class="when">${it.timeline ? `${T('سُجّل')} ${dateOf(it.timeline.start)} · ${it.timeline.finished ? `${T('خلص في')} ${daysText(it.timeline.days)}` : `${T('له')} ${daysText(it.timeline.days)}`}` : ''}${tt.split ? ` · ${T('قسمة')} ${pctText(tt.split)}` : ''}</div>
      </button>
      <span class="handle" data-handle>${ICON.grip}</span>
    </div>`;
  }).join('');
  return `${hero}
    <div class="items-head"><span class="sub">${p.items.length ? (p.kind === 'money' ? T('{0} حساب', p.items.length) : T('{0} صنف', p.items.length)) : ''}</span><span class="items-tools"><button class="add-mini" data-act="additem" aria-label="${T('صنف جديد')}">${ICON.plus}<span>${T('صنف#add')}</span></button>${p.items.length ? `<div class="seg mini-seg" id="layout"><button data-layout="list" class="${p.layout !== 'grid' ? 'on' : ''}" aria-label="${T('طولي')}">☰</button><button data-layout="grid" class="${p.layout === 'grid' ? 'on' : ''}" aria-label="${T('عرضي')}">▦</button></div>` : ''}</span></div>
    <div class="items${p.layout === 'grid' ? ' grid2' : ''}" id="items">${cards || `<div class="empty"><div class="big">🧺</div>${T('أضف أول صنف: تمر، برتقال، أي شي')}<div class="group-title"></div><button class="add-mini" data-act="additem">${ICON.plus}<span>${T('صنف جديد')}</span></button></div>`}</div>`;
}

async function onPageClick(e) {
  const t = e.target.closest('[data-act],[data-tab],[data-item],[data-delitem],[data-layout],[data-note]');
  if (!t) return;
  const p = S.page;
  if (t.dataset.layout) { p.layout = t.dataset.layout; renderPage(); api('PATCH', `/api/pages/${p.id}`, { layout: p.layout }).catch((err) => toast(err.message)); return; }
  if (t.dataset.note) return noteMenu(p.notes.find((n) => n.id === +t.dataset.note));
  if (t.dataset.tab) { S.tab = t.dataset.tab; S.tabTouched = true; S.editing = false; return renderPage(); }
  if (t.dataset.delitem) {
    const it = p.items.find((x) => x.id === +t.dataset.delitem);
    if (await confirmSheet(`${T('حذف')} «${it.name}» ${T('وكل سطوره؟')}`, T('حذف الصنف'))) { try { await api('DELETE', `/api/items/${it.id}`); showPage(p.id, true); } catch (err) { toast(err.message); } }
    return;
  }
  if (t.dataset.item) {
    if (S.editing) return itemSheet(p.items.find((x) => x.id === +t.dataset.item));
    return go(`#/s/${p.id}/i/${t.dataset.item}`);
  }
  const act = t.dataset.act;
  if (act === 'drawer') return openDrawer();
  if (act === 'edit') { S.editing = !S.editing; return renderPage(); }
  if (act === 'undo') return doUndo();
  if (act === 'additem') return itemSheet(null);
  if (act === 'pagemenu') return pageMenu(S.pages.find((x) => x.id === p.id) || p);
}

async function itemSheet(it) {
  const p = S.page;
  const color = it?.color || COLORS[p.items.length % COLORS.length];
  const r = await bottomSheet({
    title: it ? T('تعديل الصنف') : T('صنف جديد'), okLabel: it ? T('حفظ') : T('إضافة'),
    html: `<div class="group">
        <div class="field"><label>${T('الاسم')}</label><input name="name" maxlength="60" value="${esc(it?.name || '')}" placeholder="${T('مثلاً: تمر سكري')}"></div>
        <div class="field"><label>${T('الوحدة')}</label><input name="unit" maxlength="20" value="${esc(it?.unit || T('كرتون'))}"></div>
        <div class="field"><label>${T('سعر الشراء')}</label><input name="buy_price" inputmode="decimal" value="${it?.buy_price ?? ''}" placeholder="${T('اختياري')}"></div>
        <div class="field"><label>${T('سعر البيع')}</label><input name="sell_price" inputmode="decimal" value="${it?.sell_price ?? ''}" placeholder="${T('اختياري')}"></div>
        <div class="field"><label>${T('القسمة ٪')}</label><input name="split_pct" inputmode="decimal" value="${it?.split_pct ?? ''}" placeholder="${T('مثلاً ٥٠')}"></div>
        <div class="field"><label>${T('البائع')}</label><input name="seller" maxlength="60" value="${esc(it?.seller || '')}" placeholder="${T('اختياري')}"></div>
      </div>
      <div class="group-foot">${T('لو كتبت سعر البيع، أي «فلان أخذ ٥» بدون سعر ينحسب بهذا السعر.')}<br>${T('القسمة')} = ${T('نصيب الشريك أو البائع من الربح. مثال: شراء ١٠٠، بيع ٣٠٠، قسمة ٥٠٪')} ← ${T('صافي ربحك ١٠٠.')}</div>
      <div class="calc-live" id="liveCalc"></div>
      <div class="group-title">${T('اللون')}</div>
      <div class="group colors" id="colors">${COLORS.map((c) => `<button type="button" class="swatch${c === color ? ' on' : ''}" data-c="${c}" data-bg="${c}"></button>`).join('')}</div>
      <div class="group-title">${T('ملاحظات')}</div>
      <div class="group"><div class="field"><textarea name="notes" maxlength="4000" placeholder="${T('أي شي تبي تكتبه تحت الصنف')}">${esc(it?.notes || '')}</textarea></div></div>
      ${it ? `<div class="group-title"></div><button type="button" class="btn red" data-del>${T('حذف الصنف')}</button>` : ''}`,
    onMount: (sheet, close) => {
      paint(sheet);
      // as you type the prices, the profit per unit shows right under them
      const live = () => {
        const v = (n) => toNum(sheet.querySelector(`[name=${n}]`).value);
        const buy = v('buy_price'), sell = v('sell_price');
        const box = sheet.querySelector('#liveCalc');
        if (buy === null || sell === null || Number.isNaN(buy) || Number.isNaN(sell)) { box.innerHTML = ''; return; }
        const c = profitCalc({ buy, sell, split: v('split_pct') || 0 });
        box.innerHTML = `<div class="calc-line"><span>${T('ربح الوحدة قبل القسمة')}</span><b>${money(c.gross, p.currency)}</b></div>${c.split ? `<div class="calc-line"><span>${T('نصيب القسمة')} ${pctText(c.split)}</span><b>${money(c.partnerShare, p.currency)}</b></div>` : ''}<div class="calc-line big"><span>${T('صافي ربحك للوحدة')}</span><b class="${signCls(c.net)}">${money(c.net, p.currency)} <small>(${pctText(c.roi)})</small></b></div>`;
      };
      sheet.addEventListener('input', (e) => { if (e.target.matches('[name=buy_price],[name=sell_price],[name=split_pct]')) live(); });
      live();
      sheet.querySelector('#colors').addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) $$('.swatch', sheet).forEach((x) => x.classList.toggle('on', x === b)); });
      sheet.querySelector('[data-del]')?.addEventListener('click', async () => {
        if (!(await confirmSheet(`${T('حذف')} «${it.name}» ${T('وكل سطوره؟')}`, T('حذف الصنف')))) return;
        await api('DELETE', `/api/items/${it.id}`); close('deleted');
      });
    },
    onOk: async (sheet) => {
      const v = (n) => sheet.querySelector(`[name=${n}]`).value;
      const body = { name: v('name').trim(), unit: v('unit').trim(), buy_price: v('buy_price'), sell_price: v('sell_price'), split_pct: v('split_pct').replace(/[٪%\s]/g, ''), seller: v('seller').trim(), notes: v('notes'), color: sheet.querySelector('.swatch.on')?.dataset.c };
      if (!body.name) throw new Error(T('اكتب اسم الصنف'));
      return it ? api('PATCH', `/api/items/${it.id}`, body) : api('POST', `/api/pages/${p.id}/items`, body);
    },
  });
  if (r) {
    if (location.hash.includes('/i/') && r === 'deleted') return go(`#/s/${p.id}`);
    if (location.hash.includes('/i/')) return showItem(p.id, it.id, true);
    showPage(p.id, true);
  }
}

// ------------------------------------------------------------------ «الكلام»: notes shown like a chat, each one editable
function notesTab(p) {
  if (!p.notes.length) return `<div class="empty"><div class="big">💬</div>${T('اكتب تحت أي شي: ملاحظة، فكرة، طلب. تقدر تعدّلها أو تحذفها بعدين.')}</div>`;
  let lastDay = '';
  return `<div class="notes">${p.notes.map((n) => {
    const day = new Date(n.created_at).toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long' });
    const sep = day !== lastDay ? `<div class="chat-time">${day}</div>` : '';
    lastDay = day;
    return `${sep}<button class="note" data-note="${n.id}"><div class="prewrap">${esc(n.body)}</div><div class="note-meta">${new Date(n.created_at).toLocaleTimeString(LOC, { hour: 'numeric', minute: '2-digit' })}${n.edited_at ? T(' · معدّلة') : ''}${n.source === 'voice' ? ' · 🎤' : ''}</div></button>`;
  }).join('')}</div>`;
}

async function noteMenu(n) {
  if (!n) return;
  const v = await actionSheet('', [{ label: T('تعديل'), value: 'edit' }, { label: T('نسخ'), value: 'copy' }, { label: T('حذف'), value: 'del', danger: true }]);
  try {
    if (v === 'copy') { await copy(n.body); toast(T('انسخت ✓')); return; }
    if (v === 'edit') {
      const body = await bottomSheet({ title: T('تعديل'), okLabel: T('حفظ'), html: `<div class="group"><div class="field"><textarea name="b" maxlength="4000" rows="6">${esc(n.body)}</textarea></div></div>`, onOk: (s) => s.querySelector('[name=b]').value.trim() || false });
      if (!body) return;
      await api('PATCH', `/api/notes/${n.id}`, { body });
    }
    if (v === 'del') await api('DELETE', `/api/notes/${n.id}`);
    if (v) showPage(S.page.id, true);
  } catch (e) { toast(e.message); }
}

const nrm = (s) => String(s || '').replace(/[ً-ْٰـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase().trim();
/** Which item does a sentence talk about? «محمد أخذ ٥ تمر» → the item called «تمر» (longest name wins). */
function detectItem(text, items) {
  const t = ` ${nrm(text).replace(/[،,.:]/g, ' ')} `;
  let best = null;
  for (const it of items) {
    const n = nrm(it.name);
    const bare = n.startsWith('ال') ? n.slice(2) : n;
    for (const form of [n, bare, `ال${bare}`]) {
      if (form.length < 2) continue;
      if (t.includes(` ${form} `) || t.includes(` ب${form} `) || t.includes(` و${form} `) || t.includes(` ل${form} `)) { if (!best || n.length > best.n.length) best = { it, form, n }; }
    }
  }
  return best;
}

function pageComposerHtml() {
  return `<div class="composer"><div class="composer-in">
    <div id="pprev"></div>
    <div class="composer-row">
      <button class="round mic" id="pmic" aria-label="${T('تسجيل صوت')}">${ICON.mic}</button>
      <textarea id="ptext" rows="1" maxlength="4000" placeholder="${S.tab === 'notes' ? T('اكتب ملاحظة…') : T('محمد أخذ ٥ تمر بـ ٤٠')}"></textarea>
      <button class="round send" id="psend" disabled aria-label="${T('إرسال')}">${ICON.send}</button>
    </div>
  </div></div>`;
}

function mountPageComposer(p) {
  const ta = $('#ptext'), send = $('#psend'), prev = $('#pprev');
  let plan = null, source = 'text', target = null, targetTouched = false;
  const isNotes = S.tab === 'notes';
  const compute = () => {
    const text = ta.value.trim();
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
    if (!text) { plan = null; prev.innerHTML = ''; send.disabled = true; return; }
    if (isNotes || !p.items.length) { plan = { kind: 'note' }; prev.innerHTML = !isNotes && parseEntry(text).some((e) => e.kind !== 'note') ? `<div class="preview"><div class="row"><span class="sub">${T('ما عندك أصناف بعد. ينحفظ كملاحظة، أو أضف صنف أول.')}</span></div></div>` : ''; send.disabled = false; return; }
    const hit = detectItem(text, p.items);
    if (!targetTouched) target = hit ? hit.it : (p.items.length === 1 ? p.items[0] : null);
    let clean = text;
    if (hit) clean = nrm(text).replace(new RegExp(`(^|\\s)[بول]?${hit.form}(?=\\s|$|[،,.:])`), ' ').trim();
    const entries = parseEntry(clean, { defaultBuy: target?.buy_price, defaultSell: target?.sell_price });
    if (entries.every((e) => e.kind === 'note')) { plan = { kind: 'note' }; prev.innerHTML = `<div class="preview"><div class="row"><span class="ico k-note">✎</span><span class="grow sub">${T('ينحفظ في «الكلام» كملاحظة')}</span></div></div>`; send.disabled = false; return; }
    plan = { kind: 'entries', entries: entries.filter((e) => e.kind !== 'note') };
    const cur = p.currency;
    prev.innerHTML = `<div class="preview">
      <div class="chips target">${p.items.map((it) => `<button class="chip${target && target.id === it.id ? ' on' : ''}" data-target="${it.id}"><span class="dot" data-bg="${esc(it.color)}"></span> ${esc(it.name)}</button>`).join('')}</div>
      ${!target ? `<div class="row"><span class="sub">${T('اختر الصنف')} 👆</span></div>` : ''}
      ${plan.entries.map((e) => { const k = ENTRY[e.kind]; const tx = entryText(e, cur, target?.unit || ''); return `<div class="row"><span class="ico ${k.cls}">${k.short}</span><span class="grow">${esc(tx.title)}${tx.sub ? ` <span class="sub">${esc(tx.sub)}</span>` : ''}</span><b>${money(lineValue(e), cur)}</b></div>`; }).join('')}
    </div>`;
    paint(prev);
    send.disabled = !target;
  };
  prev.addEventListener('click', (e) => { const c = e.target.closest('[data-target]'); if (!c) return; target = p.items.find((i) => i.id === +c.dataset.target); targetTouched = true; compute(); });
  ta.addEventListener('input', () => { source = 'text'; compute(); });
  send.addEventListener('click', async () => {
    if (!plan) return;
    send.disabled = true;
    try {
      if (plan.kind === 'note') { await api('POST', `/api/pages/${p.id}/notes`, { body: ta.value.trim(), source }); if (!isNotes) toast(T('انحفظت في «الكلام» ✓')); }
      else { await api('POST', `/api/items/${target.id}/entries`, { entries: plan.entries, source }); toast(`${T('انحفظ في')} «${target.name}» ✓`); }
      navigator.vibrate?.(10);
      await showPage(p.id, !isNotes);
      if (isNotes) window.scrollTo(0, document.body.scrollHeight);
    } catch (err) { toast(err.message); send.disabled = false; }
  });
  dictation($('#pmic'), ta, () => { source = 'voice'; compute(); });
}

/** The browser's own speech recognition in Arabic. Runs only while the mic button is red. */
function dictation(mic, ta, onText) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  mic.addEventListener('click', () => {
    if (!SR) { toast(T('اضغط مايك الكيبورد 🎤 في الآيفون وقول اللي تبيه')); ta.focus(); return; }
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = SPEECH; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    const base = ta.value ? ta.value + ' ' : '';
    rec.onresult = (ev) => { let s = ''; for (const r of ev.results) s += r[0].transcript; ta.value = base + s; onText(); };
    rec.onerror = (ev) => { if (ev.error === 'not-allowed') toast(T('اسمح للمايك من إعدادات سفاري')); };
    rec.onend = () => { mic.classList.remove('live'); rec = null; };
    mic.classList.add('live');
    try { rec.start(); } catch { mic.classList.remove('live'); rec = null; }
  });
}

// ------------------------------------------------------------------ sheet tab (Excel-like, calculates by itself)
function sheetTab(p) {
  const sh = p.sheet || {};
  const cols = sh.cols || 5, rows = sh.rows || 20;
  return `<div class="fbar"><span class="ref" id="fref">A1</span><input id="finput" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="${T('رقم، كلمة، أو')} =SUM(A1:A5)"></div>
    <div class="fkeys" id="fkeys">${['=', 'SUM(', '+', '-', '*', '/', '(', ')', ':', '%'].map((k) => `<button data-k="${k}">${k === '*' ? '×' : k === '/' ? '÷' : k === 'SUM(' ? T('مجموع') : k}</button>`).join('')}<button data-autosum>∑ ${T('مجموع العمود')}</button></div>
    <div class="sheet-wrap"><table class="grid" id="grid"><thead><tr><th class="rh"></th>${Array.from({ length: cols }, (_, c) => `<th>${colName(c)}</th>`).join('')}</tr></thead><tbody>${Array.from({ length: rows }, (_, r) => `<tr><td class="rh">${r + 1}</td>${Array.from({ length: cols }, (_, c) => `<td data-ref="${colName(c)}${r + 1}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="sheet-tools"><button class="pill" data-addrow>+ ${T('صف')}</button><button class="pill" data-addcol>+ ${T('عمود')}</button><span class="sub" id="saveState"></span></div>
    <div class="group-foot">${T('اكتب أرقام وكلمات زي الإكسل. يبدأ الحساب بـ')} «=»: ‎=A1*B1‎ ${T('أو')} ‎=SUM(B1:B10)‎ ${T('أو')} ‎=${T('مجموع')}(B1:B10)‎. ${T('يحسب لحاله أول ما تكتب.')}</div>`;
}

function mountSheet(p) {
  const sh = p.sheet || {};
  const state = { cols: sh.cols || 5, rows: sh.rows || 20, cells: { ...(sh.cells || {}) }, sel: 'A1' };
  const grid = $('#grid'), input = $('#finput'), fref = $('#fref'), saveState = $('#saveState');
  let timer = null;
  const draw = () => {
    const vals = evaluateSheet(state.cells);
    for (const td of $$('td[data-ref]', grid)) {
      const v = vals[td.dataset.ref];
      td.textContent = v === undefined || v === '' ? '' : typeof v === 'number' ? fmt(v) : v;
      td.classList.toggle('txt', typeof v === 'string' && !v.startsWith('#'));
      td.classList.toggle('err', typeof v === 'string' && v.startsWith('#'));
      td.classList.toggle('sel', td.dataset.ref === state.sel);
    }
  };
  const save = () => {
    clearTimeout(timer);
    saveState.textContent = '…';
    timer = setTimeout(async () => {
      try { await api('PUT', `/api/pages/${p.id}/sheet`, state); p.sheet = { ...state, cells: { ...state.cells } }; saveState.textContent = T('محفوظ ✓'); } catch (e) { saveState.textContent = e.message; }
    }, 600);
  };
  const select = (ref) => { state.sel = ref; fref.textContent = ref; input.value = state.cells[ref] || ''; draw(); };
  grid.addEventListener('click', (e) => { const td = e.target.closest('td[data-ref]'); if (td) { select(td.dataset.ref); input.focus(); } });
  input.addEventListener('input', () => { const v = input.value; if (v) state.cells[state.sel] = v; else delete state.cells[state.sel]; draw(); save(); });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const m = state.sel.match(/^([A-Z]+)(\d+)$/);
    const next = `${m[1]}${Math.min(+m[2] + 1, state.rows)}`;
    select(next);
  });
  $('#fkeys').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-autosum')) {
      const m = state.sel.match(/^([A-Z]+)(\d+)$/);
      const r = +m[2];
      if (r > 1) { state.cells[state.sel] = `=SUM(${m[1]}1:${m[1]}${r - 1})`; input.value = state.cells[state.sel]; draw(); save(); }
      return;
    }
    const k = b.dataset.k;
    const pos = input.selectionStart ?? input.value.length;
    input.value = input.value.slice(0, pos) + k + input.value.slice(pos);
    input.dispatchEvent(new Event('input'));
    input.focus();
    input.setSelectionRange(pos + k.length, pos + k.length);
  });
  app.querySelector('[data-addrow]').addEventListener('click', () => { state.rows = Math.min(state.rows + 5, 300); save(); p.sheet = { ...state }; renderPage(); });
  app.querySelector('[data-addcol]').addEventListener('click', () => { state.cols = Math.min(state.cols + 1, 26); save(); p.sheet = { ...state }; renderPage(); });
  select(state.sel);
}

// ------------------------------------------------------------------ one item (صنف): totals, lines, composer
async function showItem(pageId, itemId, keepScroll = false) {
  const y = window.scrollY;
  try { if (!S.page || S.page.id !== pageId || keepScroll || !S.page.items.some((i) => i.id === itemId)) S.page = (await api('GET', `/api/pages/${pageId}`)).page; }
  catch (e) { toast(e.message); return go('#/'); }
  const it = S.page.items.find((i) => i.id === itemId);
  if (!it) return go(`#/s/${pageId}`);
  const p = S.page, t = it.totals, cur = p.currency;
  const entries = [...it.entries].reverse();
  app.innerHTML = navBar({
    right: `<button class="nav-btn" data-act="back"><span class="flip">${ICON.back}</span>${esc(p.name)}</button>`,
    left: `<span class="nav-group">${undoBtn()}<button class="nav-btn" data-act="edititem">${T('تعديل')}</button></span>`,
    title: esc(it.name),
    large: `<span class="dot big" data-bg="${esc(it.color)}"></span>${esc(it.name)}`,
  }) + `<div class="content">
    <div class="hero">
      <div class="hero-label">${t.profit >= 0 ? (t.split ? T('صافي الربح بعد القسمة') : T('الربح')) : T('الخسارة')}</div>
      <div class="hero-value ${signCls(t.profit)}">${money(t.profit, cur, true)}</div>
      ${t.split ? `<div class="hero-sub">${T('قبل القسمة')} ${money(t.grossProfit, cur)} · ${T('نصيب القسمة')} ${pctText(t.split)} = ${money(t.partnerShare, cur)}</div>` : ''}
      ${statsGrid(t, cur)}
      <div class="stats">
        <div class="stat"><div class="k">${T('اشتريت')}</div><div class="v num">${fmt(t.boughtQty)} <small>${esc(T(it.unit))}</small></div></div>
        <div class="stat"><div class="k">${T('راح')}</div><div class="v num">${fmt(t.soldQty)} <small>${esc(T(it.unit))}</small></div></div>
        <div class="stat"><div class="k">${T('الباقي')}</div><div class="v num ${t.remainingQty < 0 ? 'neg' : ''}">${fmt(t.remainingQty)} <small>${esc(T(it.unit))}</small></div></div>
        <div class="stat"><div class="k">${T('متوسط الشراء')}</div><div class="v">${money(t.avgBuy, cur)}</div></div>
        <div class="stat"><div class="k">${T('متوسط البيع')}</div><div class="v">${money(t.avgSell, cur)}</div></div>
        <div class="stat"><div class="k">${T('المصاريف')}</div><div class="v">${money(t.expenses, cur)}</div></div>
      </div>
    </div>
    ${t.people.length ? `<div class="group-title">${T('مين أخذ ومين دفع')}</div><div class="group"><table class="ptable"><thead><tr><th>${T('الاسم')}</th><th>${T('أخذ#head')}</th><th>${T('القيمة')}</th><th>${T('دفع#head')}</th><th>${T('الباقي عليه')}</th></tr></thead><tbody>
      ${t.people.map((pp) => `<tr><td>${esc(pp.name)}</td><td class="num">${fmt(pp.qty)}</td><td>${money(pp.value, cur)}</td><td class="pos">${money(pp.paid, cur)}</td><td class="${pp.balance > 0 ? 'neg' : pp.balance < 0 ? 'pos' : ''}"><b>${money(pp.balance, cur)}</b></td></tr>`).join('')}
    </tbody></table></div>` : ''}
    ${itemInfoHtml(it, cur)}
    ${it.notes ? `<div class="group-title">${T('ملاحظات')}</div><div class="group"><div class="row"><span class="grow prewrap">${esc(it.notes)}</span></div></div>` : ''}
    <div class="group-title"></div>
    <button class="btn calc-btn" data-act="profit">${ICON.calc} ${T('حساب المكاسب')}</button>
    ${ledgerHtml(it, cur)}
    <div class="group-title"><span>${T('السطور')}</span><span>${entries.length}</span></div>
    <div class="group" id="entries">${entries.map((e) => entryRow(e, cur, it.unit)).join('') || `<div class="row"><span class="sub">${T('اكتب أو قول تحت: «محمد أخذ ٥ كراتين بـ ٤٠ ودفع ١٠٠»')}</span></div>`}</div>
  </div>
  <div class="composer"><div class="composer-in">
    <div id="preview"></div>
    <div class="chips" id="chips">${[['auto', T('تلقائي')], ...Object.entries(ENTRY).map(([k, v]) => [k, v.label])].map(([k, l]) => `<button class="chip${S.kindChip === k ? ' on' : ''}" data-chip="${k}">${l}</button>`).join('')}</div>
    <div class="composer-row">
      <button class="round mic" id="mic" aria-label="${T('تسجيل صوت')}">${ICON.mic}</button>
      <textarea id="entryText" rows="1" placeholder="${T('اكتب أو اضغط المايك وقول…')}" maxlength="1000"></textarea>
      <button class="round send" id="sendBtn" disabled aria-label="${T('حفظ')}">${ICON.send}</button>
    </div>
  </div></div>`;
  paint(app);
  watchScroll();
  if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
  mountComposer(it);
  app.onclick = async (e) => {
    const b = e.target.closest('[data-act],[data-entry],[data-ledger]');
    if (!b) return;
    if (b.dataset.act === 'back') return history.length > 1 ? history.back() : go(`#/s/${p.id}`);
    if (b.dataset.act === 'edititem') return itemSheet(it);
    if (b.dataset.act === 'undo') return doUndo();
    if (b.dataset.act === 'profit') return profitSheet(it);
    if (b.dataset.act === 'addledger') return ledgerSheet(it, null, b.dataset.kind);
    if (b.dataset.ledger) return ledgerSheet(it, it.ledger.find((x) => x.id === +b.dataset.ledger));
    if (b.dataset.entry) return entrySheet(it.entries.find((x) => x.id === +b.dataset.entry), it);
  };
}

// ------------------------------------------------------------------ item info, «حساب المكاسب», «حساب البائع»
function itemInfoHtml(it, cur) {
  const t = it.totals, tl = it.timeline;
  const rows = [];
  if (tl) {
    rows.push([T('تاريخ التسجيل'), dateOf(tl.start)]);
    rows.push([tl.finished ? T('خلص خلال') : T('له'), `${daysText(tl.days)}${tl.finished ? ` · ${T('آخر بيع')} ${dateOf(tl.end)}` : ''}`]);
  }
  if (it.buy_price != null) rows.push([T('سعر الشراء'), money(it.buy_price, cur)]);
  if (it.sell_price != null) rows.push([T('سعر البيع'), money(it.sell_price, cur)]);
  if (t.split) rows.push([T('القسمة'), pctText(t.split)]);
  if (it.seller) rows.push([T('البائع'), esc(it.seller)]);
  let expect = '';
  if (it.buy_price != null && it.sell_price != null) {
    const one = profitCalc({ buy: it.buy_price, sell: it.sell_price, split: t.split });
    const all = t.boughtQty > 0 ? profitCalc({ buy: it.buy_price, sell: it.sell_price, qty: t.boughtQty, split: t.split, expenses: t.expenses, days: tl?.days || 0 }) : null;
    expect = `<div class="expect">
      <div class="expect-h">${T('المكسب المتوقع')}</div>
      <div class="expect-v ${signCls(all ? all.net : one.net)}">${money(all ? all.net : one.net, cur, true)}</div>
      <div class="expect-s">${all ? `${T('لكل الكمية')} (${fmt(t.boughtQty)} ${esc(T(it.unit))})` : T('للوحدة')} · ${T('ربح')} ${pctText(all ? all.roi : one.roi)} ${T('على رأس المال')}${all && all.days ? ` · ${T('خلال')} ${daysText(all.days)}` : ''}</div>
      <div class="expect-s">${T('للوحدة:')} ${money(one.net, cur)}${t.split ? ` ${T('بعد القسمة (قبلها')} ${money(one.gross, cur)})` : ''}</div>
    </div>`;
  }
  if (!rows.length && !expect) return '';
  return `<div class="group-title">${T('الصنف')}</div><div class="group info">${expect}${rows.map(([k, v]) => `<div class="row"><span class="grow sub-k">${k}</span><span class="v">${v}</span></div>`).join('')}</div>`;
}

async function profitSheet(it) {
  const p = S.page, t = it.totals, cur = p.currency;
  const val = (x) => (x === null || x === undefined || x === 0 ? '' : x);
  const r = await bottomSheet({
    title: T('حساب المكاسب'), okLabel: T('حفظ الأسعار'),
    html: `<div class="group">
        <div class="field"><label>${T('سعر الشراء')}</label><input name="buy" inputmode="decimal" value="${val(it.buy_price ?? t.avgBuy)}" placeholder="${T('للوحدة')}"></div>
        <div class="field"><label>${T('سعر البيع')}</label><input name="sell" inputmode="decimal" value="${val(it.sell_price ?? t.avgSell)}" placeholder="${T('للوحدة')}"></div>
        <div class="field"><label>${T('القسمة ٪')}</label><input name="split" inputmode="decimal" value="${val(t.split)}" placeholder="${T('مثلاً ٥٠')}"></div>
        <div class="field"><label>${T('العدد')}</label><input name="qty" inputmode="decimal" value="${val(t.boughtQty) || 1}"></div>
        <div class="field"><label>${T('المصاريف')}</label><input name="exp" inputmode="decimal" value="${val(t.expenses)}" placeholder="${T('اختياري')}"></div>
        <div class="field"><label>${T('خلال كم يوم')}</label><input name="days" inputmode="numeric" value="${val(it.timeline?.days)}" placeholder="${T('اختياري')}"></div>
      </div>
      <div class="group-title">${T('النتيجة')}</div>
      <div class="group calc-out" id="calcOut"></div>
      <div class="group-foot">${T('الربح')} = ${T('(البيع')} − ${T('الشراء)')} × ${T('العدد')} − ${T('المصاريف، وبعدها تنخصم القسمة. «حفظ الأسعار» يحفظ سعر الشراء والبيع والقسمة في الصنف.')}</div>
      <div class="group-title"></div>
      <button type="button" class="btn plain" data-savenote>${ICON.note} ${T('اكتب الحسبة في ملاحظات الصنف')}</button>`,
    onMount: (sheet, close) => {
      const v = (n) => toNum(sheet.querySelector(`[name=${n}]`).value) || 0;
      const calc = () => profitCalc({ buy: v('buy'), sell: v('sell'), qty: v('qty') || 1, split: v('split'), expenses: v('exp'), days: v('days') });
      const draw = () => {
        const c = calc();
        sheet.querySelector('#calcOut').innerHTML = `
          <div class="calc-hero"><div class="k">${T('صافي الربح المتوقع')}</div><div class="v ${signCls(c.net)}">${money(c.net, cur, true)}</div>
            <div class="chips-row"><span class="tagp">${pctText(c.roi)} ${T('على رأس المال')}</span>${c.days ? `<span class="tagp">${T('خلال')} ${daysText(c.days)}</span>` : ''}</div></div>
          <div class="row"><span class="grow">${T('مجموع الشراء')}</span><b>${money(c.cost, cur)}</b></div>
          <div class="row"><span class="grow">${T('مجموع البيع')}</span><b>${money(c.revenue, cur)}</b></div>
          ${c.expenses ? `<div class="row"><span class="grow">${T('المصاريف')}</span><b>${money(c.expenses, cur)}</b></div>` : ''}
          <div class="row"><span class="grow">${T('الربح قبل القسمة')}</span><b class="${signCls(c.gross)}">${money(c.gross, cur)}</b></div>
          ${c.split ? `<div class="row"><span class="grow">${T('نصيب القسمة')} ${pctText(c.split)}</span><b>${money(c.partnerShare, cur)}</b></div>` : ''}
          <div class="row"><span class="grow">${T('ربح الوحدة')}</span><b>${money(c.perUnit, cur)}</b></div>
          ${c.days ? `<div class="row"><span class="grow">${T('باليوم / بالشهر')}</span><b>${money(c.perDay, cur)} · ${money(c.perMonth, cur)}</b></div>` : ''}`;
        paint(sheet);
      };
      sheet.addEventListener('input', draw);
      draw();
      sheet.querySelector('[data-savenote]').addEventListener('click', async () => {
        const c = calc();
        const line = `${T('حساب المكاسب')} (${dateOf(Date.now())}): ${T('شراء')} ${fmt(v('buy'))} × ${fmt(c.qty)}${T('، بيع')} ${fmt(v('sell'))}${c.split ? `${T('، قسمة')} ${pctText(c.split)}` : ''}${c.expenses ? `${T('، مصاريف')} ${fmt(c.expenses)}` : ''} ← ${T('صافي')} ${fmt(c.net)} (${pctText(c.roi)})${c.days ? ` ${T('خلال')} ${daysText(c.days)}` : ''}`;
        try { await api('PATCH', `/api/items/${it.id}`, { notes: (it.notes ? `${it.notes}\n` : '') + line }); toast(T('انكتبت في الملاحظات ✓')); close('note'); } catch (err) { toast(err.message); }
      });
    },
    onOk: (sheet) => {
      const s = (n) => sheet.querySelector(`[name=${n}]`).value.replace(/[٪%\s]/g, '');
      return api('PATCH', `/api/items/${it.id}`, { buy_price: s('buy'), sell_price: s('sell'), split_pct: s('split') });
    },
  });
  if (r) showItem(p.id, it.id, true);
}

const LEDGER = {
  owed: { label: T('مستحق للبائع'), short: T('له#owed'), cls: 'k-owed', verb: T('المفروض أدفع له') },
  transfer: { label: T('تحويل'), short: T('ح#short'), cls: 'k-transfer', verb: T('حوّلت له') },
  pay: { label: T('دفع'), short: T('د#short'), cls: 'k-pay', verb: T('دفعت له') },
};

function ledgerHtml(it, cur) {
  const lt = it.ledgerTotals || ledgerTotals(it.ledger || []);
  const rows = [...(it.ledger || [])].sort((a, b) => b.happened_at - a.happened_at || b.id - a.id);
  return `<div class="group-title"><span>${T('حساب البائع')}${it.seller ? ` · ${esc(it.seller)}` : ''}</span><span>${rows.length || ''}</span></div>
    <div class="group">
      ${rows.length ? `<div class="stats ledger-stats">
        <div class="stat"><div class="k">${T('المستحق له')}</div><div class="v">${money(lt.owed, cur)}</div></div>
        <div class="stat"><div class="k">${T('حوّلت + دفعت')}</div><div class="v pos">${money(lt.sent, cur)}</div></div>
        <div class="stat"><div class="k">${lt.left >= 0 ? T('الباقي له') : T('دفعت زيادة')}</div><div class="v ${lt.left > 0 ? 'neg' : lt.left < 0 ? 'pos' : ''}">${money(Math.abs(lt.left), cur)}</div></div>
      </div>` : ''}
      ${rows.map((l) => { const k = LEDGER[l.kind]; return `<button class="row icon-row" data-ledger="${l.id}"><span class="ico ${k.cls}">${k.short}</span><span class="grow"><div class="title">${k.verb}</div><div class="sub">${dateOf(l.happened_at)}${l.note ? ` · ${esc(l.note)}` : ''}</div></span><span class="amt">${money(l.amount, cur)}</span></button>`; }).join('')}
      <div class="row ledger-add">${Object.entries(LEDGER).map(([k, v]) => `<button class="pill" data-act="addledger" data-kind="${k}">+ ${v.label}</button>`).join('')}</div>
    </div>
    <div class="group-foot">${T('على جنب: ما يدخل في حساب الربح. سجّل كم المفروض تدفع للبائع، وبعدها كل تحويل أو دفعة بتاريخها.')}</div>`;
}

async function ledgerSheet(it, l, kind = 'owed') {
  const k0 = l ? l.kind : (LEDGER[kind] ? kind : 'owed');
  const r = await bottomSheet({
    title: l ? T('تعديل') : T('حساب البائع'), okLabel: l ? T('حفظ') : T('إضافة'),
    html: `<div class="seg" id="lkind">${Object.entries(LEDGER).map(([k, v]) => `<button type="button" data-k="${k}" class="${k === k0 ? 'on' : ''}">${v.label}</button>`).join('')}</div>
      <div class="group-title"></div>
      <div class="group">
        <div class="field"><label>${T('المبلغ')}</label><input name="amount" inputmode="decimal" value="${l?.amount ?? ''}" placeholder="0"></div>
        <div class="field"><label>${T('التاريخ')}</label><input name="date" type="date" value="${toDateInput(l?.happened_at ?? Date.now())}"></div>
        <div class="field"><label>${T('ملاحظة')}</label><input name="note" maxlength="300" value="${esc(l?.note || '')}" placeholder="${T('مثلاً: تحويل الراجحي')}"></div>
      </div>
      ${l ? `<div class="group-title"></div><button type="button" class="btn red" data-del>${T('حذف')}</button>` : ''}`,
    onMount: (sheet, close) => {
      sheet.querySelector('#lkind').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) $$('#lkind button', sheet).forEach((x) => x.classList.toggle('on', x === b)); });
      sheet.querySelector('[data-del]')?.addEventListener('click', async () => {
        if (!(await confirmSheet(T('حذف هذا السطر من حساب البائع؟')))) return;
        try { await api('DELETE', `/api/ledger/${l.id}`); close('del'); } catch (err) { toast(err.message); }
      });
    },
    onOk: (sheet) => {
      const amount = sheet.querySelector('[name=amount]').value;
      if (!String(amount).trim()) throw new Error(T('اكتب المبلغ'));
      const body = { kind: sheet.querySelector('#lkind .on').dataset.k, amount, note: sheet.querySelector('[name=note]').value, happened_at: fromDateInput(sheet.querySelector('[name=date]').value) };
      return l ? api('PATCH', `/api/ledger/${l.id}`, body) : api('POST', `/api/items/${it.id}/ledger`, body);
    },
  });
  if (r) showItem(S.page.id, it.id, true);
}

function entryText(e, cur, unit) {
  if (e.kind === 'buy') return { title: `${T('شراء')} ${fmt(e.qty)} ${T(unit)}${e.price ? ` × ${fmt(e.price)}` : ''}`, sub: e.person ? `${T('من')} ${e.person}` : '' };
  if (e.kind === 'sale') return { title: `${e.person || T('بدون اسم')} ${T('أخذ')} ${fmt(e.qty)} ${T(unit)}${e.price ? ` × ${fmt(e.price)}` : ''}`, sub: '' };
  if (e.kind === 'pay') return { title: `${e.person || T('بدون اسم')} ${T('دفع#verb')}`, sub: e.note };
  if (e.kind === 'expense') return { title: `${T('مصروف')}${e.note ? `: ${e.note}` : ''}`, sub: '' };
  return { title: e.note, sub: '' };
}
function entryRow(e, cur, unit) {
  const k = ENTRY[e.kind];
  const txt = entryText(e, cur, unit);
  const v = lineValue(e);
  const sign = e.kind === 'pay' ? 'pos' : e.kind === 'expense' || e.kind === 'buy' ? '' : '';
  return `<button class="row icon-row entry" data-entry="${e.id}"><span class="ico ${k.cls}">${k.short}</span><span class="grow"><div class="title ${e.kind === 'note' ? 'prewrap' : ''}">${esc(txt.title)}</div><div class="sub">${txt.sub ? `${esc(txt.sub)} · ` : ''}${e.op_date ? dayOf(e.op_date) : timeOf(e.created_at)}${e.source === 'voice' ? ' · 🎤' : ''}</div></span>${e.kind !== 'note' ? `<span class="amt ${sign}">${money(v, cur)}</span>` : ''}</button>`;
}

async function entrySheet(e, it) {
  const r = await bottomSheet({
    title: T('تعديل السطر'), okLabel: T('حفظ'),
    html: `<div class="group">
      <div class="field"><label>${T('النوع')}</label><select name="kind">${Object.entries(ENTRY).map(([k, v]) => `<option value="${k}"${k === e.kind ? ' selected' : ''}>${v.label}</option>`).join('')}</select></div>
      <div class="field"><label>${T('الاسم')}</label><input name="person" maxlength="60" value="${esc(e.person)}"></div>
      <div class="field"><label>${T('العدد')}</label><input name="qty" inputmode="decimal" value="${e.qty ?? ''}"></div>
      <div class="field"><label>${T('السعر')}</label><input name="price" inputmode="decimal" value="${e.price ?? ''}"></div>
      <div class="field"><label>${T('المبلغ')}</label><input name="amount" inputmode="decimal" value="${e.amount ?? ''}"></div>
      <div class="field"><label>${T('ملاحظة')}</label><input name="note" maxlength="1000" value="${esc(e.note)}"></div>
      <div class="field"><label>${T('التاريخ')}</label><input name="op_date" type="date" value="${esc(e.op_date || toDateInput(e.created_at))}"></div>
    </div>
    <div class="group-foot">${T('الشراء والبيع: العدد')} × ${T('السعر. الدفع والمصروف: المبلغ. التاريخ تقدر تغيّره لأي يوم.')}</div>
    <div class="group-title"></div><button type="button" class="btn red" data-del>${T('حذف السطر')}</button>`,
    onMount: (sheet, close) => sheet.querySelector('[data-del]').addEventListener('click', async () => {
      if (!(await confirmSheet(T('حذف هذا السطر؟')))) return;
      try { await api('DELETE', `/api/entries/${e.id}`); close('del'); } catch (err) { toast(err.message); }
    }),
    onOk: (sheet) => {
      const v = (n) => sheet.querySelector(`[name=${n}]`).value;
      return api('PATCH', `/api/entries/${e.id}`, { kind: v('kind'), person: v('person'), qty: v('qty'), price: v('price'), amount: v('amount'), note: v('note'), op_date: v('op_date') || null });
    },
  });
  if (r) showItem(S.page.id, it.id, true);
}

function mountComposer(it) {
  const ta = $('#entryText'), send = $('#sendBtn'), mic = $('#mic'), preview = $('#preview');
  let parsed = [], source = 'text';
  const reparse = () => {
    const text = ta.value.trim();
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
    if (!text) { parsed = []; preview.innerHTML = ''; send.disabled = true; return; }
    if (S.kindChip === 'note') parsed = [{ kind: 'note', person: '', qty: null, price: null, amount: null, note: text }];
    else {
      parsed = parseEntry(text, { defaultBuy: it.buy_price, defaultSell: it.sell_price });
      if (S.kindChip !== 'auto' && parsed[0]) {
        const forced = S.kindChip;
        const nums = (text.match(/[\d٠-٩]+(?:[.,٫][\d٠-٩]+)?/g) || []).map((n) => Number(n.replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[,٫]/g, '.')));
        const e0 = parsed[0];
        if (e0.kind !== forced) {
          const n1 = e0.qty ?? e0.amount ?? nums[0] ?? null, n2 = e0.price ?? nums[1] ?? null;
          parsed[0] = { kind: forced, person: e0.person, qty: null, price: null, amount: null, note: e0.kind === 'note' ? '' : e0.note };
          if (forced === 'buy' || forced === 'sale') { parsed[0].qty = n1; parsed[0].price = n2 ?? (forced === 'buy' ? it.buy_price : it.sell_price); }
          else parsed[0].amount = n1;
          if (forced !== 'note' && e0.kind === 'note') parsed[0].note = '';
        }
      }
    }
    drawPreview();
  };
  const drawPreview = () => {
    const cur = S.page.currency;
    preview.innerHTML = `<div class="preview">${parsed.map((e, i) => {
      const k = ENTRY[e.kind];
      let fields = '';
      if (e.kind === 'sale' || e.kind === 'pay') fields += `<input class="person" data-f="person" data-i="${i}" value="${esc(e.person)}" placeholder="${T('الاسم')}">`;
      if (e.kind === 'buy' || e.kind === 'sale') fields += `<input data-f="qty" data-i="${i}" inputmode="decimal" value="${e.qty ?? ''}" placeholder="${T('عدد')}"> × <input data-f="price" data-i="${i}" inputmode="decimal" value="${e.price ?? ''}" placeholder="${T('سعر')}">`;
      if (e.kind === 'pay' || e.kind === 'expense') fields += `<input data-f="amount" data-i="${i}" inputmode="decimal" value="${e.amount ?? ''}" placeholder="${T('مبلغ')}">`;
      if (e.kind === 'note') fields = `<span class="grow title">${esc(e.note)}</span>`;
      if (e.kind === 'expense') fields += `<span class="sub">${esc(e.note)}</span>`;
      return `<div class="row"><span class="ico ${k.cls}">${k.short}</span><span class="grow">${fields}</span>${e.kind !== 'note' ? `<b>${money(lineValue(e), cur)}</b>` : ''}</div>`;
    }).join('')}</div>`;
    send.disabled = !parsed.length;
  };
  preview.addEventListener('input', (e) => {
    const inp = e.target.closest('[data-f]'); if (!inp) return;
    const en = parsed[+inp.dataset.i];
    en[inp.dataset.f] = inp.dataset.f === 'person' ? inp.value : (inp.value === '' ? null : Number(inp.value.replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))));
    const b = inp.closest('.row').querySelector('b'); if (b) b.innerHTML = money(lineValue(en), S.page.currency);
  });
  ta.addEventListener('input', () => { source = 'text'; reparse(); });
  $('#chips').addEventListener('click', (e) => { const c = e.target.closest('[data-chip]'); if (!c) return; S.kindChip = c.dataset.chip; $$('.chip').forEach((x) => x.classList.toggle('on', x === c)); reparse(); });
  send.addEventListener('click', async () => {
    if (!parsed.length) return;
    send.disabled = true;
    try {
      await api('POST', `/api/items/${it.id}/entries`, { entries: parsed, source });
      ta.value = ''; S.kindChip = 'auto';
      navigator.vibrate?.(10);
      showItem(S.page.id, it.id, true);
    } catch (e) { toast(e.message); send.disabled = false; }
  });
  dictation(mic, ta, () => { source = 'voice'; reparse(); });
}

// ------------------------------------------------------------------ messages (user ↔ الإدارة), live while the chat is open
let chatTimer = null;
const mmss = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const presenceText = (on) => (on ? `<span class="dot on"></span>${T('الإدارة متصلة الحين')}` : `<span class="dot"></span>${T('الإدارة مو متصلة، اترك رسالتك ويردون عليك')}`);

async function showMessages(userId, sharedPage) {
  S.page = null;
  const isAdmin = S.user.role === 'admin';
  const url = isAdmin ? `/api/admin/messages/${userId}` : '/api/messages';
  let title = T('الإدارة'), shared = null;
  if (isAdmin) {
    try { title = (await api('GET', `/api/admin/users/${userId}`)).user.display_name; } catch { /* */ }
    if (sharedPage) { try { const pg = (await api('GET', `/api/pages/${sharedPage}`)).page; if (pg.owner_id === userId) shared = pg; } catch { /* */ } }
  }
  let sig = '';
  const draw = (r, force) => {
    const msgs = r.messages;
    if (!isAdmin && r.adminOnline !== undefined) { S.adminOnline = !!r.adminOnline; const st = $('#presence'); if (st) st.innerHTML = presenceText(S.adminOnline); renderFab(); }
    const now = `${msgs.length}:${msgs.length ? msgs[msgs.length - 1].id : 0}`;
    if (now === sig && !force) return;
    sig = now;
    const box = $('#chat'); if (!box) return;
    let lastDay = '';
    box.innerHTML = msgs.map((m) => {
      const day = new Date(m.created_at).toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long' });
      const sep = day !== lastDay ? `<div class="chat-time">${day}</div>` : '';
      lastDay = day;
      const mine = isAdmin ? m.from_admin : !m.from_admin;
      const inner = m.audio_ms != null
        ? `<button class="vnote" data-audio="${m.id}" aria-label="${T('تشغيل الرسالة الصوتية')}"><span class="vplay">${ICON.play}</span><span class="vbar"><i></i></span><span class="vdur num">${mmss(m.audio_ms)}</span></button>`
        : esc(m.body ?? '');
      return `${sep}<div class="bubble ${mine ? 'me' : 'them'}${m.audio_ms != null ? ' voice' : ''}">${inner}</div>`;
    }).join('') || `<div class="empty">${T('ما فيه رسائل. اكتب أول رسالة أو سجّل صوتك.')}</div>`;
    player.sync();
    window.scrollTo(0, document.body.scrollHeight);
  };
  app.innerHTML = navBar({ right: isAdmin ? `<button class="nav-btn" data-act="back"><span class="flip">${ICON.back}</span>${T('رجوع')}</button>` : menuBtn(), title: esc(title) })
    + `<div class="content">${isAdmin ? '' : `<div class="presence" id="presence">${presenceText(S.adminOnline)}</div>`}
      ${shared ? `<button class="shared-chip" data-act="shared">${ICON.folder}<span class="grow">${T('شارك معك جلسة')} «${esc(shared.name)}»</span><span class="chev">‹</span></button>` : ''}
      <div class="chat" id="chat"></div></div>
    <div class="composer"><div class="composer-in"><div class="composer-row" id="msgRow">
      <textarea id="msgText" rows="1" maxlength="2000" placeholder="${T('رسالة')}"></textarea>
      <button class="vbtn" id="msgDict" aria-label="${T('إملاء: تكلم وينكتب كلامك')}"><span class="round mic">${ICON.mic}</span><small>${T('إملاء')}</small></button>
      <button class="vbtn" id="msgVoice" aria-label="${T('تسجيل رسالة صوتية')}"><span class="round mic">${ICON.wave}</span><small>${T('صوت')}</small></button>
      <button class="round send" id="msgSend" hidden aria-label="${T('إرسال')}">${ICON.send}</button>
    </div><div class="rec-row" id="recRow" hidden>
      <button class="round mic" id="recCancel" aria-label="${T('إلغاء التسجيل')}">${ICON.close}</button>
      <div class="rec-state"><span class="rec-dot"></span><span class="num" id="recTime">0:00</span><span class="sub">${T('يسجّل…')}</span></div>
      <button class="round send" id="recSend" aria-label="${T('إرسال التسجيل')}">${ICON.send}</button>
    </div></div></div>`;
  app.onclick = (e) => {
    const v = e.target.closest('[data-audio]'); if (v) return player.toggle(+v.dataset.audio);
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'drawer') openDrawer();
    if (a === 'back') history.back();
    if (a === 'shared') go(`#/s/${shared.id}`);
  };
  watchScroll(); renderFab();
  const load = async (force) => { const r = await api('GET', url); draw(r, force); S.unread = isAdmin ? S.unread : 0; };
  try { await load(true); } catch (e) { toast(e.message); }
  // live: ask for new messages every few seconds, only while this chat is on screen
  clearInterval(chatTimer);
  chatTimer = setInterval(() => { if ($('#msgText') && document.visibilityState === 'visible' && !isLocked()) load().catch(() => {}); }, 4000);

  const ta = $('#msgText'), btn = $('#msgSend'), dict = $('#msgDict'), voice = $('#msgVoice');
  const fit = () => {
    const has = !!ta.value.trim();
    btn.hidden = !has; voice.hidden = has;
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
  };
  ta.addEventListener('input', fit);
  const post = async (payload) => { draw(await api('POST', url, payload), true); };
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await post({ body: ta.value }); ta.value = ''; fit(); } catch (e) { toast(e.message); }
    btn.disabled = false;
  });
  dictation(dict, ta, fit);
  voiceNote(voice, { row: $('#msgRow'), rec: $('#recRow'), time: $('#recTime'), cancel: $('#recCancel'), send: $('#recSend') }, post);
}

/** Record a voice note. The microphone is asked for only when the button is tapped, and released the moment recording ends. */
function voiceNote(btn, ui, post) {
  const MAX_MS = 120_000;
  btn.addEventListener('click', async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast(T('متصفحك ما يدعم تسجيل الصوت'));
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast(T('اسمح للمايك عشان تسجّل صوتك')); }
    const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported?.(t));
    let rec;
    try { rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 }); }
    catch { stream.getTracks().forEach((t) => t.stop()); return toast(T('ما قدرت أبدأ التسجيل')); }
    const chunks = [], t0 = Date.now();
    let keep = false, done = false;
    const tick = setInterval(() => { const ms = Date.now() - t0; const sec = Math.floor(ms / 1000); ui.time.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; if (ms >= MAX_MS) finish(true); }, 250);
    const finish = (send) => { if (done) return; done = true; keep = send; clearInterval(tick); try { rec.stop(); } catch { /* */ } };
    const leave = () => finish(false);
    ui.cancel.onclick = () => finish(false);
    ui.send.onclick = () => finish(true);
    window.addEventListener('hashchange', leave, { once: true });
    document.addEventListener('visibilitychange', leave, { once: true });
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      window.removeEventListener('hashchange', leave); document.removeEventListener('visibilitychange', leave);
      ui.rec.hidden = true; ui.row.hidden = false;
      const ms = Date.now() - t0;
      if (!keep) return;
      if (ms < 700) return toast(T('التسجيل قصير مرة'));
      const blob = new Blob(chunks, { type: rec.mimeType || type || 'audio/mp4' });
      if (blob.size > 1_500_000) return toast(T('التسجيل طويل، خليه أقصر'));
      try {
        const audio = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.onerror = rej; fr.readAsDataURL(blob); });
        await post({ audio, mime: blob.type.split(';')[0], ms });
      } catch (e) { toast(e.message || T('ما انرسل التسجيل')); }
    };
    ui.time.textContent = '0:00';
    ui.row.hidden = true; ui.rec.hidden = false;
    rec.start();
  });
}

/** Plays voice notes. The sound is fetched only when asked for, decrypted by the server, and kept in memory only. */
const player = {
  el: null, id: 0, urls: new Map(),
  mark() {
    for (const b of $$('.vnote')) {
      const on = +b.dataset.audio === this.id && this.el && !this.el.paused;
      b.classList.toggle('playing', !!on);
      b.querySelector('.vplay').innerHTML = on ? ICON.pause : ICON.play;
      if (+b.dataset.audio !== this.id) b.querySelector('.vbar i').style.width = '0%';
    }
  },
  sync() { this.mark(); },
  stop() { if (this.el) { this.el.pause(); this.id = 0; this.mark(); } },
  async toggle(id) {
    if (!this.el) {
      this.el = new Audio();
      this.el.addEventListener('ended', () => { this.id = 0; this.mark(); });
      this.el.addEventListener('pause', () => this.mark());
      this.el.addEventListener('timeupdate', () => {
        const bar = document.querySelector(`.vnote[data-audio="${this.id}"] .vbar i`);
        const d = this.el.duration;
        if (bar && Number.isFinite(d) && d > 0) bar.style.width = `${Math.min(100, (this.el.currentTime / d) * 100)}%`;
      });
    }
    if (this.id === id && !this.el.paused) { this.el.pause(); return; }
    try {
      if (!this.urls.has(id)) {
        const r = await api('GET', `/api/messages/audio/${id}`);
        const bin = atob(r.data), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        this.urls.set(id, URL.createObjectURL(new Blob([bytes], { type: r.mime })));
      }
      if (this.id !== id) { this.el.src = this.urls.get(id); this.id = id; }
      await this.el.play();
      this.mark();
    } catch (e) {
      this.mark();
      toast(e && e.name === 'NotAllowedError' ? T('اضغط مرة ثانية عشان يشتغل الصوت') : e && e.name === 'NotSupportedError' ? T('جهازك ما يشغّل هذا التسجيل') : (e.message || T('ما اشتغل الصوت')));
    }
  },
};

// ------------------------------------------------------------------ chat button: always bottom-left
let fabEl = null;
function renderFab() {
  if (!fabEl) {
    fabEl = document.createElement('button'); fabEl.className = 'fab'; fabEl.setAttribute('aria-label', T('الرسائل'));
    document.body.append(fabEl);
    fabEl.addEventListener('click', () => {
      if (S.user.role !== 'admin') return go('#/messages');
      const m = /^#\/admin\/u\/(\d+)/.exec(location.hash);
      go(m ? `#/chat/${m[1]}` : '#/admin');
    });
  }
  const inChat = /^#\/(messages|chat)\b/.test(location.hash);
  fabEl.hidden = !S.user || inChat;
  if (!S.user) return;
  const admin = S.user.role === 'admin';
  fabEl.innerHTML = `${ICON.chat}${S.unread ? `<span class="unread">${S.unread}</span>` : ''}${!admin ? `<span class="dot ${S.adminOnline ? 'on' : ''}"></span>` : ''}`;
}

/** «مشاركة الجلسة»: a link the user sends to the admin from any app. Only the admin (signed in, PIN entered) can open it. */
async function shareSession(p) {
  const link = `${location.origin}/#/share/${S.user.id}/${p.id}`;
  const text = `${T('جلسة')} «${p.name}» ${T('في دفتر ليو بيتا')}`;
  if (navigator.share) { try { await navigator.share({ title: T('دفتر ليو بيتا'), text, url: link }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
  await copy(link); toast(T('انتسخ الرابط، أرسله للإدارة'));
}

// ------------------------------------------------------------------ my notes: as many as you like, each shows when it was last edited
const noteWhen = (n) => (n.edited_at ? `${T('آخر تعديل')} ${timeOf(n.edited_at)}` : `${T('انكتبت')} ${timeOf(n.created_at)}`);
async function showNotes() {
  S.page = null;
  let notes = [];
  const draw = () => {
    $('#mynotes').innerHTML = notes.map((n) => `<button class="note" data-mynote="${n.id}"><div class="prewrap">${esc(n.body)}</div><div class="note-meta">${noteWhen(n)}</div></button>`).join('')
      || `<div class="empty"><div class="big">📝</div>${T('ما عندك ملاحظات. اضغط «ملاحظة جديدة» واكتب اللي تبيه.')}</div>`;
  };
  const edit = (n) => bottomSheet({ title: n ? T('تعديل الملاحظة') : T('ملاحظة جديدة'), okLabel: T('حفظ'), html: `<div class="group"><div class="field"><textarea name="b" maxlength="4000" rows="8" placeholder="${T('اكتب ملاحظتك')}">${n ? esc(n.body) : ''}</textarea></div></div>`, onOk: (s) => s.querySelector('[name=b]').value.trim() || false });
  app.innerHTML = navBar({ right: menuBtn(), left: `<button class="nav-btn" data-act="addnote" aria-label="${T('ملاحظة جديدة')}">${ICON.plus}</button>`, title: T('ملاحظاتي'), large: T('ملاحظاتي') })
    + `<div class="content"><button class="add-mini" data-act="addnote">${ICON.plus}${T('ملاحظة جديدة')}</button><div class="notes" id="mynotes"></div></div>`;
  watchScroll(); renderFab();
  app.onclick = async (e) => {
    const t = e.target.closest('[data-act],[data-mynote]'); if (!t) return;
    try {
      if (t.dataset.act === 'drawer') return openDrawer();
      if (t.dataset.act === 'addnote') {
        const body = await edit(null);
        if (body) { notes = (await api('POST', '/api/mynotes', { body })).notes; draw(); }
        return;
      }
      const n = notes.find((x) => x.id === +t.dataset.mynote); if (!n) return;
      const v = await actionSheet('', [{ label: T('تعديل'), value: 'edit' }, { label: T('مشاركة'), value: 'share' }, { label: T('نسخ'), value: 'copy' }, { label: T('حذف'), value: 'del', danger: true }]);
      if (v === 'copy') { await copy(n.body); toast(T('انسخت ✓')); }
      if (v === 'share') {
        if (navigator.share) { try { await navigator.share({ text: n.body }); } catch { /* closed */ } }
        else { await copy(n.body); toast(T('انسخت ✓')); }
      }
      if (v === 'edit') { const body = await edit(n); if (body && body !== n.body) { notes = (await api('PATCH', `/api/mynotes/${n.id}`, { body })).notes; draw(); } }
      if (v === 'del' && await confirmSheet(T('حذف هذه الملاحظة؟'))) { notes = (await api('DELETE', `/api/mynotes/${n.id}`)).notes; draw(); }
    } catch (err) { toast(err.message); }
  };
  try { notes = (await api('GET', '/api/mynotes')).notes; } catch (e) { toast(e.message); }
  draw();
}

// ------------------------------------------------------------------ settings
function showSettings() {
  S.page = null;
  const u = S.user;
  app.innerHTML = navBar({ left: menuBtn(), large: T('الإعدادات') }) + `<div class="content">
    <div class="group"><div class="row icon-row"><span class="avatar big">${esc((u.display_name || u.username).slice(0, 1))}</span><span class="grow"><div class="title"><b>${esc(u.display_name || u.username)}</b></div><div class="sub">@${esc(u.username)}${u.role === 'admin' ? T(' · المدير') : ''}</div></span></div></div>
    <div class="group-title">${T('اللغة')}</div>
    ${langSeg()}
    <div class="group-title">${T('المظهر')}</div>
    <div class="themes" id="theme">${THEMES.map((t) => `<button data-theme="${t.k}" class="theme-card${(u.theme || 'dark') === t.k ? ' on' : ''}"><span class="swatch-t t-${t.k}" aria-hidden="true"><i></i><i></i><i></i></span><b>${t.label}</b>${t.sub ? `<small>${t.sub}</small>` : ''}</button>`).join('')}</div>
    <div class="group-title">${T('العملة الافتراضية للجلسات الجديدة')}</div>
    <div class="group"><div class="field"><select id="cur">${Object.entries(CURRENCIES).map(([k, v]) => `<option value="${k}"${k === u.currency ? ' selected' : ''}>${esc(T(v.label))} — ${esc(T(v.sym))}</option>`).join('')}</select></div></div>
    <div class="group-title">${T('الأمان')}</div>
    <div class="group">
      <button class="row icon-row" data-act="pass"><span class="ico" data-bg="#8e8e93">${ICON.key}</span><span class="grow">${T('تغيير كلمة المرور')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="pin"><span class="ico" data-bg="#5856d6">${ICON.shield}</span><span class="grow">${T('تغيير رمز الدخول (٦ أرقام)')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="lock"><span class="ico" data-bg="#8e8e93">${ICON.shield}</span><span class="grow">${T('اقفل الحين')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="recovery"><span class="ico" data-bg="#34c759">${ICON.shield}</span><span class="grow">${T('رقم استعادة جديد')}</span><span class="chev">‹</span></button>
    </div>
    <div class="group-foot">${T('تغيير كلمة المرور يطلّعك من كل الأجهزة الثانية.')}</div>
    <div class="group-title">${T('الخصوصية')}</div>
    <div class="group"><div class="row"><span class="grow sub wrap">${T('ما نطلب إيميل ولا جوال، وما نشوف موقعك، وما فيه تتبّع ولا إعلانات ولا خدمات خارجية. المايك يشتغل بس لما تضغطه، والكلام يتحوّل لنص بخدمة الإملاء في جوالك.')}</span></div></div>
    <div class="group-title"></div>
    <div class="group"><button class="row center danger" data-act="logout">${T('تسجيل الخروج')}</button></div>
    <div class="group-foot center">${T('دفتر ليو بيتا ١.٣')}</div>
  </div>`;
  paint(app); watchScroll();
  $('#theme').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-theme]'); if (!b) return;
    $$('#theme [data-theme]').forEach((x) => x.classList.toggle('on', x === b));
    S.user.theme = b.dataset.theme; localStorage.setItem('theme', b.dataset.theme); applyTheme();
    api('PATCH', '/api/me', { theme: b.dataset.theme }).catch((err) => toast(err.message));
  });
  $('#cur').addEventListener('change', (e) => { S.user.currency = e.target.value; api('PATCH', '/api/me', { currency: e.target.value }).then(() => toast(T('تم ✓'))).catch((err) => toast(err.message)); });
  app.onclick = async (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'drawer') openDrawer();
    if (a === 'logout') logout();
    if (a === 'pass') {
      const ok = await bottomSheet({ title: T('كلمة المرور'), okLabel: T('حفظ'), html: `<div class="group"><div class="field"><label>${T('الحالية')}</label><input type="password" name="cur" autocomplete="current-password"></div><div class="field"><label>${T('الجديدة')}</label><input type="password" name="new" autocomplete="new-password" minlength="8"></div></div><div class="group-foot">${T('٨ أحرف أو أكثر.')}</div>`, onOk: (s) => api('POST', '/api/me/password', { current: s.querySelector('[name=cur]').value, password: s.querySelector('[name=new]').value }) });
      if (ok) toast(T('تغيّرت كلمة المرور ✓'));
    }
    if (a === 'pin') { if (await pinGate({ mode: 'reset', username: S.user.display_name, cancelable: true })) toast(T('تغيّر رمز الدخول ✓')); }
    if (a === 'lock') { await api('POST', '/api/pin/lock', {}); await pinGate({ mode: 'unlock', username: S.user.display_name }); afterUnlock(); }
    if (a === 'recovery') {
      const r = await bottomSheet({ title: T('رقم استعادة جديد'), okLabel: T('إنشاء'), html: `<div class="group"><div class="field"><label>${T('كلمة المرور')}</label><input type="password" name="p" autocomplete="current-password"></div></div><div class="group-foot">${T('الرقم القديم يتوقف وتأخذ رقم جديد.')}</div>`, onOk: (s) => api('POST', '/api/me/recovery', { password: s.querySelector('[name=p]').value }) });
      if (r) { await showRecovery(r.recoveryCode, true); showSettings(); }
    }
  };
}

async function logout() {
  try { await api('POST', '/api/logout', {}); } catch { /* */ }
  S.user = null; S.page = null; setCsrf('');
  localStorage.removeItem('lastPage');
  closeDrawer(true);
  location.hash = '';
  renderAuth();
}

// ------------------------------------------------------------------ admin
async function showAdmin() {
  S.page = null;
  let data;
  try { data = await api('GET', '/api/admin/users'); } catch (e) { return toast(e.message); }
  const editing = !!S.adminEdit;
  app.innerHTML = navBar({ left: menuBtn(), right: `<button class="nav-btn" data-act="sort">${editing ? `<b>${T('تم')}</b>` : T('ترتيب')}</button>`, large: T('المستخدمين'), sub: `${T('{0} مستخدم', data.users.length)}` }) + `<div class="content">
    ${adminSummaryHtml(data.summary)}
    <div class="search"><input id="code" inputmode="numeric" placeholder="${T('افتح جلسة برقم المشاركة')}" maxlength="6"><button class="pill" data-act="opencode">${T('فتح')}</button></div>
    <div class="group-title"></div>
    <div class="group" id="ulist">${data.users.map((u) => `<div class="row icon-row" data-id="${u.id}">
        ${editing ? `<span class="dhandle" data-handle>${ICON.grip}</span>` : `<span class="avatar">${esc(u.display_name.slice(0, 1))}</span>`}
        <button class="grow" data-user="${u.id}"><div class="title">${esc(u.display_name)} ${u.disabled ? `<span class="dtag">${T('موقوف')}</span>` : ''}</div><div class="sub">@${esc(u.username)} · ${T('{0} جلسة', u.pages)} · ${T('{0} صنف', u.stats?.items ?? 0)} · ${u.last_seen_at ? `${T('آخر ظهور')} ${ago(u.last_seen_at)}` : T('ما دخل')}</div>
          ${u.stats?.items ? `<div class="ustats"><span>${T('باع')} <b class="num">${fmt(u.stats.soldQty)}</b></span><span>${T('باقي')} <b class="num">${fmt(u.stats.remainingQty)}</b></span><span>${T('مبيعات')} <b>${money(u.stats.soldValue, S.user.currency)}</b></span><span>${T('ربح')} <b class="${signCls(u.stats.profit)}">${money(u.stats.profit, S.user.currency)}</b></span></div>` : ''}</button>
        ${u.unread ? `<span class="unread">${u.unread}</span>` : ''}<span class="chev">‹</span>
      </div>`).join('') || `<div class="row"><span class="sub">${T('ما فيه مستخدمين بعد.')}</span></div>`}</div>
    <div class="group-title"></div>
    <div class="group">
      <button class="row center" data-act="adduser">+ ${T('إضافة مستخدم')}</button>
    </div>
    <div class="group-title">${T('التسجيل')}</div>
    <div class="group"><div class="row"><span class="grow">${T('السماح بإنشاء حسابات جديدة')}</span><button class="switch${data.registration ? ' on' : ''}" data-act="reg" aria-label="${T('التسجيل')}"></button></div></div>
    <div class="group-foot">${T('لو قفلته، ما أحد يقدر يسجّل إلا لو أنت أضفته.')}</div>
  </div>`;
  watchScroll();
  makeSortable($('#ulist'), (ids) => api('POST', '/api/admin/users/reorder', { ids }).catch((e) => toast(e.message)));
  app.onclick = async (e) => {
    const t = e.target.closest('[data-act],[data-user]'); if (!t) return;
    if (t.dataset.user && !editing) return go(`#/admin/u/${t.dataset.user}`);
    const a = t.dataset.act;
    if (a === 'drawer') openDrawer();
    if (a === 'sort') { S.adminEdit = !editing; showAdmin(); }
    if (a === 'reg') { try { const r = await api('PATCH', '/api/admin/settings', { registration: !data.registration }); data.registration = r.registration; t.classList.toggle('on', r.registration); } catch (err) { toast(err.message); } }
    if (a === 'opencode') {
      const code = $('#code').value.trim();
      try { const r = await api('GET', `/api/pages/code/${encodeURIComponent(code)}`); go(`#/s/${r.page.id}`); } catch (err) { toast(err.message); }
    }
    if (a === 'adduser') {
      const r = await bottomSheet({ title: T('مستخدم جديد'), okLabel: T('إضافة'), html: `<div class="group"><div class="field"><label>${T('المستخدم')}</label><input name="u" autocapitalize="none" autocorrect="off"></div><div class="field"><label>${T('الاسم')}</label><input name="d" placeholder="${T('اختياري')}"></div><div class="field"><label>${T('كلمة المرور')}</label><input name="p" type="text" autocomplete="off"></div></div>`, onOk: (s) => api('POST', '/api/admin/users', { username: s.querySelector('[name=u]').value.trim(), display_name: s.querySelector('[name=d]').value.trim(), password: s.querySelector('[name=p]').value }) });
      if (r) { await showRecovery(r.recoveryCode, false); showAdmin(); }
    }
  };
}

function adminSummaryHtml(s, { one = false } = {}) {
  if (!s) return '';
  const cur = S.user.currency;
  return `<div class="hero admin-hero">
    <div class="stats">
      ${one ? '' : `<div class="stat"><div class="k">${T('المسجّلين')}</div><div class="v num">${fmt(s.users)}</div></div>
      <div class="stat"><div class="k">${T('دخلوا اليوم')}</div><div class="v num">${fmt(s.activeToday)}</div></div>`}
      <div class="stat"><div class="k">${T('الأصناف')}</div><div class="v num">${fmt(s.items)}</div></div>
      <div class="stat"><div class="k">${T('انباع')}</div><div class="v num">${fmt(s.soldQty)}</div></div>
      <div class="stat"><div class="k">${T('الباقي')}</div><div class="v num">${fmt(s.remainingQty)}</div></div>
      <div class="stat"><div class="k">${T('المبيعات')}</div><div class="v">${money(s.soldValue, cur)}</div></div>
      <div class="stat"><div class="k">${T('رأس المال')}</div><div class="v">${money(s.capital, cur)}</div></div>
      <div class="stat"><div class="k">${T('صافي الربح')}</div><div class="v ${signCls(s.profit)}">${money(s.profit, cur)}</div></div>
      <div class="stat"><div class="k">${T('المفروض يندفع')}</div><div class="v ${s.due > 0 ? 'neg' : ''}">${money(s.due, cur)}</div></div>
    </div>
    <div class="hero-sub">${one ? T('مجموع أصنافه') : `${T('مجموع كل المستخدمين')}${s.disabled ? ` · ${s.disabled} ${T('موقوف')}` : ''}`}. ${T('المبالغ تنجمع زي ما هي بدون تحويل عملات.')}</div>
  </div>`;
}

const ACTIONS = { ledger_new: T('سجّل في حساب البائع'), ledger_delete: T('حذف من حساب البائع'), pin_set: T('اختار رمز الدخول'), pin_out: T('خمس محاولات خاطئة في الرمز'), admin_create_user: T('أضاف مستخدم'), admin_pin_reset: T('مسح رمز مستخدم'), admin_reset: T('أنشأ رقم استعادة لمستخدم'), admin_disable: T('أوقف حساب'), admin_enable: T('فعّل حساب'), register: T('سجّل حساب'), login: T('دخل'), locked: T('انقفل الحساب مؤقتاً'), recovered: T('استعاد الحساب برقم الاستعادة'), recover_fail: T('محاولة استعادة خاطئة'), password: T('غيّر كلمة المرور'), recovery_code: T('أخذ رقم استعادة جديد'), page_new: T('أنشأ جلسة'), page_done: T('أنهى جلسة'), page_reopen: T('أعاد فتح جلسة'), page_delete: T('حذف جلسة'), item_new: T('أضاف صنف'), item_delete: T('حذف صنف'), entry_new: T('أضاف سطور'), entry_delete: T('حذف سطر'), project_new: T('أنشأ مشروع'), note_new: T('كتب ملاحظة') };

async function showAdminUser(uid) {
  S.page = null;
  let d;
  try { d = await api('GET', `/api/admin/users/${uid}`); } catch (e) { toast(e.message); return go('#/admin'); }
  const u = d.user;
  app.innerHTML = navBar({ right: `<button class="nav-btn" data-act="back"><span class="flip">${ICON.back}</span>${T('المستخدمين')}</button>`, title: esc(u.display_name), large: esc(u.display_name), sub: `@${esc(u.username)} · ${u.last_seen_at ? `${T('آخر ظهور')} ${ago(u.last_seen_at)}` : T('ما دخل بعد')}` }) + `<div class="content">
    <div class="group">
      <button class="row icon-row" data-act="chat"><span class="ico" data-bg="#007aff">${ICON.chat}</span><span class="grow">${T('الرسائل')}</span>${u.unread ? `<span class="unread">${u.unread}</span>` : ''}<span class="chev">‹</span></button>
      <button class="row icon-row" data-act="presence"><span class="ico" data-bg="${u.hide_online ? '#8e8e93' : '#34c759'}">●</span><span class="grow">${u.hide_online ? T('مخفي عنه: ما يشوفني متصل') : T('يشوفني متصل')}</span><span class="sub">${u.hide_online ? T('إظهار') : T('إخفاء')}</span></button>
      <button class="row icon-row" data-act="rename"><span class="ico" data-bg="#ff9500">✎</span><span class="grow">${T('تغيير الاسم')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="newitem"><span class="ico" data-bg="#007aff">${ICON.plus}</span><span class="grow">${T('صنف جديد له')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="newpage"><span class="ico" data-bg="#34c759">${ICON.plus}</span><span class="grow">${T('جلسة جديدة له')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="pinreset"><span class="ico" data-bg="#5856d6">${ICON.key}</span><span class="grow">${T('مسح رمز الدخول (٦ أرقام)')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="reset"><span class="ico" data-bg="#8e8e93">${ICON.key}</span><span class="grow">${T('رقم استعادة جديد له')}</span><span class="chev">‹</span></button>
      <button class="row icon-row" data-act="toggle"><span class="ico" data-bg="#ff3b30">${u.disabled ? '✓' : '⏸'}</span><span class="grow ${u.disabled ? '' : 'danger-text'}">${u.disabled ? T('تفعيل الحساب') : T('إيقاف الحساب')}</span></button>
    </div>
    ${adminSummaryHtml(u.stats, { one: true })}
    <div class="group-title"><span>${T('أصنافه')}</span><span>${d.items.length}</span></div>
    <div class="group">${d.items.map((it) => `<button class="row icon-row uitem" data-page="${it.page_id}" data-item="${it.id}">
        <span class="stripe-dot" data-bg="${esc(it.color)}"></span>
        <span class="grow"><div class="title">${esc(it.name)} <span class="sub">· ${esc(it.page_name)}</span></div>
          <div class="sub">${T('سُجّل')} ${dateOf(it.created_at)} · ${it.timeline.finished ? `${T('خلص في')} ${daysText(it.timeline.days)}` : `${T('له')} ${daysText(it.timeline.days)}`}${it.seller ? ` · ${T('البائع')} ${esc(it.seller)}` : ''}</div>
          <div class="ustats"><span>${T('اشترى')} <b class="num">${fmt(it.boughtQty)}</b></span><span>${T('باع')} <b class="num">${fmt(it.soldQty)}</b></span><span>${T('باقي')} <b class="num">${fmt(it.remainingQty)}</b></span><span>${T('مبيعات')} <b>${money(it.soldValue, it.currency)}</b></span><span>${T('ربح')} <b class="${signCls(it.profit)}">${money(it.profit, it.currency)}</b></span>${it.sellerLeft ? `<span>${T('باقي للبائع')} <b class="neg">${money(it.sellerLeft, it.currency)}</b></span>` : ''}</div>
        </span></button>`).join('') || `<div class="row"><span class="sub">${T('ما عنده أصناف')}</span></div>`}</div>
    <div class="group-title">${T('جلساته')}</div>
    <div class="group">${d.pages.map((p) => { const k = KINDS[p.kind] || KINDS.accounts; return `<button class="row icon-row" data-page="${p.id}"><span class="ico" data-bg="${k.color}">${k.icon}</span><span class="grow"><div class="title">${p.pinned ? '📌 ' : ''}${esc(p.name)} ${p.done ? `<span class="dtag">${T('منتهية')}</span>` : ''}</div><div class="sub">${T('رقم')} ${esc(p.code)} · ${T('{0} صنف', p.items)} · ${ago(p.updated_at)}</div></span><span class="${signCls(p.profit)}">${money(p.profit, p.currency)}</span></button>`; }).join('') || `<div class="row"><span class="sub">${T('ما عنده جلسات')}</span></div>`}</div>
    <div class="group-title"><span>${T('ملاحظاته')}</span><span>${d.notes.length}</span></div>
    <div class="notes">${d.notes.map((n) => `<div class="note"><div class="prewrap">${esc(n.body)}</div><div class="note-meta">${noteWhen(n)}</div></div>`).join('') || `<div class="group"><div class="row"><span class="sub">${T('ما كتب ملاحظات')}</span></div></div>`}</div>
    <div class="group-title">${T('إيش يسوي')}</div>
    <div class="group">${d.activity.slice(0, 40).map((a) => `<div class="row"><span class="grow"><div class="title">${esc(ACTIONS[a.action] || a.action)}</div>${a.detail ? `<div class="sub">${esc(T(a.detail))}</div>` : ''}</span><span class="sub">${ago(a.created_at)}</span></div>`).join('') || `<div class="row"><span class="sub">${T('ما فيه نشاط')}</span></div>`}</div>
  </div>`;
  paint(app); watchScroll();
  app.onclick = async (e) => {
    const t = e.target.closest('[data-act],[data-page]'); if (!t) return;
    if (t.dataset.page) return go(t.dataset.item ? `#/s/${t.dataset.page}/i/${t.dataset.item}` : `#/s/${t.dataset.page}`);
    const a = t.dataset.act;
    try {
      if (a === 'back') return go('#/admin');
      if (a === 'chat') return go(`#/chat/${u.id}`);
      if (a === 'presence') { await api('PATCH', `/api/admin/users/${u.id}`, { hide_online: !u.hide_online }); toast(u.hide_online ? T('صار يشوفك متصل') : T('انخفى ظهورك عنه')); return showAdminUser(u.id); }
      if (a === 'rename') {
        const name = await bottomSheet({ title: T('اسمه عندك'), html: `<div class="group"><div class="field"><input name="n" maxlength="40" value="${esc(u.display_name)}"></div></div>`, onOk: (s) => s.querySelector('[name=n]').value.trim() || false });
        if (name) { await api('PATCH', `/api/admin/users/${u.id}`, { display_name: name }); showAdminUser(u.id); }
      }
      if (a === 'newitem') {
        // pick which of his sessions the item goes in (or make one), then open the new-item form there
        let pid = d.pages.length ? await actionSheet(T('الصنف في أي جلسة؟'), [...d.pages.map((pg) => ({ label: pg.name, value: pg.id })), { label: T('+ جلسة جديدة'), value: 'new' }]) : 'new';
        if (!pid) return;
        if (pid === 'new') {
          const name = await bottomSheet({ title: T('جلسة جديدة له'), html: `<div class="group"><div class="field"><input name="n" maxlength="60" placeholder="${T('اسم الجلسة')}"></div></div>`, onOk: (s) => s.querySelector('[name=n]').value.trim() || false });
          if (!name) return;
          pid = (await api('POST', '/api/pages', { name, user_id: u.id })).page.id;
        }
        go(`#/s/${pid}`);
        for (let i = 0; i < 40 && S.page?.id !== pid; i++) await new Promise((r) => setTimeout(r, 50));
        if (S.page?.id === pid) itemSheet(null);
        return;
      }
      if (a === 'newpage') {
        const name = await bottomSheet({ title: T('جلسة جديدة له'), html: `<div class="group"><div class="field"><input name="n" maxlength="60" placeholder="${T('اسم الجلسة')}"></div></div>`, onOk: (s) => s.querySelector('[name=n]').value.trim() || false });
        if (name) { const r = await api('POST', '/api/pages', { name, user_id: u.id }); go(`#/s/${r.page.id}`); }
      }
      if (a === 'pinreset') {
        if (!(await confirmSheet(T('يمسح رمز الدخول حقه. أول ما يفتح البرنامج يكتب كلمة المرور ويختار رمز جديد.'), T('مسح الرمز')))) return;
        await api('POST', `/api/admin/users/${u.id}/pin`, {}); toast(T('انمسح الرمز ✓'));
      }
      if (a === 'reset') {
        if (!(await confirmSheet(T('رقم الاستعادة القديم يتوقف. تعطيه الرقم الجديد عشان يغيّر كلمة المرور بنفسه.'), T('إنشاء رقم جديد')))) return;
        const r = await api('POST', `/api/admin/users/${u.id}/reset`, {});
        await showRecovery(r.recoveryCode, true); showAdminUser(u.id);
      }
      if (a === 'toggle') {
        if (!u.disabled && !(await confirmSheet(`${T('إيقاف')} ${u.display_name}${T('؟ يطلع من البرنامج فوراً وبياناته تبقى.')}`, T('إيقاف')))) return;
        await api('PATCH', `/api/admin/users/${u.id}`, { disabled: !u.disabled }); showAdminUser(u.id);
      }
    } catch (err) { toast(err.message); }
  };
}

// ------------------------------------------------------------------ unread badge (light polling, only while the app is open)
let pollTimer = null;
function pollUnread() {
  clearTimeout(pollTimer);
  const tick = async () => {
    if (!S.user) return;
    if (document.visibilityState === 'visible') { try { const r = await api('GET', '/api/unread'); if (r.unread !== S.unread || !!r.adminOnline !== !!S.adminOnline) { S.unread = r.unread; S.adminOnline = !!r.adminOnline; renderDrawer(); renderFab(); const st = $('#presence'); if (st) st.innerHTML = presenceText(S.adminOnline); } } catch { /* */ } }
    pollTimer = setTimeout(tick, 20000);
  };
  tick();
}

boot();
