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

test('worker limits offline fallback to entry navigations and contains no private page', async () => {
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
  for (const path of ['/api/status', '/api/login', '/api/pwa-session', '/api/native', '/api/upload', '/api/socket', '/assets/test.js', 'https://other.example/']) {
    assert.equal(request(path), undefined);
  }
  assert.equal(request('/', { method: 'POST' }), undefined);
  assert.equal(request('/', { mode: 'cors' }), undefined);
  assert.equal(request('/', { destination: 'iframe' }), undefined);
  assert.equal(requests, 2);
});

test('only a stale same-origin PDF worker is reloaded, never relabeled or cached by the PWA', async () => {
  const origin = 'https://preview.example', events = {}, modes = [];
  const self = { location: { origin }, addEventListener(type, fn) { events[type] = fn; } };
  const stale = new Response('old', { headers: { 'Content-Type': 'application/octet-stream' } });
  const fresh = new Response('new', { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } });
  let first = stale;
  runInNewContext(readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8'), {
    self, URL, Response, fetch: async (req, init) => {
      modes.push(init?.cache);
      return init?.cache === 'reload' ? fresh : first;
    },
  });
  const url = origin + '/assets/pdf.worker.min.abcdef0123.mjs';
  const probe = (overrides = {}) => {
    let value;
    events.fetch({ request: { method: 'GET', destination: 'worker', url, ...overrides }, respondWith(p) { value = p; } });
    return value;
  };
  assert.equal(await probe(), fresh);
  assert.deepEqual(modes, [undefined, 'reload']);
  first = fresh;
  assert.equal(await probe(), fresh);
  first = new Response(null, { status: 401 });
  assert.equal(await probe(), first);
  assert.equal(modes.length, 4);
  assert.equal(probe({ url: url.replace(origin, 'https://other.example') }), undefined);
  assert.equal(probe({ url: origin + '/assets/other.mjs' }), undefined);
  assert.equal(probe({ method: 'POST' }), undefined);
  assert.equal(probe({ destination: 'image' }), undefined);
});

function loginFixture({ search = '?launch=pwa', standalone = false, status = 204, timeout = false } = {}) {
  const html = readFileSync(new URL('../web/login.html', import.meta.url), 'utf8');
  const source = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const calls = [], redirects = [];
  const form = { hidden: true, querySelector: () => ({}), addEventListener(name, fn) { this[name] = fn; } };
  const checking = { hidden: true }, password = { focus() { this.focused = true; } };
  const elements = { 'login-form': form, 'session-check': checking, password,
    remember: { checked: false, addEventListener: form.addEventListener }, 'remember-option': { hidden: false },
    'device-label': { hidden: true }, 'device-name': { value: '  tablet  ' } };
  const window = {}; window.top = window.self = window;
  let deadline;
  runInNewContext(source, {
    URLSearchParams, AbortController, window, navigator: {},
    document: { getElementById: id => elements[id], querySelector: () => ({}) }, matchMedia: () => ({ matches: standalone }),
    location: { search, replace: url => redirects.push(url) },
    setTimeout: fn => { deadline = fn; return 1; }, clearTimeout() {},
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === '/api/login') return { ok: true, json: async () => ({ ok: true }) };
      if (timeout) return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('timeout'))));
      if (status === null) throw new Error('offline');
      return { status };
    },
  });
  return { calls, redirects, form, checking, password, elements, expire: () => deadline() };
}

test('device persistence requires a visible, explicitly checked login option', async () => {
  for (const [checked, hidden] of [[false, false], [true, false], [true, true]]) {
    const f = loginFixture({ search: '?launch=pwa&checked=1' });
    f.password.value = 'fixture-only';
    f.elements['remember-option'].hidden = hidden;
    f.elements.remember.checked = checked;
    f.elements.remember.change();
    assert.equal(f.elements['device-label'].hidden, !checked);
    await f.form.submit({ preventDefault() {} });
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, '/api/login');
    assert.deepEqual(JSON.parse(f.calls[0].init.body), { password: 'fixture-only',
      ...(checked && !hidden ? { remember: true, deviceName: 'tablet' } : {}) });
    assert.deepEqual(f.redirects, ['/?launch=pwa&checked=1']);
  }
});

test('PWA rechecks an existing session once, without accepting an arbitrary destination or focusing the password field', async () => {
  for (const options of [{ search: '?launch=pwa&next=https://other.invalid' }, { search: '', standalone: true }]) {
    const f = loginFixture(options);
    assert.equal(f.form.hidden, true);
    assert.equal(f.checking.hidden, false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    const [{ url, init }] = f.calls;
    assert.equal(url, '/api/pwa-session');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(f.redirects, ['/?launch=pwa&checked=1']);
    assert.equal(f.form.hidden, true);
    assert.equal(f.password.focused, undefined);
  }
});

test('PWA resumes only on a valid response; failed, expired, or timed-out checks show manual login', async () => {
  for (const options of [{ status: 401 }, { status: 403 }, { status: 200 }, { status: null }, { timeout: true }]) {
    const f = loginFixture(options);
    if (options.timeout) f.expire();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.calls.length, 1);
    assert.equal(f.form.hidden, false);
    assert.equal(f.checking.hidden, true);
    assert.deepEqual(f.redirects, []);
  }
  const guarded = loginFixture({ search: '?launch=pwa&checked=1', standalone: true });
  assert.equal(guarded.calls.length, 0);
  assert.equal(guarded.form.hidden, false);
  const normal = loginFixture({ search: '' });
  assert.equal(normal.calls.length, 0);
  assert.equal(normal.form.hidden, false);
  assert.equal(normal.password.focused, true);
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
