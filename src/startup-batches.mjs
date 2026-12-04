const maxBatches = 8;
const maxMessages = 64;
const maxBytes = 256 * 1024;

function append(queue, dispatch) {
  const result = queue.tail.then(dispatch);
  queue.tail = result.catch(error => { queue.failed = error; });
  return result;
}

export function queuePortRequest(queue, dispatch, batch) {
  if (!batch || batch.values.length >= maxMessages || batch.bytes >= maxBytes) {
    queue.openStartupGroup = null;
    return append(queue, () => {
      if (queue.failed) throw queue.failed;
      return dispatch();
    });
  }

  let group = queue.openStartupGroup;
  if (!group || group.batches.length >= maxBatches || group.messages + batch.values.length > maxMessages || group.bytes + batch.bytes > maxBytes) {
    const next = { batches: [], messages: 0, bytes: 0 };
    queue.openStartupGroup = group = next;
    // Join work that is already waiting behind another call. Clear the group
    // before dispatch so in-flight requests keep their original boundary.
    next.result = append(queue, async () => {
      if (queue.openStartupGroup === next) queue.openStartupGroup = null;
      if (queue.failed) throw queue.failed;
      if (next.batches.length === 1) return { sent: 1, value: await dispatch() };

      const receipt = await batch.dispatchGroup(next.batches);
      const sent = receipt?.sent;
      if (!Number.isSafeInteger(sent) || sent < 0 || sent > next.batches.length) throw new Error('Invalid startup batch receipt');
      if (sent === next.batches.length) return { sent, value: true };
      const error = new Error(receipt.error || 'Startup batch failed');
      queue.failed = error;
      return { sent, value: true, error };
    });
  }

  const index = group.batches.length;
  group.batches.push(batch.values);
  group.messages += batch.values.length;
  group.bytes += batch.bytes;
  return group.result.then(receipt => {
    if (index >= receipt.sent) throw receipt.error;
    return receipt.value;
  });
}
