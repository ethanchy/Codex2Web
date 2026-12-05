import test from 'node:test';
import assert from 'node:assert/strict';
import { queuePortRequest } from '../src/startup-batches.mjs';

test('a partial startup batch failure acknowledges its completed prefix and fences later requests', async () => {
  const gate = Promise.withResolvers();
  const queue = { tail: gate.promise };
  const batch = value => ({
    values: [value], bytes: 100,
    dispatchGroup(values) {
      assert.deepEqual(values, [[1], [2], [3]]);
      return { sent: 1, error: 'Fixture port error' };
    },
  });
  const invokedUnexpectedly = () => assert.fail('Only the grouped dispatch should reach the desktop');
  const first = queuePortRequest(queue, invokedUnexpectedly, batch(1));
  const second = queuePortRequest(queue, invokedUnexpectedly, batch(2));
  const third = queuePortRequest(queue, invokedUnexpectedly, batch(3));
  const later = queuePortRequest(queue, invokedUnexpectedly);
  const settled = Promise.allSettled([first, second, third, later]);
  gate.resolve();
  const [prefix, ...failed] = await settled;
  assert.deepEqual(prefix, { status: 'fulfilled', value: true });
  for (const result of failed) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.message, 'Fixture port error');
  }
});
