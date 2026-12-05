import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { MessageChannel } from 'node:worker_threads';
import { decode } from '../src/wire.mjs';

test('bootstrap snapshots only explicitly stable zero-argument getters and leaves changing values live', async () => {
  let live = 42, reads = 0;
  const bridge = {
    getPlatform: () => { reads++; return 'win32'; }, getElectronVersion: () => undefined,
    isPackaged: () => false, getAppVersion: version => version,
    getNodeVersion: () => { throw new Error('unavailable'); },
    getLiveCounter: () => live, isNewFeatureEnabled: () => live > 42,
    getPermissionMode: () => { throw new Error('must not be prefetched'); },
    getSentryInitOptions: () => ({ appVersion: 'fixture' }),
  };
  const context = vm.createContext({ electronBridge: bridge, __codex2webTransport() {}, addEventListener() {}, removeEventListener() {} });
  const source = fs.readFileSync(new URL('../src/renderer-agent.js', import.meta.url), 'utf8');
  const snapshot = decode(vm.runInContext(source, context));
  assert.equal(snapshot.getterValues.getPlatform, 'win32');
  assert.equal(snapshot.getterValues.isPackaged, false);
  assert.ok(Object.hasOwn(snapshot.getterValues, 'getElectronVersion'));
  assert.equal(snapshot.getterValues.getElectronVersion, undefined);
  for (const name of ['getAppVersion', 'getNodeVersion', 'getLiveCounter', 'isNewFeatureEnabled', 'getPermissionMode']) assert.equal(Object.hasOwn(snapshot.getterValues, name), false);
  assert.equal(reads, 1);
  live = 43;
  assert.equal(await context.__codex2webAgent.call('fixture', 'getLiveCounter', []), 43);
  assert.equal(await context.__codex2webAgent.call('fixture', 'isNewFeatureEnabled', []), true);
});

test('renderer agent relays app-server manager ports and worker subscriptions per client', async t => {
  const emitted = [];
  let workerCallback, unsubscribed = false, managerMetadata;
  const bridge = {
    getSentryInitOptions: () => ({ appVersion: 'fixture' }),
    subscribeToWorkerMessages: (_workerId, fn) => { workerCallback = fn; return () => { unsubscribed = true; }; },
  };
  const context = vm.createContext({
    electronBridge: bridge, MessageChannel,
    __codex2webTransport: value => emitted.push(JSON.parse(value)),
    addEventListener() {}, removeEventListener() {},
    location: { origin: 'app://-' },
    postMessage(data, _origin, ports) {
      if (data.type !== 'codex_desktop:connect-app-server-manager') return;
      managerMetadata = { hostId: data.hostId, generation: data.generation };
      const port = ports[0]; port.on('message', value => port.postMessage(value)); port.start();
    },
  });
  const source = fs.readFileSync(new URL('../src/renderer-agent.js', import.meta.url), 'utf8');
  decode(vm.runInContext(source, context));
  t.after(() => context.__codex2webAgent.stop());
  const portId = '12345678-1234-1234-1234-123456789abc';
  assert.equal(context.__codex2webAgent.connectManager('client-a', portId, 'host-a', 7), true);
  assert.deepEqual(managerMetadata, { hostId: 'host-a', generation: 7 });
  context.__codex2webAgent.send('client-a', portId, { sequence: 1 });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(emitted.some(value => value.type === 'port' && value.clientId === 'client-a' && value.portId === portId && value.data.sequence === 1));
  assert.equal(context.__codex2webAgent.subscribeWorker('client-a', 'fixture-worker'), true);
  workerCallback({ sequence: 2 });
  assert.ok(emitted.some(value => value.type === 'event' && value.clientId === 'client-a' && value.channel === 'codex_desktop:worker:fixture-worker:for-view' && value.args[0].sequence === 2));
  assert.equal(context.__codex2webAgent.unsubscribeWorker('client-a', 'fixture-worker'), true);
  assert.equal(unsubscribed, true);
  const other = context.__codex2webAgent.sendStartupBatches('client-b', portId, [[{ sequence: 3 }], [{ sequence: 4 }]]);
  assert.equal(other.sent, 0);
  const partial = context.__codex2webAgent.sendStartupBatches('client-a', portId, [[{ sequence: 5 }], [], [{ sequence: 6 }]]);
  assert.deepEqual({ ...partial }, { sent: 1, error: 'Invalid message batch' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(emitted.filter(value => value.type === 'port').map(value => value.data.sequence), [1, 5]);
});
