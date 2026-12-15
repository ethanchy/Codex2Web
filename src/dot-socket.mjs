import { randomUUID } from 'node:crypto';

export const dotSocketRoute = '/api/dot-socket';
export const dotSocketVariant = 'dot-relay-5';
const dotSocketChunks = new Map([
  ['8fe9cbdf8719612fa139', 'assets/async/400187.2ef54b8a93.js'], // Desktop 26.1123.101703
  ['81c9403b9a9f9becaeed', 'assets/async/710843.f4148803f3.js'], // Desktop 26.1201.41126
  ['04d37431e2ee593292e3', 'assets/async/448563.6989a96064.js'], // Desktop 26.1209.22210
]);

export function dotSocketChunkFor(fingerprint, archive) {
  const chunk = dotSocketChunks.get(fingerprint);
  return chunk && archive.entry('webview/' + chunk) ? chunk : null;
}

export const dotSocketAsset = chunk => `${chunk}?c2w=${dotSocketVariant}`;

export function dotSocketImports(base, chunk) {
  const asset = '/' + dotSocketAsset(chunk);
  return Object.fromEntries(['/' + chunk, '/codex/' + chunk, base + chunk].map(url => [url, asset]));
}

const providerStart = 'BCjz:(function(e,t,n){';
const providerEnds = ['}),Kwur:(function(e,t,n){', '}),Gm6g:(function(e,t,n){'];
const providerShim = `
    const c2wDotTransports = new WeakSet;
    function c2wConnectDot(transport, url) {
      if (c2wDotTransports.has(transport)) try {
        const relay = globalThis.__C2W_OPEN_DOT_SOCKET__?.(url, transport);
        if (relay) return relay;
      } catch {}
      return new WebSocket(url);
    }
  `;
const anchors = [
  ['getTopic(e){let t=this.topics.get(e);',
    'getTopic(e){if(e==="calpico-chatgpt-messaging"||e==="calpico-chatgpt-messaging-all")c2wDotTransports.add(this.socket);let t=this.topics.get(e);'],
  ['let n=new WebSocket(t);this.socket=n,', 'let n=c2wConnectDot(this,t);this.socket=n,'],
];

// Adapt only the known served PubSub provider. Do not touch its handshake
// callbacks, retries, subscription acknowledgements, or the installed archive.
export function relayDotSocketAsset(bytes) {
  const start = bytes.indexOf(providerStart);
  if (start < 0 || bytes.lastIndexOf(providerStart) !== start) return bytes;
  // The module immediately after BCjz changed in Desktop 26.1209. Never
  // extend the patch into other modules to find a later matching boundary.
  const fragment = bytes.toString('utf8', start, start + 32 * 1024);
  const boundary = fragment.match(/\}\),[\w$]{4}:\(function\(e,t,n\)\{/);
  if (!boundary) return bytes;
  let provider = fragment.slice(0, boundary.index);
  if (!providerEnds.includes(boundary[0]) &&
      !(provider.includes('chatgpt_pubsub_topic_subscribed') && provider.includes('chatgpt_pubsub_transport_opened') &&
        provider.includes('this.topics.get(e)') && provider.includes('this.getUrl()'))) return bytes;
  const providerEnd = start + Buffer.byteLength(provider);
  if (!anchors.every(([anchor]) => provider.includes(anchor) && provider.indexOf(anchor) === provider.lastIndexOf(anchor))) return bytes;
  for (const [anchor, replacement] of anchors) provider = provider.replace(anchor, () => replacement);
  return Buffer.concat([bytes.subarray(0, start), Buffer.from(provider.replace(providerStart, providerStart + providerShim)), bytes.subarray(providerEnd)]);
}

const maxMessage = 1024 * 1024;
const maxRelays = 16;

