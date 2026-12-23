import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureOrbitDir } from './config.js';

const COOKIE = 'orbit_sid';
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const hash = (sid) => crypto.createHash('sha256').update(sid).digest('hex');

/**
 * Threat model: Orbit exposes a shell. Any web page in the user's browser can try to reach 127.0.0.1.
 *  - Boot link carries a one-time token; it is exchanged for an HttpOnly SameSite=Strict cookie
 *    and the browser is redirected to a clean URL. The token then rotates.
 *  - Every /api and /ws request needs the cookie, an allowed Host (DNS-rebinding defence) and,
 *    when present, a same-origin Origin. Mutations also need the X-Orbit header (forces CORS preflight,
 *    which Orbit never answers).
 */
export class Auth {
  constructor() {
    this.port = 0;
    this.file = path.join(ensureOrbitDir(), 'sessions.json');
    this.sessions = this.load(); // sha256(sid) -> expiry; only hashes touch disk
    this.rotate();
  }

  load() {
    try {
      const now = Date.now();
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return new Map(Object.entries(d).filter(([, exp]) => exp > now));
    } catch { return new Map(); }
  }

  save() {
    const tmp = this.file + `.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.sessions)), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  setPort(port) { this.port = port; this.writeLink(); }

  rotate() {
    this.bootToken = crypto.randomBytes(24).toString('base64url');
    if (this.port) this.writeLink();
  }

  bootUrl() { return `http://127.0.0.1:${this.port}/auth?t=${this.bootToken}`; }

  /** Current boot link lives in ~/.orbit/link (0600) so `orbit` can reopen the running instance. */
  writeLink() {
    const dir = ensureOrbitDir();
    fs.writeFileSync(path.join(dir, 'link'), this.bootUrl(), { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ pid: process.pid, port: this.port }), { mode: 0o600 });
  }

  allowedHost(host) {
    return host === `127.0.0.1:${this.port}` || host === `localhost:${this.port}`;
  }

  allowedOrigin(origin) {
    if (origin === undefined) return true; // same-origin GET navigations / non-browser omit it
    return origin === `http://127.0.0.1:${this.port}` || origin === `http://localhost:${this.port}`;
  }

  /** Exchange a boot token for a session cookie. Constant-time compare. */
  exchange(token) {
    const a = Buffer.from(String(token || ''));
    const b = Buffer.from(this.bootToken);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const sid = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(hash(sid), Date.now() + SESSION_TTL);
    this.save();
    this.rotate();
    return sid;
  }

  valid(cookies) {
    const sid = cookies && cookies[this.cookieName];
    if (!sid) return false;
    const exp = this.sessions.get(hash(sid));
    return !!exp && exp > Date.now();
  }

  get ttlSeconds() { return SESSION_TTL / 1000; }

  // Browsers share cookies across ports, so two Orbits (e.g. --demo and your real one) need different names.
  get cookieName() { return `${COOKIE}_${this.port}`; }
}
