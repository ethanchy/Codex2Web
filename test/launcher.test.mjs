import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { AppLifecycle, runningProcesses } from '../src/app-lifecycle.mjs';
import { Auth } from '../src/auth.mjs';
import { writeAsar } from './helpers/asar-fixture.mjs';
import { startGateway } from '../src/server.mjs';
import { PROJECT_ROOT } from '../src/paths.mjs';

const executable = path.resolve(PROJECT_ROOT, 'work', 'fake-app', 'ChatGPT.exe');
test('Windows process query treats an exited App as an empty list and permits launch', { skip: process.platform !== 'win32' }, async () => {
  let launches = 0;
  const listRunning = () => runningProcesses({ names: ['Codex2Web_NoSuchProcess_Regression'] });
  assert.deepEqual(await listRunning(), []);
  const lifecycle = new AppLifecycle(() => ({ executable }), {
    listRunning,
    launch: async () => { launches++; return 123; },
  });
  assert.equal((await lifecycle.status(true)).running, false);
  assert.equal((await lifecycle.start()).state, 'starting');
  assert.equal(launches, 1);
});

test('Windows process query finds the current process even when another name is absent', { skip: process.platform !== 'win32' }, async () => {
  const processes = await runningProcesses({ names: [path.basename(process.execPath, '.exe'), 'Codex2Web_NoSuchProcess_Regression'] });
  const current = processes.find(item => item.Id === process.pid);
  assert.ok(current);
  assert.equal(current.Path.toLowerCase(), process.execPath.toLowerCase());
});

test('a real process query failure blocks launch and exposes a readable error', async () => {
  let launches = 0;
  const failure = new Error('PowerShell unavailable');
  const lifecycle = new AppLifecycle(() => ({ executable }), {
    listRunning: () => runningProcesses({ platform: 'win32', execute: async () => { throw failure; } }),
    launch: async () => { launches++; },
  });
  await assert.rejects(lifecycle.start(), error => /无法检查 Codex App/.test(error.message) && error.cause === failure && !error.message.includes('Command failed'));
  assert.equal(launches, 0);
});

test('invalid process output is not treated as a closed App', async () => {
  for (const stdout of ['', 'null', '{}', '[{"Id":1}]']) {
    await assert.rejects(runningProcesses({ platform: 'win32', execute: async () => ({ stdout }) }), /无法检查 Codex App/);
  }
});

test('unified launch refuses to replace a running App', async () => {
  let launched = false;
  const lifecycle = new AppLifecycle(() => ({ executable }), {
    listRunning: async () => [{ Id: 12, Path: executable }],
    launch: async () => { launched = true; },
  });
  assert.equal((await lifecycle.start()).state, 'needs-close');
  assert.equal(launched, false);
});
test('unified launch uses original executable and serializes repeated clicks', async () => {
  const calls = [];
  const lifecycle = new AppLifecycle(() => ({ executable }), {
    debugPort: 19230,
    listRunning: async () => [],
    launch: async (file, args) => { calls.push({ file, args }); await new Promise(resolve => setTimeout(resolve, 20)); return 123; },
  });
  const results = await Promise.all([lifecycle.start(), lifecycle.start()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, executable);
  assert.ok(calls[0].args.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(calls[0].args.includes('--remote-debugging-port=19230'));
  assert.equal(results[0].state, 'starting');
  assert.equal(results[1].pid, 123);
  assert.equal((await lifecycle.start()).state, 'starting');
  assert.equal(calls.length, 1, 'waiting for the process to appear must not launch it twice');
});

class MockBridge extends EventEmitter {
  state = 'needs-setup';
  port = 9222;
  diagnostics = [];
  async connect() {}
  log() {}
  closeClient() {}
  async stop() { this.state = 'stopped'; }
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i = 0; i < 50; i++) { try { if (await fn()) return; } catch {} await pause(50); } throw new Error('Network change timed out'); }

test('one interface manages App launch, guarded LAN switching and persistent settings', async t => {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'launcher-'));
  const asarPath = path.join(dir, 'app.asar');
  writeAsar(asarPath, { 'webview/index.html': '<html><head></head><body>fixture</body></html>' });
  const settingsFile = path.join(dir, 'settings.json');
  let starts = 0;
  const options = {
    port: 0, settingsFile, metadataFile: path.join(dir, 'gateway.json'), app: { asarPath, version: 'fixture', fingerprint: 'fixture' },
    lifecycle: { status: async () => ({ available: true, running: true }), start: async () => { starts++; return { state: 'needs-close' }; } },
  };
  let gateway = await startGateway({ ...options, bridge: new MockBridge() });
  t.after(async () => {
    await gateway.stop();
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const expiredPage = await fetch(`${gateway.address}/codex/index.html`, { headers: { cookie: 'c2w_session=expired-fixture' }, redirect: 'manual' });
  assert.equal(expiredPage.status, 302);
  assert.equal(expiredPage.headers.get('location'), '/');
  assert.equal((await fetch(`${gateway.address}/api/native`, { method: 'POST', body: '{}' })).status, 401);
  const owner = async () => {
    const response = await fetch(gateway.address);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const status = await (await fetch(`${gateway.address}/api/status`, { headers: { cookie } })).json();
    return { cookie, csrf: status.csrf };
  };
  let session = await owner();
  const post = (url, body, credentials = session) => fetch(`${gateway.address}${url}`, { method: 'POST', headers: { cookie: credentials.cookie, 'X-C2W-CSRF': credentials.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const status = async () => (await fetch(`${gateway.address}/api/status`, { headers: { cookie: session.cookie } })).json();
  assert.equal((await status()).app.running, true);
  assert.equal((await (await post('/api/app/start', {})).json()).state, 'needs-close');
  assert.equal(starts, 1);
  const remote = gateway.auth.createSession(false);
  const remoteCredentials = { cookie: `c2w_session=${remote.id}`, csrf: remote.csrf };
  assert.equal((await post('/api/app/start', {}, remoteCredentials)).status, 403);
  assert.equal((await post('/api/network', { enabled: true }, remoteCredentials)).status, 403);
  assert.equal((await post('/api/network', { enabled: true })).status, 400);
  assert.equal((await post('/api/password', { password: 'fixture-only-password' })).status, 200);
  assert.equal((await post('/api/network', { enabled: true })).status, 202);
  await until(async () => (await status()).lan === true);
  assert.equal(new Auth(settingsFile).settings.network.lan, true);
  await gateway.stop();
  gateway = await startGateway({ ...options, bridge: new MockBridge() });
  session = await owner();
  assert.equal((await status()).lan, true);
  assert.equal((await post('/api/network', { enabled: false })).status, 202);
  await until(async () => (await status()).lan === false);
  assert.equal(new Auth(settingsFile).settings.network.lan, false);
});
