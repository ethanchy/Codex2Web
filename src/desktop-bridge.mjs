import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PROJECT_ROOT } from './paths.mjs';
import { CdpClient, listTargets } from './cdp.mjs';
import { decode } from './wire.mjs';

export class DesktopBridge extends EventEmitter {
  constructor({ port = 9222, targetFilter } = {}) {
    super();
    this.port = port;
    this.targetFilter = targetFilter || (target => target.type === 'page' && /^app:\/\/-\/index\.html(?:\?|$)/.test(target.url));
    this.state = 'disconnected';
    this.diagnostics = [];
  }
  log(level, message) {
    const last = this.diagnostics.at(-1);
    if (last?.level === level && last.message === String(message).slice(0, 1200) && Date.now() - Date.parse(last.at) < 60000) return;
    this.diagnostics.push({ at: new Date().toISOString(), level, message: String(message).slice(0, 1200) });
    if (this.diagnostics.length > 30) this.diagnostics.shift();
    this.emit('diagnostic', this.diagnostics.at(-1));
  }
  async connect(profile) {
    if (this.connecting) return this.connecting;
    if (this.state === 'ready') return this.snapshot;
    this.connecting = this.attach(profile).catch(error => {
      // The target can disappear between discovery and attaching during an
      // App update. Let the gateway retry rather than staying in connecting.
      if (this.state === 'connecting') this.state = 'disconnected';
      throw error;
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }
  async attach(profile) {
    this.state = 'connecting';
    let targets;
    try { targets = await listTargets(this.port); }
    catch {
      this.state = 'needs-setup';
      this.log('info', `尚未连接 App，请在启动中心按“你的下一步”操作（本地端口 ${this.port}）。`);
      return null;
    }
    for (const target of targets.filter(this.targetFilter)) {
      const url = new URL(target.webSocketDebuggerUrl);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) continue;
      const client = await new CdpClient(url.href).connect();
      try {
        let invalidated = false;
        const invalidate = () => {
          invalidated = true;
          if (this.client !== client) return;
          this.client = null; this.state = 'disconnected'; this.emit('reset');
        };
        // Electron may replace the document without dropping the CDP socket.
        // Only a new execution context (not an in-app route) needs reattachment.
        client.on('disconnected', invalidate);
        client.on('Runtime.executionContextsCleared', () => { invalidate(); client.close(); });
        await client.command('Runtime.enable');
        if (!await client.evaluate('Boolean(globalThis.electronBridge)')) { client.close(); continue; }
        if (profile?.loader) {
          const matches = await client.evaluate(`[...document.scripts].some(s => s.src && new URL(s.src).pathname === ${JSON.stringify('/' + profile.loader)})`);
          if (!matches) { client.close(); this.log('info', '等待桌面界面与资源包版本一致后重连。'); continue; }
        }
        await client.command('Runtime.addBinding', { name: '__codex2webTransport' });
        client.on('Runtime.bindingCalled', event => {
          if (event.name !== '__codex2webTransport') return;
          try { this.emit('event', JSON.parse(event.payload)); } catch { this.log('error', 'App 发送了无法识别的桥接数据'); }
        });
        try {
          const sync = fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'side-chat-sync.js'), 'utf8');
          const hints = { coreChunks: profile?.sideChunks, tabChunks: profile?.tabChunks, bindings: profile?.sideBindings };
          await client.evaluate(sync + '\nObject.assign(globalThis.__codex2webInstallSideChatSync, ' + JSON.stringify(hints) + ');void 0;');
        }
        catch (error) { this.log('info', `侧边聊天同步适配器未加载：${error.message}`); }
        this.snapshot = decode(await client.evaluate(fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'renderer-agent.js'), 'utf8')));
        if (invalidated || this.state === 'stopped') { client.close(); return null; }
        this.client = client;
        this.state = 'ready';
        this.log('info', `已直接连接正在运行的 Codex ${this.snapshot.version || ''}`);
        this.emit('ready');
        return this.snapshot;
      } catch (error) { client.close(); this.log('error', error.message); }
    }
    this.state = 'needs-setup';
    this.log('error', '本地调试端口可访问，但没有找到 Codex 主界面。');
    return null;
  }
  request(operation, args = []) {
    if (this.state !== 'ready' || !this.client) return Promise.reject(new Error('Codex 尚未连接；请先完成本地调试接口设置。'));
    const allowed = ['call', 'connect', 'connectManager', 'subscribeWorker', 'unsubscribeWorker', 'applySideChatState',
      'send', 'sendBatch', 'sendStartupBatches', 'closePort', 'closeClient', 'bootstrap', 'inspect', 'openDotSocket', 'sendDotSocket', 'closeDotSocket'];
    if (!allowed.includes(operation)) return Promise.reject(new Error('Unsupported bridge operation'));
    return this.client.evaluate(`globalThis.__codex2webAgent[${JSON.stringify(operation)}](...${JSON.stringify(args)})`);
  }
  closeClient(id) { if (this.state === 'ready') void this.request('closeClient', [id]).catch(() => {}); }
  async stop() {
    const client = this.client;
    this.client = null; this.state = 'stopped';
    if (client) { await client.evaluate('globalThis.__codex2webAgent?.stop()').catch(() => {}); client.close(); }
  }
}
