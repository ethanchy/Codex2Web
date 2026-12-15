import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { inflateSync } from 'node:zlib';
import { pwaIcon } from '../src/pwa-icon.mjs';

test('launcher icons are real PNGs, with bounded dimensions and no arbitrary file access', async () => {
  const file = 'webview/assets/codex-home-hero-light-still.abcdef0123.png';
  const empty = { list: () => [] };
  const sample = await pwaIcon(empty, 192);
  const requests = [];
  const archive = { list: () => ['webview/assets/private.png', file], entry: () => ({ size: sample.length }),
    readAsync: async name => { requests.push(name); return sample; } };
  for (const size of [192, 512]) {
    const icon = await pwaIcon(archive, size);
    assert.ok(icon.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
    assert.equal(icon.readUInt32BE(16), size);
    assert.equal(icon.readUInt32BE(20), size);
    const offset = icon.indexOf('IDAT');
    const raw = inflateSync(icon.subarray(offset + 4, offset + 4 + icon.readUInt32BE(offset - 4)));
    assert.equal(raw.length, size * (1 + size * 3));
  }
  assert.deepEqual(requests, [file, file]);
  await assert.rejects(pwaIcon(archive, 4096), /Unsupported/);
  assert.deepEqual(await pwaIcon({ ...archive, readAsync: async () => Buffer.from('invalid') }, 192), sample);
  assert.deepEqual(await pwaIcon({ ...archive, entry: () => ({ size: 5, link: 'private.png' }) }, 192), sample);
  assert.equal(requests.length, 2);
});

test('worker handles entry navigations only; offline response contains no private page', async () => {
  const events = {}, origin = 'https://fixture.example';
  let online = true, requests = 0;
  const self = { location: { origin }, addEventListener: (type, listener) => { events[type] = listener; } };
  const networkResponse = new Response('fixture private workspace');
  runInNewContext(readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8'), {
    self, URL, Response, fetch: async () => {
      requests++;
      if (!online) throw new TypeError('Offline');
      return networkResponse;
    },
  });
  const request = (path, overrides = {}) => {
    let result;
    events.fetch({ request: { method: 'GET', mode: 'navigate', destination: 'document', url: new URL(path, origin).href, ...overrides },
      respondWith(value) { result = value; } });
    return result;
  };
  assert.equal(await request('/?launch=pwa'), networkResponse);
  online = false;
  const offline = await request('/codex/index.html');
  assert.equal(offline.status, 503);
  assert.equal(offline.headers.get('cache-control'), 'no-store');
  const html = await offline.text();
  assert.match(html, /重新连接/);
  assert.doesNotMatch(html, /fixture private workspace/);
  for (const path of ['/api/status', '/api/login', '/api/native', '/api/upload', '/api/socket', '/assets/test.js', 'https://other.example/']) {
    assert.equal(request(path), undefined);
  }
  assert.equal(request('/', { method: 'POST' }), undefined);
  assert.equal(request('/', { mode: 'cors' }), undefined);
  assert.equal(request('/', { destination: 'iframe' }), undefined);
  assert.equal(requests, 2);
});

test('install is a user action, only promoted in a supported secure browser tab', async () => {
  const source = readFileSync(new URL('../web/pwa.js', import.meta.url), 'utf8');
  for (const [isSecureContext, standalone] of [[true, false], [true, true], [false, false]]) {
    const listeners = {}, registrations = [];
    const win = { isSecureContext, addEventListener: (key, fn) => { listeners[key] = fn; } };
    win.self = win.top = win;
    const button = { hidden: true, addEventListener: win.addEventListener };
    const navigator = { serviceWorker: { async register(url) { registrations.push(url); } } };
    runInNewContext(source, { window: win, navigator, document: { getElementById: () => button }, matchMedia: () => ({ matches: standalone }) });
    assert.deepEqual(registrations, isSecureContext ? ['/sw.js'] : []);
    assert.equal(button.hidden, true);
    if (standalone || !isSecureContext) { assert.equal(listeners.beforeinstallprompt, undefined); continue; }
    let prompts = 0;
    listeners.beforeinstallprompt({ preventDefault() {}, prompt: async () => { prompts++; } });
    assert.equal(prompts, 0);
    assert.equal(button.hidden, false);
    await listeners.click();
    await listeners.click();
    assert.equal(prompts, 1);
    assert.equal(button.hidden, true);
  }
});
