import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { DotDiagnosticsLog, dotDiagnosticsAsset, dotDiagnosticsChunk, instrumentDotDiagnostics, validateDotDiagnostics } from '../src/dot-diagnostics.mjs';
import { PROJECT_ROOT } from '../src/paths.mjs';
import { startGateway } from '../src/server.mjs';
import { fileTreeChunk } from '../src/workspace-file-tree.mjs';
import { writeAsar } from './helpers/asar-fixture.mjs';

const meta = { seq: 1, connection: 0, attempt: 0, stage: 'collector', state: 'ready', ms: 10 };
const hit = { seq: 2, connection: 1, attempt: 1, stage: 'address', state: 'started', ms: 25 };

test('Dot log accepts only bounded phase metadata, deduplicates retries and expires', () => {
  assert.equal(validateDotDiagnostics([meta, hit]), true);
  for (const event of [{ ...hit, url: 'wss://outside.invalid/?token=redact-me' }, { ...hit, state: 'raw error' },
    { ...hit, seq: 1 }, { ...hit, code: 1006 }, { ...hit, connection: 0 }, { ...hit, ms: Infinity }, null]) {
    assert.equal(validateDotDiagnostics([meta, event]), false);
  }
  assert.equal(validateDotDiagnostics(Array(17).fill(hit)), false);
  let clock = 15_000;
  const log = new DotDiagnosticsLog(() => clock);
  log.record('not-public', 'external', [meta, hit]);
  log.record('not-public', 'external', [meta, hit]);
  assert.deepEqual(log.snapshot(), [{ source: 'external', updatedAt: clock, events: [meta, hit] }]);
  for (let i = 0; i < 17; i++) log.record(`page-${i}`, 'local', [meta]);
  assert.equal(log.snapshot().length, 16);
  clock += 30 * 60_000;
  assert.deepEqual(log.snapshot(), []);
});

test('browser reporter keeps only Dot traffic, groups attempts, and distinguishes open from subscribed', async () => {
  const src = fs.readFileSync(new URL('../web/dot-diagnostics.js', import.meta.url), 'utf8');
  const requests = [], timers = [];
  let time = 0;
  const window = { __C2W_CONFIG__: { dotDiagnostics: 'active', csrf: 'fixture-csrf', clientId: 'fixture-id' } };
  runInNewContext(src, { window, performance: { now: () => ++time }, setTimeout: task => { timers.push(task); return timers.length; },
    AbortSignal, fetch: async (url, init) => { requests.push({ url, init }); return { ok: true, status: 204 }; } });
  const trace = window.__C2W_DOT_TRACE__, ordinary = {}, dot = {}, badAddress = {};
  trace.providerReady();
  trace.event(ordinary, 1, 'address', 'failed'); // Never attached to Dot.
  trace.event(dot, 1, 'address', 'started'); // Shared transport can start before Dot attaches.
  trace.watch(dot, 1);
  trace.event(dot, 1, 'address', 'resolved');
  trace.event(dot, 1, 'socket', 'started');
  trace.event(dot, 1, 'socket', 'closed-before-open', 1006);
  trace.event(dot, 2, 'address', 'started');
  trace.event(dot, 2, 'address', 'resolved');
  trace.event(dot, 2, 'socket', 'opened');
  trace.event(dot, 2, 'subscription', 'started');
  trace.event(dot, 2, 'subscription', 'confirmed');
  trace.watch(badAddress, 1);
  trace.event(badAddress, 1, 'address', 'failed');
  await timers.shift()();
  const events = JSON.parse(requests[0].init.body).events;
  assert.deepEqual(requests.map(item => item.url), ['/api/dot-diagnostics']);
  assert.equal(requests[0].init.headers['X-C2W-CSRF'], 'fixture-csrf');
  assert.equal(validateDotDiagnostics(events), true);
  assert.deepEqual(events.filter(item => item.connection === 1).map(({ attempt, stage, state }) => [attempt, stage, state]), [
    [1, 'address', 'started'], [1, 'subscription', 'observed'], [1, 'address', 'resolved'], [1, 'socket', 'started'],
    [1, 'socket', 'closed-before-open'], [2, 'address', 'started'], [2, 'address', 'resolved'], [2, 'socket', 'opened'],
    [2, 'subscription', 'started'], [2, 'subscription', 'confirmed'],
  ]);
  assert.equal(events.find(item => item.state === 'closed-before-open').code, 1006);
  assert.deepEqual(events.filter(item => item.state === 'failed').map(item => item.connection), [2]);
});

