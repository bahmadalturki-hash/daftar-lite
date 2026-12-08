import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/app.js';

test('6-digit lock: setup, lock, unlock, wrong tries, idle, admin reset', async () => {
  const server = createServer({ dbFile: ':memory:', setupCode: 'S3TUP', pinIdleMs: 400 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '', csrf = '';
    return async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { 'X-Requested-With': 'daftar', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const j = await res.json().catch(() => ({})); if (j.csrf) csrf = j.csrf;
      return { status: res.status, code: j.error?.code, body: j };
    };
  };
  const reset = () => { server.firewall.bans.clear(); server.firewall.strikes.hits.clear(); server.firewall.auth.hits.clear(); };
  try {
    const admin = client(), u = client();
    await admin('POST', '/api/register', { username: 'boss', password: 'password1', setup: 'S3TUP' });
    await admin('POST', '/api/pin/set', { pin: '864209' });
    await u('POST', '/api/register', { username: 'sami', password: 'password1' });
    assert.equal((await u('GET', '/api/pages')).status, 428, 'no data before a PIN is chosen');
    assert.equal((await u('POST', '/api/pin/set', { pin: '111111' })).code, 'PIN_WEAK');
    assert.equal((await u('POST', '/api/pin/set', { pin: '123456' })).code, 'PIN_WEAK');
    assert.equal((await u('POST', '/api/pin/set', { pin: '12345' })).code, 'PIN_FORMAT');
    assert.equal((await u('POST', '/api/pin/set', { pin: '480913' })).status, 200);
    assert.equal((await u('GET', '/api/pages')).status, 200);

    await u('POST', '/api/pin/lock', {});
    const locked = await u('GET', '/api/pages');
    assert.equal(locked.status, 423); assert.equal(locked.code, 'PIN_LOCKED');
    const me = (await u('GET', '/api/me')).body;
    assert.equal(me.pin, 'locked'); assert.equal(me.user.display_name, undefined, 'nothing personal behind the lock');
    assert.equal((await u('POST', '/api/pin/unlock', { pin: '000001' })).code, 'BAD_PIN');
    assert.equal((await u('POST', '/api/pin/unlock', { pin: '480913' })).status, 200);
    assert.equal((await u('GET', '/api/pages')).status, 200);
    // changing it needs the password
    assert.equal((await u('POST', '/api/pin/set', { pin: '592604' })).status, 401);
    assert.equal((await u('POST', '/api/pin/set', { pin: '592604', password: 'password1' })).status, 200);

    // idle for a while: locks by itself
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await u('GET', '/api/pages')).status, 423);
    // five wrong tries end the session: back to the password
    reset();
    for (let i = 0; i < 4; i++) assert.equal((await u('POST', '/api/pin/unlock', { pin: '000002' })).code, 'BAD_PIN');
    assert.equal((await u('POST', '/api/pin/unlock', { pin: '000002' })).status, 401);
    assert.equal((await u('GET', '/api/me')).status, 401);

    // admin clears the PIN: the user logs in and must pick a new one
    reset();
    await admin('POST', '/api/pin/unlock', { pin: '864209' });
    const users = (await admin('GET', '/api/admin/users')).body.users;
    assert.equal((await admin('GET', '/api/admin/users')).status, 200);
    const sami = users.find((x) => x.username === 'sami');
    assert.equal((await admin('POST', `/api/admin/users/${sami.id}/pin`, {})).status, 200);
    await u('POST', '/api/login', { username: 'sami', password: 'password1' });
    assert.equal((await u('GET', '/api/pages')).status, 428);
    assert.equal((await u('POST', '/api/pin/set', { pin: '730146' })).status, 200);
    assert.equal((await u('GET', '/api/pages')).status, 200);
  } finally { server.close(); }
});
