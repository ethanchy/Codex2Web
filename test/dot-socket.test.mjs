import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import { dotSocketAsset, dotSocketChunkFor, dotSocketImports, dotSocketPath, relayDotSocketAsset } from '../src/dot-socket.mjs';

const path = '/p29/ws/user/fixture-scope?verify=fixture';
const address = 'wss://ws.chatgpt.com' + path;

test('Dot relay assets are selected by verified fingerprint and actual archive entry', () => {
  const previous = 'assets/async/400187.2ef54b8a93.js', current = 'assets/async/710843.f4148803f3.js';
  const previousApp = '8fe9cbdf8719612fa139', currentApp = '81c9403b9a9f9becaeed';
  const archive = { entry: name => [previous, current].some(file => name === `webview/${file}`) };
  assert.equal(dotSocketChunkFor(previousApp, archive), previous);
  assert.equal(dotSocketChunkFor(currentApp, archive), current);
  const latest = 'assets/async/448563.6989a96064.js';
  assert.equal(dotSocketChunkFor('04d37431e2ee593292e3', { entry: name => name === 'webview/' + latest }), latest);
  assert.equal(dotSocketChunkFor('04d37431e2ee593292e3', archive), null);
  assert.equal(dotSocketChunkFor('unverified', archive), null);
  assert.equal(dotSocketChunkFor(currentApp, { entry: name => name === `webview/${previous}` }), null);
  const base = `/codex/_v/${currentApp}/_cache/1/`;
  const variant = '/' + dotSocketAsset(current);
  assert.deepEqual(dotSocketImports(base, current), { ['/' + current]: variant, ['/codex/' + current]: variant, [base + current]: variant });
});

