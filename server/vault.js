// Encryption at rest for everything people write: names, numbers, notes, messages, sheets.
//
// • AES-256-GCM (authenticated): a changed byte makes the value fail to open, so nobody can edit
//   numbers in the database file without it being detected.
// • One key per user, derived with HKDF-SHA256 from a 256-bit master key: one user's data can never be
//   opened with another user's key.
// • Every value is bound to its place (table, column, owner, row id) as associated data, so a value
//   cannot be copied or swapped into another row, column or account either.
// • The master key lives outside the database: DATA_KEY (base64, 32 bytes) or a key file created on the
//   first start with owner-only permissions. A stolen database file alone reveals nothing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = 'v1';
export const TAMPERED = Symbol('tampered');

export function loadMasterKey({ dataKey = process.env.DATA_KEY, keyFile } = {}) {
  if (dataKey) {
    const k = Buffer.from(dataKey, 'base64');
    if (k.length !== 32) throw new Error('DATA_KEY must be 32 bytes, base64 encoded');
    return k;
  }
  if (!keyFile) return crypto.randomBytes(32); // tests / in-memory databases
  if (fs.existsSync(keyFile)) {
    const k = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
    if (k.length !== 32) throw new Error(`key file ${keyFile} is damaged`);
    return k;
  }
  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  const k = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, k.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
  console.log(`[vault] created a new encryption key at ${keyFile}. Back it up separately from the database: without it the data cannot be read.`);
  return k;
}

export function createVault(masterKey) {
  const keys = new Map();
  const userKey = (owner) => {
    let k = keys.get(owner);
    if (!k) {
      k = Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.from('daftar-lite/v1'), Buffer.from(`owner:${owner}`), 32));
      keys.set(owner, k);
    }
    return k;
  };
  // Stored form: v1.<table>.<col>.<owner>.<rowId>.<iv|tag|ciphertext in base64url>
  // The clear header names the cell's place and is authenticated as associated data, so it cannot be edited;
  // the reader then checks that the header matches where the value was actually found.
  const HEAD = /^v1\.([a-z_]+)\.([a-z_]+)\.(\d+)\.(\d+)\.([A-Za-z0-9_-]+)$/;

  return {
    /** Encrypt any JSON value (string, number, null) for one cell. */
    seal(value, table, col, owner, rowId) {
      const head = `${VERSION}.${table}.${col}.${Number(owner) || 0}.${Number(rowId) || 0}`;
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', userKey(Number(owner) || 0), iv);
      c.setAAD(Buffer.from(head));
      const ct = Buffer.concat([c.update(JSON.stringify(value ?? null), 'utf8'), c.final()]);
      return `${head}.${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;
    },
    /** Decrypt a cell. Returns { value, table, col, owner, rowId }, or TAMPERED if it was changed or forged. */
    open(stored) {
      if (typeof stored !== 'string') return TAMPERED;
      const m = HEAD.exec(stored);
      if (!m) return TAMPERED;
      try {
        const buf = Buffer.from(m[5], 'base64url');
        if (buf.length < 28) return TAMPERED;
        const owner = Number(m[3]);
        const d = crypto.createDecipheriv('aes-256-gcm', userKey(owner), buf.subarray(0, 12));
        d.setAAD(Buffer.from(stored.slice(0, stored.length - m[5].length - 1)));
        d.setAuthTag(buf.subarray(12, 28));
        const value = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
        return { value, table: m[1], col: m[2], owner, rowId: Number(m[4]) };
      } catch { return TAMPERED; }
    },
    isSealed: (v) => typeof v === 'string' && v.startsWith(`${VERSION}.`),
  };
}

/** Which columns are encrypted, and which column says whose data the row is. */
export const SEALED = {
  users: { owner: 'id', cols: ['display_name'] },
  projects: { owner: 'user_id', cols: ['name'] },
  pages: { owner: 'user_id', cols: ['name', 'sheet'] },
  items: { owner: 'user_id', cols: ['name', 'color', 'unit', 'buy_price', 'sell_price', 'split_pct', 'seller', 'notes'] },
  entries: { owner: 'user_id', cols: ['person', 'qty', 'price', 'amount', 'note', 'op_date'] },
  ledger: { owner: 'user_id', cols: ['amount', 'note'] },
  notes: { owner: 'user_id', cols: ['body'] },
  user_notes: { owner: 'user_id', cols: ['body'] },
  messages: { owner: 'user_id', cols: ['body', 'audio'] },
  activity: { owner: 'user_id', cols: ['detail'] },
  undo: { owner: 'user_id', cols: ['label', 'data'], rowId: 'user_id' },
};
/** Values a column gets when an INSERT leaves it out (mirrors the schema defaults). */
export const DEFAULTS = {
  pages: { sheet: '{}' },
  items: { color: '#16a34a', unit: 'كرتون', buy_price: null, sell_price: null, split_pct: null, seller: '', notes: '' },
  entries: { person: '', qty: null, price: null, amount: null, note: '', op_date: null },
  ledger: { note: '' },
  messages: { audio: null },
  activity: { detail: '' },
};
