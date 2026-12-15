import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_ROOT } from './paths.mjs';

const day = 24 * 3600000;
const deviceLifetime = 30 * day;
const maxDevices = 32;
const deviceCookie = '__Host-c2w_device';
const digest = token => crypto.createHash('sha256').update(token).digest('hex');
const cookieValue = (req, name) => (req.headers.cookie || '').split(';').map(item => item.trim())
  .find(item => item.startsWith(name + '='))?.slice(name.length + 1);

export function clearDeviceCookie() {
  return deviceCookie + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure';
}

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
    const credential = { salt, hash: crypto.scryptSync(password, salt, 32).toString('hex') };
    // Commit the password change and revocation together. A restart cannot
    // bring back an authorization issued under the previous password.
    this.save({ ...this.settings, password: credential, rememberedDevices: [] });
    for (const [id, session] of this.sessions) if (!session.local) this.sessions.delete(id);
  }
  setLan(enabled) {
    this.save({ ...this.settings, network: { ...this.settings.network, lan: enabled } });
  }
  setProxy(value) {
    this.save({ ...this.settings, proxy: value });
  }
  save(next = this.settings) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx', flush: true });
      fs.renameSync(temporary, this.file);
      this.settings = next;
    } catch {
      try { fs.unlinkSync(temporary); } catch {}
      throw new Error('无法保存网关设置，请检查主电脑的存储空间和权限。');
    }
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
  activeDevices(now = Date.now()) {
    const records = this.settings.rememberedDevices;
    if (!this.settings.password || !Array.isArray(records)) return [];
    return records.filter(d => d && typeof d.id === 'string' && /^[a-f0-9]{24}$/.test(d.id) &&
      typeof d.hash === 'string' && /^[a-f0-9]{64}$/.test(d.hash) && typeof d.name === 'string' &&
      typeof d.origin === 'string' && Number.isSafeInteger(d.created) && d.created <= now &&
      d.expires === d.created + deviceLifetime && d.expires > now);
  }
  listDevices() {
    return this.activeDevices().map(({ id, name, created, expires }) => ({ id, name, created, expires }));
  }
  findDevice(req, origin) {
    if (!origin?.startsWith('https://')) return;
    const token = cookieValue(req, deviceCookie);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return;
    const hash = Buffer.from(digest(token), 'hex');
    return this.activeDevices().find(d => d.origin === origin && crypto.timingSafeEqual(hash, Buffer.from(d.hash, 'hex')));
  }
  remember(req, origin, name = '') {
    if (!this.settings.password || !origin?.startsWith('https://')) throw new Error('记住设备需要 HTTPS 连接。');
    const previous = this.findDevice(req, origin);
    const created = Date.now();
    const records = this.activeDevices(created).filter(d => d.id !== previous?.id);
    if (records.length >= maxDevices) throw new Error('已记住的设备达到上限，请在主电脑撤销旧设备后重试。');
    const token = crypto.randomBytes(32).toString('hex');
    const device = { id: crypto.randomBytes(12).toString('hex'), hash: digest(token), origin,
      name: name.trim().slice(0, 40), created, expires: created + deviceLifetime };
    this.save({ ...this.settings, rememberedDevices: [...records, device] });
    if (previous) this.dropDeviceSessions(previous.id);
    return { device, cookie: deviceCookie + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + deviceLifetime / 1000 + '; Secure' };
  }
  dropDeviceSessions(deviceId) {
    for (const [id, session] of this.sessions) if (session.deviceId === deviceId) this.sessions.delete(id);
  }
  revokeDevice(deviceId) {
    const devices = this.activeDevices();
    if (!devices.some(d => d.id === deviceId)) return false;
    this.save({ ...this.settings, rememberedDevices: devices.filter(d => d.id !== deviceId) });
    this.dropDeviceSessions(deviceId);
    return true;
  }
  restoreDevice(req, origin) {
    const device = this.findDevice(req, origin);
    if (!device) return;
    // Concurrent launches must not race to overwrite one another's sessions.
    for (const [id, session] of this.sessions) {
      if (session.expires <= Date.now()) this.sessions.delete(id);
      else if (session.deviceId === device.id && session.origin === origin && !session.local) return session;
    }
    return this.createSession(false, device);
  }
  createSession(local = false, device = null) {
    if (local && device) throw new Error('不能为本机管理会话启用设备记忆。');
    const id = crypto.randomBytes(32).toString('hex');
    const session = { id, local, csrf: crypto.randomBytes(24).toString('hex'), expires: Date.now() + day };
    if (device) {
      session.deviceId = device.id;
      session.origin = device.origin;
      session.expires = Math.min(session.expires, device.expires);
    }
    this.sessions.set(id, session);
    return session;
  }
  getSession(req, origin) {
    const id = /(?:^|;\s*)c2w_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    const session = this.sessions.get(id);
    if (session && session.expires > Date.now()) return !session.deviceId || session.origin === origin ? session : null;
    if (session) this.sessions.delete(id);
    return null;
  }
  cookie(session, secure = false) {
    const seconds = Math.max(0, Math.ceil((session.expires - Date.now()) / 1000));
    return 'c2w_session=' + session.id + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds + (secure ? '; Secure' : '');
  }
}
