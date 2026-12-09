// HTTP server: static app + JSON API. Plain node:http, no framework, no third-party packages.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, tx, getSetting, setSetting } from './db.js';
import { loadMasterKey, createVault } from './vault.js';
import { sealedDb } from './sealdb.js';
import {
  hashSecret, verifySecret, dummyVerify, randomToken, sha256, newRecoveryCode, normalizeRecovery,
  Firewall, isProbe, securityHeaders,
} from './security.js';
import { itemTotals, pageTotals, ledgerTotals, itemTimeline, CURRENCIES } from '../public/js/calc.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, '..', 'public');

const KINDS = new Set(['accounts', 'order', 'money', 'topic']);
const ENTRY_KINDS = new Set(['buy', 'sale', 'pay', 'expense', 'note']);
const LEDGER_KINDS = new Set(['owed', 'transfer', 'pay']);
const THEMES = ['auto', 'light', 'dark', 'white', 'gray', 'metal', 'pearl'];
const COLOR = /^#[0-9a-f]{6}$/i;
const USERNAME = /^[\p{L}\p{N}_.-]{3,32}$/u;
const ADMIN_NAME = 'Admin'; // the one admin account; it chooses its password the first time it is opened
const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const safeEqual = (a, b) => { const x = Buffer.from(sha256(a)), y = Buffer.from(sha256(b)); return crypto.timingSafeEqual(x, y); };
class HttpError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const bad = (msg, code = 'BAD_INPUT') => new HttpError(400, code, msg);
const NOT_FOUND = () => new HttpError(404, 'NOT_FOUND', 'غير موجود');

// ------------------------------------------------------------------ validation
const str = (v, { max = 200, min = 0, name = 'الحقل' } = {}) => {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${name} غير صالح`);
  v = v.normalize('NFC').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, '').trim();
  if (v.length < min) throw bad(`${name} قصير`);
  if (v.length > max) throw bad(`${name} طويل`);
  return v;
};
const num = (v, { name = 'الرقم', nullable = true, min = -1e12, max = 1e12 } = {}) => {
  if (v === null || v === undefined || v === '') { if (nullable) return null; throw bad(`${name} مطلوب`); }
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[٫,]/g, '.'));
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${name} غير صالح`);
  return Math.round(n * 1000) / 1000;
};
const id = (v) => { const n = Number(v); if (!Number.isSafeInteger(n) || n <= 0) throw NOT_FOUND(); return n; };
const bool = (v) => (v ? 1 : 0);
const password = (v) => {
  const p = str(v, { max: 128, name: 'كلمة المرور' });
  if (p.length < 8) throw bad('كلمة المرور لازم تكون ٨ أحرف أو أكثر', 'WEAK_PASSWORD');
  return p;
};
const currency = (v) => { if (!CURRENCIES[v]) throw bad('العملة غير معروفة'); return v; };

// ------------------------------------------------------------------ static files (loaded once, served from memory)
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/manifest+json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
function loadStatic() {
  const files = new Map();
  const walk = (dir, base = '') => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = `${base}/${ent.name}`;
      if (ent.isDirectory()) { walk(path.join(dir, ent.name), rel); continue; }
      const type = TYPES[path.extname(ent.name)];
      if (!type) continue;
      const body = fs.readFileSync(path.join(dir, ent.name));
      const compressible = !type.startsWith('image/png');
      files.set(rel, {
        type, body, etag: `"${sha256(body).slice(0, 20)}"`,
        br: compressible ? zlib.brotliCompressSync(body) : null,
        gz: compressible ? zlib.gzipSync(body, { level: 9 }) : null,
      });
    }
  };
  walk(PUBLIC);
  files.set('/', files.get('/index.html'));
  return files;
}

