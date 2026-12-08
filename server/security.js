// The protection layer ("firewall"): password hashing, tokens, rate limits, temporary bans and
// security headers. Everything is in memory or in node:crypto: no third-party code.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(secret).normalize('NFKC'), salt, 32, SCRYPT);
  return `s1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifySecret(secret, stored) {
  try {
    const [v, s, k] = String(stored).split('$');
    if (v !== 's1') return false;
    const expected = Buffer.from(k, 'base64');
    const key = await scryptAsync(String(secret).normalize('NFKC'), Buffer.from(s, 'base64'), expected.length, SCRYPT);
    return crypto.timingSafeEqual(key, expected);
  } catch { return false; }
}

// a real hash to compare against when the username does not exist, so timing reveals nothing
let dummyHash = null;
export async function dummyVerify(secret) {
  if (!dummyHash) dummyHash = await hashSecret(crypto.randomBytes(12).toString('hex'));
  await verifySecret(secret, dummyHash);
  return false;
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');

/** Recovery number: 16 digits in groups of 4 (easy to write on paper, ~53 bits of entropy). */
export function newRecoveryCode() {
  let d = '';
  while (d.length < 16) d += crypto.randomInt(0, 10);
  return d.match(/.{4}/g).join('-');
}
export const normalizeRecovery = (s) => String(s || '').replace(/[٠-٩]/g, (c) => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[^0-9]/g, '');

// ---------------------------------------------------------------- rate limits & bans
/** Sliding-window counter keyed by any string. */
export class Limiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  hit(key, now = Date.now()) {
    let arr = this.hits.get(key);
    if (!arr) { arr = []; this.hits.set(key, arr); }
    while (arr.length && arr[0] <= now - this.windowMs) arr.shift();
    arr.push(now);
    return arr.length <= this.max;
  }
  count(key, now = Date.now()) {
    const arr = this.hits.get(key) || [];
    return arr.filter((t) => t > now - this.windowMs).length;
  }
  reset(key) { this.hits.delete(key); }
  sweep(now = Date.now()) { for (const [k, arr] of this.hits) if (!arr.length || arr[arr.length - 1] <= now - this.windowMs) this.hits.delete(k); }
}

export class Firewall {
  constructor() {
    this.bans = new Map();                                   // anonymous visitor tag (never the IP) → banned-until (ms)
    this.general = new Limiter(240, 60_000);                 // any request: 240 / minute / IP
    this.auth = new Limiter(10, 15 * 60_000);                // login/register: 10 / 15 min / IP
    this.recover = new Limiter(5, 60 * 60_000);              // recovery attempts: 5 / hour / IP
    this.recoverUser = new Limiter(5, 24 * 60 * 60_000);     // and 5 / day / username
    this.strikes = new Limiter(20, 10 * 60_000);             // bad behaviour → temporary ban
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }
  isBanned(ip, now = Date.now()) {
    const until = this.bans.get(ip);
    if (!until) return false;
    if (until <= now) { this.bans.delete(ip); return false; }
    return true;
  }
  ban(ip, ms = 30 * 60_000) { this.bans.set(ip, Date.now() + ms); }
  /** Count a suspicious event; enough of them within 10 minutes bans the IP for 30 minutes. */
  strike(ip, weight = 1) {
    let ok = true;
    for (let i = 0; i < weight; i++) ok = this.strikes.hit(ip) && ok;
    if (!ok) this.ban(ip);
  }
  sweep() {
    const now = Date.now();
    for (const [ip, until] of this.bans) if (until <= now) this.bans.delete(ip);
    for (const l of [this.general, this.auth, this.recover, this.recoverUser, this.strikes]) l.sweep(now);
  }
}

// paths that only scanners ask for: one request is enough to start counting strikes
const PROBE = /(\.env|\.git|wp-admin|wp-login|xmlrpc|phpmyadmin|\.php|\.asp|cgi-bin|\/etc\/passwd|\.\.\/|%2e%2e|\/actuator|\/server-status|\.sql|\.bak|\/admin\.|\/vendor\/)/i;
export const isProbe = (url) => PROBE.test(url);

/** Security headers on every response. Nothing loads from outside the app, nothing can frame it. */
export function securityHeaders(res, { https }) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
    "connect-src 'self'", "media-src 'self' blob:", "manifest-src 'self'", "font-src 'self'", "form-action 'self'",
    "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  // device access: everything off. The microphone works only on this site, only when the user taps 🎤.
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), hid=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=(), ambient-light-sensor=(), display-capture=(), screen-wake-lock=(), idle-detection=(), local-fonts=(), browsing-topics=(), interest-cohort=(), publickey-credentials-get=(), xr-spatial-tracking=()');
  if (https) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
}