test('asset patch fails closed when the known provider is incomplete or absent', () => {
  for (const source of ['export const other = true;', 'BCjz:(function(e,t,n){let e=1;}),Kwur:(function(e,t,n){})']) {
    const bytes = Buffer.from(source);
    assert.equal(instrumentDotDiagnostics(bytes), bytes);
  }
});

test('gateway opts in per page, authenticates reports and serves normal resources unchanged', async t => {
  class Bridge extends EventEmitter {
    state = 'ready'; snapshot = {}; diagnostics = [];
    async connect() {} async stop() {} log() {} closeClient() {}
    async request() { return {}; }
  }
  const workspace = path.join(PROJECT_ROOT, 'work');
  fs.mkdirSync(workspace, { recursive: true });
  const dir = fs.mkdtempSync(path.join(workspace, 'dot-diagnostics-'));
  const asarPath = path.join(dir, 'fixture.asar');
  writeAsar(asarPath, { 'webview/index.html': '<html><head></head><body>fixture</body></html>',
    ['webview/' + dotDiagnosticsChunk]: 'export const fixture = true;', ['webview/' + fileTreeChunk]: 'fixture tree' });
  let gateway;
  t.after(async () => {
    await gateway?.stop();
    const target = fs.realpathSync(dir);
    if (!target.startsWith(fs.realpathSync(workspace) + path.sep)) throw new Error('Unsafe fixture cleanup');
    fs.rmSync(target, { recursive: true, force: true });
  });
  gateway = await startGateway({ port: 0, bridge: new Bridge(), dataRoot: dir,
    app: { asarPath, version: 'fixture', fingerprint: '8fe9cbdf8719612fa139' } });
  const request = (pathname, init) => fetch(gateway.address + pathname, init);
  const cookie = async () => (await request('/')).headers.get('set-cookie').split(';')[0];
  const a = await cookie(), b = await cookie();
  async function open(query = '') {
    const html = await (await request('/codex/' + query, { headers: { Cookie: a } })).text();
    return { html, cfg: JSON.parse(/window\.__C2W_CONFIG__=(.*?);<\/script>/.exec(html)[1]) };
  }
  const normal = await open(), diagnostic = await open('?c2w-dot-diagnostics=1');
  assert.equal(normal.cfg.dotDiagnostics, undefined);
  assert.doesNotMatch(normal.html, /dot-diagnostics/);
  assert.equal(diagnostic.cfg.dotDiagnostics, 'active');
  assert.equal(diagnostic.html.match(/type="importmap"/g).length, 1);
  const imports = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(diagnostic.html)[1]).imports;
  assert.equal(imports['/' + dotDiagnosticsChunk], '/' + dotDiagnosticsAsset);
  assert.match(imports['/' + fileTreeChunk], /workspace-tree-1$/);
  assert.ok(diagnostic.html.includes(`href="/${dotDiagnosticsAsset}"`));
  assert.ok(!diagnostic.html.includes(`href="/${dotDiagnosticsChunk}"`));
  const asset = pathname => request('/' + pathname, { headers: { Cookie: a } });
  assert.equal(await (await asset(dotDiagnosticsChunk)).text(), 'export const fixture = true;');
  assert.equal(await (await asset(dotDiagnosticsAsset)).text(), 'export const fixture = true;');

  const submit = (cfg, session, events = [meta, hit], addHeaders = {}) => request('/api/dot-diagnostics', {
    method: 'POST', headers: { Cookie: session, 'Content-Type': 'application/json', 'X-C2W-CSRF': cfg.csrf, ...addHeaders },
    body: JSON.stringify({ clientId: cfg.clientId, events }),
  });
  assert.equal((await submit(normal.cfg, a)).status, 403);
  assert.equal((await submit(diagnostic.cfg, '')).status, 401);
  assert.equal((await submit(diagnostic.cfg, b)).status, 403);
  assert.equal((await submit(diagnostic.cfg, a, [meta], { 'X-C2W-CSRF': 'wrong' })).status, 403);
  assert.equal((await submit(diagnostic.cfg, a, [meta], { Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await submit(diagnostic.cfg, a, [{ ...hit, message: 'do not collect' }])).status, 400);
  assert.equal((await submit(diagnostic.cfg, a)).status, 204);
  assert.equal((await request('/api/dot-diagnostics')).status, 401);
  const report = await (await request('/api/dot-diagnostics', { headers: { Cookie: a } })).json();
  assert.equal(report.reports.length, 1);
  assert.equal(report.reports[0].source, 'local');
  assert.deepEqual(report.reports[0].events, [meta, hit]);
  assert.ok(!JSON.stringify(report).includes(diagnostic.cfg.clientId));
});