// Only the signed production user-subscription route observed on Desktop.
// The shard can vary. Return a path, not a destination address to the renderer.
export function dotSocketPath(address) {
  if (typeof address !== 'string' || address.length > 4096 || address !== address.trim()) return null;
  let url;
  try { url = new URL(address); } catch { return null; }
  if (url.origin !== 'wss://ws.chatgpt.com' || url.username || url.password || url.hash ||
      !/^\/p\d{1,3}\/ws\/user\/[A-Za-z0-9._~-]{1,160}$/.test(url.pathname) || !url.searchParams.get('verify')) return null;
  return url.pathname + url.search;
}

export class DotSocketRelays {
  constructor(bridge) { this.bridge = bridge; this.entries = new Map(); }
  canAttach(clientId) { return this.entries.has(clientId) || this.entries.size < maxRelays; }
  attach(clientId, peer, authorized) {
    // A mobile client's old TCP connection may still look open after resume.
    this.closeClient(clientId);
    const entry = { clientId, peer, authorized, id: randomUUID(), requested: false, open: false, closing: false, inFlight: 0 };
    this.entries.set(clientId, entry);
    const deadline = (ms, code) => {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => peer.close(code), ms);
      entry.timer.unref();
    };
    deadline(5000, 1008);
    peer.once('close', () => {
      if (this.entries.get(clientId) === entry) this.entries.delete(clientId);
      clearTimeout(entry.timer);
      if (entry.requested) void this.bridge.request('closeDotSocket', [clientId, entry.id]).catch(() => {});
    });
    peer.on('message', text => {
      if (!authorized()) { peer.close(1008); return; }
      if (entry.closing) return;
      if (Buffer.byteLength(text) > (entry.requested ? maxMessage + 4096 : 8192)) { peer.close(1009); return; }
      let message;
      try { message = JSON.parse(text); } catch { peer.close(1008); return; }
      if (!entry.requested) {
        const target = message?.type === 'connect' && dotSocketPath(message.address);
        if (!target) { peer.close(1008); return; }
        entry.requested = true;
        deadline(35_000, 1011);
        void this.bridge.request('openDotSocket', [clientId, entry.id, target])
          .then(ok => { if (ok !== true) peer.close(1011); }, () => peer.close(1011));
        return;
      }
      if (!entry.open || message?.type !== 'message' || typeof message.data !== 'string') { peer.close(1008); return; }
      if (Buffer.byteLength(message.data) > maxMessage || entry.inFlight >= 16) { peer.close(1009); return; }
      entry.inFlight++;
      void this.bridge.request('sendDotSocket', [clientId, entry.id, message.data])
        .then(ok => { if (ok !== true) peer.close(1011); }, () => peer.close(1011)).finally(() => { entry.inFlight--; });
    });
  }
  receive(event) {
    const entry = this.entries.get(event.clientId);
    if (!entry || !entry.requested || entry.id !== event.socketId || entry.closing) return;
    const { peer } = entry;
    if (!entry.authorized()) { peer.close(1008); return; }
    if (event.kind === 'open' && !entry.open) {
      entry.open = true;
      clearTimeout(entry.timer);
      peer.send({ type: 'open' });
    } else if (event.kind === 'message' && entry.open && typeof event.data === 'string') {
      if (Buffer.byteLength(event.data) > maxMessage) { peer.close(1009); return; }
      peer.send({ type: 'message', data: event.data });
    } else if (event.kind === 'error') {
      peer.send({ type: 'error' });
    } else if (event.kind === 'close') {
      entry.closing = true;
      clearTimeout(entry.timer);
      const code = Number.isInteger(event.code) && event.code >= 1000 && event.code <= 4999 ? event.code : 1006;
      // Distinguish upstream failures (including reserved close code 1006)
      // from the gateway WebSocket. Let the browser receive this before close.
      peer.send({ type: 'close', code });
      entry.timer = setTimeout(() => peer.close(), 1000);
      entry.timer.unref();
    }
  }
  closeClient(clientId) { this.entries.get(clientId)?.peer.close(); }
  reset() { for (const entry of this.entries.values()) entry.peer.close(1011); }
}
