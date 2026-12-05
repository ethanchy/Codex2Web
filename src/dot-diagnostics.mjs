export const dotDiagnosticsChunk = 'assets/async/400187.2ef54b8a93.js';
export const dotDiagnosticsVariant = 'dot-connection-2';
export const dotDiagnosticsAsset = `${dotDiagnosticsChunk}?c2w=${dotDiagnosticsVariant}`;

export function dotDiagnosticsImports(base) {
  return Object.fromEntries(['/' + dotDiagnosticsChunk, '/codex/' + dotDiagnosticsChunk, base + dotDiagnosticsChunk]
    .map(url => [url, '/' + dotDiagnosticsAsset]));
}

const providerStart = 'BCjz:(function(e,t,n){';
const providerEnd = '}),Kwur:(function(e,t,n){';
const hooks = [
  [providerStart, providerStart + `
    const c2wDotTransports=new WeakSet;
    function c2wDotTrace(method,...args){try{globalThis.__C2W_DOT_TRACE__?.[method](...args)}catch{}}
    function c2wDotTopic(id){return id==="calpico-chatgpt-messaging"||id==="calpico-chatgpt-messaging-all"}
    function c2wDotSubscription(topic,state){if(c2wDotTopic(topic.topicId))c2wDotTrace("event",topic.client.socket,topic.client.socket.urlRequest,"subscription",state)}
    function c2wDotConnect(transport,url){if(c2wDotTransports.has(transport))try{let relay=globalThis.__C2W_OPEN_DOT_SOCKET__?.(url,transport);if(relay)return relay}catch{}return new WebSocket(url)}
    c2wDotTrace("providerReady");
  `],
  ['getTopic(e){let t=this.topics.get(e);', 'getTopic(e){if(c2wDotTopic(e)){c2wDotTransports.add(this.socket);c2wDotTrace("watch",this.socket,this.socket.urlRequest)}let t=this.topics.get(e);'],
  ['let e=++this.urlRequest;try{let t=await this.getUrl();if(this.stopped||e!==this.urlRequest)return;let n=new WebSocket(t);',
    'let e=++this.urlRequest,c2wStage="address",c2wOpened=!1;c2wDotTrace("event",this,e,"address","started");try{let t=await this.getUrl();if(this.stopped||e!==this.urlRequest)return;c2wDotTrace("event",this,e,"address","string"==typeof t&&t.length?"resolved":"missing");c2wStage="socket";c2wDotTrace("event",this,e,"socket","started");let n=c2wDotConnect(this,t);if(n.c2wViaDesktop===!0)c2wDotTrace("event",this,e,"socket","via-desktop");n.addEventListener("error",()=>{if(this.socket===n&&!c2wOpened)c2wDotTrace("event",this,e,"socket","error")});'],
  ['this.socket===n&&(this.retryCount=0,this.shouldReconnect=!0',
    'this.socket===n&&(c2wOpened=!0,c2wDotTrace("event",this,e,"socket","opened"),this.retryCount=0,this.shouldReconnect=!0'],
  ['n.addEventListener("close",()=>{this.socket===n&&(this.socket=null,',
    'n.addEventListener("close",o=>{this.socket===n&&(c2wDotTrace("event",this,e,"socket",c2wOpened?"closed":"closed-before-open",o.code),this.socket=null,'],
  ['}catch(t){if(!this.stopped&&e===this.urlRequest)for(let e of(this.failedToConnect=',
    '}catch(t){if(!this.stopped&&e===this.urlRequest)c2wDotTrace("event",this,e,c2wStage,"failed");if(!this.stopped&&e===this.urlRequest)for(let e of(this.failedToConnect='],
  ['handleDisconnect(){for(let e of(clearTimeout(this.subscriptionRetry)',
    'handleDisconnect(){if(this.isSubscribing||this.subscribed)c2wDotSubscription(this,"interrupted");for(let e of(clearTimeout(this.subscriptionRetry)'],
  ['r=()=>n!==this.subscriptionAttempt?Promise.resolve(null):this.client.sendCommand({offset:t??void 0,topic_id:this.topicId,type:"subscribe"});',
    'r=()=>n!==this.subscriptionAttempt?Promise.resolve(null):(c2wDotSubscription(this,"started"),this.client.sendCommand({offset:t??void 0,topic_id:this.topicId,type:"subscribe"}));'],
  ['if(!r.success||r.data.topic_id!==this.topicId)throw i.v.warning("chatgpt_pubsub_subscription_reply_invalid",',
    'if(!r.success||r.data.topic_id!==this.topicId)throw c2wDotSubscription(this,"invalid-reply"),i.v.warning("chatgpt_pubsub_subscription_reply_invalid",'],
  ['for(let e of(this.subscribed=!0,this.offset=r.data.last_offset??t,',
    'for(let e of(this.subscribed=!0,c2wDotSubscription(this,"confirmed"),this.offset=r.data.last_offset??t,'],
];

