(() => {
  const cfg = window.__C2W_CONFIG__;
  if (!cfg) return;
  // Newer App bundles use ParentNode.moveBefore(), while otherwise capable
  // Chromium-based browsers can predate that DOM API. Moving with
  // insertBefore is sufficient for the browser-hosted UI fallback.
  for (const prototype of [globalThis.Element?.prototype, globalThis.Document?.prototype, globalThis.DocumentFragment?.prototype]) {
    if (!prototype || typeof prototype.moveBefore === 'function') continue;
    Object.defineProperty(prototype, 'moveBefore', { configurable: true, writable: true,
      value(node, before) { return this.insertBefore(node, before ?? null); } });
  }
  // App 26.1120 uses the newer URL.parse()/URL.canParse() static APIs while
  // Android WebView 114 is otherwise capable of running the official UI.
  const needsLegacyWasmCompat = typeof URL.parse !== 'function' || /(?:Chrome|Chromium)\/1(?:0\d|1[0-9])\./.test(navigator.userAgent);
  if (typeof URL.parse !== 'function') Object.defineProperty(URL, 'parse', { configurable: true, writable: true,
    value(input, base) { try { return base === undefined ? new URL(input) : new URL(input, base); } catch { return null; } } });
  if (typeof URL.canParse !== 'function') Object.defineProperty(URL, 'canParse', { configurable: true, writable: true,
    value(input, base) { try { base === undefined ? new URL(input) : new URL(input, base); return true; } catch { return false; } } });

  function isLocalIpv4(first, second) {
    return first === 0 || first === 10 || first === 127 ||
      (first === 100 && second >= 64 && second <= 127) || (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
  }
  function isLocalLinkHost(hostname) {
    const host = hostname.toLowerCase().replace(/\.$/, '');
    if (host.startsWith('[')) {
      const ip = host.slice(1, -1);
      if (ip === '::' || ip === '::1' || /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(ip)) return true;
      // URL.hostname canonicalizes an IPv4-mapped address into hex groups.
      const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(ip);
      if (!mapped) return false;
      const prefix = parseInt(mapped[1], 16);
      return isLocalIpv4(prefix >> 8, prefix & 255);
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [first, second] = host.split('.').map(Number);
      return isLocalIpv4(first, second);
    }
    return !host.includes('.') || /(?:^|\.)(?:localhost|local|lan|internal|home\.arpa)$/.test(host);
  }
  function currentBrowserLink(message) {
    // Handle normal user links while preserving explicit Codex previews,
    // automation tab targets and flows that have to return to Desktop.
    if (message?.type !== 'open-in-browser' || typeof message.url !== 'string' ||
        (message.source != null && message.source !== 'manual') || message.openTarget === 'in-app-browser' ||
        message.targetChromeTabId != null || message.externalReturnSource != null) return null;
    const url = URL.parse(message.url, location.href);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.origin === location.origin || isLocalLinkHost(url.hostname)) return null;
    return url.href;
  }

  let wasmCompatPending = needsLegacyWasmCompat, replayingFileReference = false;
  const wasmCompatReady = (async () => {
    if (!needsLegacyWasmCompat || typeof globalThis.WebAssembly?.compile !== 'function' || typeof globalThis.WebAssembly?.Module !== 'function') return false;
    const response = await fetch('/api/compat/highlighter-wasm');
    if (!response.ok || response.status === 204) return false;
    const source = new Uint8Array(await response.arrayBuffer()), NativeModule = WebAssembly.Module, NativeInstance = WebAssembly.Instance;
    try { new NativeModule(source); return false; } catch {}
    const compiled = await WebAssembly.compile(source);
    let isIdStart = () => 0, isIdContinue = () => 0;
    const preparedInstance = await WebAssembly.instantiate(compiled, { env: {
      is_id_start: (...args) => isIdStart(...args), is_id_continue: (...args) => isIdContinue(...args),
    } });
    const sameSource = value => {
      let bytes;
      if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
      else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      else return false;
      if (bytes.byteLength !== source.byteLength) return false;
      for (let index = 0; index < bytes.byteLength; index++) if (bytes[index] !== source[index]) return false;
      return true;
    };
    function CompatibleModule(value) {
      if (!new.target) return Reflect.apply(NativeModule, this, [value]);
      if (sameSource(value)) return compiled;
      return Reflect.construct(NativeModule, [value], new.target === CompatibleModule ? NativeModule : new.target);
    }
    function CompatibleInstance(module, imports) {
      if (!new.target) return Reflect.apply(NativeInstance, this, [module, imports]);
      if (module === compiled) {
        isIdStart = typeof imports?.env?.is_id_start === 'function' ? imports.env.is_id_start : () => 0;
        isIdContinue = typeof imports?.env?.is_id_continue === 'function' ? imports.env.is_id_continue : () => 0;
        return preparedInstance;
      }
      return Reflect.construct(NativeInstance, [module, imports], new.target === CompatibleInstance ? NativeInstance : new.target);
    }
    CompatibleModule.prototype = NativeModule.prototype; Object.setPrototypeOf(CompatibleModule, NativeModule);
    CompatibleInstance.prototype = NativeInstance.prototype; Object.setPrototypeOf(CompatibleInstance, NativeInstance);
    Object.defineProperty(WebAssembly, 'Module', { configurable: true, writable: true, value: CompatibleModule });
    Object.defineProperty(WebAssembly, 'Instance', { configurable: true, writable: true, value: CompatibleInstance });
    return true;
  })().catch(() => false).finally(() => { wasmCompatPending = false; });
  Object.defineProperty(globalThis, '__C2W_WASM_COMPAT_READY__', { value: wasmCompatReady });
  document.addEventListener('click', event => {
    if (!wasmCompatPending || replayingFileReference || event.button !== 0) return;
    const reference = event.target?.closest?.('[data-file-reference]');
    if (!reference) return;
    event.preventDefault(); event.stopImmediatePropagation();
    void wasmCompatReady.finally(() => {
      if (!reference.isConnected) return;
      replayingFileReference = true; try { reference.click(); } finally { replayingFileReference = false; }
    });
  }, true);
  const NativeSocket = window.WebSocket;
  const listeners = new Map();
  const ports = new Map();
  const filePaths = new WeakMap();
  let connected = false;
  let firstConnection = true;
  const shared = {};
  const decoder = value => {
    if (value?.__c2w === 'undefined') return undefined;
    if (value?.__c2w === 'bigint') return BigInt(value.data);
    if (value?.__c2w === 'bytes') {
      const bytes = Uint8Array.from(atob(value.data), c => c.charCodeAt(0));
      if (value.type === 'ArrayBuffer') return bytes.buffer;
      const ctor = globalThis[value.type];
      return typeof ctor === 'function' && /Array$/.test(value.type) ? new ctor(bytes.buffer) : bytes;
    }
    if (Array.isArray(value)) return value.map(decoder);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decoder(v)]));
    return value;
  };
  const encoder = value => {
    if (value === undefined) return { __c2w: 'undefined' };
    if (typeof value === 'bigint') return { __c2w: 'bigint', data: value.toString() };
    if (ArrayBuffer.isView(value)) {
      let binary = ''; const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { __c2w: 'bytes', type: value.constructor.name, data: btoa(binary) };
    }
    if (value instanceof ArrayBuffer) return { ...encoder(new Uint8Array(value)), type: 'ArrayBuffer' };
    if (Array.isArray(value)) return value.map(encoder);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encoder(v)]));
    return value;
  };
  const snapshot = decoder(cfg.snapshot);
  const getterValues = snapshot.getterValues || {};
  Object.assign(shared, snapshot.shared || {});
  if (!crypto.randomUUID) crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16));
  const connectionWaiters = new Set();
  const pending = new Map();
  const metrics = { transport: 'connecting', requests: 0, pending: 0, queued: 0, peakPending: 0, lastQueueMs: 0, lastRttMs: 0, syncFallbacks: 0, reconnects: 0 };
  Object.defineProperty(window, '__C2W_METRICS__', { value: metrics });
  const startupTiming = new URLSearchParams(location.search).get('c2w-timing') === '1' ? {
    bridgeMs: performance.now(), transportMs: null, appHostMs: null, logoShownMs: null, logoGoneMs: null,
    initialRoute: Boolean(document.querySelector('meta[name="initial-route"]')), sidebarLookupMs: null, sidebarNavigateMs: null,
    editorMs: null, recentMs: null, readyMs: null, longTasks: 0, longTaskMs: 0, longestTaskMs: 0,
  } : null;
  if (startupTiming) metrics.startup = startupTiming;
  let socket, events, socketTimer, reconnectTimer, reconnectAttempt = 0, incoming = Promise.resolve(), requestId = 0, sideChatSync;
  const queuedSideChatStates = [];
  // Both queued requests and sent requests awaiting a result have a replayable
  // payload. They share the same memory budget until their promises settle.
  let outgoingBytes = 0, highestSentId = 0, confirmedAcceptedId = 0;
  metrics.requeuedUnaccepted = 0;
  const socketQueue = [];
  const maxPending = 64, maxQueue = 8192, maxBytes = 16 * 1024 * 1024;
  const maxPortBatchCount = 64, targetPortBatchBytes = 256 * 1024;
  const startupTimeoutMs = 25000, startupBatchDelayMs = 12;
  const startupDeadline = performance.now() + startupTimeoutMs;
  let startupComposerSeen = false, nextComposerCheck = 0;
  let sending = false, activeSocketItem, drainTimer, socketFailure;
  let socketEstablished = false, pageClosed = false, pageSuspended = false;
  const reconnectWindow = 10 * 60 * 1000;
  const transportError = message => Object.assign(new Error(message), { c2wTransportDisconnected: true });
  let lastDelivery = 0, resumeKey = '', rebuildReason = '', probeTimer, probingSocket;
  const diagnosisKey = 'codex2web.recoveryReason';
  let loadCause = document.wasDiscarded ? 'browser-discard' : performance.getEntriesByType('navigation')[0]?.type || 'navigate';
  try {
    loadCause = sessionStorage.getItem(diagnosisKey) || loadCause;
    sessionStorage.removeItem(diagnosisKey);
  } catch {}
  metrics.loadCause = loadCause;

  if (startupTiming) observeStartup();
  function visibleStartupComposer() {
    return [...document.querySelectorAll('[data-codex-composer="true"][contenteditable="true"], [data-composer-placement="thread"] textarea:not([disabled]):not([readonly])')]
      .some(element => element.getClientRects().length && !element.closest('[inert],[aria-hidden="true"],[data-app-shell-active-page="false"]'));
  }
  function observeStartup() {
    performance.setResourceTimingBufferSize?.(1000);
    let logoWasVisible = false, taskObserver;
    const recordTasks = entries => {
      for (const entry of entries) {
        startupTiming.longTasks++;
        startupTiming.longTaskMs += entry.duration;
        startupTiming.longestTaskMs = Math.max(startupTiming.longestTaskMs, entry.duration);
      }
    };
    if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
      taskObserver = new PerformanceObserver(list => recordTasks(list.getEntries()));
      taskObserver.observe({ type: 'longtask', buffered: true });
    }
    const timer = setInterval(() => {
      const now = performance.now();
      const logo = Boolean(document.querySelector('.startup-loader'));
      if (logo) startupTiming.logoShownMs ??= now;
      if (!logo && logoWasVisible) startupTiming.logoGoneMs = now;
      logoWasVisible = logo;

      const recent = cfg.recentConversation?.conversationId;
      const targetReady = !recent || sideChatSync?.inspect?.().parent?.conversationId === recent;
      if (recent && targetReady) startupTiming.recentMs ??= now;
      const editor = visibleStartupComposer();
      if (editor) startupTiming.editorMs ??= now;
      if (!logo && editor && targetReady) startupTiming.readyMs = now;
      if (startupTiming.readyMs === null && now < 60000) return;

      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        startupTiming.responseStartMs = nav.responseStart;
        startupTiming.domInteractiveMs = nav.domInteractive;
        startupTiming.serverTiming = Object.fromEntries(Array.from(nav.serverTiming || [], entry => [entry.name, entry.duration]));
      }
      const resources = performance.getEntriesByType('resource').filter(entry => entry.name.startsWith(location.origin + '/'));
      startupTiming.resourceCount = resources.length;
      startupTiming.transferredBytes = resources.reduce((total, entry) => total + entry.transferSize, 0);
      if (taskObserver) {
        recordTasks(taskObserver.takeRecords());
        taskObserver.disconnect();
      }
      clearInterval(timer);
    }, 50);
  }

  let checkingReload = false, reloadTimer;
  async function reloadWhenVisible() {
    clearTimeout(reloadTimer);
    if (!rebuildReason || document.hidden || pageSuspended || pageClosed || checkingReload || navigator.onLine === false) return;
    checkingReload = true;
    let ready = false;
    try {
      const response = await fetch('/api/health', {cache: 'no-store', signal: AbortSignal.timeout(4500)});
      ready = response.ok && (await response.json()).state === 'ready';
    } catch { /* Keep the document until the gateway can serve its replacement. */ }
    finally { checkingReload = false; }
    if (pageSuspended || document.hidden) return;
    if (!ready) { reloadTimer = setTimeout(reloadWhenVisible, 2500); return; }
    pageClosed = true;
    try { sessionStorage.setItem(diagnosisKey, rebuildReason); } catch {}
    location.reload();
  }
  function requireRebuild(reason) {
    rebuildReason ||= reason;
    connected = false;
    const error = transportError('正在恢复工作区，请在当前聊天中核对未确认操作。');
    for (const item of [...pending.values(), ...socketQueue.splice(0), ...connectionWaiters]) {
      clearTimeout(item.timer); item.reject(error);
    }
    pending.clear(); connectionWaiters.clear(); outgoingBytes = 0; queueMetrics();
    showNotice(error.message);
    reloadWhenVisible();
  }

  function queueMetrics() {
    metrics.pending = pending.size; metrics.queued = socketQueue.length;
    metrics.peakPending = Math.max(metrics.peakPending, pending.size);
  }
  function hideNotice() {
    const banner = document.getElementById('codex2web-status'); if (banner) banner.hidden = true;
  }
  function markConnected(message) {
    const resumed = message.resumed;
    if (message.reload || message.through !== lastDelivery) return requireRebuild('history-gap');
    if (highestSentId || (resumed && resumeKey)) {
      const accepted = message.accepted;
      if (!resumed || !resumeKey || message.resumeKey !== resumeKey || !Number.isSafeInteger(accepted) ||
          accepted < confirmedAcceptedId || accepted > highestSentId) return requireRebuild('request-state-mismatch');
      confirmedAcceptedId = accepted;
      // The previous peer is fenced before this watermark is issued. Only
      // its never-accepted suffix belongs ahead of our not-yet-sent queue.
      const missing = [];
      for (const [id, item] of pending) {
        if (id <= accepted) continue;
        clearTimeout(item.timer);
        pending.delete(id);
        missing.push(item);
      }
      socketQueue.unshift(...missing);
      metrics.requeuedUnaccepted += missing.length;
      queueMetrics();
    }
    if (message.resumeKey) resumeKey = message.resumeKey;
    if (resumed) metrics.reconnects++;
    if (startupTiming) startupTiming.transportMs ??= performance.now();
    connected = true; firstConnection = false; socketFailure = '';
    reconnectAttempt = 0; clearTimeout(reconnectTimer); reconnectTimer = null;
    for (const item of pending.values()) armResultTimeout(item);
    for (const item of socketQueue) armQueueTimeout(item);
    for (const waiter of connectionWaiters) { clearTimeout(waiter.timer); waiter.resolve(); }
    connectionWaiters.clear(); hideNotice(); scheduleSocket();
  }
  function waitUntilConnected(timeout = firstConnection ? 10000 : reconnectWindow) {
    if (connected) return Promise.resolve();
    if (pageClosed || rebuildReason || connectionWaiters.size >= maxQueue) return Promise.reject(transportError('网页连接暂时不可用'));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => { connectionWaiters.delete(waiter); reject(new Error('网页连接尚未就绪')); }, timeout);
      connectionWaiters.add(waiter);
    });
  }
  function scheduleReconnect(immediate = false) {
    if (pageClosed || rebuildReason || pageSuspended || events || connected || socket && [0, 1].includes(socket.readyState)) return;
    clearTimeout(reconnectTimer);
    const delays = [0, 500, 1000, 2000, 5000, 10000, 30000];
    const delay = immediate ? 0 : delays[Math.min(reconnectAttempt++, delays.length - 1)];
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      // A frozen page can learn of a disconnect long after the server's TTL
      // expired. Ask the gateway instead of starting a second ten-minute wait.
      try {
        const state = await fetch('/api/client-state?clientId=' + encodeURIComponent(cfg.clientId), {cache: 'no-store', signal: AbortSignal.timeout(4500)});
        if ([401, 410].includes(state.status)) return requireRebuild('client-expired');
        if (!state.ok || !(await state.json()).ready) { scheduleReconnect(); return; }
      } catch { scheduleReconnect(); return; }
      if (pageClosed || rebuildReason || pageSuspended || connected || events || socket) return;
      if (metrics.transport === 'http') useHttp(); else useSocket(true);
    }, delay);
  }
  function armResultTimeout(item) {
    clearTimeout(item.timer);
    item.timer = setTimeout(() => {
      // Recover the reply through the journal even if the previous TCP socket
      // looked open while the device was asleep.
      if (pending.has(item.id) && socket) replaceUnresponsiveSocket(socket);
    }, 30000);
  }
  function armQueueTimeout(item) {
    clearTimeout(item.timer);
    const deadline = Date.now() + 60000;
    item.timer = setTimeout(() => {
      if (!socketQueue.includes(item)) return;
      // Suspended JS may run an overdue timer before processing 'pageshow'.
      if (document.hidden || pageSuspended || Date.now() > deadline + 5000) armQueueTimeout(item);
      else requireRebuild('queue-timeout');
    }, 60000);
  }
  function replaceUnresponsiveSocket(current) {
    if (socket !== current) return;
    socket = null; socketEstablished = false;
    current.close();
    failSocket('实时连接未响应。');
  }
  function scheduleSocket() {
    if (sending || drainTimer || pageClosed || !connected || socket?.readyState !== NativeSocket?.OPEN || !socketQueue.length || pending.size >= maxPending) return;
    if (socket.bufferedAmount > 4 * 1024 * 1024) {
      drainTimer = setTimeout(() => { drainTimer = null; scheduleSocket(); }, 8);
    } else void drainSocket();
  }
  async function drainSocket() {
    sending = true;
    try {
      while (socketQueue.length && connected && !pageClosed && pending.size < maxPending && socket.bufferedAmount <= 4 * 1024 * 1024) {
        const transport = socket, item = socketQueue[0];
        activeSocketItem = item;
        try {
          if (socket.readyState !== NativeSocket.OPEN) throw new Error('实时连接已断开，请重新连接。');
          metrics.lastQueueMs = performance.now() - item.queued;
          if (item.payload === null) {
            if (item.id === null) item.id = ++requestId;
            const text = JSON.stringify({ ...item.body, id: item.id, queuedMs: metrics.lastQueueMs });
            item.payload = text;
            item.body = null;
            if (item.bytes >= 8192 && typeof CompressionStream === 'function' && typeof DecompressionStream === 'function') {
              const zipped = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
              if (zipped.byteLength < item.bytes) item.payload = zipped;
            }
          }
          if (pageClosed || !connected || transport !== socket || transport.readyState !== NativeSocket.OPEN) return;
          socketQueue.shift();
          clearTimeout(item.timer);
          item.started = performance.now();
          pending.set(item.id, item); queueMetrics(); armResultTimeout(item);
          highestSentId = Math.max(highestSentId, item.id);
          transport.send(item.payload);
        } catch (error) {
          if (transport.readyState === NativeSocket.OPEN && !pending.has(item.id)) requireRebuild('dispatch-failed');
          transport.close(); break;
        } finally { activeSocketItem = null; }
      }
    } finally { activeSocketItem = null; sending = false; scheduleSocket(); }
  }
  function workspaceStarting() {
    const now = performance.now();
    if (metrics.reconnects || now >= startupDeadline) return false;
    if (document.readyState === 'loading' || document.querySelector('.startup-loader')) return true;
    if (!cfg.startupBatchUntilComposer || startupComposerSeen) return false;
    // The updated shell can remove its logo before the composer even mounts.
    // Sample layout rather than probing it on every MessagePort request.
    if (now >= nextComposerCheck) {
      nextComposerCheck = now + 100;
      startupComposerSeen = visibleStartupComposer();
    }
    return !startupComposerSeen;
  }
  function enqueueSocket(body, queued, priority = false) {
    if (socketFailure || socket?.readyState !== NativeSocket.OPEN) return Promise.reject(transportError(socketFailure || '实时连接已断开，请重新连接。'));
    const bytes = new Blob([JSON.stringify(body)]).size + 64; // room for id and queuedMs on the wire
    if (socketQueue.length + pending.size >= maxQueue || outgoingBytes + bytes > maxBytes) {
      failSocket('发送数据积压，请检查网络后重新连接。'); socket.close();
      return Promise.reject(new Error(socketFailure));
    }
    const tail = socketQueue.at(-1);
    // During startup, combine adjacent batches already waiting for the same
    // port. An unnumbered item is still mutable and can share its receipt.
    if (body.operation === 'send-batch' && !priority && tail?.id === null && !tail.priority &&
        tail.body.operation === 'send-batch' && tail.body.portId === body.portId &&
        tail.body.data.length + body.data.length <= maxPortBatchCount && tail.bytes + bytes <= targetPortBatchBytes &&
        workspaceStarting()) {
      tail.body.data.push(...body.data);
      tail.bytes += bytes;
      outgoingBytes += bytes;
      return tail.result;
    }

    // IDs are assigned when an item reaches the wire so the reconnect
    // watermark describes the actual send order.
    const item = { id: null, body, payload: null, bytes, queued, priority };
    item.result = new Promise((resolve, reject) => {
      item.resolve = resolve;
      item.reject = reject;
    });
    armQueueTimeout(item);
    if (priority) {
      // Keep manager traffic ahead of unsent normal work while preserving
      // any active compression and the original IDs of replayed requests.
      let index = activeSocketItem === socketQueue[0] ? 1 : 0;
      while (index < socketQueue.length && (socketQueue[index].id !== null || socketQueue[index].priority)) index++;
      socketQueue.splice(index, 0, item);
    } else socketQueue.push(item);
    outgoingBytes += bytes; queueMetrics(); scheduleSocket();
    return item.result;
  }

  function showNotice(message, reconnect = false) {
    const render = () => {
      let banner = document.getElementById('codex2web-status');
      if (!banner) { banner = document.createElement('div'); banner.id = 'codex2web-status'; document.body.append(banner); }
      banner.replaceChildren(document.createTextNode(message + ' '));
      if (reconnect) { const button = document.createElement('button'); button.textContent = '重新连接'; button.onclick = () => location.reload(); banner.append(button); }
      banner.hidden = false;
    };
    document.body ? render() : document.addEventListener('DOMContentLoaded', render, { once: true });
  }
  async function request(body, waitForConnection = true, priority = false) {
    const queued = performance.now();
    if (pageClosed) throw new Error('网页已关闭，操作未发送');
    if (waitForConnection && !connected) await waitUntilConnected();
    if (waitForConnection && !connected) throw new Error('连接已断开，未发送操作');
    metrics.lastQueueMs = performance.now() - queued; metrics.requests++;
    if (metrics.transport === 'websocket') {
      return enqueueSocket(body, queued, priority);
    }
    const started = performance.now();
    let payload = JSON.stringify({ ...body, clientId: cfg.clientId, queuedMs: metrics.lastQueueMs });
    const headers = { 'Content-Type': 'application/json', 'X-C2W-CSRF': cfg.csrf };
    if (payload.length >= 8192 && typeof CompressionStream === 'function') {
      const zipped = await new Response(new Blob([payload]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      if (zipped.byteLength < new Blob([payload]).size) { payload = zipped; headers['Content-Encoding'] = 'gzip'; }
    }
    if (pageClosed || waitForConnection && !connected) throw new Error('连接已断开，未发送操作');
    let response, result;
    try {
      response = await fetch('/api/native', { method: 'POST', signal: AbortSignal.timeout(30000), headers, body: payload });
      result = await response.json();
    } catch (error) {
      // HTTP replies have no WebSocket request number and cannot be recovered.
      requireRebuild('http-uncertain');
      throw error;
    }
    metrics.lastRttMs = performance.now() - started;
    if (!response.ok) { showNotice(result.error || '操作结果未确认，请检查当前聊天。', true); throw new Error(result.error); }
    return decoder(result.result);
  }
  const call = (method, args) => request({ operation: 'call', method, args: encoder(args) });
  function syncCall(method, args) {
    if (!args.length && Object.hasOwn(getterValues, method)) return getterValues[method];
    metrics.syncFallbacks++;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/native', false);
    xhr.setRequestHeader('Content-Type', 'application/json'); xhr.setRequestHeader('X-C2W-CSRF', cfg.csrf);
    xhr.send(JSON.stringify({ operation: 'call', method, args: encoder(args), clientId: cfg.clientId }));
    const result = JSON.parse(xhr.responseText || '{}');
    if (xhr.status !== 200) throw new Error(result.error || `接口 ${method} 尚未就绪`);
    return decoder(result.result);
  }
  let documentReader;
  function observePreviewRequest(entry, data) {
    // App Host assigns increasing import ids per port, starting at 1.
    // Only opt the local artifact PDF reader into ranges. Track table reads
    // so the optional text view can reuse the exact same, authorized bytes.
    if (!Array.isArray(data)) return;
    const [op, call] = data;
    if (op !== 'push' && op !== 'stream' && op !== 'pipe') return;
    const id = ++entry.importId;
    if (op !== 'push' || call?.[0] !== 'pipeline' || !Array.isArray(call[2])) return;
    const params = call[3]?.[0];
    if (params?.maxBytes !== 40 * 1024 * 1024 || typeof params.path !== 'string') return;
    const binary = call[2][0] === 'readBinary' && params.hostId === 'local';
    // CSV uses the text-editor tab and usually readLocalWorkspaceFileBytes
    // (a direct callable with an empty method list), not the XLSX reader.
    const csv = cfg.workbookModule && /\.csv$/i.test(params.path) && (binary ||
      (!call[2].length && params.hostId == null) ||
      (call[2][0] === 'read' && params.hostId === 'local' && params.representation === 'blob'));
    const pdf = binary && cfg.pdfRanges && /\.pdf$/i.test(params.path);
    if (!pdf && !csv && !(binary && cfg.workbookModule && /\.xlsx$/i.test(params.path))) return;
    const pending = entry.previewReads ??= new Map();
    if (pending.size >= 32) pending.delete(pending.keys().next().value);
    pending.set(id, pdf ? { pdf: true } : { workbook: params.path });
    if (csv) return id;
  }
  async function receiveDocument(entry, message, preview) {
    const data = decoder(message.data);
    try {
      documentReader ??= import(cfg.documentModule).then(module => module.createDocumentReader(cfg, metrics));
      const read = await documentReader;
      const ref = message.documentTransfer;
      const payload = await read(ref, preview?.pdf);
      if (ref.field === 'bytes') data[2].bytes = ['bytes', payload];
      else if (ref.field === 'blob') data[2].blob = payload;
      else data[2].contentsBase64 = payload;
      if (ports.get(message.portId) === entry) {
        entry.port.postMessage(data);
        if (preview?.workbook) rememberWorkbook(preview.workbook, data[2]);
      }
    } catch (error) {
      if (ports.get(message.portId) === entry) {
        entry.port.postMessage(['reject', data[1], ['error', 'Error', error.message || '文档读取失败']]);
      }
    }
  }
  function relay(port, id, nativeReady = Promise.resolve(), priority = false) {
    const entry = { port, importId: 0, queue: Promise.resolve(), batch: [], bytes: 0, flushing: false, timer: null };
    ports.set(id, entry);
    const failed = error => {
      if (!ports.has(id)) return;
      clearTimeout(entry.timer); entry.batch = []; entry.bytes = 0;
      if (error?.c2wTransportDisconnected) return;
      showNotice(error.message, true); port.close(); ports.delete(id);
    };
    async function flush() {
      entry.timer = null;
      if (entry.flushing || !entry.batch.length || pageClosed) return;
      entry.flushing = true;
      try {
        if (!connected) await waitUntilConnected();
        if (metrics.transport !== 'websocket') await nativeReady;
        const startupBatch = !priority && metrics.transport === 'websocket' && workspaceStarting();
        while (entry.batch.length && !pageClosed && ports.has(id)) {
          const values = [], csvReads = [];
          let bytes = 0;
          do {
            const value = entry.batch.shift();
            if (value.csvId) csvReads.push(value.csvId);
            values.push(value.data); bytes += value.bytes; entry.bytes -= value.bytes;
          }
          while (entry.batch.length && values.length < maxPortBatchCount && bytes < targetPortBatchBytes);
          const result = request({ operation: 'send-batch', portId: id, data: values,
            ...(csvReads.length ? { csvReads } : {}), ...(startupBatch ? { startupBatch: true } : {}) }, true, priority);
          if (metrics.transport === 'websocket') void result.catch(failed);
          else await result;
        }
      } catch (error) { failed(error); }
      finally { entry.flushing = false; }
    }
    port.addEventListener('message', event => {
      const csvId = observePreviewRequest(entry, event.data);
      const data = encoder(event.data);
      // Wait for the transport, not each remote acknowledgement. The connect
      // request is enqueued before these sends; the gateway orders native ports.
      entry.queue = entry.queue.then(async () => {
        if (pageClosed || !ports.has(id)) return;
        if (!connected) await waitUntilConnected();
        if (pageClosed || !ports.has(id)) return;
        const bytes = new Blob([JSON.stringify(data)]).size;
        entry.bytes += bytes;
        if (entry.bytes > maxBytes || entry.batch.length >= maxQueue) throw new Error('消息积压，请检查网络后重新连接。');
        entry.batch.push({ data, bytes, csvId });
        if (!entry.flushing && !entry.timer) {
          let delay = 4;
          if (metrics.transport === 'websocket') {
            // Give startup bursts time to form larger batches while earlier
            // requests are being processed. Keep priority traffic immediate.
            delay = !priority && pending.size >= 8 && workspaceStarting() ? startupBatchDelayMs : 0;
          }
          entry.timer = setTimeout(() => void flush(), delay);
        }
      }).catch(failed);
    });
    port.start();
  }
  function receive(message) {
    if (pageClosed || rebuildReason) return;
    if (message.type === 'connected') { markConnected(message); return; }
    if (message.type === 'probe-ok') { clearTimeout(probeTimer); probingSocket = null; return; }
    if (message.seq <= lastDelivery) return;
    if (message.seq !== lastDelivery + 1) { requireRebuild('history-gap'); return; }
    dispatchDelivery(message);
    lastDelivery = message.seq;
  }
  function dispatchDelivery(message) {
    if (message.type === 'result') {
      const item = pending.get(message.id); if (!item) return;
      confirmedAcceptedId = Math.max(confirmedAcceptedId, item.id);
      outgoingBytes -= item.bytes;
      pending.delete(message.id); clearTimeout(item.timer); metrics.lastRttMs = performance.now() - item.started; queueMetrics();
      scheduleSocket();
      if (message.error) { showNotice(message.error, true); item.reject(new Error(message.error)); }
      else item.resolve(decoder(message.result));
      return;
    }
    if (message.type === 'reset') { requireRebuild('app-reset'); return; }
    if (message.type === 'side-chat-state') {
      if (sideChatSync) void sideChatSync.apply(message.state);
      else queuedSideChatStates.push(message.state);
      return;
    }
    const transferred = (message.ports || []).map(id => { const { port1, port2 } = new MessageChannel(); relay(port2, id); return port1; });
    if (message.type === 'port') {
      const entry = ports.get(message.portId);
      if (!entry) return;
      const rpc = message.data;
      const preview = rpc?.[0] === 'resolve' && entry.previewReads?.get(rpc[1]);
      if (rpc?.[0] === 'resolve' || rpc?.[0] === 'reject') entry.previewReads?.delete(rpc[1]);
      // RPC resolutions carry their own ids. Never stall the chat stream on a file fetch.
      if (message.documentTransfer) void receiveDocument(entry, message, preview);
      else {
        const decoded = decoder(rpc);
        entry.port.postMessage(decoded, transferred);
        if (preview?.workbook) rememberWorkbook(preview.workbook, decoded[2]);
      }
      return;
    }
    if (message.type === 'port-close' || message.type === 'port-error') { ports.get(message.portId)?.port.close(); ports.delete(message.portId); return; }
    if (message.type !== 'event') return;
    const args = decoder(message.args);
    if (message.channel === 'window-message') {
      window.postMessage(args[0], location.origin, transferred); return;
    }
    if (message.channel === 'codex_desktop:message-for-view') {
      const payload = args[0];
      if (payload?.type === 'shared-object-updated') shared[payload.key] = payload.value;
      window.dispatchEvent(new MessageEvent('message', { data: payload, source: window, origin: location.origin }));
    }
    for (const fn of listeners.get(message.channel) || []) fn({}, ...args);
  }
  function failSocket(message) {
    connected = false;
    clearTimeout(probeTimer); probingSocket = null;
    clearTimeout(drainTimer); drainTimer = null;
    for (const item of pending.values()) clearTimeout(item.timer);
    for (const item of socketQueue) clearTimeout(item.timer);
    queueMetrics();
    socketFailure = message;
    if (!pageClosed && !rebuildReason) showNotice(`${message} 正在自动重新连接。`, true);
    scheduleReconnect();
  }
  function useHttp() {
    if (events || pageClosed || socketEstablished) return;
    metrics.transport = 'http'; clearTimeout(socketTimer);
    const source = new EventSource(`/api/events?clientId=${encodeURIComponent(cfg.clientId)}&after=${lastDelivery}&load=${encodeURIComponent(loadCause)}`);
    events = source;
    source.onmessage = event => { if (events === source) { try { receive(JSON.parse(event.data)); } catch { requireRebuild('dispatch-failed'); } } };
    events.onerror = () => {
      if (events !== source) return;
      source.close(); events = null; failSocket('网络连接已断开。');
    };
  }
  function useSocket(reconnecting = false) {
    if (pageClosed || pageSuspended || connected) return;
    if (typeof NativeSocket !== 'function') { useHttp(); return; }
    const url = new URL('/api/socket', location.href); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('clientId', cfg.clientId);
    url.searchParams.set('after', String(lastDelivery));
    url.searchParams.set('load', loadCause);
    if (typeof DecompressionStream === 'function') url.searchParams.set('compression', 'gzip');
    let current;
    const protocols = [`c2w-v1.${cfg.csrf}`];
    if (reconnecting && resumeKey) protocols.push('c2w-resume.' + resumeKey);
    try { current = new NativeSocket(url, protocols); }
    catch { if (reconnecting) scheduleReconnect(); else useHttp(); return; }
    let established = false;
    socket = current; socketEstablished = false; current.binaryType = 'arraybuffer';
    socketTimer = setTimeout(() => {
      if (socket === current && !established) { current.close(); if (!reconnecting) useHttp(); }
    }, 4000);
    current.onmessage = event => {
      if (socket !== current) return;
      incoming = incoming.then(async () => {
        if (pageClosed || events || socket !== current) return;
        const text = typeof event.data === 'string' ? event.data :
          await new Response(new Blob([event.data]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        const data = JSON.parse(text);
        if (socket !== current) return;
        for (const message of Array.isArray(data) ? data : [data]) {
          if (message.type === 'connected') { clearTimeout(socketTimer); established = true; socketEstablished = true; metrics.transport = 'websocket'; }
          receive(message);
        }
      }).catch(() => { if (socket === current) requireRebuild('dispatch-failed'); });
    };
    current.onerror = () => { if (socket === current && !established && !reconnecting) useHttp(); };
    current.onclose = () => {
      if (socket !== current) return;
      clearTimeout(socketTimer);
      const wasEstablished = established; socket = null; socketEstablished = false;
      if (!wasEstablished && !reconnecting) useHttp();
      else failSocket('实时连接已断开，未确认的操作不会自动重发。');
    };
  }
  useSocket();
  window.addEventListener('pagehide', () => {
    pageSuspended = true;
    clearTimeout(reconnectTimer); reconnectTimer = null;
  });
  function resumePage() {
    pageSuspended = false;
    if (rebuildReason) { reloadWhenVisible(); return; }
    if (!connected) { scheduleReconnect(true); return; }
    const current = socket;
    if (!current || current.readyState !== NativeSocket.OPEN || probingSocket === current) return;
    probingSocket = current;
    probeTimer = setTimeout(() => { probingSocket = null; if (!document.hidden) replaceUnresponsiveSocket(current); }, 4500);
    try { current.send(JSON.stringify({type:'probe'})); } catch { replaceUnresponsiveSocket(current); }
  }
  window.addEventListener('pageshow', resumePage);
  window.addEventListener('online', resumePage);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) resumePage(); });
  window.addEventListener('message', event => {
    if (event.source !== window || !['connect-app-host', 'codex_desktop:connect-app-server-manager'].includes(event.data?.type)) return;
    const port = event.data.port || event.ports[0]; if (!port) return;
    const id = crypto.randomUUID();
    // Register before native startup messages arrive. HTTP waits for its connect
    // acknowledgement; WebSocket sends rely on the gateway's per-port order.
    const manager = event.data.type === 'codex_desktop:connect-app-server-manager';
    if (startupTiming && !manager) startupTiming.appHostMs ??= performance.now();
    const nativeReady = manager ?
      request({ operation: 'connect-manager', portId: id, hostId: event.data.hostId, generation: event.data.generation }, true, true) :
      request({ operation: 'connect', portId: id });
    relay(port, id, nativeReady, manager);
    nativeReady.catch(error => { port.close(); ports.delete(id); showNotice(error.message, true); });
  });

  const workerSubscriptions = new Map();
  function ensureWorkerSubscription(workerId) {
    let entry = workerSubscriptions.get(workerId);
    if (!entry) {
      entry = { listeners: new Set(), ready: null };
      entry.ready = request({ operation: 'subscribe-worker', workerId }).catch(error => {
        if (workerSubscriptions.get(workerId) === entry) workerSubscriptions.delete(workerId);
        throw error;
      });
      workerSubscriptions.set(workerId, entry);
    }
    return entry;
  }

  const browserScheme = matchMedia('(prefers-color-scheme: dark)');
  const getBrowserTheme = () => browserScheme.matches ? 'dark' : 'light';
  const target = {};
  for (const method of snapshot.methods || []) target[method] = (...args) => call(method, args);
  for (const method of snapshot.synchronousGetters || []) target[method] = (...args) => syncCall(method, args);
  Object.assign(target, {
    windowType: 'electron',
    getPreloadStartedAtMs: () => performance.timeOrigin,
    getSentryInitOptions: () => snapshot.sentry,
    getAppSessionId: () => snapshot.sessionId,
    getBuildFlavor: () => snapshot.flavor,
    getDesktopUserAgent: () => `Codex Desktop/${cfg.appVersion} (Windows NT 10.0; x64)`,
    getInitialSidebarBootstrap: () => snapshot.sidebar,
    getSystemThemeVariant: getBrowserTheme,
    getSharedObjectSnapshotValue: key => {
      if (!(key in shared)) shared[key] = syncCall('getSharedObjectSnapshotValue', [key]);
      return shared[key];
    },
    getPathForFile: file => filePaths.get(file) || null,
    startFileDrag: () => false,
    startLinkDrag: () => {},
    isDeviceCheckSupported: () => false,
    isIntelMacBuild: () => false,
    subscribeToSystemThemeVariant: fn => {
      const changed = () => fn(getBrowserTheme());
      browserScheme.addEventListener('change', changed);
      return () => browserScheme.removeEventListener('change', changed);
    },
    subscribeToWorkerMessages: (workerId, fn) => {
      const channel = `codex_desktop:worker:${workerId}:for-view`;
      let set = listeners.get(channel); if (!set) listeners.set(channel, set = new Set());
      const listener = (_event, value) => fn(value); set.add(listener);
      const entry = ensureWorkerSubscription(workerId); entry.listeners.add(listener);
      return () => {
        set.delete(listener); entry.listeners.delete(listener);
        if (!entry.listeners.size && workerSubscriptions.get(workerId) === entry) {
          workerSubscriptions.delete(workerId);
          void entry.ready.then(() => {
            if (!workerSubscriptions.has(workerId)) return request({ operation: 'unsubscribe-worker', workerId });
          }).catch(() => {});
        }
      };
    },
    sendWorkerMessageFromView: async (workerId, value) => {
      await ensureWorkerSubscription(workerId).ready;
      return call('sendWorkerMessageFromView', [workerId, value]);
    },
  });
  if (typeof target.sendMessageFromView === 'function') {
    const sendToDesktop = target.sendMessageFromView;
    target.sendMessageFromView = async (message, ...args) => {
      const href = currentBrowserLink(message);
      if (!href) return sendToDesktop(message, ...args);
      // Open synchronously to use the click's browser activation. The App's
      // link confirmation, if any, has already happened before this message.
      window.open(href, '_blank', 'noopener,noreferrer');
    };
  }
  // Native popup menus belong to the PC, so use the official DOM menu fallback.
  delete target.showContextMenu; delete target.showApplicationMenu;
  window.electronBridge = target;
  window.codexWindowType = 'electron';
  document.documentElement.dataset.theme = target.getSystemThemeVariant();
  sideChatSync = globalThis.__codex2webInstallSideChatSync?.({
    source: 'browser', emitInitial: false, recentConversation: cfg.recentConversation,
    coreChunks: cfg.sideChatCoreChunks, tabChunks: cfg.sideChatTabChunks, bindings: cfg.sideChatBindings,
    onRecentTiming: startupTiming ? phase => { startupTiming[phase] ??= performance.now(); } : undefined,
    send: state => request({ operation: 'side-chat-state', state }),
    onParentChange: conversation => fetch('/api/recent-conversation', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-C2W-CSRF': cfg.csrf },
      body: JSON.stringify({ clientId: cfg.clientId, conversation }) }).then(async response => { if (!response.ok) throw new Error((await response.json()).error || '最近会话保存失败'); }),
    report: message => { metrics.sideChatError = String(message); },
  }) || null;
  if (sideChatSync) {
    Object.defineProperty(window, '__C2W_SIDE_CHAT_SYNC__', { value: sideChatSync });
    for (const state of queuedSideChatStates.splice(0)) void sideChatSync.apply(state);
  }

  const mobileSidebarMedia = matchMedia('(max-width: 700px)');
  let workbookTabs;
  function rememberWorkbook(path, result) {
    const raw = result?.bytes?.[0] === 'bytes' ? result.bytes[1] : null;
    const encoded = raw ?? result?.contentsBase64 ?? result?.blob;
    if (result?.tooLarge || !(encoded instanceof Uint8Array || typeof encoded === 'string')) return;
    workbookTabs ??= new WeakMap();
    const normalized = path.replaceAll('\\', '/').replace(/^\/(?=[a-z]:\/)/i, '');
    const name = normalized.split('/').pop();
    const key = value => /^[a-z]:\//i.test(normalized) ? value.toLowerCase() : value;
    const bind = () => {
      for (const tab of document.querySelectorAll('[data-app-shell-tab-panel-controller="right"][data-tab-id]')) {
        const id = tab.dataset.tabId;
        let decoded = id;
        try { decoded = decodeURIComponent(id); } catch {}
        // Do not bind by basename: two open tabs can have identical names.
        if (![id, decoded].some(value => key(value.replaceAll('\\', '/').replace(/:\/(?=[a-z]:\/)/i, ':')).endsWith(':' + key(normalized)))) continue;
        workbookTabs.set(tab, { id, name, encoded });
        scheduleMobileSidebarSync();
        return true;
      }
      return false;
    };
    if (!bind()) setTimeout(bind, 800);
  }
  function syncWorkbookButton(panel) {
    if (!workbookTabs || !panel) return;
    for (const tab of panel.querySelectorAll('[data-app-shell-tab-panel-controller="right"]')) {
      const file = workbookTabs.get(tab);
      if (!file) continue;
      let button = tab.querySelector('.codex2web-workbook-open');
      if (tab.dataset.tabId !== file.id) {
        button?.remove(); workbookTabs.delete(tab); continue;
      }
      if (!tab.getBoundingClientRect().width) continue;
      const anchor = tab.querySelector('button[data-viewer-action-menu-trigger],button[data-viewer-header-overflow-trigger],button[data-find-in-files]');
      if (button) {
        if (anchor && button.classList.contains('is-standalone')) {
          button.classList.remove('is-standalone');
          anchor.before(button);
        }
        continue;
      }
      button = document.createElement('button');
      button.type = 'button'; button.className = 'codex2web-workbook-open';
      button.textContent = '只读表格'; button.title = '不加载填色和公式的轻量预览';
      button.onclick = async event => {
        event.preventDefault(); event.stopPropagation();
        button.disabled = true;
        try {
          const { showWorkbook } = await import(cfg.workbookModule);
          const current = workbookTabs.get(tab);
          if (current && tab.isConnected && current.id === tab.dataset.tabId) await showWorkbook(current.name, current.encoded);
        } catch (error) { showNotice(error.message, true); }
        finally { button.disabled = false; }
      };
      if (anchor) anchor.before(button);
      else {
        // The native error view may not mount a viewer toolbar at all.
        button.classList.add('is-standalone');
        tab.append(button);
      }
    }
  }
  let mobileSidebarTimer, mobileSidebarSettleTimer, mobileLeftCloseButton;
  let pendingDocumentPreview = null;
  const previewPanels = new Map([
    ['pdf', 'artifact-pdf-preview-panel'], ['docx', 'docx-preview-panel'],
    ['pptx', 'popcorn-electron-presentation-panel'], ['xlsx', 'popcorn-electron-workbook-panel'],
    ['csv', 'popcorn-electron-workbook-panel'],
  ]);
  // A 390px phone can otherwise have just 156px left for a full page.
  // Follow only a direct file selection, not a restored tab or a folder click.
  document.addEventListener('click', event => {
    pendingDocumentPreview = null;
    if (!mobileSidebarMedia.matches || event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey || event.target?.localName !== 'file-tree-container') return;
    const row = event.composedPath().find(node => node.matches?.('[role="treeitem"][data-item-type="file"]'));
    const ext = row?.dataset.itemPath?.split('.').pop().toLowerCase();
    const panel = event.target.closest('aside[data-app-shell-focus-area="right-panel"]');
    if (!panel || !previewPanels.has(ext)) return;
    pendingDocumentPreview = { panel, expires: performance.now() + 10000,
      selector: `[data-testid="${previewPanels.get(ext)}"]` };
    scheduleMobileSidebarSync();
  }, true);
  function fitMobileDocument(panel) {
    const pick = pendingDocumentPreview;
    if (!pick) return;
    if (!mobileSidebarMedia.matches || !pick.panel.isConnected || performance.now() > pick.expires) {
      pendingDocumentPreview = null; return;
    }
    if (panel !== pick.panel) return;
    const preview = [...panel.querySelectorAll(pick.selector)].find(node => node.getBoundingClientRect().width > 0);
    const tab = preview?.closest('[data-app-shell-tab-panel-controller="right"]');
    if (!tab?.querySelector('file-tree-container')) return;
    const toggle = tab.querySelector('button[data-viewer-selected="true"][aria-pressed="true"]');
    if (!toggle || !/^(隐藏文件|hide files)$/i.test(sidebarLabel(toggle))) return;
    pendingDocumentPreview = null;
    toggle.click(); // Let the native viewer resize; the user can reopen Files.
  }
  const sidebarLabel = element => String(element?.getAttribute('aria-label') || element?.getAttribute('title') || element?.textContent || '').trim();
  const sidebarToggleState = element => {
    const label = sidebarLabel(element);
    if (/^(显示侧边栏|show sidebar)$/i.test(label)) return 'collapsed';
    if (/^(隐藏侧边栏|hide sidebar)$/i.test(label)) return 'expanded';
    return null;
  };
  function findSidebarToggle() {
    return [...document.querySelectorAll('button,[role="button"]')].find(element => sidebarToggleState(element));
  }
  function isSidebarConversationNavigation(target, panel) {
    const action = target instanceof Element ? target.closest('button,a,[role="button"],[role="link"]') : null;
    if (!action || !panel?.contains(action)) return false;
    // Touch layouts put the thread markers on the role=button row itself.
    // Match only the nearest action, never a pin/archive button's ancestor.
    if (action.matches('[data-interactive-row-button="true"],[data-app-action-sidebar-thread-row][data-app-action-sidebar-thread-id]')) return true;
    const label = sidebarLabel(action);
    return /^(?:新聊天|new chat)$/i.test(label) || /(?:开始新聊天|start new chat)$/i.test(label);
  }
  function syncMobileLeftClose(open) {
    if (!open) { mobileLeftCloseButton?.remove(); mobileLeftCloseButton = null; return; }
    if (mobileLeftCloseButton?.isConnected) return;
    const button = document.createElement('button'); button.type = 'button'; button.className = 'codex2web-mobile-panel-close';
    const chinese = (document.documentElement.lang || navigator.language || '').toLowerCase().startsWith('zh');
    const label = chinese ? '关闭导航面板' : 'Close navigation panel'; button.setAttribute('aria-label', label); button.title = label;
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15"/></svg>';
    button.onclick = event => { event.preventDefault(); event.stopPropagation(); findSidebarToggle()?.click(); };
    document.body.append(button); mobileLeftCloseButton = button;
  }
  // Some browsers resolve the shell's anchor-size() end margin to zero.
  // Mirror the anchor's border box in CSS pixels, including its end padding.
  const titlebarEndSelector = '[data-app-shell-header-slot="end"] [class~="[anchor-name:--titlebar-end-controls]"]';
  const titlebarEndOwners = new Map();
  const titlebarEndObserver = typeof ResizeObserver === 'function' && new ResizeObserver(entries => {
    for (const entry of entries) {
      const bar = titlebarEndOwners.get(entry.target);
      const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.offsetWidth;
      bar?.style.setProperty('--c2w-titlebar-end-width', width + 'px');
    }
  });
  function syncTitlebarEndWidths() {
    if (!titlebarEndObserver) return;
    for (const [anchor, bar] of titlebarEndOwners) {
      if (anchor.isConnected && anchor.matches(titlebarEndSelector) && anchor.closest('[data-app-shell-titlebar]') === bar) continue;
      titlebarEndObserver.unobserve(anchor);
      titlebarEndOwners.delete(anchor);
      bar.style.removeProperty('--c2w-titlebar-end-width');
    }
    for (const anchor of document.querySelectorAll(titlebarEndSelector)) {
      if (titlebarEndOwners.has(anchor)) continue;
      const bar = anchor.closest('[data-app-shell-titlebar]');
      if (!bar) continue;
      titlebarEndOwners.set(anchor, bar);
      titlebarEndObserver.observe(anchor, { box: 'border-box' });
    }
  }
  // The wide start slot includes invisible desktop layout space. Reserve only
  // controls on the same row, in coordinates local to this titlebar (also RTL).
  const rightTabViews = new WeakMap();
  function syncRightTabLayout(rightOpen) {
    let bottom = 0;
    for (const header of document.querySelectorAll('[data-app-shell-titlebar]')) {
      const property = '--c2w-right-tabs-start';
      const strip = header.querySelector('[data-app-shell-tab-strip-controller="right"]');
      if (!rightOpen || !strip) {
        rightTabViews.delete(header);
        if (header.style.getPropertyValue(property)) header.style.removeProperty(property);
        continue;
      }
      const bounds = header.getBoundingClientRect();
      const rtl = getComputedStyle(header).direction === 'rtl';
      let start = 0;
      for (const control of header.querySelectorAll('[data-app-shell-header-slot="start"] :is(button,[role="button"])')) {
        const rect = control.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
        if (control.closest('[aria-hidden="true"],[inert]') || getComputedStyle(control).visibility !== 'visible') continue;
        start = Math.max(start, rtl ? bounds.right - rect.left : rect.right - bounds.left);
      }
      const value = (Math.ceil(start) + 4) + 'px';
      if (header.style.getPropertyValue(property) !== value) header.style.setProperty(property, value);
      // Reveal a selection on open, selection change or resize. Leave manual
      // horizontal scrolling alone on unrelated mutations.
      const tab = strip.querySelector('[role="tab"][aria-selected="true"]');
      const width = strip.clientWidth;
      // Some narrow desktop-mode browsers keep a menu above the tab strip.
      // The fixed viewer starts below both rows, not just the strip's height.
      if (width && bounds.height && !header.closest('[aria-hidden="true"],[inert],[data-app-shell-active-page="false"]')) {
        bottom = Math.max(bottom, Math.ceil(bounds.bottom));
      }
      const last = rightTabViews.get(header);
      if (!tab || !width || (last?.tab === tab && last.width === width)) continue;
      rightTabViews.set(header, {tab, width});
      const view = strip.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      if (item.left < view.left) strip.scrollLeft += item.left - view.left;
      else if (item.right > view.right) strip.scrollLeft += item.right - view.right;
    }
    const style = document.documentElement.style;
    const value = bottom > 0 ? bottom + 'px' : '';
    if (style.getPropertyValue('--c2w-right-tabs-bottom') !== value) style.setProperty('--c2w-right-tabs-bottom', value);
  }
  function syncMobileSidebar() {
    mobileSidebarTimer = null;
    syncTitlebarEndWidths();
    const toggle = findSidebarToggle();
    const navigation = document.querySelector('[aria-label="应用导航"],[aria-label="App navigation"]');
    const frame = document.querySelector('[data-app-shell-frame]');
    const workspaceRow = frame?.querySelector('[data-app-shell-workspace-row]');
    const workspace = workspaceRow?.querySelector(':scope > [data-app-shell-workspace]') || frame?.querySelector('[data-app-shell-workspace]');
    const leftPanel = workspace?.querySelector(':scope > .app-shell-left-panel') || frame?.querySelector('.app-shell-left-panel');
    const markedThreadLayout = document.querySelector('[data-c2w-mobile-thread-layout]');
    const threadLayout = markedThreadLayout && !markedThreadLayout.closest('[data-app-shell-active-page="false"]') ? markedThreadLayout : [...document.querySelectorAll('[data-app-shell-workspace-layout]')].find(element => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== 'none';
    }) || null;
    const threadRightPanel = [...document.querySelectorAll('aside[data-app-shell-focus-area="right-panel"]')].find(element => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && !element.closest('[aria-hidden="true"],[data-app-shell-active-page="false"]');
    }) || null;
    const threadRightRect = threadRightPanel?.getBoundingClientRect();
    const threadRightContent = threadRightPanel?.querySelector('[data-c2w-mobile-thread-right-content]') || (threadRightPanel && [...threadRightPanel.querySelectorAll('div')].find(element => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      return style.position === 'absolute' && rect.width > 0 && rect.width < threadRightRect.width - 1 && rect.height >= threadRightRect.height - 2 && Math.abs(rect.left - threadRightRect.left) < 2 && Boolean(element.querySelector('[role="tabpanel"],[id^="app-shell-tab-panel-"]'));
    })) || null;
    const threadRightSearch = threadRightPanel && [...threadRightPanel.querySelectorAll('input,[role="textbox"]')].find(element => /(?:url|网址)/i.test(String(element.getAttribute('placeholder') || element.getAttribute('aria-label') || '')));
    let threadRightNewTab = threadRightPanel?.querySelector('[data-c2w-mobile-right-new-tab]') || null;
    for (let element = threadRightSearch?.parentElement; !threadRightNewTab && element && element !== threadRightPanel; element = element.parentElement) {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      if (style.display === 'flex' && style.flexDirection === 'column' && parseFloat(style.paddingTop) > 80 && rect.width > 150) threadRightNewTab = element;
    }
    const rightOpen = mobileSidebarMedia.matches && Boolean(threadRightPanel);
    // The native tabs toggle can live in the main header. Do not style other
    // main-area controls or a hidden tab's button as a fullscreen toggle.
    const threadRightToggles = rightOpen ? [...document.querySelectorAll(
      '[data-app-shell-workspace-layout-toggle="right-panel"],' +
      'button[data-app-shell-workspace-layout-toggle="main"][data-app-shell-focus-area="main"][aria-pressed="true"]'
    )].filter(button => button.dataset.appShellWorkspaceLayoutToggle === 'right-panel' ||
      /^(?:隐藏标签页|隱藏分頁|hide tabs|退出全屏视图|exit full screen view)$/i.test(sidebarLabel(button))) : [];
    const threadRightToggle = threadRightToggles.find(element => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && !element.closest('[aria-hidden="true"],[data-app-shell-active-page="false"]');
    }) || threadRightToggles.find(element => !element.closest('[aria-hidden="true"],[data-app-shell-active-page="false"]')) || null;
    let shell = navigation?.closest('.app-shell-left-panel') || navigation?.closest('aside') || navigation?.parentElement || null;
    if (toggle && shell?.contains(toggle)) shell = navigation;
    for (const element of document.querySelectorAll('[data-c2w-sidebar-shell]')) {
      if (element !== shell) element.removeAttribute('data-c2w-sidebar-shell');
    }
    shell?.setAttribute('data-c2w-sidebar-shell', '');
    for (const element of document.querySelectorAll('[data-c2w-sidebar-toggle]')) {
      if (element !== toggle) element.removeAttribute('data-c2w-sidebar-toggle');
    }
    toggle?.setAttribute('data-c2w-sidebar-toggle', '');
    const collapsed = mobileSidebarMedia.matches && sidebarToggleState(toggle) === 'collapsed' && Boolean(navigation);
    document.documentElement.toggleAttribute('data-c2w-full-sidebar-hidden', collapsed);
    for (const element of document.querySelectorAll('[data-c2w-mobile-left-panel]')) if (element !== leftPanel) element.removeAttribute('data-c2w-mobile-left-panel');
    for (const element of document.querySelectorAll('[data-c2w-mobile-thread-right-panel]')) if (element !== threadRightPanel) element.removeAttribute('data-c2w-mobile-thread-right-panel');
    for (const element of document.querySelectorAll('[data-c2w-mobile-thread-right-content]')) if (element !== threadRightContent) element.removeAttribute('data-c2w-mobile-thread-right-content');
    for (const element of document.querySelectorAll('[data-c2w-mobile-right-new-tab]')) if (element !== threadRightNewTab) element.removeAttribute('data-c2w-mobile-right-new-tab');
    for (const element of document.querySelectorAll('[data-c2w-mobile-thread-layout]')) if (element !== threadLayout) element.removeAttribute('data-c2w-mobile-thread-layout');
    leftPanel?.setAttribute('data-c2w-mobile-left-panel', ''); threadRightPanel?.setAttribute('data-c2w-mobile-thread-right-panel', ''); threadRightContent?.setAttribute('data-c2w-mobile-thread-right-content', ''); threadRightNewTab?.setAttribute('data-c2w-mobile-right-new-tab', ''); threadLayout?.setAttribute('data-c2w-mobile-thread-layout', '');
    const leftOpen = mobileSidebarMedia.matches && !rightOpen && sidebarToggleState(toggle) === 'expanded' && Boolean(leftPanel);
    document.documentElement.toggleAttribute('data-c2w-mobile-left-panel-open', leftOpen);
    document.documentElement.toggleAttribute('data-c2w-mobile-right-panel-open', rightOpen);
    for (const element of document.querySelectorAll('[data-c2w-mobile-right-redundant-control]')) element.removeAttribute('data-c2w-mobile-right-redundant-control');
    for (const element of document.querySelectorAll('[data-c2w-mobile-right-full-toggle]')) if (element !== threadRightToggle) element.removeAttribute('data-c2w-mobile-right-full-toggle');
    if (mobileSidebarMedia.matches) {
      for (const control of document.querySelectorAll('button,[role="button"],[role="menuitem"]')) {
        // The navigation's New Chat row is inside the titlebar's Y range
        // on narrow screens. It is not a duplicate titlebar control.
        if (leftPanel?.contains(control)) continue;
        const rect = control.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.top > 110 || control === threadRightToggle) continue;
        const label = sidebarLabel(control);
        if (/^(?:返回|前进|新聊天|back|forward|new chat)$/i.test(label) || rightOpen && /^(?:编辑|edit)$/i.test(label)) control.setAttribute('data-c2w-mobile-right-redundant-control', '');
      }
    }
    if (rightOpen) threadRightToggle?.setAttribute('data-c2w-mobile-right-full-toggle', '');
    syncRightTabLayout(rightOpen);
    for (const element of document.querySelectorAll('[data-c2w-mobile-panel-underlay]')) element.removeAttribute('data-c2w-mobile-panel-underlay');
    if (rightOpen) threadLayout?.setAttribute('data-c2w-mobile-panel-underlay', '');
    syncMobileLeftClose(leftOpen);
    syncWorkbookButton(threadRightPanel);
    fitMobileDocument(threadRightPanel);
  }
  function scheduleMobileSidebarSync() {
    if (!mobileSidebarTimer) mobileSidebarTimer = setTimeout(syncMobileSidebar, 0);
    clearTimeout(mobileSidebarSettleTimer);
    mobileSidebarSettleTimer = setTimeout(() => {
      mobileSidebarSettleTimer = null;
      if (!mobileSidebarTimer) syncMobileSidebar();
    }, 120);
  }
  document.addEventListener('click', event => {
    const toggle = findSidebarToggle();
    if (!toggle || event.target !== toggle && !toggle.contains(event.target)) return;
    if (sidebarToggleState(toggle) === 'collapsed') document.documentElement.removeAttribute('data-c2w-full-sidebar-hidden');
    setTimeout(scheduleMobileSidebarSync, 0);
  }, true);
  document.addEventListener('click', event => {
    const panel = event.target?.closest?.('.app-shell-left-panel');
    if (!panel) return;
    if (!isSidebarConversationNavigation(event.target, panel)) return;
    // User navigation takes precedence even while the initial route is binding.
    sideChatSync?.cancelRecentRestore?.();
    if (!mobileSidebarMedia.matches || !document.documentElement.hasAttribute('data-c2w-mobile-left-panel-open')) return;
    const toggle = findSidebarToggle();
    setTimeout(() => {
      const current = toggle?.isConnected ? toggle : findSidebarToggle();
      if (mobileSidebarMedia.matches && document.documentElement.hasAttribute('data-c2w-mobile-left-panel-open') && sidebarToggleState(current) === 'expanded') current.click();
    }, 0);
  }, true);
  mobileSidebarMedia.addEventListener?.('change', scheduleMobileSidebarSync);
  window.addEventListener('resize', scheduleMobileSidebarSync);

  const conversationWidthMedia = matchMedia('(min-width: 900px)');
  const conversationWidthKey = 'codex2web.conversationWidth';
  const conversationWidthText = (chinese, english) => (document.documentElement.lang || navigator.language || '').toLowerCase().startsWith('zh') ? chinese : english;
  let conversationWidthTimer, conversationWidthPanel;
  let conversationWidth = (() => {
    try {
      const saved = localStorage.getItem(conversationWidthKey);
      if (saved === 'auto') return 'auto';
      const value = Number(saved);
      return value >= 480 && value <= 1600 ? value : null;
    } catch { return null; }
  })();
  function applyConversationWidth() {
    if (conversationWidth === 'auto') document.documentElement.style.setProperty('--thread-content-responsive-max-width', '100%');
    else if (conversationWidth) document.documentElement.style.setProperty('--thread-content-responsive-max-width', `${conversationWidth}px`);
    else document.documentElement.style.removeProperty('--thread-content-responsive-max-width');
    document.documentElement.toggleAttribute('data-c2w-conversation-width', Boolean(conversationWidth));
  }
  applyConversationWidth();
  const visibleElement = element => { const rect = element.getBoundingClientRect(), style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'; };
  function conversationLayouts() {
    let contents = [...document.querySelectorAll('[class*="transcriptContent-"]')].filter(visibleElement);
    if (!contents.length) contents = [...document.querySelectorAll('textarea,[contenteditable="true"]')].filter(visibleElement);
    return contents.map(content => { const rect = content.getBoundingClientRect(); return { content, width: rect.width, center: rect.left + rect.width / 2 }; });
  }
  const layoutForHeader = (header, layouts) => {
    const rect = header.getBoundingClientRect(), center = rect.left + rect.width / 2;
    return [...layouts].sort((a, b) => Math.abs(a.center - center) - Math.abs(b.center - center))[0] || null;
  };
  function toolbarHeaders() {
    const headers = new Set();
    for (const toolbar of document.querySelectorAll('[role="toolbar"][aria-label="聊天工具栏"],[role="toolbar"][aria-label="Chat toolbar"]')) {
      if (!visibleElement(toolbar)) continue;
      for (let element = toolbar.parentElement; element && element !== document.body; element = element.parentElement) {
        const rect = element.getBoundingClientRect();
        if (getComputedStyle(element).display === 'flex' && rect.height > 30 && rect.height < 80) { headers.add(element); break; }
      }
    }
    return [...headers];
  }
  function closeConversationWidthPanel() {
    conversationWidthPanel?.remove(); conversationWidthPanel = null;
    for (const button of document.querySelectorAll('.codex2web-width-button')) button.removeAttribute('aria-pressed');
  }
  function saveConversationWidth(value) {
    conversationWidth = value;
    try { value ? localStorage.setItem(conversationWidthKey, String(value)) : localStorage.removeItem(conversationWidthKey); } catch {}
    applyConversationWidth(); scheduleConversationWidthSync();
  }
  function openConversationWidthPanel(anchor) {
    if (conversationWidthPanel) { closeConversationWidthPanel(); return; }
    const layouts = conversationLayouts(), header = anchor.parentElement, layout = layoutForHeader(header, layouts);
    const available = Math.max(640, header?.getBoundingClientRect().width || layout?.width || 720);
    const max = Math.max(520, Math.min(1600, Math.floor(available - 24)));
    const current = Math.max(480, Math.min(max, typeof conversationWidth === 'number' ? conversationWidth : Math.round(layout?.width || 720)));
    const panel = document.createElement('div'); panel.id = 'codex2web-width-panel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', conversationWidthText('调整对话宽度', 'Adjust conversation width'));
    const heading = document.createElement('div'); heading.className = 'codex2web-width-heading';
    const title = document.createElement('strong'); title.textContent = conversationWidthText('对话宽度', 'Conversation width');
    const output = document.createElement('output');
    output.textContent = conversationWidth === 'auto' ? `${conversationWidthText('自动', 'Auto')} · ${current}px` : conversationWidth ? `${current}px` : `${conversationWidthText('标准', 'Standard')} · ${current}px`;
    heading.append(title, output);
    const range = document.createElement('input'); range.type = 'range'; range.min = '480'; range.max = String(max); range.step = '20'; range.value = String(current); range.setAttribute('aria-label', conversationWidthText('对话宽度', 'Conversation width'));
    range.oninput = () => { output.textContent = `${range.value}px`; saveConversationWidth(Number(range.value)); };
    const presets = document.createElement('div'); presets.className = 'codex2web-width-presets';
    for (const [label, value] of [[conversationWidthText('窄', 'Narrow'), 640], [conversationWidthText('宽', 'Wide'), 1000]]) {
      if (value > max) continue;
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      button.onclick = () => { range.value = String(value); output.textContent = `${value}px`; saveConversationWidth(value); };
      presets.append(button);
    }
    const standard = document.createElement('button'); standard.type = 'button'; standard.textContent = conversationWidthText('标准', 'Standard');
    standard.onclick = () => {
      saveConversationWidth(null);
      requestAnimationFrame(() => { const width = Math.round(layoutForHeader(header, conversationLayouts())?.width || current); range.value = String(Math.max(480, Math.min(max, width))); output.textContent = `${conversationWidthText('标准', 'Standard')} · ${width}px`; });
    };
    const automatic = document.createElement('button'); automatic.type = 'button'; automatic.textContent = conversationWidthText('自动', 'Auto');
    automatic.onclick = () => {
      saveConversationWidth('auto');
      requestAnimationFrame(() => { const width = Math.round(layoutForHeader(header, conversationLayouts())?.width || current); range.value = String(Math.max(480, Math.min(max, width))); output.textContent = `${conversationWidthText('自动', 'Auto')} · ${width}px`; });
    };
    presets.append(standard, automatic); panel.append(heading, range, presets); document.body.append(panel); conversationWidthPanel = panel;
    anchor.setAttribute('aria-pressed', 'true');
    const rect = anchor.getBoundingClientRect(); panel.style.top = `${Math.min(innerHeight - panel.offsetHeight - 8, rect.bottom + 6)}px`;
    panel.style.left = `${Math.max(8, Math.min(rect.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 8))}px`;
    range.focus();
  }
  function syncConversationWidthControls() {
    conversationWidthTimer = null;
    const layouts = conversationLayouts();
    for (const header of toolbarHeaders()) {
      const layout = layoutForHeader(header, layouts), available = header.getBoundingClientRect().width;
      const adjustable = conversationWidthMedia.matches && Boolean(layout) && (available - layout.width > 56 || conversationWidth && available > 540);
      let button = header.querySelector(':scope > .codex2web-width-button');
      if (!button) {
        button = document.createElement('button'); button.type = 'button'; button.className = 'codex2web-width-button';
        const label = conversationWidthText('调整对话宽度', 'Adjust conversation width');
        button.setAttribute('aria-label', label); button.title = label;
        button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 7 3 12l5 5M3 12h18M16 7l5 5-5 5"/></svg>';
        button.onclick = event => { event.preventDefault(); event.stopPropagation(); openConversationWidthPanel(button); };
        header.append(button);
      }
      button.hidden = !adjustable;
    }
    if (![...document.querySelectorAll('.codex2web-width-button')].some(button => !button.hidden)) closeConversationWidthPanel();
  }
  function scheduleConversationWidthSync() {
    if (!conversationWidthTimer) conversationWidthTimer = setTimeout(syncConversationWidthControls, 50);
  }
  conversationWidthMedia.addEventListener?.('change', scheduleConversationWidthSync);
  addEventListener('resize', scheduleConversationWidthSync);
  document.addEventListener('click', event => { if (conversationWidthPanel && !conversationWidthPanel.contains(event.target) && !event.target.closest?.('.codex2web-width-button')) closeConversationWidthPanel(); }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeConversationWidthPanel(); });

  async function uploadFiles(files) {
    for (const file of files) {
      if (filePaths.has(file)) continue;
      const response = await fetch(`/api/upload?clientId=${cfg.clientId}&name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'X-C2W-CSRF': cfg.csrf }, body: file });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      filePaths.set(file, result.path);
    }
  }
  let attachmentMenu;
  const attachmentLabel = element => String(element?.getAttribute('aria-label') || element?.getAttribute('title') || '').trim();
  const isAttachmentButton = element => /^(添加文件等内容|添加文件或照片|add files and more|add files or photos|attach files)$/i.test(attachmentLabel(element));
  const visible = element => {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  function attachmentDropTarget() {
    const editors = [...document.querySelectorAll('textarea,[contenteditable="true"]')].filter(visible);
    return editors.at(-1) || document.querySelector('main,[role="main"]') || document.getElementById('root') || document.body;
  }
  function closeAttachmentMenu() {
    attachmentMenu?.remove(); attachmentMenu = null;
  }
  function createAttachmentInput(directory = false) {
    const id = directory ? 'codex2web-folder-picker' : 'codex2web-file-picker';
    const existing = document.getElementById(id); if (existing) return existing;
    const input = document.createElement('input');
    input.type = 'file'; input.multiple = true; input.hidden = true;
    input.id = id;
    if (directory) { input.setAttribute('webkitdirectory', ''); input.setAttribute('directory', ''); }
    input.addEventListener('change', () => {
      const files = [...(input.files || [])]; if (!files.length) return;
      const transfer = new DataTransfer(); for (const file of files) transfer.items.add(file);
      input.value = ''; closeAttachmentMenu();
      attachmentDropTarget().dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    document.body.append(input); return input;
  }
  function openAttachmentMenu(anchor) {
    if (attachmentMenu) { closeAttachmentMenu(); return; }
    const chinese = (document.documentElement.lang || navigator.language || '').toLowerCase().startsWith('zh');
    const menu = document.createElement('div'); menu.id = 'codex2web-attachment-menu'; menu.setAttribute('role', 'menu');
    const add = (label, directory) => {
      const button = document.createElement('button'); button.type = 'button'; button.setAttribute('role', 'menuitem'); button.textContent = label;
      button.onclick = event => { event.preventDefault(); event.stopPropagation(); createAttachmentInput(directory).click(); };
      menu.append(button);
    };
    add(chinese ? '选择文件' : 'Choose files', false);
    add(chinese ? '选择文件夹' : 'Choose folder', true);
    document.body.append(menu); attachmentMenu = menu;
    const rect = anchor.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.bottom = `${Math.max(8, innerHeight - rect.top + 6)}px`;
    menu.querySelector('button')?.focus();
  }
  document.addEventListener('click', event => {
    const button = event.target?.closest?.('button,[role="button"]');
    if (button && isAttachmentButton(button)) {
      event.preventDefault(); event.stopImmediatePropagation(); openAttachmentMenu(button); return;
    }
    if (attachmentMenu && !attachmentMenu.contains(event.target)) closeAttachmentMenu();
  }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeAttachmentMenu(); });
  document.addEventListener('change', event => {
    const files = [...(event.target.files || [])];
    if (!files.length || files.every(file => filePaths.has(file))) return;
    event.stopImmediatePropagation();
    uploadFiles(files).then(() => event.target.dispatchEvent(new Event('change', { bubbles: true }))).catch(error => showNotice(error.message, true));
  }, true);
  document.addEventListener('drop', event => {
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.length || files.every(file => filePaths.has(file))) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const transfer = event.dataTransfer;
    uploadFiles(files).then(() => event.target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))).catch(error => showNotice(error.message, true));
  }, true);
  document.addEventListener('DOMContentLoaded', () => {
    const sidebarObserver = new MutationObserver(() => { scheduleMobileSidebarSync(); scheduleConversationWidthSync(); });
    sidebarObserver.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['aria-label', 'aria-pressed', 'aria-hidden', 'aria-selected', 'title', 'hidden', 'data-app-shell-sidebar-open', 'data-app-shell-trailing-sidebar-visible', 'data-app-shell-workspace-layout', 'data-app-shell-workspace-layout-toggle', 'data-app-shell-focus-area', 'data-app-shell-right-panel-full-width'] });
    scheduleMobileSidebarSync(); scheduleConversationWidthSync();
    const root = document.getElementById('root');
    if (!root?.querySelector('.startup-loader')) return;
    const startupTimer = setTimeout(() => {
      if (root.querySelector('.startup-loader')) showNotice('已连接 App，但官方界面仍未完成初始化。可点击“网关”查看连接诊断，或重新加载网页；无需退出桌面 App。', true);
    }, startupTimeoutMs);
    const observer = new MutationObserver(() => {
      if (!root.querySelector('.startup-loader')) { clearTimeout(startupTimer); observer.disconnect(); }
    });
    observer.observe(root, { childList: true, subtree: true });
  }, { once: true });
})();
