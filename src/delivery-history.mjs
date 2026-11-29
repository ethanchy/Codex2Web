// Retain only gateway -> page messages. A cursor is the last message actually
// applied by this page, not the last one the gateway queued on its TCP socket.
export class DeliveryHistory {
  constructor({ perClientBytes = 4 * 1024 * 1024, perClientCount = 4096,
    totalBytes = 32 * 1024 * 1024, totalCount = 32768 } = {}) {
    Object.assign(this, { perClientBytes, perClientCount, totalBytes, totalCount });
    this.order = new Set();
    this.bytes = 0;
  }
  create() { return { latest: 0, entries: new Set(), bytes: 0 }; }
  append(log, message) {
    const value = { ...message, seq: ++log.latest };
    const json = JSON.stringify(value);
    const entry = { log, seq: value.seq, json, bytes: Buffer.byteLength(json) };
    log.entries.add(entry);
    log.bytes += entry.bytes;
    this.order.add(entry);
    this.bytes += entry.bytes;
    while (log.bytes > this.perClientBytes || log.entries.size > this.perClientCount) this.remove(log.entries.values().next().value);
    while (this.bytes > this.totalBytes || this.order.size > this.totalCount) this.remove(this.order.values().next().value);
    return value;
  }
  remove(entry) {
    entry.log.entries.delete(entry);
    entry.log.bytes -= entry.bytes;
    this.order.delete(entry);
    this.bytes -= entry.bytes;
  }
  clear(log) { for (const entry of log.entries) this.remove(entry); }
  replay(log, cursor, send) {
    if (!Number.isSafeInteger(cursor) || cursor < log.latest - log.entries.size || cursor > log.latest) return false;
    for (const entry of log.entries) if (entry.seq > cursor) send(JSON.parse(entry.json));
    return true;
  }
}
