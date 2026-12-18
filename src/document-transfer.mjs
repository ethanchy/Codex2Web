import { randomBytes } from 'node:crypto';

const MiB = 1024 * 1024;
const types = new Map([
  ['application/pdf', 'pdf'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
]);

// RFC single byte ranges; never interpret an offset as a filesystem path.
export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const [first, last] = match.slice(1).map(Number);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  const start = match[1] ? first : Math.max(0, size - last);
  const end = match[1] && match[2] ? Math.min(size - 1, last) : size - 1;
  return start <= end ? { start, end } : null;
}

// Only hold snapshots already returned by the official App Host to this
// specific client. Neither creating nor redeeming a ticket can open a file.
export class DocumentTransfers {
  constructor({ threshold = MiB, perClient = 80 * MiB, total = 192 * MiB, idleMs = 15 * 60000 } = {}) {
    Object.assign(this, { threshold, perClient, total, idleMs });
    this.entries = new Map();
    this.bytes = 0;
  }

  remove(id, item) {
    this.entries.delete(id);
    this.bytes -= item.bytes.length;
    for (const response of item.active) response.destroy();
  }

  sweep(now = Date.now()) {
    for (const [id, item] of this.entries) if (item.expires <= now) this.remove(id, item);
  }

  clear(client) {
    for (const [id, item] of this.entries) if (!client || item.client === client) this.remove(id, item);
  }

  // Local CSV replies carry bytes and an etag, but no MIME type. The
  // request hint can select a transport only for this page's own replies.
  expectCsv(client, portId, ids) {
    const pending = client.csvReads ??= new Set();
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id < 1) continue;
      if (pending.size >= 64) pending.delete(pending.values().next().value);
      pending.add(portId + ':' + id);
    }
  }

  detach(client, message) {
    const data = message.data;
    if (message.type !== 'port' || message.clientId !== client.id || !Array.isArray(data) ||
        (data[0] !== 'resolve' && data[0] !== 'reject') || !Number.isSafeInteger(data[1])) return message;
    const csv = client.csvReads?.delete(message.portId + ':' + data[1]);
    if (data[0] !== 'resolve' || data.length !== 3 || message.ports?.length) return message;
    const result = data[2], raw = result?.bytes;
    let text = result?.contentsBase64, field;
    if (csv && raw?.[0] === 'bytes' && raw[1]?.__c2w === 'bytes' && raw[1].type === 'Uint8Array') {
      text = raw[1].data; field = 'bytes';
    } else if (csv && typeof result?.blob === 'string') {
      text = result.blob; field = 'blob';
    }
    if (typeof text !== 'string' || text.length < this.threshold * 4 / 3) return message;
    const format = csv ? 'csv' : types.get(result.mimeType);
    if (!format || result.tooLarge) return message;
    const size = text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
    if (size < this.threshold) return message;
    const fail = () => ({ ...message, data: ['reject', data[1], ['error', 'Error', '文档超过预览容量或数据无效，请重新打开。']] });
    if (!Number.isInteger(size) || size > Math.min(40 * MiB, this.perClient, this.total)) return fail();
    const bytes = Buffer.from(text, 'base64');
    if (bytes.length !== size) return fail();
    const now = Date.now();
    this.sweep(now);
    let owned = 0;
    for (const item of this.entries.values()) if (item.client === client) owned += item.bytes.length;
    // Evict only idle transfers. A new preview must not interrupt an active download.
    for (const [id, item] of this.entries) {
      if (owned + size <= this.perClient) break;
      if (item.client === client && !item.active.size) {
        owned -= item.bytes.length;
        this.remove(id, item);
      }
    }
    if (owned + size > this.perClient) return fail();
    for (const [id, item] of this.entries) {
      if (this.bytes + size <= this.total) break;
      if (!item.active.size) this.remove(id, item);
    }
    if (this.bytes + size > this.total) return fail();
    const ticket = randomBytes(24).toString('hex');
    this.entries.set(ticket, { client, bytes, active: new Set(), expires: now + this.idleMs });
    this.bytes += size;
    return { ...message, data: ['resolve', data[1], { ...result, [field ?? 'contentsBase64']: null }],
      documentTransfer: { ticket, size, format, ...(field ? { field } : {}) } };
  }

  serve(req, res, client) {
    res.setHeader('Cache-Control', 'private, no-store');
    const id = req.headers['x-c2w-document'];
    const item = this.entries.get(id);
    if (!item || item.client !== client || item.expires <= Date.now()) {
      res.writeHead(404); return res.end();
    }
    if (item.active.size >= 8) { res.writeHead(429); return res.end(); }
    const size = item.bytes.length, block = req.headers['x-c2w-block'];
    if (block !== undefined && req.headers.range !== undefined) {
      res.writeHead(400); return res.end();
    }
    const range = block ?? req.headers.range;
    const span = range === undefined ? { start: 0, end: size - 1 } : byteRange(range, size);
    res.setHeader('Accept-Ranges', 'bytes');
    if (!span) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); }
    this.entries.delete(id);
    item.expires = Date.now() + this.idleMs;
    this.entries.set(id, item);
    item.active.add(res);
    res.once('close', () => item.active.delete(res));
    const { start, end } = span;
    res.writeHead(req.headers.range === undefined ? 200 : 206, {
      'Content-Type': 'application/octet-stream', 'Content-Length': end - start + 1,
      ...(range === undefined ? {} : { [block === undefined ? 'Content-Range' : 'X-C2W-Block']: `bytes ${start}-${end}/${size}` }),
    });
    res.end(item.bytes.subarray(start, end + 1));
  }
}