// ------------------------------------------------------------------ app
export function createServer(opts = {}) {
  const cfg = {
    dbFile: opts.dbFile ?? process.env.DB_FILE ?? path.join(__dirname, '..', 'data', 'daftar-lite.db'),
    https: opts.https ?? process.env.COOKIE_SECURE === 'true',
    trustProxy: opts.trustProxy ?? process.env.TRUST_PROXY === 'true',
    allowedHosts: (opts.allowedHosts ?? process.env.ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  };
  const db = opts.db || openDb(cfg.dbFile);
  const fw = new Firewall();
  const files = loadStatic();
  const cookieName = cfg.https ? '__Host-sid' : 'sid';
  // encryption at rest: every sealed column is encrypted on write and verified + decrypted on read
  const keyFile = opts.keyFile ?? process.env.KEY_FILE ?? (cfg.dbFile === ':memory:' ? undefined : path.join(path.dirname(cfg.dbFile), 'daftar-lite.key'));
  const vault = createVault(opts.masterKey ?? loadMasterKey({ keyFile }));
  const sdb = sealedDb(db, vault);
  // once only: encrypt a database from before encryption existed. After that, clear text in a sealed
  // column can only mean someone edited the file, and it is reported instead of being trusted.
  const anySealed = () => db.prepare("SELECT 1 FROM users WHERE display_name LIKE 'v1.%' UNION ALL SELECT 1 FROM pages WHERE name LIKE 'v1.%' UNION ALL SELECT 1 FROM entries WHERE note LIKE 'v1.%' LIMIT 1").get();
  if (getSetting(db, 'sealed', '') !== 'v1' && !anySealed()) {
    const sealed = sdb.sealLegacy();
    if (sealed) console.log(`[vault] encrypted ${sealed} older rows`);
  }
  setSetting(db, 'sealed', 'v1');
  const q = (sql) => sdb.prepare(sql);

  const log = (userId, action, detail = '') => q('INSERT INTO activity(user_id, action, detail, created_at) VALUES (?, ?, ?, ?)').run(userId, action, String(detail).slice(0, 300), Date.now());

  // ---------------------------------------------------------------- sessions
  const PIN_IDLE = opts.pinIdleMs ?? 5 * 60_000;
  const LIMITS = { user: { idle: 7 * DAY, abs: 30 * DAY }, admin: { idle: DAY / 2, abs: 7 * DAY } };
  function startSession(res, user) {
    const token = randomToken();
    const csrf = randomToken(18);
    const now = Date.now();
    q('INSERT INTO sessions(token_hash, user_id, csrf, created_at, last_seen, active_at) VALUES (?, ?, ?, ?, ?, ?)').run(sha256(token), user.id, csrf, now, now, now);
    const maxAge = Math.floor(LIMITS[user.role].abs / 1000);
    res.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${cfg.https ? '; Secure' : ''}`);
    return csrf;
  }
  function clearCookie(res) { res.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${cfg.https ? '; Secure' : ''}`); }
  function readSession(req) {
    const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${cookieName.replace(/[-_]/g, '\\$&')}=([A-Za-z0-9_-]{20,100})`));
    if (!m) return null;
    const th = sha256(m[1]);
    const s = q('SELECT s.*, u.username, u.display_name, u.role, u.currency, u.theme, u.disabled, u.pin_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(th);
    if (!s) return null;
    const now = Date.now();
    const lim = LIMITS[s.role] || LIMITS.user;
    if (s.disabled || now - s.last_seen > lim.idle || now - s.created_at > lim.abs) { q('DELETE FROM sessions WHERE token_hash = ?').run(th); return null; }
    if (now - s.last_seen > 60_000) {
      q('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, th);
      q('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, s.user_id);
    }
    // the 6-digit lock: locked on request, or by itself after a few idle minutes
    const locked = !!s.locked || now - s.active_at > PIN_IDLE;
    if (locked && !s.locked) q('UPDATE sessions SET locked = 1 WHERE token_hash = ?').run(th);
    return { tokenHash: th, csrf: s.csrf, locked, pin: !s.pin_hash ? 'setup' : locked ? 'locked' : 'open', pinFails: s.pin_fails, activeAt: s.active_at, user: { id: s.user_id, username: s.username, display_name: s.display_name, role: s.role, currency: s.currency, theme: s.theme } };
  }

  // ---------------------------------------------------------------- access helpers (every query is scoped)
  const canSee = (me, ownerId) => me.role === 'admin' || me.id === ownerId;
  function pageFor(me, pageId) {
    const p = q('SELECT * FROM pages WHERE id = ? AND deleted = 0').get(id(pageId));
    if (!p || !canSee(me, p.user_id)) throw NOT_FOUND();
    return p;
  }
  function itemFor(me, itemId) {
    const it = q('SELECT i.* FROM items i JOIN pages p ON p.id = i.page_id WHERE i.id = ? AND i.deleted = 0 AND p.deleted = 0').get(id(itemId));
    if (!it || !canSee(me, it.user_id)) throw NOT_FOUND();
    return it;
  }
  function entryFor(me, entryId) {
    const e = q('SELECT e.* FROM entries e JOIN items i ON i.id = e.item_id WHERE e.id = ? AND e.deleted = 0 AND i.deleted = 0').get(id(entryId));
    if (!e || !canSee(me, e.user_id)) throw NOT_FOUND();
    return e;
  }
  const touchPage = (pageId) => q('UPDATE pages SET updated_at = ? WHERE id = ?').run(Date.now(), pageId);
  // one step of undo: remember how to reverse the last change this person made
  const setUndo = (me, pageId, label, data) => q('INSERT INTO undo(user_id, page_id, label, data, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET page_id = excluded.page_id, label = excluded.label, data = excluded.data, created_at = excluded.created_at')
    .run(me.id, pageId ?? null, label, JSON.stringify(data), Date.now());
  const rowOf = (table, rid) => q(`SELECT * FROM ${table} WHERE id = ?`).get(rid);

  function newPageCode() {
    for (let i = 0; i < 20; i++) {
      const code = String(crypto.randomInt(100000, 1000000));
      if (!q('SELECT 1 FROM pages WHERE code = ?').get(code)) return code;
    }
    throw new Error('no code');
  }

  function pageSummary(p) {
    const items = q('SELECT id, split_pct FROM items WHERE page_id = ? AND deleted = 0').all(p.id);
    const totals = pageTotals(items.map((it) => itemTotals(q('SELECT * FROM entries WHERE item_id = ? AND deleted = 0').all(it.id).filter(ok), { split: it.split_pct })));
    return { id: p.id, project_id: p.project_id ?? null, code: p.code, name: p.name, kind: p.kind, currency: p.currency, pinned: !!p.pinned, done: !!p.done, sort_order: p.sort_order, updated_at: p.updated_at, items: items.length, profit: totals.profit, due: totals.due };
  }
  const ok = (row) => !row.tampered;
  function pageDetail(p) {
    const items = q('SELECT * FROM items WHERE page_id = ? AND deleted = 0 ORDER BY sort_order, id').all(p.id).map((it) => {
      // a line whose stored value was changed outside the app is never counted
      const all = q('SELECT id, user_id, kind, person, qty, price, amount, note, op_date, source, created_at FROM entries WHERE item_id = ? AND deleted = 0 ORDER BY id').all(it.id);
      const entries = all.filter(ok);
      const allLedger = q('SELECT id, user_id, kind, amount, note, happened_at, created_at FROM ledger WHERE item_id = ? AND deleted = 0 ORDER BY happened_at, id').all(it.id);
      const ledger = allLedger.filter(ok);
      return { ...it, entries, tampered: all.length - entries.length + allLedger.length - ledger.length, totals: itemTotals(entries, { split: it.split_pct }), ledger, ledgerTotals: ledgerTotals(ledger), timeline: itemTimeline(it.created_at, entries) };
    });
    let sheet = {};
    try { sheet = JSON.parse(p.sheet || '{}'); } catch { sheet = {}; }
    const owner = q('SELECT display_name FROM users WHERE id = ?').get(p.user_id);
    const notes = q('SELECT id, body, source, created_at, edited_at FROM notes WHERE page_id = ? AND deleted = 0 ORDER BY id').all(p.id);
    return { ...pageSummary(p), layout: p.layout, owner_id: p.user_id, owner_name: owner?.display_name, created_at: p.created_at, sheet, items, notes, totals: pageTotals(items.map((i) => i.totals)) };
  }

  // ---------------------------------------------------------------- routes
  const routes = [];
  const route = (method, pattern, handler, { auth = true, admin = false, limit = 32 * 1024 } = {}) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, handler, auth, admin, limit });
  };

  route('GET', '/api/health', () => ({ ok: true }), { auth: false });

  // «setup» = the Admin account has no password yet: the first person to open the app as Admin chooses it
  route('GET', '/api/config', () => { const hasAdmin = !!q("SELECT 1 FROM users WHERE role='admin'").get(); return { registration: hasAdmin && getSetting(db, 'registration_open', '1') === '1', setup: !hasAdmin, adminName: ADMIN_NAME }; }, { auth: false });

  route('POST', '/api/register', async ({ body, res, ip }) => {
    if (!fw.auth.hit(ip)) { fw.strike(ip, 2); throw new HttpError(429, 'SLOW_DOWN', 'محاولات كثيرة، جرّب بعد شوي'); }
    const noAdmin = !q("SELECT 1 FROM users WHERE role='admin'").get();
    const username = str(body.username, { name: 'اسم المستخدم' });
    const isAdminName = username.toLowerCase() === ADMIN_NAME.toLowerCase();
    // the admin is always the user «Admin»: until it has a password nobody else can sign up, and nobody else can take the name
    if (noAdmin && !isAdminName) { fw.strike(ip, 3); throw new HttpError(403, 'SETUP', `أول دخول يكون للمدير ${ADMIN_NAME}`); }
    if (!noAdmin && isAdminName) throw new HttpError(409, 'TAKEN', 'اسم المستخدم مستخدم، اختر اسم ثاني');
    if (!noAdmin && getSetting(db, 'registration_open', '1') !== '1') throw new HttpError(403, 'CLOSED', 'التسجيل مقفل، كلّم الإدارة');
    if (!USERNAME.test(username)) throw bad('اسم المستخدم من ٣ إلى ٣٢ حرف أو رقم، بدون مسافات');
    const pass = password(body.password);
    const code = newRecoveryCode();
    const [ph, rh] = await Promise.all([hashSecret(pass), hashSecret(normalizeRecovery(code))]);
    let user;
    try {
      user = tx(db, () => {
        const role = q("SELECT 1 FROM users WHERE role='admin'").get() ? 'user' : 'admin';
        if (role === 'admin' && !isAdminName) throw new HttpError(403, 'SETUP', `أول دخول يكون للمدير ${ADMIN_NAME}`);
        const name = role === 'admin' ? ADMIN_NAME : username;
        const order = (q('SELECT MAX(sort_order) m FROM users').get().m ?? 0) + 1;
        const r = q("INSERT INTO users(username, display_name, pass_hash, recovery_hash, role, sort_order, created_at, last_seen_at, theme) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'dark')").run(name, name, ph, rh, role, order, Date.now(), Date.now());
        return q('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
      });
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'TAKEN', 'اسم المستخدم مستخدم، اختر اسم ثاني');
      throw e;
    }
    log(user.id, 'register');
    const csrf = startSession(res, user);
    return { recoveryCode: code, csrf, user: publicUser(user) };
  }, { auth: false });

  const publicUser = (u) => ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role, currency: u.currency, theme: u.theme });

  route('POST', '/api/login', async ({ body, res, ip }) => {
    if (!fw.auth.hit(ip)) { fw.strike(ip, 2); throw new HttpError(429, 'SLOW_DOWN', 'محاولات كثيرة، جرّب بعد شوي'); }
    const username = str(body.username, { name: 'اسم المستخدم', max: 64 });
    const pass = str(body.password, { name: 'كلمة المرور', max: 128 });
    const u = q('SELECT * FROM users WHERE username = ?').get(username);
    const fail = () => { fw.strike(ip); return new HttpError(401, 'BAD_LOGIN', 'اسم المستخدم أو كلمة المرور غلط'); };
    if (!u) { await dummyVerify(pass); throw fail(); }
    if (u.locked_until > Date.now()) { await dummyVerify(pass); throw new HttpError(423, 'LOCKED', 'الحساب موقوف مؤقتاً بسبب محاولات خاطئة، جرّب بعد ١٥ دقيقة'); }
    const ok = await verifySecret(pass, u.pass_hash);
    if (!ok) {
      const n = u.failed_logins + 1;
      q('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(n >= 5 ? 0 : n, n >= 5 ? Date.now() + 15 * 60_000 : 0, u.id);
      if (n >= 5) log(u.id, 'locked', 'خمس محاولات دخول خاطئة');
      throw fail();
    }
    if (u.disabled) throw new HttpError(403, 'DISABLED', 'الحساب موقوف، كلّم الإدارة');
    q('UPDATE users SET failed_logins = 0, locked_until = 0, last_seen_at = ? WHERE id = ?').run(Date.now(), u.id);
    log(u.id, 'login');
    return { csrf: startSession(res, u), user: publicUser(u) };
  }, { auth: false });

  route('POST', '/api/recover', async ({ body, res, ip }) => {
    const username = str(body.username, { name: 'اسم المستخدم', max: 64 });
    if (!fw.recover.hit(ip) || !fw.recoverUser.hit(username.toLowerCase())) { fw.strike(ip, 3); throw new HttpError(429, 'SLOW_DOWN', 'محاولات كثيرة للاستعادة، جرّب بعد ساعة'); }
    const code = normalizeRecovery(body.code);
    const pass = password(body.password);
    const u = q('SELECT * FROM users WHERE username = ?').get(username);
    const fail = () => { fw.strike(ip, 2); return new HttpError(401, 'BAD_CODE', 'اسم المستخدم أو رقم الاستعادة غلط'); };
    if (!u || code.length !== 16) { await dummyVerify(code); throw fail(); }
    if (!(await verifySecret(code, u.recovery_hash))) { log(u.id, 'recover_fail'); throw fail(); }
    if (u.disabled) throw new HttpError(403, 'DISABLED', 'الحساب موقوف، كلّم الإدارة');
    const newCode = newRecoveryCode();
    const [ph, rh] = await Promise.all([hashSecret(pass), hashSecret(normalizeRecovery(newCode))]);
    tx(db, () => {
      q('UPDATE users SET pass_hash = ?, recovery_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?').run(ph, rh, u.id);
      q('DELETE FROM sessions WHERE user_id = ?').run(u.id); // every other device is signed out
    });
    fw.recoverUser.reset(username.toLowerCase());
    log(u.id, 'recovered', 'غيّر كلمة المرور برقم الاستعادة');
    return { csrf: startSession(res, u), user: publicUser(u), recoveryCode: newCode };
  }, { auth: false });

  route('POST', '/api/logout', ({ session, res }) => {
    q('DELETE FROM sessions WHERE token_hash = ?').run(session.tokenHash);
    clearCookie(res);
    return { ok: true };
  });

  route('GET', '/api/me', ({ session }) => (session.pin === 'open'
    ? { user: session.user, csrf: session.csrf, pin: 'open' }
    // behind the lock only the bare minimum is shown: no names, no numbers
    : { user: { username: session.user.username, theme: session.user.theme }, csrf: session.csrf, pin: session.pin, needPassword: session.pin === 'locked' || session.locked }));

  // ----- the 6-digit lock (separate from the login password)
  const WEAK_PINS = new Set(['123456', '654321', '012345', '543210', '123123', '112233', '121212', '696969', '159753', '147258', '258369', '987654']);
  const pinOk = (v) => {
    const p = String(v ?? '').replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c));
    if (!/^\d{6}$/.test(p)) throw bad('الرمز لازم يكون ٦ أرقام', 'PIN_FORMAT');
    if (/^(\d)\1{5}$/.test(p) || WEAK_PINS.has(p)) throw bad('الرمز سهل مرة، اختر أصعب', 'PIN_WEAK');
    return p;
  };
  const openSession = (th) => q('UPDATE sessions SET locked = 0, pin_fails = 0, active_at = ? WHERE token_hash = ?').run(Date.now(), th);

  route('POST', '/api/pin/set', async ({ me, session, body, ip }) => {
    const pin = pinOk(body.pin);
    // first time on an open session: just the PIN. Changing it, or setting it while locked ("forgot PIN"): the password too
    if (session.pin !== 'setup' || session.locked) {
      if (!fw.auth.hit(ip)) { fw.strike(ip, 2); throw new HttpError(429, 'SLOW_DOWN', 'محاولات كثيرة، جرّب بعد شوي'); }
      const u = q('SELECT pass_hash FROM users WHERE id = ?').get(me.id);
      if (!(await verifySecret(str(body.password, { max: 128 }), u.pass_hash))) {
        fw.strike(ip);
        const n = session.pinFails + 1;
        if (n >= 5) { q('DELETE FROM sessions WHERE token_hash = ?').run(session.tokenHash); log(me.id, 'pin_out', 'خمس محاولات خاطئة'); throw new HttpError(401, 'AUTH', 'سجّل دخولك من جديد'); }
        q('UPDATE sessions SET pin_fails = ? WHERE token_hash = ?').run(n, session.tokenHash);
        throw new HttpError(401, 'BAD_LOGIN', 'كلمة المرور غلط');
      }
    }
    q('UPDATE users SET pin_hash = ? WHERE id = ?').run(await hashSecret(pin), me.id);
    // a new PIN signs out every other device
    q('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(me.id, session.tokenHash);
    openSession(session.tokenHash);
    log(me.id, 'pin_set');
    return { ok: true, user: session.user, csrf: session.csrf };
  });

  route('POST', '/api/pin/unlock', async ({ me, session, body, ip, res }) => {
    if (session.pin === 'setup') throw new HttpError(428, 'PIN_SETUP', 'اختر رمز الدخول');
    // no per-address limit here (the app asks for the PIN at every open): five wrong tries end the session instead
    const u = q('SELECT pin_hash FROM users WHERE id = ?').get(me.id);
    const p = String(body.pin ?? '');
    if (!/^\d{6}$/.test(p) || !(await verifySecret(p, u.pin_hash))) {
      fw.strike(ip);
      const n = session.pinFails + 1;
      if (n >= 5) { q('DELETE FROM sessions WHERE token_hash = ?').run(session.tokenHash); clearCookie(res); log(me.id, 'pin_out', 'خمس محاولات رمز خاطئة'); throw new HttpError(401, 'AUTH', 'خمس محاولات خاطئة، سجّل دخولك بكلمة المرور'); }
      q('UPDATE sessions SET pin_fails = ? WHERE token_hash = ?').run(n, session.tokenHash);
      throw new HttpError(401, 'BAD_PIN', `الرمز غلط، باقي ${5 - n} محاولات`);
    }
    openSession(session.tokenHash);
    return { ok: true, user: session.user, csrf: session.csrf };
  });

  route('POST', '/api/pin/lock', ({ session }) => {
    q('UPDATE sessions SET locked = 1 WHERE token_hash = ?').run(session.tokenHash);
    return { ok: true };
  });


  route('PATCH', '/api/me', ({ me, body }) => {
    if (body.theme !== undefined) { if (!THEMES.includes(body.theme)) throw bad('غير صالح'); q('UPDATE users SET theme = ? WHERE id = ?').run(body.theme, me.id); }
    if (body.currency !== undefined) q('UPDATE users SET currency = ? WHERE id = ?').run(currency(body.currency), me.id);
    return { user: publicUser(q('SELECT * FROM users WHERE id = ?').get(me.id)) };
  });

  route('POST', '/api/me/password', async ({ me, body, session, ip }) => {
    if (!fw.auth.hit(ip)) throw new HttpError(429, 'SLOW_DOWN', 'محاولات كثيرة، جرّب بعد شوي');
    const u = q('SELECT * FROM users WHERE id = ?').get(me.id);
    if (!(await verifySecret(str(body.current, { max: 128 }), u.pass_hash))) { fw.strike(ip); throw new HttpError(401, 'BAD_LOGIN', 'كلمة المرور الحالية غلط'); }
    const ph = await hashSecret(password(body.password));
    tx(db, () => {
      q('UPDATE users SET pass_hash = ? WHERE id = ?').run(ph, me.id);
      q('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(me.id, session.tokenHash);
    });
    log(me.id, 'password');
    return { ok: true };
  });

  route('POST', '/api/me/recovery', async ({ me, body, ip }) => {
    if (!fw.auth.hit(ip)) throw new HttpError(429, 'SLOW_DOWN', 'محاولات كثيرة، جرّب بعد شوي');
    const u = q('SELECT * FROM users WHERE id = ?').get(me.id);
    if (!(await verifySecret(str(body.password, { max: 128 }), u.pass_hash))) { fw.strike(ip); throw new HttpError(401, 'BAD_LOGIN', 'كلمة المرور غلط'); }
    const code = newRecoveryCode();
    q('UPDATE users SET recovery_hash = ? WHERE id = ?').run(await hashSecret(normalizeRecovery(code)), me.id);
    log(me.id, 'recovery_code', 'أنشأ رقم استعادة جديد');
    return { recoveryCode: code };
  });

  // ----- pages (the side list)
  route('GET', '/api/pages', ({ me, url }) => {
    const uid = me.role === 'admin' && url.searchParams.get('user') ? id(url.searchParams.get('user')) : me.id;
    return {
      pages: q('SELECT * FROM pages WHERE user_id = ? AND deleted = 0 ORDER BY sort_order, id DESC').all(uid).map(pageSummary),
      projects: q('SELECT id, name, collapsed, sort_order FROM projects WHERE user_id = ? ORDER BY sort_order, id').all(uid).map((p) => ({ ...p, collapsed: !!p.collapsed })),
    };
  });

  // ----- projects (folders that group sessions in the side list)
  const projectFor = (me, pid) => { const p = q('SELECT * FROM projects WHERE id = ?').get(id(pid)); if (!p || !canSee(me, p.user_id)) throw NOT_FOUND(); return p; };
  route('POST', '/api/projects', ({ me, body }) => {
    const name = str(body.name, { min: 1, max: 40, name: 'اسم المشروع' });
    const order = (q('SELECT MAX(sort_order) m FROM projects WHERE user_id = ?').get(me.id).m ?? -1) + 1;
    const r = q('INSERT INTO projects(user_id, name, sort_order, created_at) VALUES (?, ?, ?, ?)').run(me.id, name, order, Date.now());
    log(me.id, 'project_new', name);
    return { id: Number(r.lastInsertRowid) };
  });
  route('PATCH', '/api/projects/:id', ({ me, params, body }) => {
    const p = projectFor(me, params.id);
    const name = body.name !== undefined ? str(body.name, { min: 1, max: 40, name: 'اسم المشروع' }) : p.name;
    const collapsed = body.collapsed !== undefined ? bool(body.collapsed) : p.collapsed;
    q('UPDATE projects SET name = ?, collapsed = ? WHERE id = ?').run(name, collapsed, p.id);
    return { ok: true };
  });
  route('DELETE', '/api/projects/:id', ({ me, params }) => {
    const p = projectFor(me, params.id);
    tx(db, () => { q('UPDATE pages SET project_id = NULL WHERE project_id = ?').run(p.id); q('DELETE FROM projects WHERE id = ?').run(p.id); });
    return { ok: true };
  });
  route('POST', '/api/projects/reorder', ({ me, body }) => {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 200).map(id) : [];
    tx(db, () => ids.forEach((pid, i) => q('UPDATE projects SET sort_order = ? WHERE id = ? AND user_id = ?').run(i, pid, me.id)));
    return { ok: true };
  });

  route('POST', '/api/pages', ({ me, body }) => {
    const name = str(body.name, { min: 1, max: 60, name: 'اسم الصفحة' });
    const kind = KINDS.has(body.kind) ? body.kind : 'accounts';
    const cur = body.currency ? currency(body.currency) : me.currency;
    const owner = me.role === 'admin' && body.user_id ? id(body.user_id) : me.id;
    if (owner !== me.id && !q("SELECT 1 FROM users WHERE id = ? AND role = 'user'").get(owner)) throw NOT_FOUND();
    const now = Date.now();
    const p = tx(db, () => {
      q('UPDATE pages SET sort_order = sort_order + 1 WHERE user_id = ?').run(owner);
      const proj = body.project_id ? q('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(id(body.project_id), owner)?.id ?? null : null;
      const r = q('INSERT INTO pages(user_id, project_id, code, name, kind, currency, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)').run(owner, proj, newPageCode(), name, kind, cur, now, now);
      return q('SELECT * FROM pages WHERE id = ?').get(r.lastInsertRowid);
    });
    log(owner, 'page_new', name);
    return { page: pageDetail(p) };
  });

  route('POST', '/api/pages/reorder', ({ me, body }) => {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500).map(id) : [];
    tx(db, () => ids.forEach((pid, i) => q('UPDATE pages SET sort_order = ? WHERE id = ? AND (user_id = ? OR ? = 1)').run(i, pid, me.id, me.role === 'admin' ? 1 : 0)));
    return { ok: true };
  });

  route('GET', '/api/pages/code/:code', ({ me, params }) => {
    const code = String(params.code).replace(/\D/g, '');
    const p = q('SELECT * FROM pages WHERE code = ? AND deleted = 0').get(code);
    if (!p || !canSee(me, p.user_id)) throw NOT_FOUND();
    return { page: pageSummary(p), owner_id: p.user_id };
  });

  route('GET', '/api/pages/:id', ({ me, params }) => ({ page: pageDetail(pageFor(me, params.id)) }));

  route('PATCH', '/api/pages/:id', ({ me, params, body }) => {
    const p = pageFor(me, params.id);
    const name = body.name !== undefined ? str(body.name, { min: 1, max: 60, name: 'اسم الصفحة' }) : p.name;
    const kind = body.kind !== undefined ? (KINDS.has(body.kind) ? body.kind : p.kind) : p.kind;
    const cur = body.currency !== undefined ? currency(body.currency) : p.currency;
    const pinned = body.pinned !== undefined ? bool(body.pinned) : p.pinned;
    const done = body.done !== undefined ? bool(body.done) : p.done;
    const layout = body.layout === 'grid' || body.layout === 'list' ? body.layout : p.layout;
    let proj = p.project_id;
    if (body.project_id !== undefined) proj = body.project_id ? (q('SELECT id FROM projects WHERE id = ? AND user_id = ?').get(id(body.project_id), p.user_id)?.id ?? null) : null;
    q('UPDATE pages SET name = ?, kind = ?, currency = ?, pinned = ?, done = ?, project_id = ?, layout = ?, updated_at = ? WHERE id = ?').run(name, kind, cur, pinned, done, proj, layout, Date.now(), p.id);
    if (body.layout === undefined || Object.keys(body).length > 1) setUndo(me, p.id, 'تعديل الجلسة', { t: 'page_edit', id: p.id, old: { name: p.name, kind: p.kind, currency: p.currency, pinned: p.pinned, done: p.done, project_id: p.project_id } });
    if (done !== p.done) log(p.user_id, done ? 'page_done' : 'page_reopen', name);
    return { page: pageDetail(q('SELECT * FROM pages WHERE id = ?').get(p.id)) };
  });

  route('DELETE', '/api/pages/:id', ({ me, params }) => {
    const p = pageFor(me, params.id);
    q('UPDATE pages SET deleted = 1, updated_at = ? WHERE id = ?').run(Date.now(), p.id);
    setUndo(me, p.id, `حذف «${p.name}»`, { t: 'page_del', id: p.id });
    log(p.user_id, 'page_delete', p.name);
    return { ok: true };
  });

  route('PUT', '/api/pages/:id/sheet', ({ me, params, body }) => {
    const p = pageFor(me, params.id);
    const cells = body.cells && typeof body.cells === 'object' && !Array.isArray(body.cells) ? body.cells : {};
    const clean = {};
    let n = 0;
    for (const [k, v] of Object.entries(cells)) {
      if (!/^[A-Z]{1,2}[1-9]\d{0,2}$/.test(k)) continue;
      const s = str(String(v ?? ''), { max: 300 });
      if (s) { clean[k] = s; if (++n > 2000) throw bad('الجدول كبير جداً'); }
    }
    const meta = { cols: Math.min(Math.max(Number(body.cols) || 5, 2), 26), rows: Math.min(Math.max(Number(body.rows) || 20, 5), 300) };
    const before = q('SELECT user_id, data FROM undo WHERE user_id = ?').get(me.id);
    let keep = false, d = {};
    try { d = JSON.parse(before?.data || '{}'); keep = d.t === 'sheet' && d.id === p.id && Date.now() - d.at < 4000; } catch { /* */ }
    // typing in the sheet saves often: a burst of saves counts as one change, undone together
    if (!keep) setUndo(me, p.id, 'تعديل الجدول', { t: 'sheet', id: p.id, old: p.sheet, at: Date.now() });
    else q('UPDATE undo SET data = ? WHERE user_id = ?').run(JSON.stringify({ ...d, at: Date.now() }), me.id);
    q('UPDATE pages SET sheet = ?, updated_at = ? WHERE id = ?').run(JSON.stringify({ ...meta, cells: clean }), Date.now(), p.id);
    return { ok: true };
  }, { limit: 256 * 1024 });

  // ----- items (أصناف)
  const itemFields = (body, base = {}) => ({
    name: body.name !== undefined ? str(body.name, { min: 1, max: 60, name: 'اسم الصنف' }) : base.name,
    color: body.color !== undefined ? (COLOR.test(body.color) ? body.color.toLowerCase() : '#16a34a') : (base.color || '#16a34a'),
    unit: body.unit !== undefined ? str(body.unit, { max: 20 }) || 'كرتون' : (base.unit || 'كرتون'),
    buy_price: body.buy_price !== undefined ? num(body.buy_price, { min: 0 }) : base.buy_price ?? null,
    sell_price: body.sell_price !== undefined ? num(body.sell_price, { min: 0 }) : base.sell_price ?? null,
    notes: body.notes !== undefined ? str(body.notes, { max: 4000 }) : (base.notes || ''),
    split_pct: body.split_pct !== undefined ? num(body.split_pct, { min: 0, max: 100, name: 'القسمة' }) : base.split_pct ?? null,
    seller: body.seller !== undefined ? str(body.seller, { max: 60, name: 'اسم البائع' }) : (base.seller || ''),
  });

  route('POST', '/api/pages/:id/items', ({ me, params, body }) => {
    const p = pageFor(me, params.id);
    const f = itemFields(body);
    if (!f.name) throw bad('اكتب اسم الصنف');
    const order = (q('SELECT MAX(sort_order) m FROM items WHERE page_id = ?').get(p.id).m ?? -1) + 1;
    const r = q('INSERT INTO items(user_id, page_id, name, color, unit, buy_price, sell_price, split_pct, seller, notes, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.user_id, p.id, f.name, f.color, f.unit, f.buy_price, f.sell_price, f.split_pct, f.seller, f.notes, order, Date.now());
    touchPage(p.id);
    setUndo(me, p.id, `إضافة «${f.name}»`, { t: 'item_add', id: Number(r.lastInsertRowid) });
    log(p.user_id, 'item_new', `${f.name} — ${p.name}`);
    return { id: Number(r.lastInsertRowid) };
  });

  route('POST', '/api/pages/:id/items/reorder', ({ me, params, body }) => {
    const p = pageFor(me, params.id);
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500).map(id) : [];
    tx(db, () => ids.forEach((iid, i) => q('UPDATE items SET sort_order = ? WHERE id = ? AND page_id = ?').run(i, iid, p.id)));
    return { ok: true };
  });

  route('PATCH', '/api/items/:id', ({ me, params, body }) => {
    const it = itemFor(me, params.id);
    const f = itemFields(body, it);
    q('UPDATE items SET name = ?, color = ?, unit = ?, buy_price = ?, sell_price = ?, split_pct = ?, seller = ?, notes = ? WHERE id = ?').run(f.name, f.color, f.unit, f.buy_price, f.sell_price, f.split_pct, f.seller, f.notes, it.id);
    setUndo(me, it.page_id, `تعديل «${it.name}»`, { t: 'item_edit', id: it.id, old: it });
    touchPage(it.page_id);
    return { ok: true };
  });

  route('DELETE', '/api/items/:id', ({ me, params }) => {
    const it = itemFor(me, params.id);
    q('UPDATE items SET deleted = 1 WHERE id = ?').run(it.id);
    setUndo(me, it.page_id, `حذف «${it.name}»`, { t: 'item_del', id: it.id });
    touchPage(it.page_id);
    log(it.user_id, 'item_delete', it.name);
    return { ok: true };
  });

  // ----- entries (lines under an item)
  const entryFields = (e) => {
    const kind = ENTRY_KINDS.has(e.kind) ? e.kind : 'note';
    const f = { kind, person: str(e.person, { max: 60, name: 'الاسم' }), qty: null, price: null, amount: null, note: str(e.note, { max: 1000, name: 'الملاحظة' }) };
    if (kind === 'buy' || kind === 'sale') { f.qty = num(e.qty, { name: 'العدد', nullable: false, min: 0 }); f.price = num(e.price, { name: 'السعر', min: 0 }) ?? 0; }
    if (kind === 'pay' || kind === 'expense') f.amount = num(e.amount, { name: 'المبلغ', nullable: false, min: 0 });
    if (kind === 'note' && !f.note) throw bad('الملاحظة فاضية');
    // the day it happened (optional): can be set or corrected later
    f.op_date = e.op_date && DATE.test(String(e.op_date)) && !Number.isNaN(Date.parse(e.op_date)) ? String(e.op_date) : null;
    return f;
  };

  route('POST', '/api/items/:id/entries', ({ me, params, body }) => {
    const it = itemFor(me, params.id);
    const list = Array.isArray(body.entries) ? body.entries : [];
    if (!list.length || list.length > 20) throw bad('ما فيه شي للحفظ');
    const source = body.source === 'voice' ? 'voice' : 'text';
    const rows = list.map(entryFields);
    const now = Date.now();
    const ids = tx(db, () => rows.map((f) => Number(q('INSERT INTO entries(item_id, user_id, kind, person, qty, price, amount, note, op_date, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(it.id, it.user_id, f.kind, f.person, f.qty, f.price, f.amount, f.note, f.op_date, source, now).lastInsertRowid)));
    setUndo(me, it.page_id, `إضافة ${rows.length > 1 ? `${rows.length} سطور` : 'سطر'} في «${it.name}»`, { t: 'entries_add', ids });
    touchPage(it.page_id);
    log(it.user_id, 'entry_new', `${it.name}: ${rows.length} سطر${source === 'voice' ? ' (صوت)' : ''}`);
    return { ok: true };
  });

  route('PATCH', '/api/entries/:id', ({ me, params, body }) => {
    const e = entryFor(me, params.id);
    const f = entryFields({ ...e, ...body });
    q('UPDATE entries SET kind = ?, person = ?, qty = ?, price = ?, amount = ?, note = ?, op_date = ? WHERE id = ?').run(f.kind, f.person, f.qty, f.price, f.amount, f.note, f.op_date, e.id);
    setUndo(me, null, 'تعديل سطر', { t: 'entry_edit', id: e.id, old: e });
    return { ok: true };
  });

  route('DELETE', '/api/entries/:id', ({ me, params }) => {
    const e = entryFor(me, params.id);
    q('UPDATE entries SET deleted = 1 WHERE id = ?').run(e.id);
    setUndo(me, null, 'حذف سطر', { t: 'entry_del', id: e.id });
    log(e.user_id, 'entry_delete');
    return { ok: true };
  });

  // ----- «حساب البائع»: what I owe the seller and what I sent him, each with its own date. Never touches the item totals.
  const ledgerFields = (b, base = {}) => {
    const kind = b.kind !== undefined ? (LEDGER_KINDS.has(b.kind) ? b.kind : null) : base.kind;
    if (!kind) throw bad('اختر النوع');
    const amount = b.amount !== undefined ? num(b.amount, { name: 'المبلغ', nullable: false, min: 0 }) : base.amount;
    const note = b.note !== undefined ? str(b.note, { max: 300, name: 'الملاحظة' }) : (base.note || '');
    let at = base.happened_at ?? Date.now();
    if (b.happened_at !== undefined && b.happened_at !== null && b.happened_at !== '') {
      at = Number(b.happened_at);
      if (!Number.isSafeInteger(at) || at < Date.UTC(2000, 0, 1) || at > Date.now() + 5 * 365 * DAY) throw bad('التاريخ غير صالح');
    }
    return { kind, amount, note, happened_at: at };
  };
  function ledgerFor(me, lid) {
    const l = q('SELECT l.* FROM ledger l JOIN items i ON i.id = l.item_id WHERE l.id = ? AND l.deleted = 0 AND i.deleted = 0').get(id(lid));
    if (!l || !canSee(me, l.user_id)) throw NOT_FOUND();
    return l;
  }
  const LEDGER_LABEL = { owed: 'مستحق للبائع', transfer: 'تحويل', pay: 'دفع' };
  route('POST', '/api/items/:id/ledger', ({ me, params, body }) => {
    const it = itemFor(me, params.id);
    const f = ledgerFields(body);
    const r = q('INSERT INTO ledger(item_id, user_id, kind, amount, note, happened_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(it.id, it.user_id, f.kind, f.amount, f.note, f.happened_at, Date.now());
    setUndo(me, it.page_id, `${LEDGER_LABEL[f.kind]} في «${it.name}»`, { t: 'ledger_add', id: Number(r.lastInsertRowid) });
    touchPage(it.page_id);
    log(it.user_id, 'ledger_new', `${it.name}: ${LEDGER_LABEL[f.kind]} ${f.amount}`);
    return { id: Number(r.lastInsertRowid) };
  });
  route('PATCH', '/api/ledger/:id', ({ me, params, body }) => {
    const l = ledgerFor(me, params.id);
    const f = ledgerFields(body, l);
    q('UPDATE ledger SET kind = ?, amount = ?, note = ?, happened_at = ? WHERE id = ?').run(f.kind, f.amount, f.note, f.happened_at, l.id);
    setUndo(me, null, 'تعديل حساب البائع', { t: 'ledger_edit', id: l.id, old: l });
    return { ok: true };
  });
  route('DELETE', '/api/ledger/:id', ({ me, params }) => {
    const l = ledgerFor(me, params.id);
    q('UPDATE ledger SET deleted = 1 WHERE id = ?').run(l.id);
    setUndo(me, null, 'حذف من حساب البائع', { t: 'ledger_del', id: l.id });
    log(l.user_id, 'ledger_delete');
    return { ok: true };
  });

  // ----- a person's own notes («ملاحظاتي»)
  const myNotes = (uid) => q('SELECT id, user_id, body, created_at, edited_at FROM user_notes WHERE user_id = ? ORDER BY COALESCE(edited_at, created_at) DESC, id DESC LIMIT 500').all(uid)
    .filter(ok).map((n) => ({ id: n.id, body: n.body, created_at: n.created_at, edited_at: n.edited_at }));
  const myNote = (me, nid) => { const n = q('SELECT id, user_id FROM user_notes WHERE id = ?').get(id(nid)); if (!n || n.user_id !== me.id) throw NOT_FOUND(); return n; };
  route('GET', '/api/mynotes', ({ me }) => ({ notes: myNotes(me.id) }));
  route('POST', '/api/mynotes', ({ me, body }) => {
    if (q('SELECT COUNT(*) n FROM user_notes WHERE user_id = ?').get(me.id).n >= 500) throw new HttpError(400, 'TOO_MANY', 'الملاحظات كثيرة، احذف منها');
    q('INSERT INTO user_notes(user_id, body, created_at) VALUES (?, ?, ?)').run(me.id, str(body.body, { min: 1, max: 4000, name: 'الملاحظة' }), Date.now());
    return { notes: myNotes(me.id) };
  });
  route('PATCH', '/api/mynotes/:id', ({ me, params, body }) => {
    const n = myNote(me, params.id);
    q('UPDATE user_notes SET body = ?, edited_at = ? WHERE id = ?').run(str(body.body, { min: 1, max: 4000, name: 'الملاحظة' }), Date.now(), n.id);
    return { notes: myNotes(me.id) };
  });
  route('DELETE', '/api/mynotes/:id', ({ me, params }) => {
    const n = myNote(me, params.id);
    q('DELETE FROM user_notes WHERE id = ?').run(n.id);
    return { notes: myNotes(me.id) };
  });

  // ----- notes (the «الكلام» stream of a session)
  function noteFor(me, nid) {
    const n = q('SELECT n.* FROM notes n JOIN pages p ON p.id = n.page_id WHERE n.id = ? AND n.deleted = 0 AND p.deleted = 0').get(id(nid));
    if (!n || !canSee(me, n.user_id)) throw NOT_FOUND();
    return n;
  }
  route('POST', '/api/pages/:id/notes', ({ me, params, body }) => {
    const p = pageFor(me, params.id);
    const text = str(body.body, { min: 1, max: 4000, name: 'الكلام' });
    const r = q('INSERT INTO notes(page_id, user_id, body, source, created_at) VALUES (?, ?, ?, ?, ?)').run(p.id, p.user_id, text, body.source === 'voice' ? 'voice' : 'text', Date.now());
    setUndo(me, p.id, 'إضافة ملاحظة', { t: 'note_add', id: Number(r.lastInsertRowid) });
    touchPage(p.id);
    log(p.user_id, 'note_new', p.name);
    return { id: Number(r.lastInsertRowid) };
  });
  route('PATCH', '/api/notes/:id', ({ me, params, body }) => {
    const n = noteFor(me, params.id);
    q('UPDATE notes SET body = ?, edited_at = ? WHERE id = ?').run(str(body.body, { min: 1, max: 4000, name: 'الكلام' }), Date.now(), n.id);
    setUndo(me, n.page_id, 'تعديل ملاحظة', { t: 'note_edit', id: n.id, old: n.body, oldEdited: n.edited_at });
    return { ok: true };
  });
  route('DELETE', '/api/notes/:id', ({ me, params }) => {
    const n = noteFor(me, params.id);
    q('UPDATE notes SET deleted = 1 WHERE id = ?').run(n.id);
    setUndo(me, n.page_id, 'حذف ملاحظة', { t: 'note_del', id: n.id });
    return { ok: true };
  });

  // ----- undo: reverses the last change, once
  route('GET', '/api/undo', ({ me }) => { const u = q('SELECT label, page_id FROM undo WHERE user_id = ?').get(me.id); return { undo: u || null }; });
  route('POST', '/api/undo', ({ me }) => {
    const u = q('SELECT * FROM undo WHERE user_id = ?').get(me.id);
    if (!u) throw new HttpError(409, 'NOTHING', 'ما فيه شي للتراجع');
    const d = JSON.parse(u.data);
    // the person must still be allowed to touch what they are undoing
    const mine = (table, rid) => { const r = rowOf(table, rid); if (!r || !canSee(me, r.user_id)) throw NOT_FOUND(); return r; };
    let pageId = u.page_id;
    tx(db, () => {
      switch (d.t) {
        case 'entries_add': for (const eid of d.ids) { const e = mine('entries', eid); pageId = rowOf('items', e.item_id).page_id; q('UPDATE entries SET deleted = 1 WHERE id = ?').run(eid); } break;
        case 'entry_del': { const e = mine('entries', d.id); pageId = rowOf('items', e.item_id).page_id; q('UPDATE entries SET deleted = 0 WHERE id = ?').run(d.id); break; }
        case 'entry_edit': { const e = mine('entries', d.id); pageId = rowOf('items', e.item_id).page_id; const o = d.old; q('UPDATE entries SET kind = ?, person = ?, qty = ?, price = ?, amount = ?, note = ?, op_date = ? WHERE id = ?').run(o.kind, o.person, o.qty, o.price, o.amount, o.note, o.op_date ?? null, d.id); break; }
        case 'item_add': mine('items', d.id); q('UPDATE items SET deleted = 1 WHERE id = ?').run(d.id); break;
        case 'item_del': mine('items', d.id); q('UPDATE items SET deleted = 0 WHERE id = ?').run(d.id); break;
        case 'item_edit': { mine('items', d.id); const o = d.old; q('UPDATE items SET name = ?, color = ?, unit = ?, buy_price = ?, sell_price = ?, split_pct = ?, seller = ?, notes = ? WHERE id = ?').run(o.name, o.color, o.unit, o.buy_price, o.sell_price, o.split_pct ?? null, o.seller ?? '', o.notes, d.id); break; }
        case 'ledger_add': { const l = mine('ledger', d.id); pageId = rowOf('items', l.item_id).page_id; q('UPDATE ledger SET deleted = 1 WHERE id = ?').run(d.id); break; }
        case 'ledger_del': { const l = mine('ledger', d.id); pageId = rowOf('items', l.item_id).page_id; q('UPDATE ledger SET deleted = 0 WHERE id = ?').run(d.id); break; }
        case 'ledger_edit': { const l = mine('ledger', d.id); pageId = rowOf('items', l.item_id).page_id; const o = d.old; q('UPDATE ledger SET kind = ?, amount = ?, note = ?, happened_at = ? WHERE id = ?').run(o.kind, o.amount, o.note, o.happened_at, d.id); break; }
        case 'note_add': mine('notes', d.id); q('UPDATE notes SET deleted = 1 WHERE id = ?').run(d.id); break;
        case 'note_del': mine('notes', d.id); q('UPDATE notes SET deleted = 0 WHERE id = ?').run(d.id); break;
        case 'note_edit': mine('notes', d.id); q('UPDATE notes SET body = ?, edited_at = ? WHERE id = ?').run(d.old, d.oldEdited ?? null, d.id); break;
        case 'page_del': mine('pages', d.id); q('UPDATE pages SET deleted = 0 WHERE id = ?').run(d.id); break;
        case 'page_edit': { mine('pages', d.id); const o = d.old; q('UPDATE pages SET name = ?, kind = ?, currency = ?, pinned = ?, done = ?, project_id = ? WHERE id = ?').run(o.name, o.kind, o.currency, o.pinned, o.done, o.project_id, d.id); break; }
        case 'sheet': mine('pages', d.id); q('UPDATE pages SET sheet = ? WHERE id = ?').run(d.old || '{}', d.id); break;
        default: throw new HttpError(409, 'NOTHING', 'ما فيه شي للتراجع');
      }
      q('DELETE FROM undo WHERE user_id = ?').run(me.id);
    });
    if (pageId) touchPage(pageId);
    return { ok: true, label: u.label, page_id: pageId };
  });

  // ----- messages: each user talks only to «الإدارة»
  const thread = (uid, after = 0) => q('SELECT id, user_id, from_admin, body, audio_ms, created_at, read_at FROM messages WHERE user_id = ? AND id > ? ORDER BY id DESC LIMIT 200').all(uid, after).reverse()
    .map((m) => ({ id: m.id, from_admin: m.from_admin, body: m.body, audio_ms: m.audio_ms, created_at: m.created_at, read_at: m.read_at }));
  // the admin counts as online while their app is open and unlocked (it asks for news every 20 seconds); nothing is stored
  let adminSeenAt = 0;
  const adminOnline = (uid) => Date.now() - adminSeenAt < 70_000 && !q('SELECT hide_online FROM users WHERE id = ?').get(uid)?.hide_online;
  const AUDIO_MIME = /^audio\/(mp4|webm|ogg|aac|mpeg|x-m4a|wav)$/;
  /** A message is either text or a voice note (at most 2 minutes, about 1.5 MB). */
  function saveMessage(uid, fromAdmin, body) {
    if (body.audio !== undefined) {
      const mime = String(body.mime || '').split(';')[0].trim().toLowerCase();
      const data = String(body.audio || '');
      const ms = Math.round(Number(body.ms));
      if (!AUDIO_MIME.test(mime) || data.length < 200 || data.length > 2_100_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data) || !(ms >= 300 && ms <= 125_000)) throw new HttpError(400, 'BAD_AUDIO', 'التسجيل ما ينفع، جرّب مرة ثانية');
      q('INSERT INTO messages(user_id, from_admin, body, audio, audio_mime, audio_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(uid, fromAdmin, '', data, mime, ms, Date.now());
    } else {
      q('INSERT INTO messages(user_id, from_admin, body, created_at) VALUES (?, ?, ?, ?)').run(uid, fromAdmin, str(body.body, { min: 1, max: 2000, name: 'الرسالة' }), Date.now());
    }
  }
  route('GET', '/api/messages', ({ me }) => {
    q('UPDATE messages SET read_at = ? WHERE user_id = ? AND from_admin = 1 AND read_at IS NULL').run(Date.now(), me.id);
    return { messages: thread(me.id), adminOnline: me.role === 'admin' ? undefined : adminOnline(me.id) };
  });
  route('GET', '/api/messages/audio/:id', ({ me, params }) => {
    const id = Number(params.id) || 0;
    const m = q('SELECT id, user_id, audio_mime, audio_ms FROM messages WHERE id = ?').get(id);
    if (!m || m.audio_ms == null || (me.role !== 'admin' && m.user_id !== me.id)) throw NOT_FOUND();
    const a = q('SELECT id, user_id, audio FROM messages WHERE id = ?').get(id);
    if (a.tampered || !a.audio) throw NOT_FOUND();
    return { mime: m.audio_mime, data: a.audio };
  });
  route('GET', '/api/unread', ({ me }) => {
    if (me.role === 'admin') return { unread: q('SELECT COUNT(*) n FROM messages WHERE from_admin = 0 AND read_at IS NULL').get().n };
    return { unread: q('SELECT COUNT(*) n FROM messages WHERE user_id = ? AND from_admin = 1 AND read_at IS NULL').get(me.id).n, adminOnline: adminOnline(me.id) };
  });
  route('POST', '/api/messages', ({ me, body, ip }) => {
    if (!fw.general.hit(`msg:${me.id}`)) throw new HttpError(429, 'SLOW_DOWN', 'رسائل كثيرة');
    saveMessage(me.id, 0, body);
    return { messages: thread(me.id), adminOnline: adminOnline(me.id) };
  }, { limit: 3 * 1024 * 1024 });

  // ----- admin
  /** Every item of one user, with its totals: what they put in, sold, have left, earned. */
  function userItems(uid) {
    return q(`SELECT i.id, i.name, i.unit, i.color, i.split_pct, i.seller, i.created_at, i.page_id, p.name AS page_name, p.currency
              FROM items i JOIN pages p ON p.id = i.page_id WHERE i.user_id = ? AND i.deleted = 0 AND p.deleted = 0 ORDER BY i.created_at DESC`).all(uid).map((it) => {
      const entries = q('SELECT id, user_id, kind, qty, price, amount, person, created_at FROM entries WHERE item_id = ? AND deleted = 0').all(it.id).filter(ok);
      const t = itemTotals(entries, { split: it.split_pct });
      const lt = ledgerTotals(q('SELECT id, user_id, kind, amount FROM ledger WHERE item_id = ? AND deleted = 0').all(it.id).filter(ok));
      return {
        ...it, boughtQty: t.boughtQty, soldQty: t.soldQty, remainingQty: t.remainingQty, capital: t.capital, soldValue: t.soldValue,
        paid: t.paid, due: t.due, profit: t.profit, sellerLeft: lt.left, timeline: itemTimeline(it.created_at, entries),
      };
    });
  }
  const statsOf = (items) => {
    const s = { items: items.length, boughtQty: 0, soldQty: 0, remainingQty: 0, capital: 0, soldValue: 0, paid: 0, due: 0, profit: 0, sellerLeft: 0 };
    for (const it of items) for (const k of Object.keys(s)) if (k !== 'items') s[k] += it[k] || 0;
    for (const k of Object.keys(s)) s[k] = Math.round(s[k] * 100) / 100;
    return s;
  };
  const userRow = (u) => ({
    ...publicUser(u), disabled: !!u.disabled, hide_online: !!u.hide_online, sort_order: u.sort_order, created_at: u.created_at, last_seen_at: u.last_seen_at,
    pages: q('SELECT COUNT(*) n FROM pages WHERE user_id = ? AND deleted = 0').get(u.id).n,
    unread: q('SELECT COUNT(*) n FROM messages WHERE user_id = ? AND from_admin = 0 AND read_at IS NULL').get(u.id).n,
    last_action: q('SELECT action, detail, created_at FROM activity WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(u.id) || null,
    stats: statsOf(userItems(u.id)),
  });
  route('GET', '/api/admin/users', () => {
    const users = q("SELECT * FROM users WHERE role = 'user' ORDER BY sort_order, id").all().map(userRow);
    const all = statsOf(users.map((u) => u.stats));
    all.items = users.reduce((n, u) => n + u.stats.items, 0);
    const summary = {
      users: users.length,
      activeToday: users.filter((u) => u.last_seen_at && Date.now() - u.last_seen_at < DAY).length,
      disabled: users.filter((u) => u.disabled).length,
      ...all,
    };
    return { users, summary, registration: getSetting(db, 'registration_open', '1') === '1' };
  }, { admin: true });

  route('POST', '/api/admin/users', async ({ me, body }) => {
    const username = str(body.username, { name: 'اسم المستخدم' });
    if (!USERNAME.test(username)) throw bad('اسم المستخدم من ٣ إلى ٣٢ حرف أو رقم، بدون مسافات');
    if (username.toLowerCase() === ADMIN_NAME.toLowerCase()) throw new HttpError(409, 'TAKEN', 'اسم المستخدم مستخدم، اختر اسم ثاني');
    const pass = password(body.password);
    const display = str(body.display_name, { max: 40 }) || username;
    const code = newRecoveryCode();
    const [ph, rh] = await Promise.all([hashSecret(pass), hashSecret(normalizeRecovery(code))]);
    try {
      const order = (q('SELECT MAX(sort_order) m FROM users').get().m ?? 0) + 1;
      q("INSERT INTO users(username, display_name, pass_hash, recovery_hash, role, sort_order, created_at, theme) VALUES (?, ?, ?, ?, 'user', ?, ?, 'dark')").run(username, display, ph, rh, order, Date.now());
    } catch (e) { if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'TAKEN', 'اسم المستخدم مستخدم'); throw e; }
    log(me.id, 'admin_create_user', username);
    return { recoveryCode: code };
  }, { admin: true });

  route('POST', '/api/admin/users/reorder', ({ body }) => {
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 1000).map(id) : [];
    tx(db, () => ids.forEach((uid, i) => q("UPDATE users SET sort_order = ? WHERE id = ? AND role = 'user'").run(i, uid)));
    return { ok: true };
  }, { admin: true });

  const userOr404 = (uid) => { const u = q("SELECT * FROM users WHERE id = ? AND role = 'user'").get(id(uid)); if (!u) throw NOT_FOUND(); return u; };

  route('GET', '/api/admin/users/:id', ({ params }) => {
    const u = userOr404(params.id);
    return {
      user: userRow(u),
      pages: q('SELECT * FROM pages WHERE user_id = ? AND deleted = 0 ORDER BY pinned DESC, done ASC, sort_order, id DESC').all(u.id).map(pageSummary),
      projects: q('SELECT id, name FROM projects WHERE user_id = ? ORDER BY sort_order, id').all(u.id),
      items: userItems(u.id),
      notes: myNotes(u.id),
      activity: q('SELECT action, detail, created_at FROM activity WHERE user_id = ? ORDER BY id DESC LIMIT 100').all(u.id),
    };
  }, { admin: true });

  route('PATCH', '/api/admin/users/:id', ({ me, params, body }) => {
    const u = userOr404(params.id);
    if (body.display_name !== undefined) q('UPDATE users SET display_name = ? WHERE id = ?').run(str(body.display_name, { min: 1, max: 40, name: 'الاسم' }), u.id);
    if (body.hide_online !== undefined) q('UPDATE users SET hide_online = ? WHERE id = ?').run(bool(body.hide_online), u.id);
    if (body.disabled !== undefined) {
      q('UPDATE users SET disabled = ? WHERE id = ?').run(bool(body.disabled), u.id);
      if (body.disabled) q('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      log(me.id, body.disabled ? 'admin_disable' : 'admin_enable', u.username);
    }
    return { user: userRow(q('SELECT * FROM users WHERE id = ?').get(u.id)) };
  }, { admin: true });

  route('POST', '/api/admin/users/:id/reset', async ({ me, params }) => {
    const u = userOr404(params.id);
    const code = newRecoveryCode();
    q('UPDATE users SET recovery_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?').run(await hashSecret(normalizeRecovery(code)), u.id);
    log(me.id, 'admin_reset', u.username);
    return { recoveryCode: code };
  }, { admin: true });

  route('GET', '/api/admin/messages/:id', ({ params }) => {
    const u = userOr404(params.id);
    q('UPDATE messages SET read_at = ? WHERE user_id = ? AND from_admin = 0 AND read_at IS NULL').run(Date.now(), u.id);
    return { messages: thread(u.id) };
  }, { admin: true });
  route('POST', '/api/admin/messages/:id', ({ params, body }) => {
    const u = userOr404(params.id);
    saveMessage(u.id, 1, body);
    return { messages: thread(u.id) };
  }, { admin: true, limit: 3 * 1024 * 1024 });

  route('PATCH', '/api/admin/settings', ({ body }) => {
    if (body.registration !== undefined) setSetting(db, 'registration_open', body.registration ? '1' : '0');
    return { registration: getSetting(db, 'registration_open', '1') === '1' };
  }, { admin: true });

  const PIN_FREE = new Set(['GET /api/me', 'POST /api/logout', 'POST /api/pin/set', 'POST /api/pin/unlock', 'POST /api/pin/lock']);

  route('POST', '/api/admin/users/:id/pin', ({ me, params }) => {
    const u = userOr404(params.id);
    q('UPDATE users SET pin_hash = NULL WHERE id = ?').run(u.id);
    q('UPDATE sessions SET locked = 1 WHERE user_id = ?').run(u.id);
    log(me.id, 'admin_pin_reset', u.username);
    return { ok: true };
  }, { admin: true });

  // ---------------------------------------------------------------- request handling
  function send(req, res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj));
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const ct = req.headers['content-type'] || '';
      if (!ct.startsWith('application/json')) { req.resume(); return reject(new HttpError(415, 'TYPE', 'نوع الطلب غير مقبول')); }
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'TOO_BIG', 'الطلب كبير')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; resolve(v && typeof v === 'object' ? v : {}); } catch { reject(new HttpError(400, 'BAD_JSON', 'طلب غير صالح')); } });
      req.on('error', reject);
    });
  }

  // Privacy: the visitor's IP address is never stored, logged or kept. It is turned at once into a one-way tag
  // (HMAC with a random key that lives only in memory and changes on every restart), and only that tag is used
  // by the in-memory rate limiter. Nothing about it is written to the database, the logs or the disk.
  const IP_TAG_KEY = crypto.randomBytes(32);
  function clientIp(req) {
    let raw = req.socket.remoteAddress || '';
    if (cfg.trustProxy) {
      const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (xff.length) raw = xff[xff.length - 1];
    }
    return crypto.createHmac('sha256', IP_TAG_KEY).update(raw).digest('base64url').slice(0, 22);
  }

  function serveStatic(req, res, pathname) {
    const f = files.get(pathname) || (pathname.startsWith('/api/') ? null : files.get('/index.html'));
    if (!f || pathname.includes('..')) { res.statusCode = 404; return res.end('Not Found'); }
    res.setHeader('Content-Type', f.type);
    res.setHeader('ETag', f.etag);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === f.etag) { res.statusCode = 304; return res.end(); }
    const ae = String(req.headers['accept-encoding'] || '');
    let body = f.body;
    if (f.br && /\bbr\b/.test(ae)) { body = f.br; res.setHeader('Content-Encoding', 'br'); }
    else if (f.gz && /\bgzip\b/.test(ae)) { body = f.gz; res.setHeader('Content-Encoding', 'gzip'); }
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handle(req, res) {
    const ip = clientIp(req);
    securityHeaders(res, { https: cfg.https });
    res.setHeader('Server', 'daftar');
    // firewall: banned IPs get nothing
    if (fw.isBanned(ip)) { res.statusCode = 403; res.setHeader('Connection', 'close'); return res.end(); }
    if (!fw.general.hit(ip)) { fw.strike(ip); res.statusCode = 429; res.setHeader('Retry-After', '60'); return res.end(); }
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    // the container's own health check calls 127.0.0.1 from inside: allowed only from the loopback address itself
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && ['127.0.0.1', 'localhost'].includes(host);
    if (cfg.allowedHosts.length && !cfg.allowedHosts.includes(host) && !local) { res.statusCode = 421; return res.end(); }
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) { fw.strike(ip); res.statusCode = 405; return res.end(); }
    if ((req.url || '').length > 2048) { fw.strike(ip); res.statusCode = 414; return res.end(); }
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { fw.strike(ip); res.statusCode = 400; return res.end(); }
    if (isProbe(decodeURIComponent(req.url).toLowerCase())) { fw.strike(ip, 5); res.statusCode = 404; return res.end('Not Found'); }

    const pathname = url.pathname;
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
      return serveStatic(req, res, pathname);
    }

    try {
      const r = routes.find((rt) => rt.method === (req.method === 'HEAD' ? 'GET' : req.method) && rt.re.test(pathname));
      if (!r) { fw.strike(ip); throw NOT_FOUND(); }
      const m = pathname.match(r.re);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const mutating = req.method !== 'GET' && req.method !== 'HEAD';
      if (mutating) {
        // same-origin only: a page on another site can never send a write request
        const origin = req.headers.origin;
        if (origin) { let oh = ''; try { oh = new URL(origin).host.toLowerCase(); } catch { /* */ } if (oh !== String(req.headers.host || '').toLowerCase()) { fw.strike(ip, 3); throw new HttpError(403, 'ORIGIN', 'طلب مرفوض'); } }
        if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) { fw.strike(ip, 3); throw new HttpError(403, 'ORIGIN', 'طلب مرفوض'); }
        if (req.headers['x-requested-with'] !== 'daftar') throw new HttpError(403, 'ORIGIN', 'طلب مرفوض');
      }
      let session = null;
      if (r.auth) {
        session = readSession(req);
        if (!session) { clearCookie(res); throw new HttpError(401, 'AUTH', 'سجّل دخولك'); }
        if (mutating && req.headers['x-csrf'] !== session.csrf) { fw.strike(ip, 2); throw new HttpError(403, 'CSRF', 'انتهت الجلسة، حدّث الصفحة'); }
        if (!PIN_FREE.has(`${r.method} ${pathname}`)) {
          if (session.pin === 'setup') throw new HttpError(428, 'PIN_SETUP', 'اختر رمز الدخول');
          if (session.pin === 'locked') throw new HttpError(423, 'PIN_LOCKED', 'البرنامج مقفل');
          if (pathname !== '/api/unread' && Date.now() - session.activeAt > 15_000) q('UPDATE sessions SET active_at = ? WHERE token_hash = ?').run(Date.now(), session.tokenHash);
        }
        if (r.admin && session.user.role !== 'admin') { fw.strike(ip, 3); throw NOT_FOUND(); }
        if (session.user.role === 'admin' && session.pin === 'open') adminSeenAt = Date.now();
      }
      const body = mutating ? await readBody(req, r.limit) : {};
      const out = await r.handler({ req, res, ip, url, params, body, session, me: session?.user });
      send(req, res, 200, out);
    } catch (err) {
      if (err instanceof HttpError) return send(req, res, err.status, { error: { code: err.code, message: err.message } });
      console.error('[error]', req.method, pathname, err && err.message);
      send(req, res, 500, { error: { code: 'SERVER', message: 'صار خطأ، جرّب مرة ثانية' } });
    }
  }

  const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 8192 }, (req, res) => {
    handle(req, res).catch(() => { try { res.statusCode = 500; res.end(); } catch { /* */ } });
  });
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 200;
  server.db = db;
  server.firewall = fw;
  // expired sessions are removed every hour
  const cleaner = setInterval(() => { try { q('DELETE FROM sessions WHERE last_seen < ?').run(Date.now() - 7 * DAY); } catch { /* */ } }, 3_600_000);
  cleaner.unref();
  server.on('close', () => clearInterval(cleaner));
  return server;
}
