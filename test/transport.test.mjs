import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { startGateway } from '../src/server.mjs';
import { Auth } from '../src/auth.mjs';
import { PROJECT_ROOT } from '../src/paths.mjs';
import { dotSocketAsset } from '../src/dot-socket.mjs';
import { themeVariant } from '../src/workspace-theme.mjs';
import { themeFixture } from './helpers/theme-fixture.mjs';
import { writeAsar } from './helpers/asar-fixture.mjs';
import { connectSocket } from './helpers/socket-client.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i = 0; i < 100; i++) { const value = fn(); if (value) return value; await wait(10); } throw new Error('Condition timed out'); }
async function availablePort() { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port; }
class Bridge extends EventEmitter {
  constructor() { super(); this.state = 'ready'; this.snapshot = {}; this.diagnostics = []; this.received = []; this.ports = new Map(); this.managers = []; this.workers = new Map(); this.sideChats = []; this.batchInvocations = []; }
  async connect() {}
  log() {}
  async stop() {}
  closeClient(id) { for (const [port, owner] of this.ports) if (owner === id) this.ports.delete(port); }
  async request(operation, args = []) {
    const [client, port, data] = args;
    if (operation === 'bootstrap') return { version: 'fixture', methods: [], synchronousGetters: [], shared: {} };
    if (operation === 'connect') {
      await (this.connectGate?.port === port ? this.connectGate.ready : wait(30));
      this.ports.set(port, client);
      return true;
    }
    if (operation === 'connectManager') { const [, managerPort, hostId, generation] = args; this.ports.set(managerPort, client); this.managers.push({ client, port: managerPort, hostId, generation }); return true; }
    if (operation === 'subscribeWorker') { this.workers.set(port, client); return true; }
    if (operation === 'unsubscribeWorker') { if (this.workers.get(port) === client) this.workers.delete(port); return true; }
    if (operation === 'applySideChatState') { this.sideChats.push({ client, state: port }); return true; }
    if (operation === 'send') {
      if (this.ports.get(port) !== client) throw new Error('Port owner mismatch');
      this.received.push(data); return true;
    }
    if (operation === 'sendBatch' || operation === 'sendStartupBatches') {
      if (this.ports.get(port) !== client) throw new Error('Port owner mismatch');
      const batches = operation === 'sendStartupBatches' ? data : [data];
      this.batchInvocations.push(batches.length);
      this.received.push(...batches.flat());
      return operation === 'sendStartupBatches' ? { sent: batches.length } : true;
    }
    if (operation === 'call') { await wait(200); return 'slow getter'; }
    return true;
  }
}

