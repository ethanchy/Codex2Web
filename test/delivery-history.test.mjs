import test from 'node:test';
import assert from 'node:assert/strict';
import { DeliveryHistory } from '../src/delivery-history.mjs';

test('resume cursor covers the network-loss boundary and evicts whole messages within both budgets', () => {
  const history = new DeliveryHistory({perClientCount: 3, totalCount: 4, perClientBytes: 200, totalBytes: 270});
  const a = history.create(), b = history.create();
  for (const text of ['already applied', 'in TCP', 'while disconnected']) history.append(a, {text});
  history.append(b, {text:'other page'});
  history.append(a, {text:'before attach'});
  const received = [];
  assert.equal(history.replay(a, 1, m => received.push(m)), true);
  assert.deepEqual(received.map(m => [m.seq, m.text]), [[2,'in TCP'],[3,'while disconnected'],[4,'before attach']]);
  for (const invalid of [0, NaN, 5, -1]) assert.equal(history.replay(a, invalid, assert.fail), false);
  history.append(b, {text: 'large'.repeat(100)});
  assert.equal(history.replay(b, 0, assert.fail), false);
  assert.equal(history.replay(b, b.latest, assert.fail), true);
  history.clear(a); history.clear(b);
  assert.equal(history.order.size, 0);
  assert.equal(history.bytes, 0);
});
