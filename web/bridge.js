(() => {
  const cfg = window.__C2W_CONFIG__;
  if (!cfg) return;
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
  Object.assign(shared, snapshot.shared || {});
  if (!crypto.randomUUID) crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16));
  let readyResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });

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
  async function request(body, waitForConnection = true) {
    if (waitForConnection && !connected) await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error('网页连接尚未就绪')), 10000))]);
    if (waitForConnection && !connected) throw new Error('连接已断开，未发送操作');
    const response = await fetch('/api/native', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-C2W-CSRF': cfg.csrf }, body: JSON.stringify({ ...body, clientId: cfg.clientId }) });
    const result = await response.json();
    if (!response.ok) { showNotice(result.error || '操作结果未确认，请检查当前聊天。', true); throw new Error(result.error); }
    return decoder(result.result);
  }
  const call = (method, args) => request({ operation: 'call', method, args: encoder(args) });
  function syncCall(method, args) {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/native', false);
    xhr.setRequestHeader('Content-Type', 'application/json'); xhr.setRequestHeader('X-C2W-CSRF', cfg.csrf);
    xhr.send(JSON.stringify({ operation: 'call', method, args: encoder(args), clientId: cfg.clientId }));
    const result = JSON.parse(xhr.responseText || '{}');
    if (xhr.status !== 200) throw new Error(result.error || `接口 ${method} 尚未就绪`);
    return decoder(result.result);
  }
  function relay(port, id, nativeReady = Promise.resolve()) {
    const entry = { port, queue: nativeReady };
    ports.set(id, entry);
    port.addEventListener('message', event => {
      entry.queue = entry.queue.then(() => request({ operation: 'send', portId: id, data: encoder(event.data) }))
        .catch(error => { showNotice(error.message, true); port.close(); ports.delete(id); });
    });
    port.start();
  }
  function receive(message) {
    if (message.type === 'connected') { connected = true; firstConnection = false; readyResolve(); return; }
    if (message.type === 'reset') { connected = false; showNotice('连接已更新。重新连接后读取 App 的当前状态，未确认的操作不会自动重发。', true); return; }
    const transferred = (message.ports || []).map(id => { const { port1, port2 } = new MessageChannel(); relay(port2, id); return port1; });
    if (message.type === 'port') { ports.get(message.portId)?.port.postMessage(decoder(message.data), transferred); return; }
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
  const events = new EventSource(`/api/events?clientId=${encodeURIComponent(cfg.clientId)}`);
  window.addEventListener('pagehide', () => {
    events.close();
    void fetch('/api/client-close', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-C2W-CSRF': cfg.csrf }, body: JSON.stringify({ clientId: cfg.clientId }) }).catch(() => {});
  });
  events.onmessage = event => { try { receive(JSON.parse(event.data)); } catch (error) { showNotice(error.message, true); } };
  events.onerror = () => { connected = false; if (!firstConnection) showNotice('网络连接已断开，Codex App 中的任务继续由 App 管理。', true); };
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.type !== 'connect-app-host') return;
    const port = event.data.port || event.ports[0]; if (!port) return;
    const id = crypto.randomUUID();
    // Register immediately: native startup messages can arrive over SSE before
    // the connect HTTP response. Outgoing messages still wait for nativeReady.
    const nativeReady = request({ operation: 'connect', portId: id });
    relay(port, id, nativeReady);
    nativeReady.catch(error => { port.close(); ports.delete(id); showNotice(error.message, true); });
  });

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
    getSystemThemeVariant: () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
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
      const query = matchMedia('(prefers-color-scheme: dark)'); const changed = () => fn(query.matches ? 'dark' : 'light');
      query.addEventListener('change', changed); return () => query.removeEventListener('change', changed);
    },
    subscribeToWorkerMessages: (workerId, fn) => {
      const channel = `codex_desktop:worker:${workerId}:for-view`;
      let set = listeners.get(channel); if (!set) listeners.set(channel, set = new Set());
      const listener = (_event, value) => fn(value); set.add(listener); return () => set.delete(listener);
    },
  });
  // Native popup menus belong to the PC, so use the official DOM menu fallback.
  delete target.showContextMenu; delete target.showApplicationMenu;
  window.electronBridge = target;
  window.codexWindowType = 'electron';
  document.documentElement.dataset.theme = target.getSystemThemeVariant();

  async function uploadFiles(files) {
    for (const file of files) {
      if (filePaths.has(file)) continue;
      const response = await fetch(`/api/upload?clientId=${cfg.clientId}&name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'X-C2W-CSRF': cfg.csrf }, body: file });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      filePaths.set(file, result.path);
    }
  }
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
    const home = document.createElement('a'); home.id = 'codex2web-home'; home.href = '/'; home.textContent = '网关'; home.title = '连接与诊断'; document.body.append(home);
    const root = document.getElementById('root');
    if (!root?.querySelector('.startup-loader')) return;
    const startupTimer = setTimeout(() => {
      if (root.querySelector('.startup-loader')) showNotice('已连接 App，但官方界面仍未完成初始化。可点击“网关”查看连接诊断，或重新加载网页；无需退出桌面 App。', true);
    }, 25000);
    const observer = new MutationObserver(() => {
      if (!root.querySelector('.startup-loader')) { clearTimeout(startupTimer); observer.disconnect(); }
    });
    observer.observe(root, { childList: true, subtree: true });
    window.addEventListener('pagehide', () => { clearTimeout(startupTimer); observer.disconnect(); }, { once: true });
  }, { once: true });
})();
