import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/app.js';

async function boot() {
  const server = createServer({ dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '', csrf = '';
    const call = async (method, path, body, extra = {}) => {
      const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'daftar', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF': csrf } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
      const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const j = await res.json().catch(() => ({}));
      if (j.csrf) csrf = j.csrf;
      // every account must pick a 6-digit PIN before touching data: do it once, then repeat the call
      if (res.status === 428 && j.error?.code === 'PIN_SETUP' && !extra.noPin) { await call('POST', '/api/pin/set', { pin: '246810' }); return call(method, path, body, { ...extra, noPin: true }); }
      return { status: res.status, body: j };
    };
    return { call, get csrf() { return csrf; }, set csrf(v) { csrf = v; } };
  };
  return { server, base, client };
}

test('auth, isolation, admin, undo, firewall', async () => {
  const { server, base, client } = await boot();
  try {
    const admin = client(), u1 = client(), u2 = client();
    assert.equal((await u1.call('POST', '/api/register', { username: 'early', password: 'password1' })).status, 403, 'no account before the admin exists');
    assert.equal((await admin.call('POST', '/api/register', { username: 'boss', password: 'password1' })).status, 403, 'only Admin can be the first account');
  assert.equal((await admin.call('GET', '/api/config')).body.setup, true);
    const a = await admin.call('POST', '/api/register', { username: 'admin', password: 'password1' });
  assert.equal(a.body.user?.username, 'Admin', 'the admin account is always named Admin');
  assert.equal(a.body.user?.role, 'admin');
  assert.equal(a.body.user?.theme, 'dark', 'dark is the default theme');
  assert.equal((await u1.call('GET', '/api/config')).body.setup, false);
  assert.equal((await u1.call('POST', '/api/register', { username: 'ADMIN', password: 'password1' })).status, 409, 'nobody else can take the Admin name');
    assert.equal(a.body.user.role, 'admin');
    const r1 = await u1.call('POST', '/api/register', { username: 'ali', password: 'password1' });
    assert.equal(r1.body.user.role, 'user');
    assert.match(r1.body.recoveryCode, /^\d{4}-\d{4}-\d{4}-\d{4}$/);
    await u2.call('POST', '/api/register', { username: 'omar', password: 'password1' });
    assert.equal((await u2.call('POST', '/api/register', { username: 'ALI', password: 'password1' })).status, 409);

    const pg = (await u1.call('POST', '/api/pages', { name: 'تمر', kind: 'accounts' })).body.page;
    const item = (await u1.call('POST', `/api/pages/${pg.id}/items`, { name: 'سكري' })).body;
    await u1.call('POST', `/api/items/${item.id}/entries`, { entries: [{ kind: 'buy', qty: 10, price: 20 }, { kind: 'sale', person: 'x', qty: 5, price: 30 }] });

    // another user sees nothing of it, not even that it exists
    assert.equal((await u2.call('GET', `/api/pages/${pg.id}`)).status, 404);
    assert.equal((await u2.call('GET', `/api/pages/code/${pg.code}`)).status, 404);
    assert.equal((await u2.call('PATCH', `/api/items/${item.id}`, { name: 'hack' })).status, 404);
    assert.equal((await u2.call('GET', '/api/pages')).body.pages.length, 0);
    assert.equal((await u2.call('GET', '/api/admin/users')).status, 404);
    // the admin sees everything
    const ap = await admin.call('GET', `/api/pages/${pg.id}`);
    assert.equal(ap.body.page.totals.profit, 50);
    assert.equal((await admin.call('GET', '/api/admin/users')).body.users.length, 2);
    await admin.call('PATCH', `/api/admin/users/${r1.body.user.id}`, { display_name: 'علي التمار' });

    // القسمة: buy 100, sell 300, split 50% → net 100
    const deal = (await u1.call('POST', `/api/pages/${pg.id}/items`, { name: 'برتقال', buy_price: 100, sell_price: 300, split_pct: '٥٠', seller: 'أبو سعد' })).body;
    await u1.call('POST', `/api/items/${deal.id}/entries`, { entries: [{ kind: 'buy', qty: 1, price: 100 }, { kind: 'sale', person: 'y', qty: 1, price: 300 }] });
    let dealRow = (await u1.call('GET', `/api/pages/${pg.id}`)).body.page.items.find((i) => i.id === deal.id);
    assert.equal(dealRow.totals.profit, 100); assert.equal(dealRow.totals.grossProfit, 200); assert.equal(dealRow.seller, 'أبو سعد');
    assert.equal(dealRow.timeline.finished, true);
    assert.equal((await u1.call('PATCH', `/api/items/${deal.id}`, { split_pct: 150 })).status, 400, 'split over 100% is refused');

    // حساب البائع: a side ledger with dates, which never touches the profit
    const when = Date.UTC(2026, 10, 3, 12);
    await u1.call('POST', `/api/items/${deal.id}/ledger`, { kind: 'owed', amount: 1000, happened_at: when });
    const tr = (await u1.call('POST', `/api/items/${deal.id}/ledger`, { kind: 'transfer', amount: 600, note: 'الراجحي' })).body;
    await u1.call('POST', `/api/items/${deal.id}/ledger`, { kind: 'pay', amount: 150 });
    assert.equal((await u1.call('POST', `/api/items/${deal.id}/ledger`, { kind: 'gift', amount: 1 })).status, 400);
    assert.equal((await u2.call('PATCH', `/api/ledger/${tr.id}`, { amount: 1 })).status, 404, 'another user cannot touch it');
    dealRow = (await u1.call('GET', `/api/pages/${pg.id}`)).body.page.items.find((i) => i.id === deal.id);
    assert.equal(dealRow.ledgerTotals.left, 250); assert.equal(dealRow.ledger[0].happened_at, when); assert.equal(dealRow.totals.profit, 100);
    await u1.call('DELETE', `/api/ledger/${tr.id}`);
    await u1.call('POST', '/api/undo', {});
    assert.equal((await u1.call('GET', `/api/pages/${pg.id}`)).body.page.items.find((i) => i.id === deal.id).ledgerTotals.left, 250, 'undo brings the transfer back');

    // the admin sees each user's items, what is left, what was sold
    const au = (await admin.call('GET', '/api/admin/users')).body;
    assert.equal(au.summary.users, 2); assert.equal(au.summary.items, 2);
    const ali = au.users.find((x) => x.username === 'ali');
    assert.equal(ali.stats.soldQty, 6); assert.equal(ali.stats.remainingQty, 5); assert.equal(ali.stats.profit, 150);
    const det = (await admin.call('GET', `/api/admin/users/${ali.id}`)).body;
    assert.equal(det.items.length, 2); assert.equal(det.items.find((i) => i.name === 'برتقال').sellerLeft, 250);

    // themes
    assert.equal((await u1.call('PATCH', '/api/me', { theme: 'pearl' })).body.user.theme, 'pearl');
    assert.equal((await u1.call('PATCH', '/api/me', { theme: 'neon' })).status, 400);

    // undo: exactly one step
    await u1.call('POST', `/api/items/${item.id}/entries`, { entries: [{ kind: 'pay', person: 'x', amount: 100 }] });
    assert.equal((await u1.call('GET', `/api/pages/${pg.id}`)).body.page.totals.paid, 100);
    assert.equal((await u1.call('POST', '/api/undo', {})).status, 200);
    assert.equal((await u1.call('GET', `/api/pages/${pg.id}`)).body.page.totals.paid, 0);
    assert.equal((await u1.call('POST', '/api/undo', {})).status, 409);
    await u1.call('DELETE', `/api/pages/${pg.id}`);
    await u1.call('POST', '/api/undo', {});
    assert.equal((await u1.call('GET', `/api/pages/${pg.id}`)).status, 200);

    // CSRF and cross-site requests are refused
    const saved = u1.csrf; u1.csrf = 'nope';
    assert.equal((await u1.call('POST', `/api/pages/${pg.id}/notes`, { body: 'x' })).status, 403);
    u1.csrf = saved;
    assert.equal((await u1.call('POST', `/api/pages/${pg.id}/notes`, { body: 'x' }, { Origin: 'https://evil.example' })).status, 403);

    // recovery number resets the password, once
    const rc = client();
    assert.equal((await rc.call('POST', '/api/recover', { username: 'ali', code: '1111-1111-1111-1111', password: 'newpass12' })).status, 401);
    const rec = await rc.call('POST', '/api/recover', { username: 'ali', code: r1.body.recoveryCode, password: 'newpass12' });
    assert.equal(rec.status, 200);
    assert.notEqual(rec.body.recoveryCode, r1.body.recoveryCode);
    assert.equal((await u1.call('GET', '/api/me')).status, 401, 'old sessions are signed out');
    assert.equal((await client().call('POST', '/api/recover', { username: 'ali', code: r1.body.recoveryCode, password: 'again1234' })).status, 401, 'old number no longer works');

    // brute force: the account locks after 5 wrong passwords
    server.firewall.bans.clear(); server.firewall.strikes.hits.clear(); server.firewall.auth.hits.clear();
    const bf = client();
    for (let i = 0; i < 5; i++) await bf.call('POST', '/api/login', { username: 'omar', password: 'wrong' + i });
    assert.equal((await bf.call('POST', '/api/login', { username: 'omar', password: 'password1' })).status, 423);

    // scanners get banned
    for (const p of ['/.env', '/wp-admin', '/.git/config', '/phpmyadmin']) await fetch(base + p);
    assert.equal((await fetch(base + '/')).status, 403);
    server.firewall.bans.clear();
    const h = await fetch(base + '/');
    assert.match(h.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(h.headers.get('permissions-policy'), /geolocation=\(\)/);
  } finally { server.close(); }
});
