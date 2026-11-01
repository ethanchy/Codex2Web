import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// ASAR uses two Chromium Pickles before the concatenated file bytes.
export function writeAsar(file, input) {
  const header = { files: {} };
  const buffers = [];
  let offset = 0;
  for (const [name, value] of Object.entries(input)) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const parts = name.split('/');
    let node = header;
    for (const part of parts.slice(0, -1)) node = node.files[part] ||= { files: {} };
    const blockSize = 4 * 1024 * 1024;
    const blocks = [];
    for (let i = 0; i < data.length; i += blockSize) {
      blocks.push(crypto.createHash('sha256').update(data.subarray(i, i + blockSize)).digest('hex'));
    }
    if (!blocks.length) blocks.push(crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
    node.files[parts.at(-1)] = {
      size: data.length,
      offset: String(offset),
      integrity: { algorithm: 'SHA256', hash: crypto.createHash('sha256').update(data).digest('hex'), blockSize, blocks },
    };
    offset += data.length;
    buffers.push(data);
  }
  const json = Buffer.from(JSON.stringify(header));
  const payloadSize = 4 + json.length;
  const aligned = Math.ceil(payloadSize / 4) * 4;
  const headerPickle = Buffer.alloc(4 + aligned);
  headerPickle.writeUInt32LE(aligned, 0);
  headerPickle.writeUInt32LE(json.length, 4);
  json.copy(headerPickle, 8);
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([sizePickle, headerPickle, ...buffers]));
  return crypto.createHash('sha256').update(json).digest('hex');
}
