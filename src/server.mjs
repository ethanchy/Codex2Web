import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createGzip, gunzip, constants } from 'node:zlib';
import { promisify } from 'node:util';
import { Auth, clearDeviceCookie, isLoopback } from './auth.mjs';
import { AsarReader } from './asar.mjs';
import { DesktopBridge } from './desktop-bridge.mjs';
import { AppLifecycle } from './app-lifecycle.mjs';
import { discoverApp } from './discovery.mjs';
import { PROJECT_ROOT, DATA_ROOT } from './paths.mjs';
import { encode } from './wire.mjs';
import { networkAccess } from './network.mjs';
import { ResourceCache, contentEncoding, pack, sendResource } from './assets.mjs';
import { upgradeSocket } from './websocket.mjs';
import { DeliveryHistory } from './delivery-history.mjs';
import { DocumentTransfers } from './document-transfer.mjs';
import { adaptPdfPanel, pdfVariant } from './pdf-range.mjs';
import { StorageInventory } from './storage.mjs';
import { extractStartupIcon } from './icon.mjs';
import { pwaIcon } from './pwa-icon.mjs';
import { normalizeSideChatState, sideChatStateKey } from './side-chat-state.mjs';
import { normalizeRecentConversation, recentInitialRoute } from './recent-conversation.mjs';
import { fileTreeVariant, fileTreeImports, renderTreeWhileGitLoads } from './workspace-file-tree.mjs';
import { DotSocketRelays, dotSocketImports, dotSocketRoute, dotSocketVariant, relayDotSocketAsset } from './dot-socket.mjs';
import { themeVariant, workspaceThemeImports, useBrowserTheme } from './workspace-theme.mjs';
import { preloadTags } from './startup-preloads.mjs';
import { resolveDesktopProfile, profileStatus } from './desktop-compat.mjs';
import { queuePortRequest } from './startup-batches.mjs';

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const compressibleAsset = /\.(?:m?js|css|svg|json|wasm)$/;
const clientPattern = /^[a-f0-9-]{36}$/;
const unzip = promisify(gunzip);
const { version } = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
const pwaHead = '<link rel="manifest" href="/manifest.webmanifest">' +
  '<link rel="apple-touch-icon" href="/pwa/icon-192.png">' +
  '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">' +
  '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#191919">' +
  '<meta name="mobile-web-app-capable" content="yes">' +
  '<meta name="apple-mobile-web-app-capable" content="yes">' +
  `<script defer src="/pwa.js?v=${version}"></script>`;
