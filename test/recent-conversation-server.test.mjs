import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { writeAsar } from './helpers/asar-fixture.mjs';
import { startGateway } from '../src/server.mjs';
import { PROJECT_ROOT } from '../src/paths.mjs';

class ReadyBridge extends EventEmitter {
  state = 'ready';
  port = 9222;
  diagnostics = [];
  snapshot = { version: 'fixture' };
  async request(method, [threadId] = []) {
    if (method === 'bootstrap') return { knownRecentThread: Boolean(threadId && this.knownThreadId === threadId) };
    throw new Error(`unexpected ${method}`);
  }
  closeClient() {}
  async stop() { this.state = 'stopped'; }
}

test('gateway persists one global recent conversation across clients and restarts', async t => {
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'recent-conversation-'));
  const asarPath = path.join(dir, 'app.asar');
  writeAsar(asarPath, { 'webview/index.html': '<html><head></head><body>fixture</body></html>' });
  const options = { port: 0, dataRoot: dir, settingsFile: path.join(dir, 'settings.json'), metadataFile: path.join(dir, 'gateway.json'),
    recentConversationFile: path.join(dir, 'recent.json'), app: { asarPath, version: 'fixture', fingerprint: '81c9403b9a9f9becaeed' },
    lifecycle: { status: async () => ({ available: true, running: true }), start: async () => ({ state: 'ready' }) } };
  const bridge = new ReadyBridge();
  let gateway = await startGateway({ ...options, bridge });
  t.after(async () => {
    await gateway.stop();
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const open = async (search = '') => {
    const root = await fetch(gateway.address), cookie = root.headers.get('set-cookie').split(';')[0];
    const status = await (await fetch(`${gateway.address}/api/status`, { headers: { cookie } })).json();
    const html = await (await fetch(`${gateway.address}/codex/index.html${search}`, { headers: { cookie } })).text();
    const match = /window\.__C2W_CONFIG__=(.*?);<\/script>/.exec(html);
    assert.ok(match, html.slice(0, 1000));
    const config = JSON.parse(match[1]);
    return { cookie, csrf: status.csrf, config, html };
  };
  const first = await open();
  assert.equal(first.config.recentConversation, null);
  assert.equal(first.config.startupBatchUntilComposer, true);
  const id = '00000000-0000-4000-8000-000000000042';
  const conversation = { routeKind: 'local-thread', conversationId: id, hostId: null, pathname: `/local/${id}`,
    routeTemplate: '/local/:conversationId', search: '' };
  const response = await fetch(`${gateway.address}/api/recent-conversation`, { method: 'POST', headers: { cookie: first.cookie,
    'X-C2W-CSRF': first.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: first.config.clientId, conversation }) });
  assert.equal(response.status, 200);
  const second = await open();
  assert.equal(second.config.recentConversation.conversationId, id);
  assert.doesNotMatch(second.html, /name="initial-route"/);
  bridge.knownThreadId = id;
  assert.ok((await open()).html.includes(`<meta name="initial-route" content="/local/${id}">`));
  assert.doesNotMatch((await open('?initialRoute=%2Fsettings')).html, /name="initial-route"/);
  await gateway.stop();
  gateway = await startGateway({ ...options, bridge: new ReadyBridge() });
  const afterRestart = await open();
  assert.equal(afterRestart.config.recentConversation.conversationId, id);
  assert.doesNotMatch(afterRestart.html, /name="initial-route"/);
  assert.equal(JSON.parse(fs.readFileSync(options.recentConversationFile, 'utf8')).conversationId, id);
});
