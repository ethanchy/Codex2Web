import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AsarReader } from '../src/asar.mjs';
import { writeAsar } from './helpers/asar-fixture.mjs';
import { derivePreloadMethods, discoverApp } from '../src/discovery.mjs';
import { encode, decode } from '../src/wire.mjs';
import { Auth } from '../src/auth.mjs';
import { PROJECT_ROOT } from '../src/paths.mjs';

function temporary(t) {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'unit-'));
  t.after(() => { if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup'); fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
test('ASAR reader preserves official resource bytes and rejects traversal', async t => {
  const file = path.join(temporary(t), 'fixture.asar');
  const bytes = Buffer.from([0, 255, 39, 128]);
  writeAsar(file, { 'package.json': '{"version":"test"}', 'webview/assets/a.bin': bytes });
  const reader = new AsarReader(file);
  assert.deepEqual(reader.read('webview/assets/a.bin'), bytes);
  assert.deepEqual(await reader.readAsync('webview/assets/a.bin'), bytes);
  await assert.rejects(reader.readAsync('../package.json'), /Unsafe/);
  assert.equal(reader.json('package.json').version, 'test');
  assert.throws(() => reader.read('../package.json'), /Unsafe/);
  assert.throws(() => reader.read('webview/../../package.json'), /Unsafe/);
  assert.deepEqual(reader.list('webview/'), ['webview/assets/a.bin']);
  reader.close();
});
test('preload discovery keeps JavaScript names distinct from IPC channels', () => {
  const methods = derivePreloadMethods('connectGitWorker:e=>o.ipcRenderer.invoke("codex_desktop:connect-git-worker",e),acknowledgeChunkedMessage:(e,t)=>{o.ipcRenderer.send("codex_desktop:chunked-message-ack",e,t)}');
  assert.equal(methods.connectGitWorker.channel, 'codex_desktop:connect-git-worker');
  assert.equal(methods.acknowledgeChunkedMessage.mode, 'send');
});
test('App discovery supports the split webview.asar layout', t => {
  const root = temporary(t), resources = path.join(root, 'resources');
  fs.writeFileSync(path.join(root, 'ChatGPT.exe'), 'fixture');
  writeAsar(path.join(resources, 'app.asar'), {
    'package.json': JSON.stringify({ version: '26.fixture', main: '.vite/build/early-bootstrap.js' }),
    '.vite/build/preload.js': 'a.ipcRenderer.invoke("codex_desktop:message-from-view");a.ipcRenderer.postMessage("codex_desktop:connect-app-host")',
  });
  const webviewAsar = path.join(resources, 'webview.asar');
  writeAsar(webviewAsar, { 'webview/index.html': '<html><head></head><body>split fixture</body></html>' });
  const app = discoverApp(root);
  assert.equal(app.version, '26.fixture');
  assert.equal(app.asarPath, webviewAsar);
  assert.equal(app.mainAsarPath, path.join(resources, 'app.asar'));
  assert.equal(app.compatibleStructure, true);
  assert.deepEqual(app.missing, []);
});
test('conversation width highlight follows the open panel rather than a saved width', () => {
  const bridge = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'bridge.js'), 'utf8');
  const css = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'mobile.css'), 'utf8');
  assert.doesNotMatch(bridge, /codex2web-width-button[^\n]*classList\.toggle\(['"]active/);
  assert.doesNotMatch(css, /\.codex2web-width-button\.active/);
  assert.match(css, /\.codex2web-width-button\[aria-pressed=["']true["']\]/);
});
test('legacy WebViews receive URL and asynchronous WASM compatibility', () => {
  const bridge = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'bridge.js'), 'utf8');
  const server = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'server.mjs'), 'utf8');
  assert.match(bridge, /typeof URL\.parse !== ['"]function['"]/);
  assert.match(bridge, /URL, ['"]parse['"][^]+new URL\(input, base\)[^]+catch \{ return null; \}/);
  assert.match(bridge, /typeof URL\.canParse !== ['"]function['"]/);
  assert.match(bridge, /URL, ['"]canParse['"][^]+catch \{ return false; \}/);
  assert.match(bridge, /WebAssembly\.compile\(source\)/);
  assert.match(bridge, /WebAssembly\.instantiate\(compiled/);
  assert.match(bridge, /Object\.defineProperty\(WebAssembly, ['"]Instance['"]/);
  assert.match(bridge, /__C2W_WASM_COMPAT_READY__/);
  assert.match(server, /api\/compat\/highlighter-wasm/);
  assert.match(server, /new WebAssembly\.Module/);
});
test('narrow side panels hide their conversation underlay and occupy the full workspace', () => {
  const bridge = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'bridge.js'), 'utf8');
  const css = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'mobile.css'), 'utf8');
  assert.match(bridge, /data-app-shell-trailing-sidebar-visible/);
  assert.match(bridge, /data-c2w-mobile-(?:left|right)-panel-open/);
  assert.match(bridge, /data-c2w-mobile-panel-underlay/);
  assert.match(bridge, /data-app-shell-workspace-layout-toggle=.{0,20}right-panel/);
  assert.doesNotMatch(bridge, /threadRightToggle\.click/);
  assert.match(bridge, /data-interactive-row-button/);
  assert.match(bridge, /(?:开始新聊天|start new chat)/i);
  assert.match(bridge, /data-c2w-mobile-right-redundant-control/);
  assert.match(bridge, /data-c2w-mobile-right-full-toggle/);
  assert.match(bridge, /data-c2w-mobile-thread-right-content/);
  assert.match(bridge, /data-c2w-mobile-right-new-tab/);
  assert.match(bridge, /aria-hidden=[^\n]+data-app-shell-active-page/);
  assert.match(bridge, /markedThreadLayout[^\n]+data-c2w-mobile-thread-layout/);
  assert.doesNotMatch(bridge, /data-c2w-mobile-thread-right-header/);
  assert.match(css, /data-c2w-mobile-left-panel-open[^}]+position:\s*fixed/is);
  assert.match(css, /data-c2w-mobile-left-panel-open[^}]+\[role=["']separator["']\][^}]+display:\s*none/is);
  assert.match(css, /data-c2w-mobile-right-panel-open[^}]+data-c2w-mobile-thread-right-panel[^}]+width:\s*100vw/is);
  assert.match(css, /data-c2w-mobile-right-panel-open[^}]+data-c2w-mobile-panel-underlay/is);
  assert.match(css, /data-c2w-mobile-right-redundant-control[^}]+display:\s*none/is);
  assert.match(css, /data-c2w-mobile-right-full-toggle[^}]+width:\s*32px/is);
  assert.match(css, /data-c2w-mobile-thread-right-content[^}]+width:\s*100%/is);
  assert.match(css, /data-c2w-mobile-right-new-tab[^}]+padding-block-start/is);
  assert.doesNotMatch(css, /data-c2w-mobile-thread-right-header/);
});
test('wire format preserves typed arrays, large integers and undefined values', () => {
  const input = { data: new Uint8Array([0, 1, 255]), large: 9999999999999999999n, missing: undefined, nested: [undefined, new Int16Array([-8, 30])] };
  const result = decode(JSON.parse(JSON.stringify(encode(input))));
  assert.deepEqual(result, input);
});
test('passwords are hashed and sessions reject expired credentials', t => {
  const file = path.join(temporary(t), 'settings.json');
  const auth = new Auth(file);
  auth.setPassword('test-local-password');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('test-local-password'));
  assert.equal(auth.verifyPassword('test-local-password', 'test'), true);
  assert.equal(auth.verifyPassword('incorrect', 'test'), false);
  const session = auth.createSession();
  assert.equal(auth.getSession({ headers: { cookie: `c2w_session=${session.id}` } }), session);
  session.expires = 0;
  assert.equal(auth.getSession({ headers: { cookie: `c2w_session=${session.id}` } }), null);
});