const pwaFiles = new Map([['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['/sw.js', mime['.js']], ['/pwa.js', mime['.js']]]);

// Ask the browser to make room for the IME before the workspace is laid out.
// Preserve the App's zoom, cutout and other viewport settings.
function workspaceViewport(html) {
  const viewport = /<meta\b(?=[^>]*\bname\s*=\s*["']viewport["'])[^>]*>/i;
  const policy = 'interactive-widget=resizes-content';
  if (!viewport.test(html)) return html.replace('</head>', `<meta name="viewport" content="width=device-width, initial-scale=1, ${policy}"></head>`);
  return html.replace(viewport, tag => tag.replace(/\bcontent\s*=\s*(["'])(.*?)\1/i, (_, quote, content) => {
    const options = content.split(/[,;]/).map(part => part.trim()).filter(part => part && !/^interactive-widget\s*=/i.test(part));
    return 'content=' + quote + [...options, policy].join(', ') + quote;
  }));
}

async function readBody(req, max = 8 * 1024 * 1024) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > max) throw new Error('请求超过大小限制'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
const readJson = async req => {
  let data = await readBody(req, 32 * 1024 * 1024);
  if (req.headers['content-encoding'] === 'gzip') data = await unzip(data, { maxOutputLength: 32 * 1024 * 1024 });
  else if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new Error('Unsupported request encoding');
  return JSON.parse(data.toString('utf8'));
};

function normalizeProxyOrigin(value) {
  if (typeof value !== 'string' || value.length > 512) throw new Error('外部访问地址无效。');
  let url;
  try { url = new URL(value); } catch { throw new Error('外部访问地址无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('外部访问地址须为不含路径的完整 HTTP／HTTPS 地址。');
  }
  return url.origin;
}

function normalizeProxyPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('外部代理本地端口须为 1024–65535。');
  return port;
}

export async function startGateway(options = {}) {
  const findApp = options.discoverApp || (() => options.app || discoverApp(options.appPath));
  let app = findApp();
  let archive = new AsarReader(app.asarPath);
  let profile = resolveDesktopProfile(app.fingerprint, archive);
  const dataRoot = options.dataRoot || DATA_ROOT;
  const metadataFile = options.metadataFile || path.join(dataRoot, 'gateway.json');
  const recentConversationFile = options.recentConversationFile || path.join(dataRoot, 'recent-conversation.json');
  const auth = new Auth(options.settingsFile || path.join(dataRoot, 'settings.json'));
  const bridge = options.bridge || new DesktopBridge({ port: options.cdpPort || 9222 });
  const lifecycle = options.lifecycle || new AppLifecycle(() => app, { debugPort: options.cdpPort || 9222 });
  const clients = new Map();
  const dotRelays = new DotSocketRelays(bridge);
  const history = new DeliveryHistory();
  const documents = new DocumentTransfers();
  const clientResumeMs = options.clientResumeMs ?? 10 * 60 * 1000;
  if (!Number.isSafeInteger(clientResumeMs) || clientResumeMs < 10) throw new Error('Invalid client resume window');
  const sideChatStates = new Map();
  let recentConversation = null, recentConversationWrite = Promise.resolve();
  try { recentConversation = normalizeRecentConversation(JSON.parse(fs.readFileSync(recentConversationFile, 'utf8'))); }
  catch { /* Missing or invalid state falls back to the official new-chat page. */ }
  const port = options.port ?? 4237;
  let lan = Boolean((options.lan ?? auth.settings.network?.lan) && auth.settings.password);
  const listenHost = lan ? '::' : '127.0.0.1';
  let networkChanging = false;
  let networkError = '';
  const savedProxy = options.proxy ?? auth.settings.proxy ?? {};
  let proxyConfig = { enabled: false, origin: '', port: 4240 };
  let proxyActive = false;
  let proxyChanging = false;
  let proxyError = '';
  try {
    proxyConfig = { enabled: Boolean(savedProxy.enabled && auth.settings.password),
      origin: savedProxy.origin ? normalizeProxyOrigin(savedProxy.origin) : '',
      port: savedProxy.port === undefined ? 4240 : normalizeProxyPort(savedProxy.port) };
    if (proxyConfig.enabled && !proxyConfig.origin) throw new Error('外部访问地址无效。');
  } catch (error) { proxyError = `外部代理配置未启用：${error.message}`; }
  let stopping = false;
  const assets = new ResourceCache();
  let compatibilityWasm = { fingerprint: null, data: Buffer.alloc(0) };
  const inventory = new StorageInventory({ dataRoot, webRoot: path.join(PROJECT_ROOT, 'web'), settingsFile: auth.file, metadataFile, archive: () => archive, cache: assets });
  let cacheVersion = '1', warmGeneration = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(metadataFile, 'utf8')).cacheVersion;
    if (typeof saved === 'string' && /^[a-f0-9]{1,24}$/.test(saved)) cacheVersion = saved;
  } catch { /* Metadata from a prior run is optional. */ }
  let gatewayMetadata, cacheClearing = false;

  function json(res, value, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
  function highlighterWasm() {
    if (compatibilityWasm.fingerprint === app.fingerprint) return compatibilityWasm.data;
    let data = Buffer.alloc(0);
    const entry = archive.list('webview/assets/async/').find(file => /\/416112\.[a-z0-9_-]+\.js$/i.test(file));
    if (entry) {
      const source = archive.read(entry).toString('utf8'), marker = source.indexOf('new WebAssembly.Module');
      if (marker >= 0) {
        const prefix = source.slice(Math.max(0, marker - 2_000_000), marker);
        const matches = [...prefix.matchAll(/atob\("([A-Za-z0-9+/=]{4096,})"\)/g)];
        const encoded = matches.at(-1)?.[1];
        if (encoded) {
          const candidate = Buffer.from(encoded, 'base64');
          if (candidate.length > 4096 && candidate.subarray(0, 4).equals(Buffer.from([0, 97, 115, 109]))) data = candidate;
        }
      }
    }
    compatibilityWasm = { fingerprint: app.fingerprint, data }; return data;
  }
  function deliver(client, message) {
    if (client.socket) { client.socket.send(message); return; }
    if (!client.response || client.response.destroyed) return;
    if (client.response.writableLength + (client.stream?.writableLength || 0) > 8 * 1024 * 1024) { client.response.destroy(); return; }
    (client.stream || client.response).write(`data: ${JSON.stringify(message)}\n\n`);
  }
  function push(client, message) {
    if (!client.everConnected || !clients.has(client.id)) return;
    if (!hasLiveSession(client)) { dispose(client.id); return; }
    // Detach before both serialization and replay accounting. A large file
    // must not evict ordinary chat deliveries from the reconnect window.
    deliver(client, history.append(client.history, documents.detach(client, message)));
  }
  function attach(client, url) {
    const resumed = client.everConnected;
    client.everConnected = true;
    const after = url.searchParams.get('after');
    const cursor = after === null ? 0 : /^\d+$/.test(after) ? Number(after) : NaN;
    // Run synchronously so live messages cannot overtake catch-up. The
    // connected frame is a barrier after all missed replies and port events.
    const complete = (!resumed || after !== null) && history.replay(client.history, cursor, message => deliver(client, message));
    client.metrics.lastRecovery = resumed ? (complete ? 'replayed' : 'history-gap') : 'initial';
    if (!resumed) {
      const cause = url.searchParams.get('load');
      if (['browser-discard', 'navigate', 'reload', 'back_forward', 'history-gap', 'app-reset', 'client-expired', 'unaccepted-request', 'request-state-mismatch', 'dispatch-failed', 'queue-timeout', 'http-uncertain'].includes(cause)) client.metrics.loadCause = cause;
    } else if (complete) client.metrics.replayed = client.history.latest - cursor;
    deliver(client, { type: 'connected', resumed, reload: !complete,
      through: client.history.latest, accepted: client.lastRequestId || 0,
      ...(client.socket ? { resumeKey: client.resumeKey } : {}) });
    if (!resumed) pushSideChatStates(client);
  }
  function rememberSideChatState(state) {
    const key = sideChatStateKey(state);
    sideChatStates.delete(key); sideChatStates.set(key, state);
    while (sideChatStates.size > 64) sideChatStates.delete(sideChatStates.keys().next().value);
  }
  function rememberRecentConversation(value) {
    const normalized = { ...normalizeRecentConversation(value), updatedAt: new Date().toISOString() };
    recentConversation = normalized;
    const data = JSON.stringify(normalized);
    recentConversationWrite = recentConversationWrite.catch(() => {}).then(async () => {
      await fs.promises.mkdir(path.dirname(recentConversationFile), { recursive: true });
      await fs.promises.writeFile(recentConversationFile, data);
    });
    return recentConversationWrite.then(() => normalized);
  }
  function pushSideChatStates(client) {
    for (const state of sideChatStates.values()) push(client, { type: 'side-chat-state', state });
  }
  function requireClient(id, session) {
    const client = clients.get(id);
    if (!clientPattern.test(id || '') || !client || client.sessionId !== session.id) throw new Error('网页连接已失效，请刷新。');
    return client;
  }
  function hasLiveSession(client) {
    return auth.sessions.get(client.sessionId)?.expires > Date.now();
  }
  function disconnectInvalidSessions() {
    for (const client of clients.values()) if (!hasLiveSession(client)) dispose(client.id);
  }
  function dispose(id) {
    const client = clients.get(id); if (!client) return;
    dotRelays.closeClient(id);
    documents.clear(client);
    history.clear(client.history);
    clearTimeout(client.timer); const response = client.response; client.response = null; response?.end();
    client.stream?.destroy();
    clients.delete(id); client.socket?.close(); bridge.closeClient(id);
  }
  function access(req, external = false) {
    const { hosts, addresses } = networkAccess(server.address().port, options.networkInterfaces?.());
    if (external) {
      if (!proxyActive || !proxyConfig.origin) throw new Error('外部代理未启用');
      const configured = new URL(proxyConfig.origin);
      if (String(req.headers.host || '').toLowerCase() !== configured.host.toLowerCase()) throw new Error('不允许的外部访问地址');
      const url = new URL(req.url, configured.origin);
      if (url.origin !== configured.origin || req.headers.origin && req.headers.origin !== configured.origin) throw new Error('跨站请求已拒绝');
      return { url, addresses, external: true };
    }
    const url = new URL(req.url, `http://${req.headers.host || ''}`);
    if (!hosts.has(url.hostname.toLowerCase())) throw new Error('不允许的访问地址');
    if (req.headers.origin && req.headers.origin !== url.origin) throw new Error('跨站请求已拒绝');
    return { url, addresses, external: false };
  }
  function proxyStatus(local = true) {
    return { enabled: proxyActive, changing: proxyChanging, error: proxyError,
      ...(local ? { origin: proxyConfig.origin, port: proxyConfig.port, target: `127.0.0.1:${proxyConfig.port}` } : {}) };
  }
  async function native(body, client, bytes = Buffer.byteLength(JSON.stringify(body)), fromSocket = false) {
    const sideChatOperation = body.operation === 'side-chat-state';
    const sideChatState = sideChatOperation ? normalizeSideChatState(body.state) : null;
    const permitted = { call: ['call', [client.id, body.method, body.args]], connect: ['connect', [client.id, body.portId]],
      'connect-manager': ['connectManager', [client.id, body.portId, body.hostId, body.generation]],
      'subscribe-worker': ['subscribeWorker', [client.id, body.workerId]], 'unsubscribe-worker': ['unsubscribeWorker', [client.id, body.workerId]],
      'side-chat-state': ['applySideChatState', [client.id, sideChatState]],
      send: ['send', [client.id, body.portId, body.data]], 'send-batch': ['sendBatch', [client.id, body.portId, body.data]], close: ['closePort', [client.id, body.portId]] };
    const entry = permitted[body.operation];
    if (!Object.hasOwn(permitted, body.operation) || client.pending >= 512 || client.pendingBytes + bytes > 16 * 1024 * 1024) throw new Error(Object.hasOwn(permitted, body.operation) ? '操作积压，请检查网络后重新连接。' : 'Unsupported operation');
    const portOperation = ['connect', 'connect-manager', 'send', 'send-batch', 'close'].includes(body.operation);
    const workerOperation = ['subscribe-worker', 'unsubscribe-worker'].includes(body.operation);
    if (portOperation && !clientPattern.test(body.portId || '')) throw new Error('Invalid port');
    if (body.operation === 'connect-manager' && (body.hostId === undefined || body.generation === undefined)) throw new Error('Invalid manager connection');
    if (workerOperation && (typeof body.workerId !== 'string' || !body.workerId.length || body.workerId.length > 128 || /[\x00-\x1f\x7f]/.test(body.workerId))) throw new Error('Invalid worker');
    if (body.operation === 'send-batch' && (!Array.isArray(body.data) || !body.data.length || body.data.length > 64)) throw new Error('Invalid message batch');
    if (body.operation === 'send-batch' && Array.isArray(body.csvReads) && body.csvReads.length <= body.data.length)
      documents.expectCsv(client, body.portId, body.csvReads);
    client.pending++; client.pendingBytes += bytes; client.metrics.requests++;
    const received = performance.now();
    const run = async (command = entry) => {
      if (!clients.has(client.id)) throw new Error('网页连接已关闭，操作未转发。');
      const started = performance.now();
      const queueMs = started - received;
      client.metrics.lastQueueMs = queueMs;
      if (Number.isFinite(body.queuedMs)) client.metrics.lastBrowserQueueMs = Math.max(0, Math.min(body.queuedMs, 3600000));
      try { return await bridge.request(...command); }
      finally {
        client.metrics.lastBridgeMs = performance.now() - started;
        const startup = client.metrics.startup;
        if (startup && started < client.createdAt + 60000) {
          startup.desktopCalls++;
          startup.gatewayQueueTotalMs += queueMs;
          startup.gatewayQueueMaxMs = Math.max(startup.gatewayQueueMaxMs, queueMs);
          startup.desktopTotalMs += client.metrics.lastBridgeMs;
          startup.desktopMaxMs = Math.max(startup.desktopMaxMs, client.metrics.lastBridgeMs);
        }
      }
    };
    try {
      if (body.operation === 'call' || workerOperation || sideChatOperation) {
        const result = await run();
        if (sideChatOperation) {
          rememberSideChatState(sideChatState);
          for (const peer of clients.values()) if (peer !== client) push(peer, { type: 'side-chat-state', state: sideChatState });
        }
        return result;
      }
      let queue = client.portQueues.get(body.portId);
      if (!queue) { queue = { tail: Promise.resolve(), failed: null, pending: 0 }; client.portQueues.set(body.portId, queue); }
      queue.pending++;
      const batch = fromSocket && body.operation === 'send-batch' && body.startupBatch === true && received < client.createdAt + 25000 ? {
        values: body.data, bytes,
        dispatchGroup(batches) {
          if (client.metrics.startup) client.metrics.startup.coalescedBatches += batches.length - 1;
          return run(['sendStartupBatches', [client.id, body.portId, batches]]);
        },
      } : null;
      try { return await queuePortRequest(queue, run, batch); }
      finally { queue.pending--; if (!queue.pending && client.portQueues.get(body.portId) === queue) client.portQueues.delete(body.portId); }
    } finally { client.pending--; client.pendingBytes -= bytes; }
  }
  bridge.on('event', message => {
    // Dot frames belong only to the dedicated relay: no broadcasts, replay or diagnostics.
    if (message.type === 'dot-socket') { dotRelays.receive(message); return; }
    if (message.type === 'recent-conversation') {
      try { void rememberRecentConversation(message.conversation).catch(error => bridge.log('error', `最近会话保存失败：${error.message}`)); }
      catch (error) { bridge.log('error', `最近会话状态无效：${error.message}`); }
      return;
    }
    if (message.type === 'side-chat-state') {
      try {
        const state = normalizeSideChatState(message.state); rememberSideChatState(state);
        for (const client of clients.values()) push(client, { type: 'side-chat-state', state });
      } catch (error) { bridge.log('error', `侧边聊天状态无效：${error.message}`); }
      return;
    }
    if (message.clientId) { const client = clients.get(message.clientId); if (client) push(client, message); }
    else for (const client of clients.values()) push(client, message);
  });
  bridge.on('reset', () => { documents.clear(); dotRelays.reset(); sideChatStates.clear(); for (const client of clients.values()) push(client, { type: 'reset', reason: 'App connection changed' }); });

  let connecting;
  async function connect() {
    if (stopping || bridge.state === 'ready') return;
    if (connecting) return connecting;
    connecting = Promise.resolve().then(async () => {
      if (stopping) return;
      const current = findApp();
      if (current.fingerprint !== app.fingerprint) {
        // Prepare the complete replacement before retiring the previous
        // archive. Never use cached variants or hints from a previous App.
        const next = new AsarReader(current.asarPath);
        let nextProfile;
        try { nextProfile = resolveDesktopProfile(current.fingerprint, next); }
        catch (error) { next.close(); throw error; }
        const old = archive;
        app = current; archive = next; profile = nextProfile;
        assets.clear(); inventory.invalidate(); warmGeneration++; old.close();
        void warmAssets();
      }
      await bridge.connect(profile);
    }).finally(() => { connecting = null; });
    return connecting;
  }
  async function warmAssets() {
    const reader = archive, fingerprint = app.fingerprint, active = profile;
    const generation = warmGeneration;
    try {
      const html = (await reader.readAsync('webview/index.html')).toString('utf8');
      const entries = new Set();
      for (const match of html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g)) {
        const url = new URL(match[1], 'http://assets.local/');
        if (url.origin !== 'http://assets.local') continue;
        const entry = `webview/${decodeURIComponent(url.pathname.slice(1))}`;
        if (reader.entry(entry)) entries.add(entry);
      }
      const startupEntries = active.preloads.map(file => `webview/${file}`);
      for (const entry of new Set([...entries].slice(0, 6).concat(startupEntries))) {
        if (fingerprint !== app.fingerprint || stopping || generation !== warmGeneration) break;
        for (const encoding of ['gzip', 'br']) {
          if (generation !== warmGeneration || stopping) break;
          await assets.get(`${fingerprint}:${entry}`, () => reader.readAsync(entry), encoding);
        }
      }
    } catch (error) { if (!stopping) bridge.log('info', `资源预热未完成，将按需加载：${error.message}`); }
  }

  async function handleRequest(req, res, external = false) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://cdn.plaid.com https://persistent.oaistatic.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https: wss:; frame-src 'self' blob: https:; worker-src 'self' blob:; media-src 'self' blob: data: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'");
    try {
      let url, addresses;
      try { ({ url, addresses } = access(req, external)); }
      catch (error) { return json(res, { error: error.message }, 403); }
      const local = !external && isLoopback(req.socket.remoteAddress);
      const secureOrigin = external && url.protocol === 'https:' ? url.origin : null;
      let session = auth.getSession(req, secureOrigin);
      // Reissue only a short remote session at a login/launch boundary.
      // Never use a long-lived device token for writes, resources or upgrades.
      if (!session && secureOrigin && req.method === 'GET' &&
          ['/', '/codex/', '/codex/index.html', '/api/pwa-session'].includes(url.pathname)) {
        session = auth.restoreDevice(req, secureOrigin);
        if (session) res.setHeader('Set-Cookie', auth.cookie(session, true));
      }
      if (!session && local && req.method === 'GET' && url.pathname === '/') {
        session = auth.createSession(true); res.setHeader('Set-Cookie', auth.cookie(session));
      }
      if (url.pathname === '/api/health') return json(res, { application: 'codex2web', version, state: bridge.state, ...(local ? { pid: process.pid, launcher: process.env.CODEX2WEB_LAUNCHER || 'direct' } : {}) });
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const { password, remember = false, deviceName = '' } = await readJson(req);
        if (typeof remember !== 'boolean' || typeof deviceName !== 'string' || deviceName.length > 40 ||
            /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(deviceName)) return json(res, { error: '记住设备的选项无效。' }, 400);
        if (remember && (!secureOrigin || req.headers.origin !== secureOrigin))
          return json(res, { error: '请通过已配置的 HTTPS 地址记住此设备。' }, 403);
        if (!auth.verifyPassword(password, req.socket.remoteAddress)) return json(res, { error: auth.settings.password ? '访问密码不正确' : '请先在主电脑设置访问密码' }, 401);
        const prior = secureOrigin && auth.findDevice(req, secureOrigin);
        const saved = remember ? auth.remember(req, secureOrigin, deviceName) : null;
        if (!remember && prior) auth.revokeDevice(prior.id);
        if (session && !session.local) auth.sessions.delete(session.id);
        disconnectInvalidSessions();
        session = auth.createSession(local, saved?.device);
        const cookies = [auth.cookie(session, Boolean(secureOrigin))];
        if (saved) cookies.push(saved.cookie);
        else if (prior) cookies.push(clearDeviceCookie());
        res.setHeader('Set-Cookie', cookies);
        return json(res, { ok: true });
      }
      if (url.pathname === '/') {
        // A launch after login reloads the same URL. Only redirect to our own
        // workspace, and only when it can be served without bouncing back.
        if (req.method === 'GET' && url.searchParams.get('launch') === 'pwa' && session && bridge.state === 'ready') {
          res.writeHead(302, { Location: '/codex/index.html', 'Cache-Control': 'no-store' }); return res.end();
        }
        res.writeHead(200, { 'Content-Type': mime['.html'], 'Cache-Control': 'no-store' });
        let page = fs.readFileSync(path.join(PROJECT_ROOT, 'web', session ? 'index.html' : 'login.html'), 'utf8');
        if (!session && secureOrigin) page = page.replace('id="remember-option" hidden', 'id="remember-option"');
        return res.end(page.replace('</head>', pwaHead + '</head>'));
      }
      // Android can fetch the manifest and launcher icons without cookies.
      // Only these exact resources are public, after the normal Host checks.
      if (req.method === 'GET' && pwaFiles.has(url.pathname)) {
        const file = path.join(PROJECT_ROOT, 'web', path.basename(url.pathname));
        const value = await assets.get('pwa:' + version + ':' + url.pathname, () => fs.promises.readFile(file));
        return sendResource(req, res, value, pwaFiles.get(url.pathname), 'no-cache');
      }
      const icon = /^\/pwa\/icon-(192|512)\.png$/.exec(url.pathname);
      if (req.method === 'GET' && icon) {
        const size = Number(icon[1]), reader = archive;
        const value = await assets.get(`${app.fingerprint}:pwa-icon:${size}`, () => pwaIcon(reader, size));
        return sendResource(req, res, value, mime['.png'], 'public, max-age=86400');
      }
      if (['/dashboard.js', '/dashboard.css', '/theme.js', '/i18n.js', '/touch-focus.js', '/mobile-composer.js', '/side-chat-sync.js', '/bridge.js', '/mobile.css', '/dot-socket.js', '/document-transfer.js', '/workbook.js'].includes(url.pathname)) {
        const file = path.join(PROJECT_ROOT, 'web', path.basename(url.pathname));
        const value = await assets.get(`gateway:${version}:${url.pathname}`, () => fs.promises.readFile(file), contentEncoding(req.headers['accept-encoding']));
        return sendResource(req, res, value, mime[path.extname(file)], url.searchParams.get('v') === version ? 'private, max-age=31536000, immutable' : 'private, no-cache');
      }
      if (url.pathname === '/favicon.svg' && req.method === 'GET') {
        const key = `${app.fingerprint}:favicon`;
        const read = async () => extractStartupIcon((await archive.readAsync('webview/index.html')).toString('utf8')) || Buffer.alloc(0);
        const raw = await assets.get(key, read);
        if (!raw.data.length) { res.writeHead(204, { 'Cache-Control': 'no-cache' }); return res.end(); }
        const value = await assets.get(key, read, contentEncoding(req.headers['accept-encoding']));
        return sendResource(req, res, value, mime['.svg'], 'private, no-cache');
      }
      if (!session && req.method === 'GET' && ['/codex/', '/codex/index.html'].includes(url.pathname)) {
        res.writeHead(302, { Location: '/' }); return res.end();
      }
      if (!session) return json(res, { error: '请先连接本设备' }, 401);
      if (url.pathname === '/api/document-transfer') {
        if (req.method !== 'GET' || url.search || req.headers['x-c2w-csrf'] !== session.csrf)
          return json(res, { error: '预览请求无效。' }, 403);
        const client = clients.get(req.headers['x-c2w-client']);
        if (!client || client.sessionId !== session.id || client.external !== external)
          return json(res, { error: '预览连接已失效。' }, 403);
        return documents.serve(req, res, client);
      }
      if (req.method !== 'GET' && req.headers['x-c2w-csrf'] !== session.csrf) return json(res, { error: '访问授权已失效，请刷新页面。' }, 403);
      // An installed PWA's initial navigation may omit a Strict cookie. The
      // same-origin probe can also recover a new session from an opted-in
      // device, without extending the device's absolute expiration.
      if (url.pathname === '/api/pwa-session' && req.method === 'GET') {
        res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end();
      }
      if (url.pathname === '/api/compat/highlighter-wasm' && req.method === 'GET') {
        const data = highlighterWasm();
        if (!data.length) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
        res.writeHead(200, { 'Content-Type': mime['.wasm'], 'Cache-Control': 'no-store', 'Content-Length': data.length }); return res.end(data);
      }
      if (url.pathname.startsWith('/assets/') && req.method === 'GET') {
        const relative = decodeURIComponent(url.pathname.slice(1));
        if (relative.includes('\\') || relative.split('/').some(part => !part || part === '..' || part === '.')) return json(res, { error: 'Unsafe resource path' }, 403);
        const entry = `webview/${relative}`;
        if (!archive.entry(entry)) return json(res, { error: '资源不存在' }, 404);
        const encoding = contentEncoding(req.headers['accept-encoding'], compressibleAsset.test(relative));
        const treeVariant = url.searchParams.get('c2w') === fileTreeVariant && relative === profile.tree;
        const pdf = url.searchParams.get('c2w') === pdfVariant && relative === profile.pdfPanel;
        const dotVariant = url.searchParams.get('c2w') === dotSocketVariant && relative === profile.dot;
        // On 26.1209 the theme hook and Dot provider share the same bundle.
        // Keep a single module identity in both the import map and preloads.
        const themed = (dotVariant || url.searchParams.get('c2w') === themeVariant) && relative === profile.theme;
        const key = `${app.fingerprint}:${entry}` + (pdf ? ':' + pdfVariant : treeVariant ? ':' + fileTreeVariant : dotVariant ? ':' + dotSocketVariant : themed ? ':' + themeVariant : '');
        const value = await assets.get(key, async () => {
          const bytes = await archive.readAsync(entry);
          if (pdf) return adaptPdfPanel(bytes);
          if (treeVariant) return renderTreeWhileGitLoads(bytes, relative);
          const source = themed ? useBrowserTheme(bytes) : bytes;
          return dotVariant ? relayDotSocketAsset(source) : source;
        }, encoding);
        // Rspack's async CSS uses a bare content hash instead of name.hash.
        const hashed = /\.[a-f0-9]{8,}\.[^/]+$/i.test(relative) || /^assets\/async\/[a-f0-9]{12}\.css$/i.test(relative);
        return sendResource(req, res, value, mime[path.extname(relative)] || 'application/octet-stream', hashed ? 'private, max-age=31536000, immutable' : 'private, no-cache');
      }
      if (url.pathname === '/api/storage' && req.method === 'GET') {
        const data = { ...(await inventory.snapshot(url.searchParams.get('refresh') === '1')), local: local && session.local };
        const value = await pack(Buffer.from(JSON.stringify(data)), contentEncoding(req.headers['accept-encoding']));
        res.writeHead(200, { 'Content-Type': mime['.json'], 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', 'Content-Length': value.data.length,
          ...(value.encoding !== 'identity' ? { 'Content-Encoding': value.encoding } : {}) });
        return res.end(value.data);
      }
      if (url.pathname === '/api/cache/clear' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑清理网关缓存。' }, 403);
        const body = await readJson(req);
        if (body.browser !== undefined && typeof body.browser !== 'boolean') return json(res, { error: '无效的清理选项。' }, 400);
        if (cacheClearing || stopping) return json(res, { error: '网关正在处理，请稍后再试。' }, 409);
        cacheClearing = true;
        try {
          const next = crypto.randomBytes(6).toString('hex');
          await fs.promises.writeFile(metadataFile, JSON.stringify({ ...gatewayMetadata, cacheVersion: next }));
          gatewayMetadata.cacheVersion = next; cacheVersion = next; warmGeneration++;
          const clearedBytes = assets.bytes, clearedEntries = assets.entries.size;
          assets.clear(); inventory.invalidate();
          if (body.browser) res.setHeader('Clear-Site-Data', '"cache"');
          return json(res, { ok: true, clearedBytes, clearedEntries, cacheVersion, browserRequested: Boolean(body.browser), diskFilesDeleted: 0 });
        } finally { cacheClearing = false; }
      }
      if (url.pathname === '/api/status') {
        const appStatus = bridge.state === 'ready' ? { running: true, available: true } : await lifecycle.status();
        return json(res, { csrf: session.csrf, gatewayVersion: version, app: { version: app.version, fingerprint: app.fingerprint, ...appStatus }, bridge: { state: bridge.state, port: bridge.port, version: bridge.snapshot?.version },
          passwordConfigured: Boolean(auth.settings.password), local: local && session.local, lan, networkChanging, networkError, port: server.address().port,
          proxy: proxyStatus(local && session.local),
          ...(local && session.local ? { compatibility: profileStatus(profile), rememberedDevices: auth.listDevices() } : {}),
          ...(session.deviceId ? { remembered: true } : {}),
          addresses, diagnostics: bridge.diagnostics,
          performance: [...clients.values()].filter(client => local && session.local || client.sessionId === session.id).map(client => ({ transport: client.socket ? 'websocket' : client.response ? 'http' : 'detached', pending: client.pending, ...client.metrics })) });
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
        auth.setPassword((await readJson(req)).password);
        disconnectInvalidSessions();
        return json(res, { ok: true });
      }
      if (url.pathname === '/api/devices/revoke' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑撤销设备授权。' }, 403);
        const { id } = await readJson(req);
        if (!auth.revokeDevice(id)) return json(res, { error: '设备已失效或不存在。' }, 404);
        disconnectInvalidSessions();
        return json(res, { ok: true });
      }
      if (url.pathname === '/api/logout' && req.method === 'POST') {
        if (local || session.local) return json(res, { error: '仅远程设备可退出登录。' }, 403);
        const cookieDevice = secureOrigin && auth.findDevice(req, secureOrigin);
        const deviceId = session.deviceId || cookieDevice?.id;
        if (deviceId) auth.revokeDevice(deviceId);
        auth.sessions.delete(session.id);
        disconnectInvalidSessions();
        const cookies = [auth.cookie({ id: '', expires: 0 }, Boolean(secureOrigin))];
        if (secureOrigin) cookies.push(clearDeviceCookie());
        res.setHeader('Set-Cookie', cookies);
        return json(res, { ok: true });
      }
      if (url.pathname === '/api/network' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑管理设备访问。' }, 403);
        const body = await readJson(req);
        if (typeof body.enabled !== 'boolean') return json(res, { error: '无效的访问设置。' }, 400);
        if (body.enabled && !auth.settings.password) return json(res, { error: '请先设置访问密码。' }, 400);
        if (body.enabled && body.authorized !== true) return json(res, { error: '请先授权通过主电脑的所有网络地址访问。' }, 400);
        if (networkChanging) return json(res, { error: '正在切换，请稍候。' }, 409);
        if (body.enabled === lan) return json(res, { ok: true, lan });
        networkChanging = true; networkError = '';
        res.once('finish', () => setTimeout(() => void changeNetwork(body.enabled), 100));
        return json(res, { accepted: true }, 202);
      }
      if (url.pathname === '/api/proxy' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑管理外部代理。' }, 403);
        const body = await readJson(req);
        if (typeof body.enabled !== 'boolean') return json(res, { error: '无效的外部代理设置。' }, 400);
        if (body.enabled && !auth.settings.password) return json(res, { error: '请先设置访问密码。' }, 400);
        if (body.enabled && body.authorized !== true) return json(res, { error: '请先确认外部代理安全提示。' }, 400);
        let next = { enabled: false, origin: proxyConfig.origin, port: proxyConfig.port };
        if (body.enabled) {
          try { next = { enabled: true, origin: normalizeProxyOrigin(body.origin), port: normalizeProxyPort(body.port) }; }
          catch (error) { return json(res, { error: error.message }, 400); }
          if (next.port === server.address().port) return json(res, { error: '外部代理端口不能与网关端口相同。' }, 400);
        }
        if (proxyChanging) return json(res, { error: '正在切换，请稍候。' }, 409);
        if (body.enabled === proxyActive && (!body.enabled || next.origin === proxyConfig.origin && next.port === proxyConfig.port)) return json(res, { ok: true, proxy: proxyStatus() });
        proxyChanging = true; proxyError = '';
        res.once('finish', () => setTimeout(() => void changeProxy(next), 100));
        return json(res, { accepted: true }, 202);
      }
      if (url.pathname === '/api/shutdown' && req.method === 'POST') {
        if (!local || !session.local) return json(res, { error: '请在主电脑关闭网关' }, 403);
        json(res, { ok: true }); setImmediate(() => void stop()); return;
      }
      if (url.pathname === '/api/client-state' && req.method === 'GET') {
        const client = clients.get(url.searchParams.get('clientId'));
        if (!client || client.sessionId !== session.id || client.external !== external) return json(res, { expired: true }, 410);
        return json(res, { ready: bridge.state === 'ready' });
      }
      if (url.pathname === '/api/events') {
        const client = requireClient(url.searchParams.get('clientId'), session);
        if (client.external !== external) return json(res, { error: 'Invalid client transport' }, 403);
        if (client.socket) return json(res, { error: '网页已使用实时连接。' }, 409);
        clearTimeout(client.timer);
        client.stream?.destroy(); client.stream = null;
        client.response?.end();
        client.response = res;
        client.connections = 1;
        const compressed = contentEncoding(req.headers['accept-encoding'], true, ['gzip']) === 'gzip';
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
          Vary: 'Accept-Encoding', ...(compressed ? { 'Content-Encoding': 'gzip' } : {}) });
        res.flushHeaders(); req.socket.setNoDelay(true);
        if (compressed) {
          const stream = createGzip({ level: 1, flush: constants.Z_SYNC_FLUSH }); client.stream = stream;
          stream.on('error', () => res.destroy()); stream.pipe(res);
          res.once('close', () => stream.destroy());
        }
        attach(client, url);
        req.on('close', () => { if (client.response === res) { client.response = null; client.connections = 0; client.stream?.destroy(); client.stream = null; client.timer = setTimeout(() => dispose(client.id), clientResumeMs); } });
        return;
      }
      if (url.pathname === '/api/native' && req.method === 'POST') {
        const body = await readJson(req); const client = requireClient(body.clientId, session);
        const started = performance.now();
        const result = await native(body, client);
        res.setHeader('Server-Timing', `bridge;dur=${(performance.now() - started).toFixed(1)}`);
        const data = Buffer.from(JSON.stringify({ result }));
        const value = await pack(data, data.length >= 1024 ? contentEncoding(req.headers['accept-encoding']) : 'identity');
        res.writeHead(200, { 'Content-Type': mime['.json'], 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', 'Content-Length': value.data.length,
          ...(value.encoding !== 'identity' ? { 'Content-Encoding': value.encoding } : {}) });
        return res.end(value.data);
      }
      if (url.pathname === '/api/recent-conversation' && req.method === 'POST') {
        const body = await readJson(req); requireClient(body.clientId, session);
        const value = await rememberRecentConversation(body.conversation);
        return json(res, { ok: true, conversation: value });
      }
      if (url.pathname === '/api/client-close' && req.method === 'POST') {
        const body = await readJson(req); requireClient(body.clientId, session);
        dispose(body.clientId); return json(res, { ok: true });
      }
      if (url.pathname === '/api/upload' && req.method === 'POST') {
        const client = requireClient(url.searchParams.get('clientId'), session);
        if (bridge.state !== 'ready') throw new Error('Codex 尚未连接');
        const name = path.basename(url.searchParams.get('name') || 'attachment').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 160) || 'attachment';
        const directory = path.join(dataRoot, 'attachments', client.id);
        fs.mkdirSync(directory, { recursive: true });
        const file = path.join(directory, `${crypto.randomUUID()}-${name}`);
        const data = await readBody(req, 100 * 1024 * 1024); fs.writeFileSync(file, data);
        return json(res, { path: file, name, bytes: data.length });
      }
      if (url.pathname.startsWith('/codex/')) {
        if (bridge.state !== 'ready') { res.writeHead(302, { Location: '/' }); return res.end(); }
        if (bridge.snapshot.version && bridge.snapshot.version !== app.version) return json(res, { error: `运行中的 App (${bridge.snapshot.version}) 与界面资源 (${app.version}) 版本不同。请完成 App 更新后重连。` }, 409);
        let relative = decodeURIComponent(url.pathname.slice('/codex/'.length)) || 'index.html';
        const versioned = /^_v\/([^/]+)\/(.*)$/.exec(relative);
        if (versioned) {
          if (versioned[1] !== app.fingerprint) return json(res, { error: 'App 资源已更新，请重新打开工作区。' }, 409);
          relative = versioned[2] || 'index.html';
          const cachePath = /^_cache\/([a-f0-9]{1,24})\/(.*)$/.exec(relative);
          if (cachePath) relative = cachePath[2] || 'index.html';
        }
        if (relative.includes('\\') || relative.split('/').some(p => p === '..' || p === '.')) return json(res, { error: 'Unsafe resource path' }, 403);
        const entry = `webview/${relative}`;
        if (!archive.entry(entry)) return json(res, { error: '资源不存在' }, 404);
        if (relative.endsWith('.html')) {
          const measureStartup = url.searchParams.get('c2w-timing') === '1';
          // Relay the signed URL only over the existing HTTPS external entry.
          const pageProfile = profile;
          const dotChunk = relative === 'index.html' && external && url.protocol === 'https:' ? profile.dot : null;
          const dotRelay = Boolean(dotChunk);
          const readAt = measureStartup ? performance.now() : 0;
          let data = await archive.readAsync(entry);
          if (pageProfile !== profile) return json(res, { error: 'App 资源已更新，请重新打开工作区。' }, 409);
          const archiveMs = measureStartup ? performance.now() - readAt : 0;
          const id = crypto.randomUUID();
          const metrics = { requests: 0, lastQueueMs: 0, lastBridgeMs: 0, lastBrowserQueueMs: 0 };
          if (measureStartup) metrics.startup = { desktopCalls: 0, coalescedBatches: 0, gatewayQueueTotalMs: 0, gatewayQueueMaxMs: 0, desktopTotalMs: 0, desktopMaxMs: 0 };
          const client = { id, sessionId: session.id, external, createdAt: performance.now(), response: null, pending: 0, pendingBytes: 0,
            portQueues: new Map(), everConnected: false, history: history.create(), metrics, dotRelay, timer: setTimeout(() => dispose(id), 60000) };
          clients.set(id, client);
          const recent = recentConversation;
          const route = relative === 'index.html' && !url.searchParams.has('initialRoute') ? recentInitialRoute(recent, app.fingerprint, profile.initialRoute) : null;
          const snapshot = await bridge.request('bootstrap', route ? [recent.conversationId] : []);
          if (pageProfile !== profile) { dispose(id); return json(res, { error: 'App 资源已更新，请重新打开工作区。' }, 409); }
          const bootstrapMs = measureStartup ? performance.now() - client.createdAt : 0;
          const pdfPanel = relative === 'index.html' && profile.pdfPanel;
          const config = JSON.stringify({ clientId: id, csrf: session.csrf, snapshot, appVersion: app.version, recentConversation: recent,
            documentModule: '/document-transfer.js?v=' + version, workbookModule: '/workbook.js?v=' + version, pdfRanges: Boolean(pdfPanel),
            ...(profile.batchUntilComposer ? { startupBatchUntilComposer: true } : {}),
            ...(profile.sideChunks ? { sideChatCoreChunks: profile.sideChunks } : {}),
            ...(profile.tabChunks ? { sideChatTabChunks: profile.tabChunks } : {}),
            ...(profile.sideBindings ? { sideChatBindings: profile.sideBindings } : {}),
            ...(dotRelay ? { dotRelay: true } : {}) }).replaceAll('<', '\\u003c');
          let html = data.toString('utf8').replace(/<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/gi, '');
          if (relative === 'index.html') {
            html = workspaceViewport(html).replace(/<link\b[^>]*\brel=["']manifest["'][^>]*>/gi, '').replace('</head>', pwaHead + '</head>');
          }
          const initialRoute = route && snapshot.knownRecentThread === true && !/<meta\b[^>]*\bname\s*=\s*["']initial-route["']/i.test(html)
            ? `<meta name="initial-route" content="${route}">` : '';
          const base = `/codex/_v/${encodeURIComponent(app.fingerprint)}/_cache/${cacheVersion}/`;
          const treeChunk = profile.tree;
          const themeChunk = relative === 'index.html' ? profile.theme : null;
          const imports = { ...(treeChunk ? fileTreeImports(base, treeChunk) : {}),
            ...(themeChunk && themeChunk !== dotChunk ? workspaceThemeImports(base, themeChunk) : {}),
            ...(dotRelay ? dotSocketImports(base, dotChunk) : {}) };
          if (pdfPanel) for (const prefix of ['/', '/codex/', base]) {
            imports[prefix + pdfPanel] = '/' + pdfPanel + '?c2w=' + pdfVariant;
          }
          // The Desktop loader also creates a modulepreload link from this
          // meta tag after load. A link does not consult the import map.
          if (themeChunk || dotChunk) {
            html = html.replace(/<meta\b[^>]*\bname=["']codex-primary-runtime-preload["'][^>]*>/i, tag =>
              tag.replace(/\bcontent=(["'])(\/?assets\/async\/\d+\.[a-f\d]+\.js)\1/i, (match, quote, file) => {
                const mapped = imports[file.startsWith('/') ? file : '/' + file];
                return mapped ? 'content=' + quote + mapped + quote : match;
              }));
          }
          const importMap = Object.keys(imports).length ? `<script type="importmap">${JSON.stringify({ imports })}</script>` : '';
          const preloads = relative === 'index.html' ? profile.preloads : [];
          const preloadMarkup = preloadTags(preloads.map(file => imports['/' + file]?.slice(1) ?? file));
          const dotScript = dotRelay ? `<script src="/dot-socket.js?v=${version}&c=${cacheVersion}"></script>` : '';
          html = html.replace('<head>', `<head>${initialRoute}<base href="${base}">${preloadMarkup}${importMap}<link rel="icon" type="image/svg+xml" href="/favicon.svg"><script>window.__C2W_CONFIG__=${config};</script>${dotScript}<script src="/touch-focus.js?v=${version}&c=${cacheVersion}"></script><script src="/mobile-composer.js?v=${version}&c=${cacheVersion}"></script><script src="/side-chat-sync.js?v=${version}&c=${cacheVersion}"></script><script src="/bridge.js?v=${version}&c=${cacheVersion}"></script><link rel="stylesheet" href="/mobile.css?v=${version}&c=${cacheVersion}">`);
          data = Buffer.from(html);
          const packAt = measureStartup ? performance.now() : 0;
          const value = await pack(data, contentEncoding(req.headers['accept-encoding']));
          const startupHeaders = measureStartup ? { 'Server-Timing': `archive;dur=${archiveMs.toFixed(1)}, bootstrap;dur=${bootstrapMs.toFixed(1)}, html-pack;dur=${(performance.now() - packAt).toFixed(1)}` } : {};
          res.writeHead(200, { 'Content-Type': mime['.html'], 'Cache-Control': 'no-store', 'Content-Length': value.data.length,
            ...startupHeaders, Vary: 'Accept-Encoding', ...(value.encoding !== 'identity' ? { 'Content-Encoding': value.encoding } : {}) });
          return res.end(value.data);
        }
        const encoding = contentEncoding(req.headers['accept-encoding'], compressibleAsset.test(relative));
        const value = await assets.get(`${app.fingerprint}:${entry}`, () => archive.readAsync(entry), encoding);
        return sendResource(req, res, value, mime[path.extname(relative)] || 'application/octet-stream', versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache');
      }
      return json(res, { error: 'Not found' }, 404);
    } catch (error) { if (!res.headersSent) json(res, { error: error.message }, 500); else res.destroy(); }
  }
  const server = http.createServer((req, res) => void handleRequest(req, res, false));
  const proxyServer = http.createServer((req, res) => void handleRequest(req, res, true));
  function handleUpgrade(req, socket, head, external = false) {
    try {
      const { url } = access(req, external);
      const session = auth.getSession(req, url.origin);
      const dotSocket = url.pathname === dotSocketRoute;
      const protocol = `${dotSocket ? 'c2w-dot-v1' : 'c2w-v1'}.${session?.csrf}`;
      const protocols = (req.headers['sec-websocket-protocol'] || '').split(',').map(value => value.trim());
      if ((!dotSocket && url.pathname !== '/api/socket') || !session || req.headers.origin !== url.origin || !protocols.includes(protocol)) throw new Error('Unauthorized socket');
      const client = requireClient(url.searchParams.get('clientId'), session);
      if (dotSocket) {
        if (!client.dotRelay || client.external !== external || bridge.state !== 'ready' || !dotRelays.canAttach(client.id)) throw new Error('Unauthorized Dot relay');
        const peer = upgradeSocket(req, socket, head, protocol);
        if (peer) dotRelays.attach(client.id, peer, () => clients.get(client.id) === client && auth.getSession(req, url.origin) === session);
        return;
      }
      // A device can return on a new network while the old TCP connection is
      // still open here. Only its authenticated page can replace that socket.
      const previous = client.socket;
      const replacesOwnSocket = previous && client.resumeKey && protocols.includes('c2w-resume.' + client.resumeKey);
      if (client.external !== external || (client.connections && !replacesOwnSocket)) throw new Error('Client already connected');
      const peer = upgradeSocket(req, socket, head, protocol, url.searchParams.get('compression') === 'gzip');
      if (!peer) return;
      client.resumeKey ||= crypto.randomBytes(24).toString('hex');
      clearTimeout(client.timer); client.connections = 1; client.socket = peer;
      previous?.close();
      peer.on('message', text => {
        if (client.socket !== peer) return;
        let body;
        try {
          body = JSON.parse(text);
          if (auth.getSession(req, url.origin) !== session) throw new Error('Session expired');
          if (body?.type === 'probe') { peer.send({ type: 'probe-ok' }); return; }
          if (!body || !Number.isSafeInteger(body.id) || body.id < 1 || body.id <= (client.lastRequestId || 0)) throw new Error('Invalid request');
          client.lastRequestId = body.id;
        } catch { peer.close(1008); return; }
        void native(body, client, Buffer.byteLength(text), true).then(
          result => push(client, { type: 'result', id: body.id, result }),
          error => push(client, { type: 'result', id: body.id, error: error.message }));
      });
      peer.on('close', () => {
        if (!clients.has(client.id) || client.socket !== peer) return;
        client.socket = null; client.connections = 0;
        client.timer = setTimeout(() => dispose(client.id), clientResumeMs);
      });
      attach(client, url);
    } catch { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  }
  server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head, false));
  proxyServer.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head, true));
  const heartbeat = setInterval(() => {
    documents.sweep();
    disconnectInvalidSessions();
    for (const client of clients.values()) if (client.response && !client.response.destroyed) (client.stream || client.response).write(': heartbeat\n\n');
  }, 15000);
  const reconnect = setInterval(() => { if (['disconnected', 'needs-setup'].includes(bridge.state)) void connect().catch(error => bridge.log('error', error.message)); }, 10000);
  for (const httpServer of [server, proxyServer]) { httpServer.requestTimeout = 120000; httpServer.keepAliveTimeout = 65000; }
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, listenHost, resolve); });
  const listenProxy = proxyPort => new Promise((resolve, reject) => {
    const fail = error => { proxyServer.removeListener('listening', success); reject(error); };
    const success = () => { proxyServer.removeListener('error', fail); resolve(); };
    proxyServer.once('error', fail); proxyServer.once('listening', success); proxyServer.listen(proxyPort, '127.0.0.1');
  });
  if (proxyConfig.enabled) {
    if (proxyConfig.port === server.address().port) proxyError = '外部代理配置未启用：端口与网关相同。';
    else {
      try { await listenProxy(proxyConfig.port); proxyActive = true; }
      catch (error) { proxyError = `外部代理启动失败：${error.message}`; }
    }
  }
  fs.mkdirSync(path.dirname(metadataFile), { recursive: true });
  gatewayMetadata = { pid: process.pid, port: server.address().port, startedAt: new Date().toISOString(), cacheVersion };
  fs.writeFileSync(metadataFile, JSON.stringify(gatewayMetadata));
  void warmAssets();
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
      await listen(enabled ? '::' : '127.0.0.1');
      lan = enabled; auth.setLan(enabled);
    } catch (error) {
      networkError = `设备访问切换失败：${error.message}`;
      bridge.log('error', networkError);
      await listen(previous ? '::' : '127.0.0.1').catch(error => bridge.log('error', error.message));
    } finally { networkChanging = false; }
  }
  async function changeProxy(next) {
    const previous = { ...proxyConfig, enabled: proxyActive };
    for (const [id, client] of [...clients]) if (client.external) dispose(id);
    if (proxyServer.listening) {
      proxyServer.closeAllConnections();
      await new Promise(resolve => proxyServer.close(resolve));
    }
    proxyActive = false;
    try {
      if (next.enabled) await listenProxy(next.port);
      proxyConfig = next; proxyActive = next.enabled; auth.setProxy(next);
    } catch (error) {
      proxyError = `外部代理切换失败：${error.message}`;
      bridge.log('error', proxyError);
      proxyConfig = previous;
      if (previous.enabled) {
        try { await listenProxy(previous.port); proxyActive = true; }
        catch (restoreError) { bridge.log('error', `外部代理恢复失败：${restoreError.message}`); }
      }
    } finally { proxyChanging = false; }
  }
  async function stop() {
    if (stopping) return; stopping = true;
    clearInterval(heartbeat); clearInterval(reconnect);
    for (const id of [...clients.keys()]) dispose(id);
    await bridge.stop();
    await recentConversationWrite.catch(() => {});
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    if (proxyServer.listening) { proxyServer.closeAllConnections(); await new Promise(resolve => proxyServer.close(resolve)); }
    archive.close();
    options.onStop?.();
  }
  return { server, proxyServer, bridge, get app() { return app; }, auth, stop, address: `http://127.0.0.1:${server.address().port}` };
}