test('real-time transport authenticates upgrade, isolates clients and preserves pipelined port order', async t => {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'transport-'));
  const asarPath = path.join(dir, 'app.asar');
  writeAsar(asarPath, { 'webview/index.html': '<html><head></head><body>fixture</body></html>',
    'webview/assets/style.css': 'body{color:red}', 'webview/assets/async/1fb245946cf5.css': 'body{color:green}',
    'webview/assets/123456.abcdef1234.js': 'globalThis.fixtureAsset=true;' });
  const bridge = new Bridge();
  const gateway = await startGateway({ port: 0, bridge, clientResumeMs: 100, settingsFile: path.join(dir, 'settings.json'), metadataFile: path.join(dir, 'gateway.json'), app: { asarPath, version: 'fixture', fingerprint: 'fixture-hash' } });
  const peers = [];
  t.after(async () => {
    peers.forEach(peer => peer.close()); await gateway.stop();
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function page(query = '') {
    const root = await fetch(gateway.address);
    const cookie = root.headers.get('set-cookie').split(';')[0];
    const response = await fetch(`${gateway.address}/codex/index.html${query}`, { headers: { cookie } });
    const html = await response.text();
    const cfg = JSON.parse(/window\.__C2W_CONFIG__=(.*?);<\/script>/.exec(html)[1]);
    return { cfg, cookie, html, timing: response.headers.get('server-timing') };
  }
  const a = await page('?c2w-timing=1'), b = await page();
  assert.match(a.timing, /^archive;dur=[\d.]+, bootstrap;dur=[\d.]+, html-pack;dur=[\d.]+$/);
  assert.equal(b.timing, null);
  assert.ok(a.html.includes('/codex/_v/fixture-hash/'));
  assert.match(a.html, /touch-focus\.js\?v=/);
  assert.match(a.html, /mobile-composer\.js\?v=/);
  assert.match(a.html, /<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">/);
  assert.match(a.html, /side-chat-sync\.js\?v=/);
  assert.equal(a.cfg.dotRelay, undefined);
  assert.notEqual(a.cfg.clientId, b.cfg.clientId);
  const url = `${gateway.address}/api/socket?clientId=${a.cfg.clientId}&compression=gzip`;
  const headers = { Cookie: a.cookie, Origin: gateway.address, 'Sec-WebSocket-Protocol': `c2w-v1.${a.cfg.csrf}` };
  for (const overrides of [{ Cookie: '' }, { Origin: 'http://evil.example' }, { Origin: '' }, { 'Sec-WebSocket-Protocol': 'c2w-v1.wrong' }]) {
    assert.equal((await connectSocket(url, { ...headers, ...overrides })).status, 403);
  }
  assert.equal((await connectSocket(url, { ...headers, Cookie: b.cookie, 'Sec-WebSocket-Protocol': `c2w-v1.${b.cfg.csrf}` })).status, 403);
  const peer = await connectSocket(url, headers); peers.push(peer); assert.equal(peer.status, 101);
  const firstHello = await until(() => peer.messages.find(value => value.type === 'connected'));
  assert.equal((await connectSocket(url, headers)).status, 403);
  assert.equal((await connectSocket(url, { ...headers, 'Sec-WebSocket-Protocol': headers['Sec-WebSocket-Protocol'] + ', c2w-resume.invalid' })).status, 403);
  const port = '12345678-1234-1234-1234-123456789abc';
  peer.send({ id: 1, operation: 'call', method: 'readSlow', args: [] });
  peer.send({ id: 2, operation: 'connect', portId: port });
  for (let i = 0; i < 20; i++) peer.send({ id: i + 3, operation: 'send', portId: port, data: i });
  await until(() => bridge.received.length === 20);
  assert.deepEqual(bridge.received, Array.from({ length: 20 }, (_, i) => i));
  assert.equal(peer.messages.some(value => value.id === 1), false, 'an unrelated slow call must not block outgoing port messages');
  await until(() => peer.messages.some(value => value.id === 22));
  const diagnosis = await (await fetch(gateway.address + '/api/status', { headers: { cookie: a.cookie } })).json();
  const timed = diagnosis.performance.filter(client => client.startup);
  assert.equal(timed.length, 1);
  assert.ok(timed[0].startup.desktopCalls >= 21);
  assert.ok(timed[0].startup.gatewayQueueTotalMs >= timed[0].startup.gatewayQueueMaxMs);
  const managerPort = '87654321-4321-4321-4321-cba987654321';
  peer.send({ id: 23, operation: 'connect-manager', portId: managerPort, hostId: 'fixture-host', generation: 7 });
  await until(() => bridge.managers.length === 1);
  assert.deepEqual(bridge.managers[0], { client: a.cfg.clientId, port: managerPort, hostId: 'fixture-host', generation: 7 });
  peer.send({ id: 24, operation: 'subscribe-worker', workerId: 'fixture-worker' });
  await until(() => bridge.workers.get('fixture-worker') === a.cfg.clientId);
  peer.send({ id: 25, operation: 'unsubscribe-worker', workerId: 'fixture-worker' });
  await until(() => !bridge.workers.has('fixture-worker'));
  peer.send({ id: 26, operation: '__proto__' });
  assert.match((await until(() => peer.messages.find(value => value.id === 26))).error, /Unsupported/);
  bridge.emit('event', { type: 'event', clientId: a.cfg.clientId, text: 'compressed state'.repeat(2000) });
  assert.equal((await until(() => peer.messages.find(value => value.text))).text.length, 32000);
  const other = await connectSocket(`${gateway.address}/api/socket?clientId=${b.cfg.clientId}`, { Cookie: b.cookie, Origin: gateway.address, 'Sec-WebSocket-Protocol': `c2w-v1.${b.cfg.csrf}` }); peers.push(other);
  other.send({ id: 1, operation: 'send', portId: port, data: 'stolen' });
  assert.match((await until(() => other.messages.find(value => value.id === 1))).error, /owner/);
  assert.equal(bridge.received.includes('stolen'), false);
  const sideChat = { schema: 1, parent: { routeKind: 'local-thread', conversationId: 'parent', hostId: null },
    tabs: [{ type: 'side-conversation', key: 'local:local:child', tabId: 'sidechat:child', title: 'Side chat', tabKind: null, durableRoute: null,
      content: { kind: 'side-conversation', clientThreadId: 'client-child', conversationId: 'child', hostId: 'local', persistent: false, durable: null, target: 'right' } }],
    activeKey: 'local:local:child', open: true };
  peer.send({ id: 27, operation: 'side-chat-state', state: sideChat });
  await until(() => bridge.sideChats.length === 1);
  assert.deepEqual(bridge.sideChats[0], { client: a.cfg.clientId, state: sideChat });
  assert.deepEqual((await until(() => other.messages.find(value => value.type === 'side-chat-state'))).state, sideChat);
  const c = await page();
  const late = await connectSocket(`${gateway.address}/api/socket?clientId=${c.cfg.clientId}`, { Cookie: c.cookie, Origin: gateway.address, 'Sec-WebSocket-Protocol': `c2w-v1.${c.cfg.csrf}` }); peers.push(late);
  assert.deepEqual((await until(() => late.messages.find(value => value.type === 'side-chat-state'))).state, sideChat);
  other.send({ id: 2, operation: 'side-chat-state', state: { ...sideChat, activeKey: 'missing' } });
  assert.match((await until(() => other.messages.find(value => value.id === 2))).error, /missing/);
  const assetUrl = `${gateway.address}/codex/_v/fixture-hash/assets/style.css`;
  const resource = await fetch(assetUrl, { headers: { Cookie: a.cookie } });
  assert.match(resource.headers.get('cache-control'), /immutable/);
  assert.equal(await resource.text(), 'body{color:red}');
  assert.equal((await fetch(assetUrl, { headers: { Cookie: a.cookie, 'If-None-Match': resource.headers.get('etag') } })).status, 304);
  assert.equal((await fetch(assetUrl)).status, 401, 'private asset validators cannot bypass authentication');
  assert.equal((await fetch(assetUrl.replace('fixture-hash', 'old-hash'), { headers: { Cookie: a.cookie } })).status, 409);
  const rootAssetUrl = `${gateway.address}/assets/123456.abcdef1234.js`;
  const rootAsset = await fetch(rootAssetUrl, { headers: { Cookie: a.cookie } });
  assert.equal(rootAsset.status, 200);
  assert.equal(await rootAsset.text(), 'globalThis.fixtureAsset=true;');
  assert.match(rootAsset.headers.get('cache-control'), /immutable/);
  const stylesheet = await fetch(`${gateway.address}/assets/async/1fb245946cf5.css`, { headers: { Cookie: a.cookie } });
  assert.match(stylesheet.headers.get('cache-control'), /immutable/);
  assert.equal(await stylesheet.text(), 'body{color:green}');
  const unversioned = await fetch(`${gateway.address}/assets/style.css`, { headers: { Cookie: a.cookie } });
  assert.match(unversioned.headers.get('cache-control'), /no-cache/);
  assert.equal((await fetch(rootAssetUrl)).status, 401, 'root asset compatibility route remains private');
  assert.equal((await fetch(`${gateway.address}/assets/%5c..%5cpackage.json`, { headers: { Cookie: a.cookie } })).status, 403);
  assert.equal(bridge.ports.has(port), true, 'a disconnected mobile client keeps its native ports during the resume window');
  const priorCursor = Math.max(...peer.messages.map(m => m.seq || 0));
  const takeover = { ...headers, 'Sec-WebSocket-Protocol': headers['Sec-WebSocket-Protocol'] + ', c2w-resume.' + firstHello.resumeKey };
  assert.equal((await connectSocket(url, { ...takeover, Cookie: b.cookie })).status, 403);
  const resumed = await connectSocket(url + '&after=' + priorCursor, takeover); peers.push(resumed); assert.equal(resumed.status, 101);
  assert.equal((await until(() => resumed.messages.find(value => value.type === 'connected'))).reload, false, 'an idle disconnect can resume without rebuilding UI state');
  resumed.send({ id: 28, operation: 'send', portId: port, data: 'resumed' });
  await until(() => bridge.received.includes('resumed'));
  const delivered = await until(() => resumed.messages.find(m => m.id === 28));
  assert.equal(bridge.received.filter(value => value === 'resumed').length, 1, 'resume continues with a new request id and never replays an old write');
  resumed.close();
  await wait(20);
  bridge.emit('event', { type: 'event', clientId: a.cfg.clientId, channel: 'missed-while-offline', args: [], ports: [] });
  const stale = await connectSocket(url + '&after=' + delivered.seq, headers); peers.push(stale); assert.equal(stale.status, 101);
  const recovered = await until(() => stale.messages.find(value => value.type === 'connected'));
  assert.equal(recovered.reload, false);
  assert.equal(recovered.accepted, 28);
  assert.deepEqual(stale.messages.map(m => m.channel || m.type), ['missed-while-offline', 'connected']);
  stale.close();
  await until(() => !bridge.ports.has(port));
  assert.equal((await connectSocket(url, headers)).status, 403, 'the resumable client expires after its bounded retention window');
  assert.equal((await fetch(gateway.address + '/api/client-state?clientId=' + a.cfg.clientId, {headers:{cookie:a.cookie}})).status, 410);

  const startup = await page('?c2w-timing=1');
  const startupPeer = await connectSocket(`${gateway.address}/api/socket?clientId=${startup.cfg.clientId}`, {
    Cookie: startup.cookie, Origin: gateway.address, 'Sec-WebSocket-Protocol': `c2w-v1.${startup.cfg.csrf}`,
  });
  peers.push(startupPeer);
  const startupPort = '02345678-1234-1234-1234-123456789abc';
  const connectGate = Promise.withResolvers();
  bridge.connectGate = { port: startupPort, ready: connectGate.promise };
  const beforeStartup = bridge.received.length;
  startupPeer.send({ id: 1, operation: 'connect', portId: startupPort });
  for (let sequence = 0; sequence < 6; sequence++) {
    startupPeer.send({ id: sequence + 2, operation: 'send-batch', portId: startupPort, data: [sequence], startupBatch: sequence !== 2 });
  }
  startupPeer.send({ type: 'probe' });
  try { await until(() => startupPeer.messages.some(value => value.type === 'probe-ok')); }
  finally { connectGate.resolve(); bridge.connectGate = null; }
  await until(() => startupPeer.messages.some(value => value.id === 7));
  assert.deepEqual(bridge.batchInvocations, [2, 1, 3]);
  assert.deepEqual(bridge.received.slice(beforeStartup), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(startupPeer.messages.filter(value => value.type === 'result').map(value => [value.id, value.result]),
    Array.from({ length: 7 }, (_, i) => [i + 1, true]));
  const startupStats = await (await fetch(gateway.address + '/api/status', { headers: { cookie: startup.cookie } })).json();
  assert.ok(startupStats.performance.some(client => client.startup?.desktopCalls === 4 && client.startup.coalescedBatches === 3));
});

function externalRequest(proxyPort) {
  return (pathname, { method = 'GET', headers = {}, body = '' } = {}) => new Promise((resolve, reject) => {
    // The restart test reuses the port, not the old gateway's keep-alive sockets.
    const req = http.request({ hostname: '127.0.0.1', port: proxyPort, path: pathname, method, agent: false,
      headers: { Host: 'external.example:60237', ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject); if (body) req.write(body); req.end();
  });
}

test('remembered HTTPS devices restore only at entry, survive restart and can be revoked separately', async t => {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'remember-'));
  let gateway;
  t.after(async () => {
    await gateway?.stop();
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const asarPath = path.join(dir, 'app.asar'), settings = path.join(dir, 'settings.json');
  writeAsar(asarPath, { 'webview/index.html': '<html><head></head><body>fixture</body></html>' });
  const password = 'fixture-proxy-password', origin = 'https://external.example:60237', port = await availablePort();
  const setup = new Auth(settings);
  setup.setPassword(password);
  setup.setProxy({ enabled: true, origin, port });
  const start = () => startGateway({ port: 0, dataRoot: dir, bridge: new Bridge(), app: { asarPath, version: 'fixture', fingerprint: 'fixture' } });
  const request = externalRequest(port);
  const post = (pathname, body, headers = {}) => request(pathname, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers } });
  const get = (pathname, cookie) => request(pathname, { headers: { Cookie: cookie } });
  const login = (deviceName, headers = {}) => post('/api/login', { password, remember: true, deviceName }, { Origin: origin, ...headers });
  const value = cookie => cookie.split(';')[0];
  gateway = await start();
  const page = await request('/?launch=pwa');
  assert.match(page.body, /id="remember-option">/);
  assert.doesNotMatch(page.body, /<input[^>]*id="remember"[^>]*checked/);
  assert.equal((await post('/api/login', { password, remember: true })).status, 403);
  assert.equal((await login('tablet', { Origin: 'https://other.example' })).status, 403);
  assert.equal((await post('/api/login', { password: 'invalid', remember: true }, { Origin: origin })).status, 401);
  assert.equal((await login('x'.repeat(41))).status, 400);
  assert.equal(gateway.auth.listDevices().length, 0);
  const ordinary = await post('/api/login', { password }, { Origin: origin });
  assert.equal(ordinary.headers['set-cookie'].length, 1);
  const first = await login('tablet');
  assert.equal(first.status, 200);
  const [short, long] = first.headers['set-cookie'];
  assert.match(short, /^c2w_session=.*Max-Age=86400; Secure$/);
  assert.match(long, /^__Host-c2w_device=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure$/);
  const token = value(long), both = value(short) + '; ' + token;
  const second = (await login('phone')).headers['set-cookie'].map(value).join('; ');
  const raw = fs.readFileSync(settings, 'utf8');
  for (const secret of [password, token.split('=')[1], value(short).split('=')[1]]) assert.equal(raw.includes(secret), false);
  await gateway.stop();
  gateway = await start();
  assert.equal((await get('/api/pwa-session', value(ordinary.headers['set-cookie'][0]))).status, 401);
  assert.equal((await get('/api/pwa-session', value(short))).status, 401);
  assert.equal((await get('/api/pwa-session', '__Host-c2w_device=' + '0'.repeat(64))).status, 401);
  assert.equal((await get('/api/status', both)).status, 401);
  assert.equal((await post('/api/connect', {}, { Cookie: token, Origin: origin })).status, 401);
  const restored = await get('/api/pwa-session', both);
  assert.equal(restored.status, 204);
  assert.equal(restored.headers['set-cookie'].length, 1);
  const renewed = value(restored.headers['set-cookie'][0]);
  assert.match(renewed, /^c2w_session=/);
  assert.notEqual(renewed, value(short));
  assert.equal(value((await get('/?launch=pwa', token)).headers['set-cookie'][0]), renewed);
  assert.equal((await get('/?launch=pwa', renewed)).headers.location, '/codex/index.html');
  assert.equal(fs.readFileSync(settings, 'utf8'), raw, 'launch does not refresh or rewrite authorizations');
  const remote = JSON.parse((await get('/api/status', renewed)).body);
  assert.equal(remote.local, false);
  assert.equal(remote.remembered, true);
  assert.equal(remote.rememberedDevices, undefined);
  const owner = value((await fetch(gateway.address)).headers.get('set-cookie'));
  const state = await (await fetch(gateway.address + '/api/status', { headers: { Cookie: owner } })).json();
  assert.deepEqual(state.rememberedDevices.map(d => d.name), ['tablet', 'phone']);
  const device = state.rememberedDevices[0];
  assert.deepEqual(Object.keys(device).sort(), ['created', 'expires', 'id', 'name']);
  const revoke = '/api/devices/revoke', body = { id: device.id };
  assert.equal((await post(revoke, body, { Cookie: renewed, Origin: origin, 'X-C2W-CSRF': remote.csrf })).status, 403);
  const manage = (route, data, csrf) => fetch(gateway.address + route, { method: 'POST', body: JSON.stringify(data),
    headers: { Cookie: owner, 'Content-Type': 'application/json', 'X-C2W-CSRF': csrf } });
  assert.equal((await manage(revoke, body, 'wrong')).status, 403);
  assert.equal((await manage(revoke, body, state.csrf)).status, 200);
  assert.equal((await get('/api/status', renewed)).status, 401);
  assert.equal((await get('/api/pwa-session', both)).status, 401);
  const launch = await get('/?launch=pwa', second);
  assert.equal(launch.status, 302);
  const phone = value(launch.headers['set-cookie'][0]);
  const { csrf } = JSON.parse((await get('/api/status', phone)).body);
  assert.equal((await post('/api/logout', {}, { Origin: origin, Cookie: phone })).status, 403);
  const logout = await post('/api/logout', {}, { Origin: origin, Cookie: phone, 'X-C2W-CSRF': csrf });
  assert.equal(logout.status, 200);
  assert.equal(logout.headers['set-cookie'].length, 2);
  for (const cookie of logout.headers['set-cookie']) assert.match(cookie, /Max-Age=0/);
  assert.equal((await get('/api/pwa-session', second)).status, 401);
  assert.deepEqual(new Auth(settings).listDevices(), []);
  const last = (await login('tablet')).headers['set-cookie'].map(value).join('; ');
  assert.equal((await manage('/api/password', { password: 'new-fixture-password' }, state.csrf)).status, 200);
  assert.equal((await get('/api/pwa-session', last)).status, 401);
  assert.deepEqual(new Auth(settings).listDevices(), []);
});

test('remembered authorization never slides, crosses origins, or grants local access', t => {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'remember-expiry-'));
  t.after(() => {
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'settings.json'), origin = 'https://external.example:60237';
  const auth = new Auth(file), day = 86400000, start = Date.now();
  let now = start;
  t.mock.method(Date, 'now', () => now);
  auth.setPassword('fixture-password');
  const { cookie, device } = auth.remember({ headers: {} }, origin);
  const req = { headers: { cookie: cookie.split(';')[0] } };
  assert.throws(() => auth.createSession(true, device));
  assert.equal(auth.restoreDevice(req, 'https://external.example'), undefined);
  assert.equal(auth.restoreDevice(req, 'http://external.example:60237'), undefined);
  const session = auth.restoreDevice(req, origin);
  assert.equal(session.local, false);
  assert.equal(session.expires, start + day);
  const short = { headers: { cookie: auth.cookie(session, true).split(';')[0] } };
  assert.equal(auth.getSession(short, 'https://other.example'), null);
  now += day;
  assert.equal(auth.getSession(short, origin), null);
  assert.notEqual(auth.restoreDevice(req, origin).id, session.id);
  now = start + 30 * day - 5000;
  const last = auth.restoreDevice(req, origin);
  assert.equal(last.expires, start + 30 * day);
  assert.match(auth.cookie(last, true), /Max-Age=5;/);
  now += 5000;
  assert.equal(auth.getSession({ headers: { cookie: 'c2w_session=' + last.id } }, origin), null);
  assert.equal(auth.restoreDevice(req, origin), undefined);
  assert.deepEqual(new Auth(file).listDevices(), []);
});

test('external proxy listener authenticates HTTP and WebSocket clients without granting local trust', async t => {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'proxy-transport-'));
  const asarPath = path.join(dir, 'app.asar');
  const dotSocketChunk = 'assets/async/448563.6989a96064.js';
  const previousDotSocketChunk = 'assets/async/710843.f4148803f3.js';
  const fileTreeChunk = 'assets/async/231582.066d5ab801.js';
  const dotVariantAsset = dotSocketAsset(dotSocketChunk);
  const provider = 'export const fixture={BCjz:(function(e,t,n){class Client{getTopic(e){let t=this.topics.get(e);return t;}}class Transport{open(t){let n=new WebSocket(t);this.socket=n,n.addEventListener("open",()=>{});}}}),Gm6g:(function(e,t,n){})};' +
    'export const themes=' + themeFixture + ';';
  writeAsar(asarPath, { 'webview/index.html': `<html><head><meta content='width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-visual' name='viewport' /><meta name="codex-primary-runtime-preload" content="/${dotSocketChunk}"></head><body>fixture</body></html>`,
    'webview/assets/pdf.worker.min.abcdef0123.mjs': 'export const ready = true;',
    'webview/assets/document.bin': 'binary fixture',
    ['webview/' + dotSocketChunk]: provider, ['webview/' + previousDotSocketChunk]: provider,
    ['webview/' + fileTreeChunk]: 'fixture tree' });
  const settingsFile = path.join(dir, 'settings.json');
  new Auth(settingsFile).setPassword('fixture-proxy-password');
  const proxyPort = await availablePort();
  const proxyOrigin = 'https://external.example:60237';
  const bridge = new Bridge();
  const dotRequests = [];
  const requestNative = bridge.request.bind(bridge);
  bridge.request = (operation, args) => {
    if (['openDotSocket', 'sendDotSocket', 'closeDotSocket'].includes(operation)) {
      dotRequests.push({ operation, args }); return Promise.resolve(true);
    }
    return requestNative(operation, args);
  };
  const gateway = await startGateway({ port: 0, bridge, settingsFile, metadataFile: path.join(dir, 'gateway.json'),
    proxy: { enabled: true, origin: proxyOrigin, port: proxyPort }, app: { asarPath, version: 'fixture', fingerprint: '04d37431e2ee593292e3' } });
  const peers = [];
  t.after(async () => {
    peers.forEach(peer => peer.close()); await gateway.stop();
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const request = externalRequest(proxyPort);
  const manifestPage = await request('/manifest.webmanifest');
  assert.equal(manifestPage.status, 200);
  assert.match(manifestPage.headers['content-type'], /^application\/manifest\+json/);
  assert.equal(manifestPage.headers['set-cookie'], undefined);
  const manifest = JSON.parse(manifestPage.body);
  assert.equal(manifest.start_url, '/?launch=pwa');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.scope, '/');
  assert.deepEqual([...new Set(manifest.icons.map(icon => icon.sizes))], ['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const asset = await request(icon.src);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers['content-type'], 'image/png');
    assert.equal(asset.headers['set-cookie'], undefined);
  }
  const worker = await request('/sw.js');
  assert.equal(worker.status, 200);
  assert.match(worker.headers['cache-control'], /no-cache/);
  assert.equal((await request('/pwa/icon-1024.png')).status, 401);
  assert.equal((await request('/pwa/icon-192.png', { headers: { Host: 'another.invalid' } })).status, 403);
  const loginPage = await request(manifest.start_url);
  assert.equal(loginPage.status, 200);
  assert.match(loginPage.body, /id="login-form"/);
  assert.match(loginPage.body, /rel="manifest" href="\/manifest.webmanifest"/);
  assert.doesNotMatch(loginPage.body, /__C2W_CONFIG__/);
  const anonymousCheck = await request('/api/pwa-session');
  assert.equal(anonymousCheck.status, 401);
  assert.equal(anonymousCheck.headers['set-cookie'], undefined);
  assert.equal(anonymousCheck.headers['cache-control'], 'no-store');
  assert.equal((await request('/codex/index.html')).status, 302);
  const login = await request('/api/login', { method: 'POST', headers: { Origin: proxyOrigin, 'Content-Type': 'application/json' }, body: '{"password":"fixture-proxy-password"}' });
  assert.equal(login.status, 200);
  assert.match(login.headers['set-cookie'][0], /; Secure$/);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Strict; Max-Age=86400; Secure/);
  const original = gateway.auth.getSession({ headers: { cookie } });
  const expires = original.expires;
  const check = await request('/api/pwa-session', { headers: { Cookie: cookie } });
  assert.equal(check.status, 204);
  assert.equal(check.body, '');
  assert.equal(check.headers['set-cookie'], undefined);
  assert.equal(check.headers['cache-control'], 'no-store');
  assert.equal(gateway.auth.getSession({ headers: { cookie } }), original);
  assert.equal(original.expires, expires);
  assert.equal((await request('/api/pwa-session', { headers: { Cookie: cookie, Origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await request('/?launch=pwa&checked=1', { headers: { Cookie: cookie } })).headers.location, '/codex/index.html');
  const expired = gateway.auth.createSession(false);
  expired.expires = Date.now() - 1000;
  assert.equal((await request('/api/pwa-session', { headers: { Cookie: 'c2w_session=' + expired.id } })).status, 401);
  assert.equal((await request('/api/pwa-session', { headers: { Cookie: 'c2w_session=unknown' } })).status, 401);
  const launch = await request(manifest.start_url + '&next=https://evil.invalid', { headers: { Cookie: cookie } });
  assert.equal(launch.status, 302);
  assert.equal(launch.headers.location, '/codex/index.html');
  assert.equal(launch.headers['cache-control'], 'no-store');
  const dashboard = await request('/', { headers: { Cookie: cookie } });
  assert.equal(dashboard.status, 200);
  assert.match(dashboard.body, /id="install-pwa"/);
  assert.match(dashboard.body, /rel="manifest" href="\/manifest.webmanifest"/);
  bridge.state = 'needs-setup';
  const waiting = await request(manifest.start_url, { headers: { Cookie: cookie } });
  assert.equal(waiting.status, 200);
  assert.match(waiting.body, /id="open-workspace"/);
  bridge.state = 'ready';
  const page = await request('/codex/index.html', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.equal(page.body.match(/rel="manifest" href="\/manifest.webmanifest"/g)?.length, 1);
  assert.equal(page.body.match(/name=["']viewport["']/gi)?.length, 1);
  assert.equal(page.body.match(/interactive-widget=/g)?.length, 1);
  assert.match(page.body, /width=device-width, initial-scale=1\.0, viewport-fit=cover, interactive-widget=resizes-content/);
  assert.match(page.body, /<script defer src="\/pwa\.js\?v=/);
  const cfg = JSON.parse(/window\.__C2W_CONFIG__=(.*?);<\/script>/.exec(page.body)[1]);
  assert.equal(cfg.dotRelay, true);
  for (const prefix of ['', '/codex/_v/04d37431e2ee593292e3/_cache/1']) {
    const path = prefix + '/assets/pdf.worker.min.abcdef0123.mjs';
    assert.equal((await request(path)).status, 401);
    const response = await request(path, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /^text\/javascript\b/);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.match(response.headers['cache-control'], /private.*immutable/);
    assert.equal(response.body, 'export const ready = true;');
    const zipped = await request(path, { headers: { Cookie: cookie, 'Accept-Encoding': 'br' } });
    assert.equal(zipped.headers['content-encoding'], 'br');
    const other = await request(prefix + '/assets/document.bin', { headers: { Cookie: cookie } });
    assert.equal(other.headers['content-type'], 'application/octet-stream');
  }
  assert.match(page.body, /<script src="\/dot-socket\.js\?v=/);
  assert.equal(page.body.match(/type="importmap"/g).length, 1);
  const imports = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(page.body)[1]).imports;
  assert.equal(imports['/' + dotSocketChunk], '/' + dotVariantAsset);
  assert.equal(imports['/' + previousDotSocketChunk], undefined);
  assert.match(imports['/' + fileTreeChunk], /workspace-tree-1$/);
  assert.ok(page.body.includes(`href="/${dotVariantAsset}"`));
  assert.ok(page.body.includes(`name="codex-primary-runtime-preload" content="/${dotVariantAsset}"`));
  assert.ok(!page.body.includes(`href="/${dotSocketChunk}"`));
  assert.equal((await request('/' + dotSocketChunk, { headers: { Cookie: cookie } })).body, provider);
  assert.equal((await request('/' + dotSocketAsset(previousDotSocketChunk), { headers: { Cookie: cookie } })).body, provider);
  const patched = await request('/' + dotVariantAsset, { headers: { Cookie: cookie } });
  assert.equal(patched.status, 200);
  assert.match(patched.body, /let n=c2wConnectDot\(this,t\)/);
  assert.match(patched.body, /window\.electronBridge\.subscribeToSystemThemeVariant/);
  assert.ok(!page.body.includes('?c2w=' + themeVariant), 'no duplicate theme-only import on the relay page');
  const localCookie = (await fetch(gateway.address)).headers.get('set-cookie').split(';')[0];
  const localHtml = await (await fetch(gateway.address + '/codex/', { headers: { Cookie: localCookie } })).text();
  assert.doesNotMatch(localHtml, /"dotRelay":true|dot-socket\.js/);
  const localAsset = '/' + dotSocketChunk + '?c2w=' + themeVariant;
  const localImports = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(localHtml)[1]).imports;
  assert.equal(localImports['/' + dotSocketChunk], localAsset);
  assert.ok(localHtml.includes(`name="codex-primary-runtime-preload" content="${localAsset}"`));
  assert.ok(localHtml.includes(`href="${localAsset}"`));
  assert.ok(!localHtml.includes(`href="/${dotSocketChunk}"`));
  const themed = await fetch(gateway.address + localAsset, { headers: { Cookie: localCookie } });
  const localSource = await themed.text();
  assert.match(localSource, /window\.electronBridge\.getSystemThemeVariant/);
  assert.doesNotMatch(localSource, /c2wConnectDot/);
  assert.notEqual(themed.headers.get('etag'), patched.headers.etag);
  const socketUrl = `http://127.0.0.1:${proxyPort}/api/socket?clientId=${cfg.clientId}`;
  const headers = { Host: 'external.example:60237', Cookie: cookie, Origin: proxyOrigin, 'Sec-WebSocket-Protocol': `c2w-v1.${cfg.csrf}` };
  const peer = await connectSocket(socketUrl, headers); peers.push(peer);
  assert.equal(peer.status, 101);
  await until(() => peer.messages.some(value => value.type === 'connected'));
  assert.equal((await connectSocket(socketUrl, { ...headers, Host: `127.0.0.1:${proxyPort}` })).status, 403);

  const dotUrl = `http://127.0.0.1:${proxyPort}/api/dot-socket?clientId=${cfg.clientId}`;
  const dotHeaders = { ...headers, 'Sec-WebSocket-Protocol': `c2w-dot-v1.${cfg.csrf}` };
  for (const override of [{ Origin: 'https://unrelated.invalid' }, { Cookie: '' }, { 'Sec-WebSocket-Protocol': 'c2w-dot-v1.bad' }]) {
    assert.equal((await connectSocket(dotUrl, { ...dotHeaders, ...override })).status, 403);
  }
  const refused = await connectSocket(dotUrl, dotHeaders); peers.push(refused);
  refused.send({ type: 'connect', address: 'wss://unrelated.invalid/p29/ws/user/fixture?verify=fixture' });
  const dot = await connectSocket(dotUrl, dotHeaders); peers.push(dot);
  assert.equal(dot.status, 101);
  dot.send({ type: 'connect', address: 'wss://ws.chatgpt.com/p29/ws/user/fixture?verify=fixture' });
  await until(() => dotRequests.length);
  assert.equal(dotRequests[0].operation, 'openDotSocket');
  const [clientId, socketId, target] = dotRequests[0].args;
  assert.equal(clientId, cfg.clientId);
  assert.equal(target, '/p29/ws/user/fixture?verify=fixture');
  assert.deepEqual(dot.messages, [], 'gateway upgrade does not claim upstream open');
  const report = values => bridge.emit('event', { type: 'dot-socket', clientId, socketId, ...values });
  report({ kind: 'open', socketId: 'other-session' });
  report({ kind: 'open' });
  await until(() => dot.messages.some(value => value.type === 'open'));
  dot.send({ type: 'message', data: 'fixture subscription' });
  await until(() => dotRequests.some(item => item.operation === 'sendDotSocket'));
  assert.deepEqual(dotRequests.find(item => item.operation === 'sendDotSocket').args, [clientId, socketId, 'fixture subscription']);
  report({ kind: 'message', data: 'fixture subscription reply' });
  report({ kind: 'close', code: 1006 });
  await until(() => dot.messages.some(value => value.type === 'close'));
  assert.deepEqual(dot.messages, [{ type: 'open' }, { type: 'message', data: 'fixture subscription reply' }, { type: 'close', code: 1006 }]);
  assert.ok(!peer.messages.some(value => value.type === 'dot-socket'));
  dot.close();
  await until(() => dotRequests.some(item => item.operation === 'closeDotSocket'));

  const oldBookmark = await request('/codex/?c2w-dot-diagnostics=1', { headers: { Cookie: cookie } });
  // A single 13 MiB file used to overflow the 16 MiB WebSocket limit before compression.
  const file = Buffer.alloc(13 * 1024 * 1024, 65);
  file.write('%PDF-1.7');
  bridge.emit('event', { type: 'port', clientId: cfg.clientId, portId: 'preview-fixture', ports: [],
    data: ['resolve', 101, { mimeType: 'application/pdf', contentsBase64: file.toString('base64') }] });
  const notice = await until(() => peer.messages.find(m => m.documentTransfer));
  assert.equal(notice.documentTransfer.size, file.length);
  assert.equal(notice.data[2].contentsBase64, null);
  assert.ok(JSON.stringify(notice).length < 512);
  peer.send({ type: 'probe' });
  await until(() => peer.messages.some(m => m.type === 'probe-ok'));
  const sibling = JSON.parse(/window\.__C2W_CONFIG__=(.*?);<\/script>/.exec(oldBookmark.body)[1]);
  const getFile = (extra = {}, suffix = '') => request('/api/document-transfer' + suffix, { headers: {
    Cookie: cookie, Origin: proxyOrigin, 'X-C2W-Client': cfg.clientId, 'X-C2W-CSRF': cfg.csrf,
    'X-C2W-Document': notice.documentTransfer.ticket, Range: 'bytes=0-7', ...extra,
  } });
  const fragment = await getFile();
  assert.equal(fragment.status, 206);
  assert.equal(fragment.body, '%PDF-1.7');
  assert.equal(fragment.headers['content-range'], 'bytes 0-7/' + file.length);
  const firstBlock = await request('/api/document-transfer', { headers: { Cookie: cookie, Origin: proxyOrigin,
    'X-C2W-Client': cfg.clientId, 'X-C2W-CSRF': cfg.csrf, 'X-C2W-Document': notice.documentTransfer.ticket,
    'X-C2W-Block': 'bytes=0-7' } });
  assert.equal(firstBlock.status, 200);
  assert.equal(firstBlock.headers['x-c2w-block'], 'bytes 0-7/' + file.length);
  assert.equal(firstBlock.body, fragment.body);
  assert.equal((await getFile({ 'X-C2W-Block': 'bytes=1-4' })).status, 400);
  assert.match(fragment.headers['cache-control'], /no-store/);
  assert.equal((await getFile({ Range: 'bytes=99999999-' })).status, 416);
  assert.equal((await getFile({ Cookie: '' })).status, 401);
  assert.equal((await getFile({ Origin: 'https://other.example' })).status, 403);
  assert.equal((await getFile({ 'X-C2W-CSRF': 'wrong' })).status, 403);
  assert.equal((await getFile({ 'X-C2W-Client': sibling.clientId })).status, 404);
  assert.equal((await getFile({ 'X-C2W-Document': 'missing' })).status, 404);
  assert.equal((await getFile({}, '?path=not-a-route')).status, 403);
  for (const [format, suffix, mib] of [['xlsx', 'spreadsheetml.sheet', 6], ['pptx', 'presentationml.presentation', 27]]) {
    const office = Buffer.alloc(mib * 1024 * 1024, 65);
    office.write('PK\x03\x04');
    const mimeType = 'application/vnd.openxmlformats-officedocument.' + suffix;
    bridge.emit('event', { type: 'port', clientId: cfg.clientId, portId: 'preview-fixture', ports: [],
      data: ['resolve', 110 + mib, { mimeType, contentsBase64: office.toString('base64') }] });
    const msg = await until(() => peer.messages.find(m => m.documentTransfer?.format === format));
    assert.ok(JSON.stringify(msg).length < 512);
    assert.equal(msg.data[2].contentsBase64, null);
    const download = await request('/api/document-transfer', { headers: { Cookie: cookie, Origin: proxyOrigin,
      'X-C2W-Client': cfg.clientId, 'X-C2W-CSRF': cfg.csrf, 'X-C2W-Document': msg.documentTransfer.ticket } });
    assert.equal(download.status, 200);
    assert.match(download.headers['cache-control'], /no-store/);
    assert.ok(Buffer.from(download.body).equals(office));
  }
  peer.send({ type: 'probe' });
  await until(() => peer.messages.filter(m => m.type === 'probe-ok').length === 2);
  assert.equal((await request('/api/client-close', { method: 'POST', headers: { Cookie: cookie, Origin: proxyOrigin,
    'X-C2W-CSRF': cfg.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: cfg.clientId }) })).status, 200);
  assert.equal((await getFile()).status, 403);
  assert.match(oldBookmark.body, /"dotRelay":true/);
  assert.doesNotMatch(oldBookmark.body, /dotDiagnostics|dot-diagnostics\.js/);
  assert.equal((await request('/dot-diagnostics.js', { headers: { Cookie: cookie } })).status, 404);
  assert.equal((await request('/api/dot-diagnostics', { headers: { Cookie: cookie } })).status, 404);
  assert.equal((await request('/api/dot-diagnostics', { method: 'POST',
    headers: { Cookie: cookie, Origin: proxyOrigin, 'X-C2W-CSRF': cfg.csrf, 'Content-Type': 'application/json' }, body: '{}',
  })).status, 404);
});
