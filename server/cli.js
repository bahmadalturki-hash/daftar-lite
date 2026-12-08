// npm run create-admin -- <username> <password>     (first admin, or another admin)
// npm run reset-password -- <username> <new-password>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { loadMasterKey, createVault } from './vault.js';
import { sealedDb } from './sealdb.js';
import { hashSecret, newRecoveryCode, normalizeRecovery } from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'daftar-lite.db');
const raw = openDb(dbFile);
// names are stored encrypted, with the same key the server uses
const db = sealedDb(raw, createVault(loadMasterKey({ keyFile: process.env.KEY_FILE || path.join(path.dirname(dbFile), 'daftar-lite.key') })));
const [cmd, username, password] = process.argv.slice(2);
if (!username || !password || password.length < 8) { console.error('usage: <command> <username> <password (8+ chars)>'); process.exit(1); }
const code = newRecoveryCode();
const ph = await hashSecret(password);
const rh = await hashSecret(normalizeRecovery(code));
if (cmd === 'create-admin') {
  db.prepare("INSERT INTO users(username, display_name, pass_hash, recovery_hash, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)").run(username, username, ph, rh, Date.now());
  console.log(`admin "${username}" created. Recovery number (write it down): ${code}`);
} else if (cmd === 'reset-password') {
  const r = db.prepare('UPDATE users SET pass_hash = ?, recovery_hash = ?, failed_logins = 0, locked_until = 0 WHERE username = ?').run(ph, rh, username);
  if (!r.changes) { console.error('no such user'); process.exit(1); }
  db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)').run(username);
  console.log(`password reset for "${username}". New recovery number: ${code}`);
} else { console.error('unknown command'); process.exit(1); }
