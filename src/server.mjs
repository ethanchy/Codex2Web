import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { Auth, isLoopback } from './auth.mjs';
import { AsarReader } from './asar.mjs';
import { DesktopBridge } from './desktop-bridge.mjs';
import { AppLifecycle } from './app-lifecycle.mjs';
import { discoverApp } from './discovery.mjs';
import { PROJECT_ROOT, DATA_ROOT } from './paths.mjs';
import { encode } from './wire.mjs';

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const clientPattern = /^[a-f0-9-]{36}$/;
const gzip = promisify(zlib.gzip);

async function readBody(req, max = 8 * 1024 * 1024) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > max) throw new Error('请求超过大小限制'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
const readJson = async req => JSON.parse((await readBody(req, 32 * 1024 * 1024)).toString('utf8'));

export async function startGateway(options = {}) {
  let app = options.app || discoverApp(options.appPath);
  let archive = new AsarReader(app.asarPath);
  const auth = new Auth(options.settingsFile);
  const bridge = options.bridge || new DesktopBridge({ port: options.cdpPort || 9222 });
  const lifecycle = options.lifecycle || new AppLifecycle(() => app, { debugPort: options.cdpPort || 9222 });
  const clients = new Map();
  const port = options.port ?? 4237;
  let lan = options.lan ?? Boolean(auth.settings.network?.lan);
  const listenHost = lan ? '0.0.0.0' : '127.0.0.1';
  let networkChanging = false;
  let networkError = '';
  const hosts = new Set(['localhost', '127.0.0.1', '::1', os.hostname().toLowerCase()]);
  for (const list of Object.values(os.networkInterfaces())) for (const item of list || []) hosts.add(item.address.toLowerCase());
  let stopping = false;
  const assetCache = new Map();
  let assetCacheBytes = 0;

  function json(res, value, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
  function push(client, message) {
    if (!client.response || client.response.destroyed) return;
    if (client.response.writableLength > 8 * 1024 * 1024) { client.response.destroy(); return; }
    client.response.write(`data: ${JSON.stringify(message)}\n\n`);
  }
  function requireClient(id, session) {
    const client = clients.get(id);
    if (!clientPattern.test(id || '') || !client || client.sessionId !== session.id) throw new Error('网页连接已失效，请刷新。');
    return client;
  }
  function dispose(id) {
    const client = clients.get(id); if (!client) return;
    clearTimeout(client.timer); const response = client.response; client.response = null; response?.end(); clients.delete(id); bridge.closeClient(id);
  }
  bridge.on('event', message => {
    if (message.clientId) { const client = clients.get(message.clientId); if (client) push(client, message); }
    else for (const client of clients.values()) push(client, message);
  });
  bridge.on('reset', () => { for (const client of clients.values()) push(client, { type: 'reset', reason: 'App connection changed' }); });

  async function connect() {
    if (bridge.state === 'ready') return;
    const current = options.app || discoverApp(options.appPath);
    if (current.fingerprint !== app.fingerprint) { archive.close(); app = current; archive = new AsarReader(app.asarPath); assetCache.clear(); assetCacheBytes = 0; }
    await bridge.connect();
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://cdn.plaid.com https://persistent.oaistatic.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss:; frame-src 'self' blob: https:; worker-src 'self' blob:; media-src 'self' blob: data: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'");
    try {
      const hostHeader = req.headers.host || '';
      const url = new URL(req.url, `http://${hostHeader}`);
      if (!hosts.has(url.hostname.toLowerCase())) return json(res, { error: '不允许的访问地址' }, 403);
      if (req.headers.origin && req.headers.origin !== url.origin) return json(res, { error: '跨站请求已拒绝' }, 403);
      const local = isLoopback(req.socket.remoteAddress);
      let session = auth.getSession(req);
      if (!session && local && req.method === 'GET' && url.pathname === '/') {
        session = auth.createSession(true); res.setHeader('Set-Cookie', auth.cookie(session));
      }
      if (url.pathname === '/api/health') return json(res, { application: 'codex2web', version: '0.1.0', state: bridge.state, ...(local ? { pid: process.pid, launcher: process.env.CODEX2WEB_LAUNCHER || 'direct' } : {}) });
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const { password } = await readJson(req);
        if (!auth.verifyPassword(password, req.socket.remoteAddress)) return json(res, { error: auth.settings.password ? '访问密码不正确' : '请先在主电脑设置访问密码' }, 401);
        session = auth.createSession(local); res.setHeader('Set-Cookie', auth.cookie(session)); return json(res, { ok: true });
      }
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': mime['.html'], 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(path.join(PROJECT_ROOT, 'web', session ? 'index.html' : 'login.html')));
      }
      if (['/dashboard.js', '/dashboard.css', '/bridge.js', '/mobile.css'].includes(url.pathname)) {
        const file = path.join(PROJECT_ROOT, 'web', path.basename(url.pathname));
        res.writeHead(200, { 'Content-Type': mime[path.extname(file)], 'Cache-Control': 'no-cache' }); return res.end(fs.readFileSync(file));
      }
      if (!session && req.method === 'GET' && ['/codex/', '/codex/index.html'].includes(url.pathname)) {
        res.writeHead(302, { Location: '/' }); return res.end();
      }
      if (!session) return json(res, { error: '请先连接本设备' }, 401);
      if (req.method !== 'GET' && req.headers['x-c2w-csrf'] !== session.csrf) return json(res, { error: '访问授权已失效，请刷新页面。' }, 403);
      if (url.pathname === '/api/status') {
        const appStatus = bridge.state === 'ready' ? { running: true, available: true } : await lifecycle.status();
        return json(res, { csrf: session.csrf, app: { version: app.version, fingerprint: app.fingerprint, ...appStatus }, bridge: { state: bridge.state, port: bridge.port, version: bridge.snapshot?.version },
          passwordConfigured: Boolean(auth.settings.password), local: local && session.local, lan, networkChanging, networkError, port: server.address().port,
          addresses: [...hosts].filter(h => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(h) && h !== '127.0.0.1').map(h => `http://${h}:${server.address().port}`), diagnostics: bridge.diagnostics });
      }
      if (url.pathname === '/api/connect' && req.method === 'POST') { await connect(); return json(res, { state: bridge.state }); }
      if (url.pathname === '/api/app/start' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑连接 Codex App。' }, 403);
        await connect();
        if (bridge.state === 'ready') return json(res, { state: 'ready' });
        const result = await lifecycle.start();
        json(res, result);
        if (result.state === 'starting') setTimeout(() => void connect().catch(error => bridge.log('error', error.message)), 1200);
        return;
      }
      if (url.pathname === '/api/password' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑设置密码' }, 403);
        auth.setPassword((await readJson(req)).password); return json(res, { ok: true });
      }
      if (url.pathname === '/api/network' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑管理手机访问。' }, 403);
        const body = await readJson(req);
        if (typeof body.enabled !== 'boolean') return json(res, { error: '无效的访问设置。' }, 400);
        if (body.enabled && !auth.settings.password) return json(res, { error: '请先设置访问密码。' }, 400);
        if (networkChanging) return json(res, { error: '正在切换，请稍候。' }, 409);
        if (body.enabled === lan) return json(res, { ok: true, lan });
        networkChanging = true; networkError = '';
        res.once('finish', () => setTimeout(() => void changeNetwork(body.enabled), 100));
        return json(res, { accepted: true }, 202);
      }
      if (url.pathname === '/api/shutdown' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑关闭网关' }, 403);
        json(res, { ok: true }); setImmediate(() => void stop()); return;
      }
      if (url.pathname === '/api/events') {
        const client = requireClient(url.searchParams.get('clientId'), session);
        clearTimeout(client.timer);
        client.response?.end();
        client.response = res;
        client.connections = (client.connections || 0) + 1;
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        push(client, { type: client.connections > 1 ? 'reset' : 'connected' });
        req.on('close', () => { if (client.response === res) { client.response = null; client.timer = setTimeout(() => dispose(client.id), 10000); } });
        return;
      }
      if (url.pathname === '/api/native' && req.method === 'POST') {
        const body = await readJson(req); requireClient(body.clientId, session);
        const permitted = { call: ['call', [body.clientId, body.method, body.args]], connect: ['connect', [body.clientId, body.portId]], send: ['send', [body.clientId, body.portId, body.data]], close: ['closePort', [body.clientId, body.portId]] };
        const entry = permitted[body.operation]; if (!entry) throw new Error('Unsupported operation');
        return json(res, { result: await bridge.request(...entry) });
      }
      if (url.pathname === '/api/client-close' && req.method === 'POST') {
        const body = await readJson(req); requireClient(body.clientId, session);
        dispose(body.clientId); return json(res, { ok: true });
      }
      if (url.pathname === '/api/upload' && req.method === 'POST') {
        const client = requireClient(url.searchParams.get('clientId'), session);
        if (bridge.state !== 'ready') throw new Error('Codex 尚未连接');
        const name = path.basename(url.searchParams.get('name') || 'attachment').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 160) || 'attachment';
        const directory = path.join(DATA_ROOT, 'attachments', client.id);
        fs.mkdirSync(directory, { recursive: true });
        const file = path.join(directory, `${crypto.randomUUID()}-${name}`);
        const data = await readBody(req, 100 * 1024 * 1024); fs.writeFileSync(file, data);
        return json(res, { path: file, name, bytes: data.length });
      }
      if (url.pathname.startsWith('/codex/')) {
        if (bridge.state !== 'ready') { res.writeHead(302, { Location: '/' }); return res.end(); }
        if (bridge.snapshot.version && bridge.snapshot.version !== app.version) return json(res, { error: `运行中的 App (${bridge.snapshot.version}) 与界面资源 (${app.version}) 版本不同。请完成 App 更新后重连。` }, 409);
        const relative = decodeURIComponent(url.pathname.slice('/codex/'.length)) || 'index.html';
        if (relative.includes('\\') || relative.split('/').some(p => p === '..' || p === '.')) return json(res, { error: 'Unsafe resource path' }, 403);
        const entry = `webview/${relative}`;
        if (!archive.entry(entry)) return json(res, { error: '资源不存在' }, 404);
        let data = archive.read(entry);
        if (relative.endsWith('.html')) {
          const id = crypto.randomUUID();
          const client = { id, sessionId: session.id, response: null, timer: setTimeout(() => dispose(id), 60000) }; clients.set(id, client);
          const snapshot = await bridge.request('bootstrap');
          const config = JSON.stringify({ clientId: id, csrf: session.csrf, snapshot, appVersion: app.version }).replaceAll('<', '\\u003c');
          let html = data.toString('utf8').replace(/<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/gi, '');
          html = html.replace('<head>', `<head><base href="/codex/"><script>window.__C2W_CONFIG__=${config};</script><script src="/bridge.js"></script><link rel="stylesheet" href="/mobile.css">`);
          data = Buffer.from(html);
        }
        let contentEncoding;
        if (/\.(?:js|css|svg|json|html)$/.test(relative) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
          if (!relative.endsWith('.html') && assetCache.has(entry)) data = assetCache.get(entry);
          else {
            data = await gzip(data, { level: 4 });
            if (!relative.endsWith('.html') && data.length < 24 * 1024 * 1024) {
              while (assetCacheBytes + data.length > 24 * 1024 * 1024 && assetCache.size) {
                const oldest = assetCache.keys().next().value; assetCacheBytes -= assetCache.get(oldest).length; assetCache.delete(oldest);
              }
              assetCache.set(entry, data); assetCacheBytes += data.length;
            }
          }
          contentEncoding = 'gzip';
        }
        res.writeHead(200, { 'Content-Type': mime[path.extname(relative)] || 'application/octet-stream', 'Cache-Control': relative.startsWith('assets/') ? 'public, max-age=3600' : 'no-store', Vary: 'Accept-Encoding', ...(contentEncoding ? { 'Content-Encoding': contentEncoding } : {}) });
        return res.end(data);
      }
      return json(res, { error: 'Not found' }, 404);
    } catch (error) { if (!res.headersSent) json(res, { error: error.message }, 500); else res.destroy(); }
  });
  const heartbeat = setInterval(() => { for (const client of clients.values()) if (client.response && !client.response.destroyed) client.response.write(': heartbeat\n\n'); }, 15000);
  const reconnect = setInterval(() => { if (['disconnected', 'needs-setup'].includes(bridge.state)) void connect().catch(error => bridge.log('error', error.message)); }, 10000);
  server.requestTimeout = 120000;
  server.keepAliveTimeout = 65000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, listenHost, resolve); });
  const metadataFile = options.metadataFile || path.join(DATA_ROOT, 'gateway.json');
  fs.mkdirSync(path.dirname(metadataFile), { recursive: true });
  fs.writeFileSync(metadataFile, JSON.stringify({ pid: process.pid, port: server.address().port, startedAt: new Date().toISOString() }));
  void connect().catch(error => bridge.log('error', error.message));
  async function changeNetwork(enabled) {
    const boundPort = server.address().port;
    const previous = lan;
    for (const id of [...clients.keys()]) dispose(id);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    const listen = host => new Promise((resolve, reject) => {
      const fail = error => { server.removeListener('listening', success); reject(error); };
      const success = () => { server.removeListener('error', fail); resolve(); };
      server.once('error', fail); server.once('listening', success); server.listen(boundPort, host);
    });
    try {
      await listen(enabled ? '0.0.0.0' : '127.0.0.1');
      lan = enabled; auth.setLan(enabled);
    } catch (error) {
      networkError = `手机访问切换失败：${error.message}`;
      bridge.log('error', networkError);
      await listen(previous ? '0.0.0.0' : '127.0.0.1').catch(error => bridge.log('error', error.message));
    } finally { networkChanging = false; }
  }
  async function stop() {
    if (stopping) return; stopping = true;
    clearInterval(heartbeat); clearInterval(reconnect);
    for (const id of [...clients.keys()]) dispose(id);
    await bridge.stop();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); archive.close();
    options.onStop?.();
  }
  return { server, bridge, app, auth, stop, address: `http://127.0.0.1:${server.address().port}` };
}
