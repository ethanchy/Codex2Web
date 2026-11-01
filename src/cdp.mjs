import { EventEmitter } from 'node:events';

export class CdpClient extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.sequence = 0;
    this.pending = new Map();
  }
  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.socket.close(); reject(new Error('调试接口连接超时')); }, 5000);
      this.socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('无法连接本地调试接口')); }, { once: true });
    });
    this.socket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        clearTimeout(pending.timer); this.pending.delete(message.id);
        message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
      } else if (message.method) this.emit(message.method, message.params);
    });
    this.socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('Codex 调试连接断开，操作结果未确认。')); }
      this.pending.clear(); this.emit('disconnected');
    });
    this.socket.addEventListener('error', () => {});
    return this;
  }
  command(method, params = {}, timeout = 15000) {
    if (this.socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Codex 尚未连接'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`本地接口请求超时：${method}；不会自动重复提交。`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { this.socket?.close(); }
}

export async function listTargets(port = 9222) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效的本地调试端口');
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
  if (!response.ok) throw new Error(`本地调试接口返回 ${response.status}`);
  return response.json();
}
