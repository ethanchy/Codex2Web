import test from 'node:test';
import assert from 'node:assert/strict';
import { networkAccess } from '../src/network.mjs';

test('shareable addresses include every usable interface without subnet restrictions', () => {
  const interfaces = {
    loopback: [{ address: '127.0.0.1', internal: true }, { address: '::1', internal: true }],
    ethernet: [{ address: '192.168.1.20', internal: false }],
    vpn: [{ address: '100.101.102.103', internal: false }, { address: 'FD00:0:0:0:0:0:0:7', internal: false }],
    other: [{ address: '198.18.0.2', internal: false }, { address: '2001:db8::7', internal: false }],
    duplicate: [{ address: '100.101.102.103', internal: false }],
    linkLocal: [{ address: 'fe80::7%12', internal: false }, { address: 'fe80::8', internal: false }],
  };
  const { hosts, addresses } = networkAccess(4237, interfaces, 'TEST-PC');
  assert.deepEqual(addresses, [
    'http://192.168.1.20:4237', 'http://100.101.102.103:4237', 'http://[fd00::7]:4237',
    'http://198.18.0.2:4237', 'http://[2001:db8::7]:4237',
  ]);
  for (const address of addresses) assert.ok(hosts.has(new URL(address).hostname));
  assert.ok(hosts.has('test-pc'));
  assert.ok(hosts.has('[::1]'));
  assert.equal(hosts.has('malicious.example'), false);
});
