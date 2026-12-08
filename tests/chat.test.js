import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/app.js';
import { wordsToDigits, normalize, parseEntry } from '../public/js/parse.js';

function boot() {
  const server = createServer({ dbFile: ':memory:' });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const client = () => {
      let cookie = '', csrf = '';
      const call = async (method, path, body, noPin) => {
        const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'daftar', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF': csrf } : {}) }, body: body ? JSON.stringify(body) : undefined });
        const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
        const j = await res.json().catch(() => ({}));
        if (j.csrf) csrf = j.csrf;
        if (res.status === 428 && !noPin) { await call('POST', '/api/pin/set', { pin: '246810' }, true); return call(method, path, body, true); }
        return { status: res.status, body: j, headers: res.headers };
      };
      return { call };
    };
    r({ server, client });
  }));
}

test('chat: voice notes are private and encrypted, admin presence can be hidden per user', async () => {
  const { server, client } = await boot();
  try {
    const admin = client(), u1 = client(), u2 = client();
    await admin.call('POST', '/api/register', { username: 'Admin', password: 'password1' });
    const id1 = (await u1.call('POST', '/api/register', { username: 'ali', password: 'password1' })).body.user.id;
    await u2.call('POST', '/api/register', { username: 'omar', password: 'password1' });

    const audio = Buffer.from('x'.repeat(900)).toString('base64');
    const sent = await u1.call('POST', '/api/messages', { audio, mime: 'audio/mp4;codecs=mp4a.40.2', ms: 4200 });
    assert.equal(sent.status, 200);
    const m = sent.body.messages.at(-1);
    assert.equal(m.audio_ms, 4200);
    assert.equal(m.audio, undefined, 'the sound itself never travels with the list');
    await u1.call('POST', '/api/messages', { body: 'سلام' });

    assert.equal((await u1.call('GET', `/api/messages/audio/${m.id}`)).body.data, audio);
    assert.equal((await u1.call('GET', `/api/messages/audio/${m.id}`)).body.mime, 'audio/mp4');
    assert.equal((await u2.call('GET', `/api/messages/audio/${m.id}`)).status, 404, 'another user cannot hear it');
    assert.equal((await admin.call('GET', `/api/messages/audio/${m.id}`)).body.data, audio, 'the admin can');
    assert.equal((await u1.call('GET', `/api/messages/audio/${m.id + 1}`)).status, 404, 'a text message has no sound');
    // stored encrypted
    const raw = server.db.prepare('SELECT audio, body FROM messages WHERE id = ?').get(m.id);
    assert.match(raw.audio, /^v1\.messages\.audio\./);
    assert.ok(!raw.audio.includes(audio));

    // bad uploads are refused
    assert.equal((await u1.call('POST', '/api/messages', { audio, mime: 'text/html', ms: 4200 })).status, 400);
    assert.equal((await u1.call('POST', '/api/messages', { audio: '<script>' + audio, mime: 'audio/mp4', ms: 4200 })).status, 400);
    assert.equal((await u1.call('POST', '/api/messages', { audio, mime: 'audio/mp4', ms: 999999 })).status, 400);

    // the admin answers with a voice note too
    const back = await admin.call('POST', `/api/admin/messages/${id1}`, { audio, mime: 'audio/webm', ms: 1500 });
    assert.equal(back.body.messages.at(-1).from_admin, 1);
    assert.equal(back.body.messages.length, 3);

    // presence: the admin was just active, so users see «متصل» unless the admin hid it from them
    assert.equal((await u1.call('GET', '/api/unread')).body.adminOnline, true);
    assert.equal((await u1.call('GET', '/api/unread')).body.unread, 1);
    await admin.call('PATCH', `/api/admin/users/${id1}`, { hide_online: true });
    assert.equal((await u1.call('GET', '/api/unread')).body.adminOnline, false);
    assert.equal((await u1.call('GET', '/api/messages')).body.adminOnline, false);
    assert.equal((await u2.call('GET', '/api/unread')).body.adminOnline, true, 'hidden only from the chosen user');
    assert.equal((await admin.call('GET', `/api/admin/users/${id1}`)).body.user.hide_online, true);

    assert.match((await u1.call('GET', '/api/health')).headers.get('content-security-policy'), /media-src 'self' blob:/);
  } finally { server.close(); server.closeAllConnections?.(); }
});

test('numbers the way Jeddah says them', () => {
  const n = (s) => wordsToDigits(normalize(s));
  const said = { 'واحد': 1, 'اتنين': 2, 'ثنتين': 2, 'تلاته': 3, 'اربعه': 4, 'خمسه': 5, 'سته': 6, 'سبعه': 7, 'تمنيه': 8, 'تمانية': 8, 'تسعه': 9, 'عشره': 10,
    'حدعش': 11, 'احدعش': 11, 'اطنعش': 12, 'اتنعش': 12, 'تلطعش': 13, 'تلتعش': 13, 'اربعطعش': 14, 'خمسطعش': 15, 'خمستعش': 15, 'سطعش': 16, 'ستعش': 16,
    'سبعطعش': 17, 'تمنطعش': 18, 'تمنتعش': 18, 'تسعطعش': 19, 'عشرين': 20, 'تلاتين': 30, 'اربعين': 40, 'خمسين': 50, 'ستين': 60, 'سبعين': 70, 'تمانين': 80, 'تسعين': 90,
    'أحد عشر': 11, 'اثنا عشر': 12, 'ثلاثة عشر': 13, 'ثمانية عشر': 18, 'خمسه وعشرين': 25, 'واحد وتلاتين': 31, 'تلتميه وخمسين': 350, 'تمنميه': 800, 'ألفين وخمسمية': 2500, 'تمنطعشر الف': 18000 };
  for (const [w, v] of Object.entries(said)) assert.equal(n(w), String(v), w);
  const [sale, pay] = parseEntry('محمد اخد سطعش كرتون بخمسه وتلاتين واداني تمنميه');
  assert.deepEqual([sale.kind, sale.person, sale.qty, sale.price], ['sale', 'محمد', 16, 35]);
  assert.deepEqual([pay.kind, pay.amount], ['pay', 800]);
  assert.equal(parseEntry('ما احد دفع')[0].kind, 'note', '«احد» alone is a word, not a number');
});
