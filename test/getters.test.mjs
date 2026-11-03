import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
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
