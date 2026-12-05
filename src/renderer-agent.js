// Injected only into the already-running, authenticated Codex renderer.
// No desktop source file, preload, or native bridge is replaced.
(() => {
  globalThis.__codex2webAgent?.stop();
  const bridge = globalThis.electronBridge;
  if (!bridge) throw new Error('This target is not a Codex desktop renderer');
  const nativeMethods = new Set(Object.keys(bridge).filter(key => typeof bridge[key] === 'function'));
  const synchronousGetters = [...nativeMethods].filter(name => {
    if (!/^(get|is|has|uses)/.test(name)) return false;
    const fn = bridge[name];
    return fn.constructor.name !== 'AsyncFunction' && !/ipcRenderer\.invoke\(/.test(Function.prototype.toString.call(fn));
  });
  // Only installation/process facts: never guess that arbitrary get*/is*
  // functions, permissions, feature flags or live counters are cacheable.
  const staticGetters = ['getPlatform', 'getPlatformName', 'getOperatingSystem', 'getAppVersion',
    'getElectronVersion', 'getNodeVersion', 'getDesktopUserAgent', 'getBuildFlavor', 'getAppSessionId',
    'isWindows', 'isMac', 'isLinux', 'isIntelMacBuild', 'isPackaged'];
  const ports = new Map();
  const gitRequests = new Map();
  const workerSubscriptions = new Map();
  const dotSockets = new Map();
  const shared = {};
  let sideChatSync = null, sideChatError = '', sideChatReady = Promise.resolve(null);
  let stopped = false;
  const binding = globalThis.__codex2webTransport;
  const emit = event => { if (!stopped) binding(JSON.stringify(event)); };

  function encode(value) {
    if (value === undefined) return { __c2w: 'undefined' };
    if (value instanceof Error) return { __c2w: 'error', name: value.name, message: value.message };
    if (ArrayBuffer.isView(value)) {
      let binary = ''; const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { __c2w: 'bytes', type: value.constructor.name, data: btoa(binary) };
    }
    if (value instanceof ArrayBuffer) return { ...encode(new Uint8Array(value)), type: 'ArrayBuffer' };
    if (typeof value === 'bigint') return { __c2w: 'bigint', data: value.toString() };
    if (Array.isArray(value)) return value.map(encode);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
    return value;
  }
  function decode(value) {
    if (value?.__c2w === 'undefined') return undefined;
    if (value?.__c2w === 'bytes') {
      const bytes = Uint8Array.from(atob(value.data), c => c.charCodeAt(0));
      if (value.type === 'ArrayBuffer') return bytes.buffer;
      const ctor = globalThis[value.type];
      return typeof ctor === 'function' && /Array$/.test(value.type) ? new ctor(bytes.buffer) : bytes;
    }
    if (value?.__c2w === 'bigint') return BigInt(value.data);
    if (Array.isArray(value)) return value.map(decode);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v)]));
    return value;
  }
  function register(port, clientId, id = crypto.randomUUID()) {
    if (ports.has(id)) throw new Error('Duplicate MessagePort');
    ports.set(id, { port, clientId });
    port.addEventListener('message', event => emit({ type: 'port', clientId, portId: id, data: encode(event.data), ports: event.ports.map(p => register(p, clientId)) }));
    port.addEventListener('messageerror', () => emit({ type: 'port-error', clientId, portId: id }));
    port.start();
    return id;
  }
  function closeClient(clientId) {
    for (const [socketId, entry] of dotSockets) if (entry.clientId === clientId) closeDotSocket(clientId, socketId);
    for (const [id, item] of [...ports]) if (item.clientId === clientId) { item.port.close(); ports.delete(id); }
    for (const [id, owner] of [...gitRequests]) if (owner === clientId) gitRequests.delete(id);
    for (const [workerId, entry] of [...workerSubscriptions]) {
      entry.clients.delete(clientId);
      if (!entry.clients.size) {
        try { entry.unsubscribe(); } catch {}
        workerSubscriptions.delete(workerId);
      }
    }
  }
  function subscribeWorker(clientId, workerId) {
    if (!nativeMethods.has('subscribeToWorkerMessages')) throw new Error('当前 App 不支持 worker 消息订阅');
    let entry = workerSubscriptions.get(workerId);
    if (!entry) {
      const clients = new Set();
      const unsubscribe = bridge.subscribeToWorkerMessages(workerId, value => {
        const current = workerSubscriptions.get(workerId);
        if (!current) return;
        for (const owner of current.clients) emit({ type: 'event', clientId: owner,
          channel: `codex_desktop:worker:${workerId}:for-view`, args: encode([value]), ports: [] });
      });
      if (typeof unsubscribe !== 'function') throw new Error('当前 App 返回了无效的 worker 订阅');
      entry = { clients, unsubscribe };
      workerSubscriptions.set(workerId, entry);
    }
    entry.clients.add(clientId);
    return true;
  }
  function unsubscribeWorker(clientId, workerId) {
    const entry = workerSubscriptions.get(workerId);
    if (!entry) return true;
    entry.clients.delete(clientId);
    if (!entry.clients.size) {
      try { entry.unsubscribe(); } catch {}
      workerSubscriptions.delete(workerId);
    }
    return true;
  }
  function onMessage(event) {
    // The official preload uses dispatchEvent(new MessageEvent('message',
    // { data })), whose source is null and origin is empty. postMessage uses
    // the window as source; both forms are needed, while iframe messages must
    // not be forwarded as native App messages.
    const fromPreload = event.source === null && event.origin === '';
    if (event.source !== globalThis && !fromPreload || !event.data || typeof event.data !== 'object') return;
    const data = event.data;
    if (data.type === 'remote-hosted-pip-video-frame') return;
    if (data.type === 'connect-app-host' || data.type === 'codex_desktop:connect-app-server-manager') return;
    if (data.type === 'codex_desktop:git-worker-port') {
      const owner = gitRequests.get(data.requestId);
      if (!owner) return;
      gitRequests.delete(data.requestId);
      const ids = event.ports.map(port => register(port, owner));
      emit({ type: 'event', clientId: owner, channel: 'window-message', args: encode([data]), ports: ids });
      return;
    }
    if (data.type === 'shared-object-updated') shared[data.key] = data.value;
    emit({ type: 'event', channel: 'codex_desktop:message-for-view', args: encode([data]), ports: [] });
  }
  globalThis.addEventListener('message', onMessage);

  function sendBatch(clientId, portId, values) {
    const entry = ports.get(portId);
    if (!entry || entry.clientId !== clientId) throw new Error('MessagePort 已断开');
    if (!Array.isArray(values) || !values.length || values.length > 64) throw new Error('Invalid message batch');
    for (const value of values) entry.port.postMessage(decode(value));
    return true;
  }

  function openDotSocket(clientId, socketId, path) {
    // The gateway supplies only a path. No page can ask the renderer to dial
    // a different host, set request headers, or relax TLS/Origin handling.
    if (dotSockets.size >= 16 || dotSockets.has(socketId) || typeof path !== 'string' || path.length > 4096 ||
        !/^\/p\d{1,3}\/ws\/user\/[A-Za-z0-9._~-]{1,160}\?[^#\r\n]+$/.test(path)) return false;
    const target = new URL('wss://ws.chatgpt.com' + path);
    if (!target.searchParams.get('verify')) return false;
    let ws;
    try { ws = new WebSocket(target); } catch { return false; }
    const entry = { clientId, ws };
    dotSockets.set(socketId, entry);
    const notify = (kind, values = {}) => {
      if (dotSockets.get(socketId) === entry) emit({ type: 'dot-socket', clientId, socketId, kind, ...values });
    };
    ws.addEventListener('open', () => notify('open'));
    ws.addEventListener('error', () => notify('error'));
    ws.addEventListener('close', event => { notify('close', { code: event.code }); if (dotSockets.get(socketId) === entry) dotSockets.delete(socketId); });
    ws.addEventListener('message', event => {
      if (typeof event.data !== 'string') return; // The official Dot provider consumes text frames only.
      if (event.data.length > 1024 * 1024) { notify('close', { code: 1009 }); closeDotSocket(clientId, socketId); return; }
      notify('message', { data: event.data });
    });
    return true;
  }
  function sendDotSocket(clientId, socketId, data) {
    const entry = dotSockets.get(socketId);
    if (entry?.clientId !== clientId || entry.ws.readyState !== WebSocket.OPEN || entry.ws.bufferedAmount > 1024 * 1024 ||
        typeof data !== 'string' || data.length > 1024 * 1024) return false;
    try { entry.ws.send(data); return true; } catch { return false; }
  }
  function closeDotSocket(clientId, socketId) {
    const entry = dotSockets.get(socketId);
    if (entry?.clientId !== clientId) return;
    dotSockets.delete(socketId);
    try { entry.ws.close(); } catch {}
  }

  const agent = {
    async call(clientId, method, args) {
      if (!nativeMethods.has(method)) throw new Error(`当前 App 没有暴露接口 ${method}`);
      const input = decode(args);
      if (method === 'connectGitWorker') gitRequests.set(input[0], clientId);
      try { return encode(await bridge[method](...input)); }
      catch (error) { if (method === 'connectGitWorker') gitRequests.delete(input[0]); throw error; }
    },
    connect(clientId, portId) {
      const { port1, port2 } = new MessageChannel();
      register(port2, clientId, portId);
      globalThis.postMessage({ type: 'connect-app-host', port: port1 }, globalThis.location.origin, [port1]);
      return true;
    },
    connectManager(clientId, portId, hostId, generation) {
      const { port1, port2 } = new MessageChannel();
      register(port2, clientId, portId);
      globalThis.postMessage({ type: 'codex_desktop:connect-app-server-manager', hostId, generation }, globalThis.location.origin, [port1]);
      return true;
    },
    subscribeWorker,
    unsubscribeWorker,
    async applySideChatState(_clientId, state) {
      const sync = await sideChatReady;
      return !stopped && sync ? sync.apply(state) : false;
    },
    send(clientId, portId, data) {
      const entry = ports.get(portId);
      if (!entry || entry.clientId !== clientId) throw new Error('MessagePort 已断开');
      entry.port.postMessage(decode(data));
      return true;
    },
    sendBatch,
    openDotSocket, sendDotSocket, closeDotSocket,
    sendStartupBatches(clientId, portId, batches) {
      if (!Array.isArray(batches) || batches.length < 2 || batches.length > 8) throw new Error('Invalid startup batches');
      let sent = 0;
      for (const values of batches) {
        try { sendBatch(clientId, portId, values); }
        catch (error) { return { sent, error: error.message }; }
        sent++;
      }
      return { sent };
    },
    closePort(clientId, portId) {
      const entry = ports.get(portId);
      if (entry?.clientId === clientId) { entry.port.close(); ports.delete(portId); }
    },
    closeClient,
    bootstrap(recentLocalThreadId) {
      const read = (name, fallback) => { try { return bridge[name]?.() ?? fallback; } catch { return fallback; } };
      const sentry = read('getSentryInitOptions', {});
      const getterValues = {};
      for (const name of staticGetters) {
        if (!synchronousGetters.includes(name) || bridge[name].length !== 0) continue;
        try {
          const value = bridge[name]();
          if (!value?.then) getterValues[name] = value;
          else Promise.resolve(value).catch(() => {});
        } catch { /* Preserve the native fallback for getters that throw. */ }
      }
      let knownRecentThread = false;
      if (typeof recentLocalThreadId === 'string') {
        try { knownRecentThread = sideChatSync?.hasLocalThread?.(recentLocalThreadId) === true; } catch {}
      }
      return encode({
        version: sentry.appVersion || /Codex Desktop\/([^ ]+)/.exec(read('getDesktopUserAgent', ''))?.[1],
        methods: [...nativeMethods], synchronousGetters, getterValues, sentry, flavor: read('getBuildFlavor', 'prod'),
        theme: read('getSystemThemeVariant', 'light'), sidebar: read('getInitialSidebarBootstrap', null),
        sessionId: read('getAppSessionId', ''), shared, knownRecentThread,
      });
    },
    inspect() { return { clients: new Set([...ports.values()].map(p => p.clientId)).size, ports: ports.size,
      pendingGitRequests: gitRequests.size, workerSubscriptions: workerSubscriptions.size,
      sideChats: sideChatSync?.inspect?.() || { available: false, error: sideChatError } }; },
    stop() {
      stopped = true;
      sideChatSync?.stop?.(); sideChatSync = null;
      globalThis.removeEventListener('message', onMessage);
      for (const { port } of ports.values()) port.close();
      for (const { unsubscribe } of workerSubscriptions.values()) { try { unsubscribe(); } catch {} }
      for (const [socketId, entry] of dotSockets) closeDotSocket(entry.clientId, socketId);
      ports.clear(); gitRequests.clear(); workerSubscriptions.clear();
    },
  };
  globalThis.__codex2webAgent = agent;
  sideChatReady = Promise.resolve().then(() => globalThis.__codex2webInstallSideChatSync?.({
    source: 'desktop', emitInitial: true,
    send: state => emit({ type: 'side-chat-state', state }),
    onParentChange: conversation => emit({ type: 'recent-conversation', conversation }),
    report: message => { sideChatError = String(message); },
  }) || null).then(sync => {
    if (stopped) sync?.stop?.(); else sideChatSync = sync;
    return sync;
  }).catch(error => { sideChatError = error.message; return null; });
  return agent.bootstrap();
})();
