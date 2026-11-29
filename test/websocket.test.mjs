import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { gunzipSync, gzipSync } from 'node:zlib';
import { SocketPeer } from '../src/websocket.mjs';

class Socket extends EventEmitter {
  constructor() { super(); this.packets = []; this.writableLength = 0; }
  setNoDelay() {}
  setKeepAlive() {}
  write(packet) { this.packets.push(packet); return true; }
  end(packet) { this.write(packet); this.destroy(); }
  destroy() { this.emit('close'); }
}

test('socket permits two missed mobile heartbeats before closing on the third', t => {
  const socket = new Socket(), peer = new SocketPeer(socket, Buffer.alloc(0)); t.after(() => peer.close());
  peer.heartbeatTick(); peer.heartbeatTick();
  assert.equal(peer.closed, false);
  assert.deepEqual(socket.packets.slice(-2).map(packet => unpack(packet).opcode), [9, 9]);
  peer.heartbeatTick(); assert.equal(peer.closed, true);
});
function masked(data, opcode = 1, final = true) {
  const bytes = Buffer.from(data), key = Buffer.from([1, 3, 5, 7]);
  const header = Buffer.alloc(bytes.length < 126 ? 2 : 4);
  header[0] = (final ? 128 : 0) | opcode;
  if (bytes.length < 126) header[1] = bytes.length | 128;
  else { header[1] = 126 | 128; header.writeUInt16BE(bytes.length, 2); }
  const body = Buffer.from(bytes); for (let i = 0; i < body.length; i++) body[i] ^= key[i % 4];
  return Buffer.concat([header, key, body]);
}
function unpack(packet) {
  let size = packet[1] & 127, offset = 2;
  if (size === 126) { size = packet.readUInt16BE(2); offset = 4; }
  if (size === 127) { size = Number(packet.readBigUInt64BE(2)); offset = 10; }
  return { opcode: packet[0] & 15, data: packet.subarray(offset, offset + size) };
}

test('socket accepts split masked frames and fragmented UTF-8 with interleaved ping', async t => {
  const socket = new Socket(), peer = new SocketPeer(socket, Buffer.alloc(0)); t.after(() => peer.close());
  const messages = []; peer.on('message', message => messages.push(message));
  const bytes = Buffer.from('中文消息');
  const first = masked(bytes.subarray(0, 4), 1, false);
  peer.read(first.subarray(0, 3)); peer.read(first.subarray(3));
  peer.read(masked('ping', 9));
  peer.read(masked(bytes.subarray(4), 0));
  await peer.delivery;
  assert.deepEqual(messages, ['中文消息']);
  assert.equal(unpack(socket.packets[0]).opcode, 10);
});

test('gzip uploads retain order with following plain messages and reject invalid compressed data', async t => {
  const peer = new SocketPeer(new Socket(), Buffer.alloc(0), true); t.after(() => peer.close());
  const messages = []; peer.on('message', text => messages.push(JSON.parse(text).id));
  peer.read(masked(gzipSync(JSON.stringify({ id: 1, text: 'payload'.repeat(5000) })), 2));
  peer.read(masked(JSON.stringify({ id: 2 })));
  await peer.delivery; assert.deepEqual(messages, [1, 2]);
  peer.read(masked('not gzip', 2)); await peer.delivery; assert.equal(peer.closed, true);
});

test('socket batches gzip payloads without changing event order', async t => {
  const socket = new Socket(), peer = new SocketPeer(socket, Buffer.alloc(0), true); t.after(() => peer.close());
  peer.send({ type: 'event', text: '状态'.repeat(2000) }); peer.send({ type: 'result', id: 1 });
  await peer.flush();
  const packet = unpack(socket.packets[0]);
  assert.equal(packet.opcode, 2);
  const values = JSON.parse(gunzipSync(packet.data));
  assert.equal(values[0].type, 'event'); assert.equal(values[1].id, 1);
  assert.ok(packet.data.length < 300);
});

test('socket rejects unmasked frames, illegal continuations, invalid UTF-8 and oversized frames', () => {
  for (const input of [Buffer.from([0x81, 1, 65]), masked('orphan', 0), masked(Buffer.from([255]))]) {
    const peer = new SocketPeer(new Socket(), Buffer.alloc(0)); peer.read(input); assert.equal(peer.closed, true);
  }
  const big = Buffer.alloc(10); big[0] = 0x81; big[1] = 0xff; big.writeBigUInt64BE(32n * 1024n * 1024n, 2);
  const peer = new SocketPeer(new Socket(), Buffer.alloc(0)); peer.read(big); assert.equal(peer.closed, true);
});