test('Dot asset patch preserves the original provider when an anchor changes', () => {
  const lookup = 'getTopic(e){let t=this.topics.get(e);return t}';
  const source = `export const m={BCjz:(function(e,t,n){class Client{${lookup}}class Transport{open(t){let n=new WebSocket(t);this.socket=n,n.addEventListener("open",()=>{});}}}),Kwur:(function(e,t,n){})};`;
  const bytes = Buffer.from(source), patched = relayDotSocketAsset(bytes).toString('utf8');
  assert.match(patched, /c2wDotTransports\.add\(this\.socket\)/);
  assert.match(patched, /let n=c2wConnectDot\(this,t\);this\.socket=n,n\.addEventListener\("open"/);
  assert.ok(bytes.equals(Buffer.from(source)));
  const updated = source.replace('Kwur:', 'Gm6g:');
  assert.match(relayDotSocketAsset(Buffer.from(updated)).toString('utf8'), /c2wConnectDot\(this,t\)/);
  for (const incompatible of [source.replace(lookup, ''), source.replace(lookup, lookup.repeat(2)), 'export const other = true;',
    source.replace('Kwur:', 'Test:(function(e,t,n){}),Kwur:')]) {
    const input = Buffer.from(incompatible);
    assert.equal(relayDotSocketAsset(input), input);
  }
});

test('Dot relay only accepts the fixed signed production user endpoint', () => {
  assert.equal(dotSocketPath(address), path);
  for (const unsupported of [address.replace('p29', 'other'), address.replace('/user/', '/other/'),
    address.replace('ws.chatgpt.com', 'ws.chatgpt.com.example'), address.replace('ws.chatgpt.com', 'user:pass@ws.chatgpt.com'),
    address.replace('ws.chatgpt.com', 'ws.chatgpt.com:8443'), address + '#fragment', address.replace('verify', 'other'),
    address.replace('wss:', 'ws:'), 'wss://127.0.0.1' + path, 'wss://[::1]' + path]) assert.equal(dotSocketPath(unsupported), null);
});

class FakeSocket extends EventTarget {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  static instances = [];
  readyState = 0; bufferedAmount = 0; sent = [];
  constructor(url, protocols) { super(); this.url = String(url); this.protocols = protocols; FakeSocket.instances.push(this); }
  send(data) { this.sent.push(data); }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  input(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
  close(code = 1000) { this.readyState = 3; this.dispatchEvent(new FakeCloseEvent('close', { code })); }
}
class FakeCloseEvent extends Event { constructor(type, { code }) { super(type); this.code = code; } }

test('browser waits for upstream open, passes Dot frames and falls back once after a failed relay', () => {
  const src = fs.readFileSync(new URL('../web/dot-socket.js', import.meta.url), 'utf8');
  const load = href => {
    const window = { __C2W_CONFIG__: { dotRelay: true, clientId: 'id', csrf: 'csrf' }, WebSocket: FakeSocket };
    runInNewContext(src, { window, URL, location: { href }, Event, EventTarget, MessageEvent, CloseEvent: FakeCloseEvent });
    return window.__C2W_OPEN_DOT_SOCKET__;
  };
  assert.equal(load('http://phone.example/index.html'), undefined);
  assert.equal(load('http://127.0.0.1/index.html'), undefined);
  const connect = load('https://phone.example/index.html');
  const owner = {};
  assert.equal(connect('wss://other.invalid' + path, owner), null);
  const socket = connect(address, owner), peer = FakeSocket.instances.at(-1), events = [];
  socket.addEventListener('open', () => events.push('open'));
  socket.addEventListener('message', event => events.push(event.data));
  assert.equal(peer.url, 'wss://phone.example/api/dot-socket?clientId=id');
  assert.equal(peer.protocols, 'c2w-dot-v1.csrf');
  peer.open();
  assert.deepEqual(events, []);
  assert.deepEqual(JSON.parse(peer.sent[0]), { type: 'connect', address });
  peer.input(JSON.stringify([{ type: 'open' }, { type: 'message', data: 'fixture' }]));
  assert.deepEqual(events, ['open', 'fixture']);
  socket.send('subscription');
  assert.deepEqual(JSON.parse(peer.sent[1]), { type: 'message', data: 'subscription' });
  socket.close();

  const retry = connect(address, owner), failure = FakeSocket.instances.at(-1);
  let code;
  retry.addEventListener('close', event => { code = event.code; });
  failure.open(); failure.input(JSON.stringify({ type: 'close', code: 1006 }));
  assert.equal(code, 1006);
  assert.equal(connect(address, owner), null);
  assert.ok(connect(address, owner));
});

test('renderer relays only the client-owned socket and keeps the desktop TLS destination fixed', () => {
  const emitted = [];
  const src = fs.readFileSync(new URL('../src/renderer-agent.js', import.meta.url), 'utf8');
  const context = { URL, WebSocket: FakeSocket, electronBridge: {}, addEventListener() {}, removeEventListener() {},
    __codex2webTransport: message => emitted.push(JSON.parse(message)) };
  runInNewContext(src, context);
  const agent = context.__codex2webAgent;
  assert.equal(agent.openDotSocket('a', 'refused', '//other.invalid' + path), false);
  assert.equal(agent.openDotSocket('a', 'refused', '/p29/ws/user/fixture?not-signed=1'), false);
  assert.equal(agent.openDotSocket('a', 'socket', path), true);
  const peer = FakeSocket.instances.at(-1);
  assert.equal(peer.url, address);
  assert.equal(peer.protocols, undefined);
  peer.open();
  assert.equal(agent.sendDotSocket('b', 'socket', 'bad owner'), false);
  assert.equal(agent.sendDotSocket('a', 'socket', 'subscribe'), true);
  assert.deepEqual(peer.sent, ['subscribe']);
  peer.input('received');
  assert.deepEqual(emitted, [{ type: 'dot-socket', clientId: 'a', socketId: 'socket', kind: 'open' },
    { type: 'dot-socket', clientId: 'a', socketId: 'socket', kind: 'message', data: 'received' }]);
  agent.closeClient('a');
  assert.equal(peer.readyState, FakeSocket.CLOSED);
  assert.equal(agent.sendDotSocket('a', 'socket', 'late'), false);
});
