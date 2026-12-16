import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PROJECT_ROOT } from '../src/paths.mjs';

test('launch center explains gateway loss, disables actions and recovers without replaying a launch', async () => {
  const html = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'index.html'), 'utf8');
  const source = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'dashboard.js'), 'utf8');
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(match => [`#${match[1]}`, {
    hidden: false, disabled: false, checked: false, value: '', textContent: '', innerHTML: '', children: [], replaceChildren() { this.children = []; }, append(...items) { this.children.push(...items); }, showModal() {}, close() {},
  }]));
  const state = { csrf: 'fixture-csrf', gatewayVersion: 'fixture-gateway', local: true, app: { running: false, available: true, version: 'fixture', fingerprint: 'fixture' },
    bridge: { state: 'needs-setup', port: 9222 }, passwordConfigured: false, lan: false, networkChanging: false, port: 4237, addresses: [], diagnostics: [],
    proxy: { enabled: false, changing: false, error: '', origin: '', port: 4240, target: '127.0.0.1:4240' } };
  let offline = false, poll;
  const storage = { local: true, scannedAt: '2026-11-03T00:00:00Z',
    runtime: { path: 'D:\\fixture', bytes: 10, errors: 0, skippedLinks: 0, attachmentsPath: 'D:\\fixture\\attachments', logs: { bytes: 0, files: 0, paths: [] }, uploads: { bytes: 0, files: 0 }, other: { files: 0 } },
    source: { path: 'D:\\fixture\\app.asar', bytes: 100, interfaceBytes: 50, interfaceFiles: 1 }, web: { path: 'D:\\fixture\\web', bytes: 40 },
    settings: { path: 'D:\\fixture\\settings.json', bytes: 0, exists: false }, metadata: { path: 'D:\\fixture\\gateway.json', bytes: 10, exists: true }, memory: { bytes: 20, entries: 1, limit: 64 * 1024 * 1024, processBytes: 1024 } };
  const calls = [];
  const document = { querySelector: selector => { assert.ok(elements.has(selector), selector); return elements.get(selector); },
    querySelectorAll: () => [...elements.values()], createElement: () => ({ children: [], append(...items) { this.children.push(...items); } }) };
  const context = vm.createContext({ document, AbortSignal, location: { hostname: '127.0.0.1', reload() {} },
    fetch: async (url, options = {}) => {
      calls.push({ url, method: options.method || 'GET' });
      if (offline) throw new TypeError('Failed to fetch');
      const result = url.startsWith('/api/storage') ? storage : url === '/api/cache/clear' ? { ok: true, clearedBytes: 20, browserRequested: false } : state;
      return { ok: true, status: 200, json: async () => structuredClone(result) };
    }, setInterval: (callback, interval) => { if (interval === 2500) poll = callback; return interval; }, clearInterval() {} });
  vm.runInContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.get('#app-action').hidden, false);
  state.compatibility = { source: 'discovered', preloads: 3, fallback: { theme: 'unverified-structure' } };
  await poll();
  assert.match(elements.get('#diagnostics').textContent, /预加载 3.*theme: unverified-structure/);
  delete state.compatibility;
  offline = true;
  await elements.get('#app-action').onclick();
  assert.equal(elements.get('#gateway-state').textContent, '网关连接中断');
  assert.equal(elements.get('#app-state').textContent, 'App 状态待重新检测');
  assert.equal(elements.get('#gateway-recovery').hidden, false);
  assert.match(elements.get('#recovery-text').textContent, /start-codex2web-9339\.cmd/);
  assert.match(elements.get('#recovery-text').textContent, /不用退出 Codex App/);
  assert.equal(elements.get('#app-action').hidden, true);
  assert.equal(elements.get('#network-toggle').disabled, true);
  assert.equal(elements.get('#network-consent').disabled, true);
  assert.equal(elements.get('#proxy-toggle').disabled, true);
  assert.doesNotMatch(elements.get('#action-message').textContent, /Failed to fetch/);
  await poll();
  offline = false;
  await poll();
  assert.equal(elements.get('#gateway-recovery').hidden, true);
  assert.equal(elements.get('#app-action').hidden, false);
  assert.equal(elements.get('#app-action').disabled, false);
  assert.equal(elements.get('#network-toggle').disabled, false);
  assert.equal(elements.get('#network-consent').disabled, false);
  assert.equal(elements.get('#proxy-toggle').disabled, false);
  assert.equal(calls.filter(call => call.method === 'POST' && call.url === '/api/app/start').length, 1);
  assert.equal(elements.get('#storage-items').children.length, 8);
  assert.match(elements.get('#storage-root').textContent, /fixture/);
  elements.get('#proxy-origin').value = 'https://external.example:60237';
  elements.get('#proxy-port').value = '4240';
  elements.get('#proxy-password').value = 'fixture-proxy-password';
  elements.get('#proxy-consent').checked = true;
  await elements.get('#proxy-form').onsubmit({ preventDefault() {} });
  assert.equal(calls.filter(call => call.method === 'POST' && call.url === '/api/password').length, 1);
  assert.equal(calls.filter(call => call.method === 'POST' && call.url === '/api/proxy').length, 1);
  await elements.get('#cache-confirm').onclick();
  assert.equal(calls.filter(call => call.method === 'POST' && call.url === '/api/cache/clear').length, 1);
  assert.match(elements.get('#storage-feedback').textContent, /已释放 20 B/);
  assert.equal(elements.get('#devices-panel').hidden, true);
  state.rememberedDevices = [{ id: 'a'.repeat(24), name: '<tablet>', expires: Date.now() + 3600000 }];
  await poll();
  assert.equal(elements.get('#devices-panel').hidden, false);
  const [info, revoke] = elements.get('#devices-list').children[0].children;
  assert.equal(info.children[0].textContent, '<tablet> · aaaaaa');
  context.window = { confirm: () => false };
  await revoke.onclick();
  assert.equal(calls.some(call => call.url === '/api/devices/revoke'), false);
  context.window.confirm = () => true;
  await revoke.onclick();
  assert.equal(calls.filter(call => call.method === 'POST' && call.url === '/api/devices/revoke').length, 1);
  state.local = false;
  state.remembered = true;
  await poll();
  assert.equal(elements.get('#devices-panel').hidden, true);
  assert.equal(elements.get('#devices-list').children.length, 0);
  assert.equal(elements.get('#forget-device').hidden, false);
  let next;
  context.location.replace = url => { next = url; };
  await elements.get('#forget-device').onclick();
  assert.equal(calls.filter(call => call.method === 'POST' && call.url === '/api/logout').length, 1);
  assert.equal(next, '/');
});
