import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../server/app.js';
import { createVault, TAMPERED } from '../server/vault.js';
import { openDb } from '../server/db.js';

test('vault: seal/open, tamper and swap detection', () => {
  const v = createVault(Buffer.alloc(32, 7));
  const s = v.seal(123.5, 'entries', 'qty', 4, 9);
  assert.deepEqual(v.open(s), { value: 123.5, table: 'entries', col: 'qty', owner: 4, rowId: 9 });
  const flipped = s.slice(0, -3) + (s.at(-3) === 'A' ? 'B' : 'A') + s.slice(-2);
  assert.equal(v.open(flipped), TAMPERED);
  assert.equal(v.open(s.replace('.4.9.', '.5.9.')), TAMPERED, 'changing the owner in the header breaks it');
  assert.equal(v.open(s.replace('.4.9.', '.4.8.')), TAMPERED, 'changing the row in the header breaks it');
  assert.equal(createVault(Buffer.alloc(32, 8)).open(s), TAMPERED, 'another key cannot open it');
  assert.equal(v.open('500'), TAMPERED);
});

async function withServer(dbFile, fn) {
  const server = createServer({ dbFile });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '', csrf = '';
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { 'X-Requested-With': 'daftar', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const j = await res.json().catch(() => ({})); if (j.csrf) csrf = j.csrf;
    return { status: res.status, body: j };
  };
  try { return await fn(call); } finally { server.close(); }
}

test('data is encrypted on disk; edits and swaps in the file are caught', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  const dbFile = path.join(dir, 'd.db');
  let pageId, itemId;
  await withServer(dbFile, async (call) => {
    await call('POST', '/api/register', { username: 'Admin', password: 'password1' });
    await call('POST', '/api/pin/set', { pin: '135790' });
    pageId = (await call('POST', '/api/pages', { name: 'سري جدا', kind: 'accounts' })).body.page.id;
    itemId = (await call('POST', `/api/pages/${pageId}/items`, { name: 'تمر خلاص', buy_price: 40 })).body.id;
    await call('POST', `/api/items/${itemId}/entries`, { entries: [{ kind: 'buy', qty: 10, price: 40 }, { kind: 'sale', person: 'خالد', qty: 4, price: 70 }] });
  });
  assert.ok(fs.existsSync(path.join(dir, 'daftar-lite.key')), 'key file created next to the database');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'daftar-lite.key')).mode & 0o777, 0o600); // Windows has no Unix file modes
  const raw = new DatabaseSync(dbFile);
  const blob = JSON.stringify([raw.prepare('SELECT * FROM pages').all(), raw.prepare('SELECT * FROM items').all(), raw.prepare('SELECT * FROM entries').all()]);
  for (const secret of ['سري', 'تمر', 'خالد', '"qty":10']) assert.ok(!blob.includes(secret), `"${secret}" must not be in the file`);
  // swap two encrypted quantities, and overwrite a price with a clear number
  const [e1, e2] = raw.prepare('SELECT id, qty FROM entries ORDER BY id').all();
  raw.prepare('UPDATE entries SET qty = ? WHERE id = ?').run(e2.qty, e1.id);
  raw.prepare('UPDATE entries SET price = 1 WHERE id = ?').run(e2.id);
  raw.close();
  await withServer(dbFile, async (call) => {
    await call('POST', '/api/login', { username: 'Admin', password: 'password1' });
    await call('POST', '/api/pin/unlock', { pin: '135790' });
    const page = (await call('GET', `/api/pages/${pageId}`)).body.page;
    assert.equal(page.name, 'سري جدا', 'untouched values still open');
    const it = page.items.find((i) => i.id === itemId);
    assert.equal(it.entries.length, 0, 'tampered lines are kept out of the totals: ' + JSON.stringify(it.entries));
    assert.equal(it.tampered, 2);
  });
});

test('older clear-text databases are encrypted on start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
  const dbFile = path.join(dir, 'd.db');
  const db = openDb(dbFile);
  db.prepare("INSERT INTO users(id, username, display_name, pass_hash, recovery_hash, role, created_at) VALUES (1, 'old', 'قديم', 'x', 'y', 'user', 1)").run();
  db.prepare("INSERT INTO pages(id, user_id, code, name, created_at, updated_at) VALUES (1, 1, '111111', 'صفحة قديمة', 1, 1)").run();
  db.close();
  await withServer(dbFile, async () => {});
  const raw = new DatabaseSync(dbFile);
  assert.match(raw.prepare('SELECT name FROM pages').get().name, /^v1\.pages\.name\.1\.1\./);
  assert.match(raw.prepare('SELECT display_name FROM users').get().display_name, /^v1\.users\.display_name\.1\.1\./);
  raw.close();
});
