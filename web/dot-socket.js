(() => {
  const cfg = window.__C2W_CONFIG__, NativeSocket = window.WebSocket;
  if (!cfg?.dotRelay || !NativeSocket) return;
  const endpoint = new URL('/api/dot-socket', location.href);
  if (endpoint.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) return;
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  endpoint.searchParams.set('clientId', cfg.clientId);
  const directNext = new WeakSet();

  class DotSocket extends EventTarget {
    constructor(address, owner) {
      super();
      this.url = address;
      this.c2wViaDesktop = true;
      this.readyState = NativeSocket.CONNECTING;
      const peer = this.peer = new NativeSocket(endpoint, `c2w-dot-v1.${cfg.csrf}`);
      peer.addEventListener('open', () => {
        if (this.readyState === NativeSocket.CONNECTING) peer.send(JSON.stringify({ type: 'connect', address }));
      });
      peer.addEventListener('message', event => {
        let batch;
        try { batch = JSON.parse(event.data); } catch { return; }
        for (const value of Array.isArray(batch) ? batch : [batch]) {
          if (this.readyState >= NativeSocket.CLOSING || !value) break;
          if (value.type === 'open' && this.readyState === NativeSocket.CONNECTING) {
            this.readyState = NativeSocket.OPEN;
            this.dispatchEvent(new Event('open'));
          } else if (value.type === 'message' && this.readyState === NativeSocket.OPEN && typeof value.data === 'string') {
            this.dispatchEvent(new MessageEvent('message', { data: value.data }));
          } else if (value.type === 'error') this.dispatchEvent(new Event('error'));
          else if (value.type === 'close') this.finish(value.code, owner);
        }
      });
      peer.addEventListener('error', () => { if (this.readyState < NativeSocket.CLOSING) this.dispatchEvent(new Event('error')); });
      peer.addEventListener('close', event => this.finish(event.code, owner));
    }
    finish(code, owner) {
      if (this.readyState === NativeSocket.CLOSED) return;
      // Let the official provider make its next scheduled retry directly if
      // the relay did not successfully open. Do not add another retry loop.
      if (this.readyState === NativeSocket.CONNECTING) directNext.add(owner);
      this.readyState = NativeSocket.CLOSED;
      if (this.peer.readyState < NativeSocket.CLOSING) this.peer.close();
      this.dispatchEvent(new CloseEvent('close', { code: Number.isInteger(code) ? code : 1006 }));
    }
    send(data) {
      if (this.readyState === NativeSocket.OPEN) this.peer.send(JSON.stringify({ type: 'message', data }));
    }
    close() {
      if (this.readyState >= NativeSocket.CLOSING) return;
      this.readyState = NativeSocket.CLOSING;
      this.peer.close();
    }
  }

  window.__C2W_OPEN_DOT_SOCKET__ = (address, owner) => {
    if (typeof address !== 'string' || address.length > 4096 || address !== address.trim()) return null;
    let url;
    try { url = new URL(address); } catch { return null; }
    if (url.origin !== 'wss://ws.chatgpt.com' || url.username || url.password || url.hash ||
        !/^\/p\d{1,3}\/ws\/user\/[A-Za-z0-9._~-]{1,160}$/.test(url.pathname) || !url.searchParams.get('verify') || directNext.delete(owner)) return null;
    try { return new DotSocket(address, owner); } catch { return null; }
  };
})();
