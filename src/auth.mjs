import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_ROOT } from './paths.mjs';

export function isLoopback(address = '') { return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address); }

export class Auth {
  constructor(file = path.join(DATA_ROOT, 'settings.json')) {
    this.file = file;
    this.settings = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
    this.sessions = new Map();
    this.failures = new Map();
  }
  setPassword(password) {
    if (typeof password !== 'string' || password.length < 10 || password.length > 256) throw new Error('访问密码需为 10–256 个字符。');
    const salt = crypto.randomBytes(16).toString('hex');
    this.settings.password = { salt, hash: crypto.scryptSync(password, salt, 32).toString('hex') };
    this.save();
  }
  setLan(enabled) {
    this.settings.network = { ...this.settings.network, lan: enabled };
    this.save();
  }
  setProxy(value) {
    this.settings.proxy = value;
    this.save();
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.settings, null, 2), { mode: 0o600 });
  }
  verifyPassword(password, address) {
    const failure = this.failures.get(address);
    if (failure && failure.count >= 8 && Date.now() - failure.at < 60000) throw new Error('尝试次数过多，请一分钟后重试。');
    const saved = this.settings.password;
    if (!saved || typeof password !== 'string' || password.length > 256) return false;
    const candidate = crypto.scryptSync(password, saved.salt, 32);
    const expected = Buffer.from(saved.hash, 'hex');
    const valid = candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
    if (!valid) this.failures.set(address, { count: (failure?.count || 0) + 1, at: Date.now() });
    else this.failures.delete(address);
    return valid;
  }
  createSession(local = false) {
    const id = crypto.randomBytes(32).toString('hex');
    const session = { id, local, csrf: crypto.randomBytes(24).toString('hex'), expires: Date.now() + 24 * 3600000 };
    this.sessions.set(id, session);
    return session;
  }
  getSession(req) {
    const id = /(?:^|;\s*)c2w_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    const session = this.sessions.get(id);
    if (session && session.expires > Date.now()) return session;
    if (session) this.sessions.delete(id);
    return null;
  }
  cookie(session, secure = false) { return `c2w_session=${session.id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400${secure ? '; Secure' : ''}`; }
}