// Adapt the known Rspack provider in the served copy only. If any anchor
// changes, leave the entire chunk intact rather than apply a partial change.
export function instrumentDotDiagnostics(bytes) {
  const source = bytes.toString('utf8');
  const start = source.indexOf(providerStart), end = source.indexOf(providerEnd, start);
  if (start < 0 || end <= start || source.lastIndexOf(providerStart) !== start) return bytes;
  let provider = source.slice(start, end);
  if (!hooks.every(([anchor]) => provider.includes(anchor) && provider.indexOf(anchor) === provider.lastIndexOf(anchor))) return bytes;
  for (const [anchor, replacement] of hooks) provider = provider.replace(anchor, () => replacement);
  return Buffer.from(source.slice(0, start) + provider + source.slice(end));
}

const states = new Map([
  ['collector', new Set(['ready', 'unsupported'])],
  ['provider', new Set(['ready'])],
  ['address', new Set(['started', 'resolved', 'missing', 'failed'])],
  ['socket', new Set(['started', 'via-desktop', 'opened', 'error', 'failed', 'closed', 'closed-before-open'])],
  ['subscription', new Set(['observed', 'started', 'confirmed', 'invalid-reply', 'interrupted'])],
]);
const eventKeys = new Set(['seq', 'connection', 'attempt', 'stage', 'state', 'ms', 'code']);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

export function validateDotDiagnostics(events) {
  if (!Array.isArray(events) || !events.length || events.length > 16) return false;
  let last = 0;
  for (const item of events) {
    if (!item || Object.keys(item).some(key => !eventKeys.has(key))) return false;
    const { seq, connection, attempt, stage, state, ms, code } = item;
    const meta = stage === 'collector' || stage === 'provider';
    if (!states.get(stage)?.has(state) || !integer(seq, last + 1, 1_000_000) || !integer(ms, 0, 24 * 60 * 60 * 1000) ||
      !integer(connection, meta ? 0 : 1, meta ? 0 : 10_000) || !integer(attempt, meta ? 0 : 1, meta ? 0 : 10_000)) return false;
    if (code !== undefined && (stage !== 'socket' || !['closed', 'closed-before-open'].includes(state) || !integer(code, 1000, 4999))) return false;
    last = seq;
  }
  return true;
}

// Bounded, expiring and memory-only. Expose no session/client identifiers.
export class DotDiagnosticsLog {
  constructor(now = Date.now) { this.now = now; this.reports = new Map(); }
  prune(now) {
    for (const [id, report] of this.reports) if (now - report.updatedAt >= 30 * 60_000) this.reports.delete(id);
  }
  record(id, source, events) {
    const now = this.now(); this.prune(now);
    const report = this.reports.get(id) || { source, updatedAt: now, lastSeq: 0, events: [] };
    const next = events.filter(event => event.seq > report.lastSeq);
    if (!next.length) return;
    report.events = report.events.concat(next).slice(-96);
    report.lastSeq = next.at(-1).seq;
    report.updatedAt = now;
    this.reports.delete(id);
    this.reports.set(id, report);
    if (this.reports.size > 16) this.reports.delete(this.reports.keys().next().value);
  }
  snapshot() {
    this.prune(this.now());
    return [...this.reports.values()].reverse().map(({ source, updatedAt, events }) => ({ source, updatedAt, events }));
  }
}
