import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Auth } from '../../src/auth.mjs';
import { DesktopBridge } from '../../src/desktop-bridge.mjs';
import { CdpClient } from '../../src/cdp.mjs';
import { writeAsar } from '../helpers/asar-fixture.mjs';
import { workbookFixture } from '../helpers/workbook-fixture.mjs';
import { startGateway } from '../../src/server.mjs';
import { PROJECT_ROOT } from '../../src/paths.mjs';
import { AsarReader } from '../../src/asar.mjs';
import { extractStartupIcon } from '../../src/icon.mjs';
import { fileTreeChunk } from '../../src/workspace-file-tree.mjs';
import { inspectWorkspaceTree } from './helpers/workspace-tree.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 15000) { const end = Date.now() + timeout; while (Date.now() < end) { try { const result = await fn(); if (result) return result; } catch {} await wait(100); } throw new Error('Condition timed out'); }
async function availablePort() { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port; }

const desktopHtml = `<!doctype html><title>fixture-app</title><script>
window.received=[];window.liveCounter=42;window.workerListeners=new Map;
window.electronBridge={
isNewFeatureEnabled:()=>false,getLiveCounter:()=>liveCounter,getPlatform:()=>'win32',
getSentryInitOptions:()=>({appVersion:'fixture-1'}),getBuildFlavor:()=>'prod',getSystemThemeVariant:()=>'light',getAppSessionId:()=>'fixture-session',getInitialSidebarBootstrap:()=>null,getSharedObjectSnapshotValue:key=>key==='theme'?'light':undefined,
sendMessageFromView:async value=>{received.push(value);if(value.type==='hold-until-reconnect')return new Promise(resolve=>window.finishRecoveryCall=()=>resolve('original reply'));if(value.type==='flow-probe'){if(value.batch==='manager-priority')await new Promise(resolve=>setTimeout(resolve,500));return value.sequence;}window.dispatchEvent(new MessageEvent('message',{data:{type:'echo',text:value.text}}));},
sendWorkerMessageFromView:async(workerId,value)=>{queueMicrotask(()=>{for(const fn of workerListeners.get(workerId)||[])fn({workerId,echo:value});});return true;},
subscribeToWorkerMessages:(workerId,fn)=>{let set=workerListeners.get(workerId);if(!set)workerListeners.set(workerId,set=new Set);set.add(fn);return()=>{set.delete(fn);if(!set.size)workerListeners.delete(workerId);};},
connectGitWorker:async requestId=>{const {port1,port2}=new MessageChannel();port2.onmessage=e=>port2.postMessage(e.data);port2.start();window.postMessage({type:'codex_desktop:git-worker-port',requestId},location.origin,[port1]);return true;}
};
addEventListener('message',e=>{if(e.data?.type==='connect-app-host'){const p=e.data.port||e.ports[0];p.onmessage=e=>p.postMessage(e.data);p.start();p.postMessage({type:'host-ready'});}if(e.data?.type==='codex_desktop:connect-app-server-manager'){const p=e.ports[0];p.onmessage=e=>p.postMessage(e.data);p.start();p.postMessage({type:'manager-ready',hostId:e.data.hostId,generation:e.data.generation});}});
</script>`;
const webHtml = String.raw`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>mapped-ui</title></head><body><button id="send">发送</button><pre id="output"></pre><script>
window.probePort=async type=>{const id=crypto.randomUUID();return new Promise(async(resolve,reject)=>{
const timer=setTimeout(()=>reject(Error('port timeout')),10000);
const use=p=>{p.onmessage=e=>{if(e.data?.type==='host-ready')return;clearTimeout(timer);resolve({bytes:[...e.data.bytes],integer:String(e.data.integer)});p.close();};p.start();p.postMessage({bytes:new Uint8Array([1,2,255]),integer:777777777777777777n});};
if(type==='git'){const listener=e=>{if(e.data?.type==='codex_desktop:git-worker-port'&&e.data.requestId===id){removeEventListener('message',listener);use(e.ports[0]);}};addEventListener('message',listener);await electronBridge.connectGitWorker(id);}else{const {port1,port2}=new MessageChannel();use(port2);window.postMessage({type:'connect-app-host',port:port1},location.origin,[port1]);}
});};
window.probeAppHostStartup=()=>new Promise((resolve,reject)=>{
const {port1,port2}=new MessageChannel();let ready=false,echo=false;const timer=setTimeout(()=>reject(Error('startup response lost')),5000);
port2.onmessage=e=>{if(e.data?.type==='host-ready')ready=true;if(e.data?.type==='startup-probe')echo=true;if(ready&&echo){clearTimeout(timer);port2.close();resolve({ready,echo});}};
port2.start();window.postMessage({type:'connect-app-host',port:port1},location.origin,[port1]);port2.postMessage({type:'startup-probe'});
});
window.probeAppServerManager=()=>new Promise((resolve,reject)=>{
const {port1,port2}=new MessageChannel();let ready=false,echo=false;const timer=setTimeout(()=>reject(Error('manager response lost')),5000);
port1.onmessage=e=>{if(e.data?.type==='manager-ready'&&e.data.hostId==='fixture-host'&&e.data.generation===7)ready=true;if(e.data?.type==='manager-probe')echo=true;if(ready&&echo){clearTimeout(timer);port1.close();resolve({ready,echo});}};
port1.start();window.postMessage({type:'codex_desktop:connect-app-server-manager',hostId:'fixture-host',generation:7},location.origin,[port2]);port1.postMessage({type:'manager-probe'});
});
window.probeWorker=()=>new Promise(async(resolve,reject)=>{
const timer=setTimeout(()=>reject(Error('worker response lost')),5000);const unsubscribe=electronBridge.subscribeToWorkerMessages('fixture-worker',value=>{clearTimeout(timer);unsubscribe();resolve(value);});
await electronBridge.sendWorkerMessageFromView('fixture-worker',{sequence:9});
});
window.probeMoveBefore=()=>{const first=document.createElement('i'),second=document.createElement('i');first.id='move-first';second.id='move-second';document.body.append(first,second);document.body.moveBefore(second,first);const moved=second.nextSibling===first;first.remove();second.remove();return moved;};
window.installMobileSidebarFixture=()=>{const toggle=document.createElement('button');toggle.id='fixture-sidebar-toggle';toggle.setAttribute('aria-label','隐藏侧边栏');const frame=document.createElement('div');frame.id='fixture-sidebar-layout';frame.style.cssText='width:390px';frame.setAttribute('data-app-shell-frame','true');frame.setAttribute('data-app-shell-sidebar-open','true');frame.setAttribute('data-app-shell-trailing-sidebar-visible','false');const row=document.createElement('div');row.style.display='flex';row.setAttribute('data-app-shell-workspace-row','true');const workspace=document.createElement('div');workspace.id='fixture-sidebar-workspace';workspace.style.cssText='display:flex;width:390px';workspace.setAttribute('data-app-shell-workspace','true');const shell=document.createElement('aside');shell.id='fixture-sidebar-shell';shell.className='app-shell-left-panel';shell.style.cssText='display:flex;width:290px;flex:none';const navigation=document.createElement('nav');navigation.setAttribute('aria-label','应用导航');const secondary=document.createElement('aside');secondary.id='fixture-secondary-sidebar';const newChat=document.createElement('button');newChat.id='fixture-new-chat';newChat.textContent='新聊天';newChat.onclick=()=>window.fixtureNewChats=(window.fixtureNewChats||0)+1;const conversation=document.createElement('button');conversation.id='fixture-conversation';conversation.setAttribute('data-interactive-row-button','true');conversation.textContent='现有会话';conversation.onclick=()=>window.fixtureConversationNavigations=(window.fixtureConversationNavigations||0)+1;const project=document.createElement('div');project.id='fixture-project-row';project.setAttribute('role','button');project.setAttribute('data-app-action-sidebar-project-row','');project.textContent='项目文件夹';secondary.append(newChat,conversation,project);const separator=document.createElement('div');separator.id='fixture-sidebar-separator';separator.setAttribute('role','separator');const main=document.createElement('main');main.id='fixture-sidebar-main';main.style.cssText='flex:1;min-width:0';main.setAttribute('data-app-shell-workspace-layout','split');const right=document.createElement('aside');right.id='fixture-right-panel';right.hidden=true;right.style.cssText='width:300px;flex:none';right.setAttribute('data-app-shell-focus-area','right-panel');right.append(document.createElement('div'));const rightToggle=document.createElement('button');rightToggle.id='fixture-right-full-toggle';rightToggle.hidden=true;rightToggle.setAttribute('data-app-shell-workspace-layout-toggle','right-panel');rightToggle.setAttribute('aria-pressed','false');rightToggle.onclick=()=>{window.fixtureRightPromotions=(window.fixtureRightPromotions||0)+1;rightToggle.setAttribute('aria-pressed','true');main.setAttribute('data-app-shell-workspace-layout','full')};shell.append(navigation,secondary,separator);workspace.append(shell,main,right,rightToggle);row.append(workspace);frame.append(row);toggle.onclick=()=>{const collapsed=toggle.getAttribute('aria-label')==='隐藏侧边栏';toggle.setAttribute('aria-label',collapsed?'显示侧边栏':'隐藏侧边栏');secondary.hidden=collapsed;frame.setAttribute('data-app-shell-sidebar-open',String(!collapsed));};document.body.prepend(toggle,frame);return true;};
window.installAttachmentFixture=()=>{window.nativeAttachmentCalls=0;window.browserAttachmentDrop=null;const button=document.createElement('button');button.id='fixture-attachment-button';button.setAttribute('aria-label','添加文件等内容');button.onclick=()=>window.nativeAttachmentCalls++;const editor=document.createElement('div');editor.id='fixture-attachment-editor';editor.contentEditable='true';document.body.append(button,editor);document.addEventListener('drop',event=>{const files=[...(event.dataTransfer?.files||[])];if(files.length)window.browserAttachmentDrop=files.map(file=>({name:file.name,path:electronBridge.getPathForFile(file),relativePath:file.webkitRelativePath||''}));});return true;};
window.installConversationWidthFixture=()=>{const fixture=document.createElement('section');fixture.id='fixture-width-layout';fixture.style.width='1160px';const header=document.createElement('header');header.style.cssText='display:flex;width:1160px;height:46px';const toolbar=document.createElement('div');toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label','聊天工具栏');toolbar.style.cssText='display:block;flex:1;height:46px';header.append(toolbar);const host=document.createElement('div');host.style.width='1160px';const transcript=document.createElement('div');transcript.id='fixture-transcript';transcript.className='transcriptContent-fixture';transcript.style.cssText='width:100%;max-width:var(--thread-content-responsive-max-width,640px);height:100px';host.append(transcript);fixture.append(header,host);document.body.append(fixture);return true;};
window.installTouchFocusFixture=()=>{const host=document.createElement('div');host.id='fixture-touch-host';host.setAttribute('data-mcp-app-scroll-host','true');const root=document.createElement('div');root.id='fixture-touch-root';root.setAttribute('data-codex-composer-root','');root.setAttribute('data-composer-placement','thread');const composer=document.createElement('div');composer.id='fixture-touch-composer';composer.contentEditable='true';composer.setAttribute('data-codex-composer','true');composer.setAttribute('data-virtualkeyboard','true');const send=document.createElement('button');send.id='fixture-touch-send';send.type='button';send.className='size-token-button-composer bg-composer-primary';send.setAttribute('aria-label','发送');root.append(composer,send);host.append(root);const search=document.createElement('input');search.id='fixture-touch-search';document.body.append(host,search);return true;};
window.probeBurst=count=>new Promise((resolve,reject)=>{
const {port1,port2}=new MessageChannel();const values=[];let started;
const timer=setTimeout(()=>reject(Error('burst timeout: '+document.querySelector('#codex2web-status')?.textContent)),10000);
port2.onmessage=e=>{if(e.data?.type==='host-ready'){started=performance.now();for(let i=0;i<count;i++)port2.postMessage({sequence:i});return;}values.push(e.data.sequence);if(values.length===count){clearTimeout(timer);port2.close();resolve({values,elapsed:performance.now()-started});}};
port2.start();window.postMessage({type:'connect-app-host',port:port1},location.origin,[port1]);
});
window.probeCalls=(count,batch)=>Promise.all(Array.from({length:count},(_,sequence)=>electronBridge.sendMessageFromView({type:'flow-probe',sequence,batch})));
window.probeLargeEvent=size=>new Promise(async(resolve,reject)=>{
const timer=setTimeout(()=>reject(Error('large event timeout')),10000);
const listener=e=>{if(e.data?.type==='echo'&&e.data.text?.length===size){clearTimeout(timer);removeEventListener('message',listener);resolve(size);}};
addEventListener('message',listener);await electronBridge.sendMessageFromView({type:'test-message',text:'X'.repeat(size)});
});
window.probeSerialHttp=async(count,lastDeliveryDelay=0)=>{
const html=await(await fetch('/codex/index.html')).text();const cfg=JSON.parse(/window\.__C2W_CONFIG__=(.*?);<\/script>/.exec(html)[1]);
const id=crypto.randomUUID();const values=[];const events=new EventSource('/api/events?clientId='+cfg.clientId);
let connected;const ready=new Promise(resolve=>{connected=resolve;});
let delivered;const delivery=new Promise(resolve=>{delivered=resolve;});
events.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==='connected')connected();if(m.type==='port'&&m.portId===id&&m.data.sequence!==undefined){const append=()=>{values.push(m.data.sequence);if(values.length===count)delivered();};if(m.data.sequence===count-1&&lastDeliveryDelay)setTimeout(append,lastDeliveryDelay);else append();}};
const post=async body=>{const r=await fetch('/api/native',{method:'POST',headers:{'Content-Type':'application/json','X-C2W-CSRF':cfg.csrf},body:JSON.stringify({...body,clientId:cfg.clientId})});if(!r.ok)throw Error('legacy request failed');return r.json();};
try{await ready;await post({operation:'connect',portId:id});const started=performance.now();for(let i=0;i<count;i++)await post({operation:'send',portId:id,data:{sequence:i}});let timer;try{if(count)await Promise.race([delivery,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('HTTP acknowledged but SSE delivery timed out')),5000);})]);}finally{clearTimeout(timer);}return {values,elapsed:performance.now()-started};}
finally{events.close();await fetch('/api/client-close',{method:'POST',headers:{'Content-Type':'application/json','X-C2W-CSRF':cfg.csrf},body:JSON.stringify({clientId:cfg.clientId})});}
};
document.querySelector('#send').onclick=()=>electronBridge.sendMessageFromView({type:'test-message',text:'映射消息'});
addEventListener('message',e=>{if(e.data?.type==='echo')document.querySelector('#output').textContent=e.data.text;});
</script></body></html>`;

test('direct App attachment, mapped browser input, native Git ports and connection cleanup', { timeout: 120000 }, async t => {
  const candidates = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
  // Hosted Windows images can be updating Chrome on first launch. Prefer their
  // installed system browser in CI; do not install or use a user's profile.
  const chrome = process.env.CODEX2WEB_TEST_BROWSER || (process.env.CI ? candidates.toReversed() : candidates).find(fs.existsSync);
  if (!chrome) { t.skip('No installed browser for protocol conformance test'); return; }
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'integration-'));
  const linkHost = 'browser-links.example.test';
  const linkPath = '/current-browser-link';
  const fixture = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(req.url === linkPath ? '<title>current browser link</title>' : desktopHtml);
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const debugPort = await availablePort();
  let browser, browserOutput = '';
  try {
    browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--disable-extensions', '--disable-sync', '--disable-default-apps', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--no-proxy-server', `--host-resolver-rules=MAP ${linkHost} 127.0.0.1`, `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(dir, 'profile')}`, `http://127.0.0.1:${fixture.address().port}/fixture-app`], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    browser.stderr.on('data', data => { browserOutput = (browserOutput + data.toString()).slice(-4096); });
  }
  catch (error) { console.error('BROWSER SPAWN', error); fixture.close(); throw error; }
  let bridge, gateway, client, dashboardClient;
  async function reloadGateway() {
    const previous = await client.evaluate('performance.timeOrigin');
    await client.command('Page.reload');
    await until(() => client.evaluate(`performance.timeOrigin!==${JSON.stringify(previous)}&&document.readyState==='complete'&&Boolean(window.__C2W_I18N__&&window.__C2W_THEME__)`));
  }
  let proxy;
  const proxySockets = new Set(), proxyTimers = new Set();
  let downstreamBytes = 0, upstreamBytes = 0;
  t.after(async () => {
    if (client) await client.command('Browser.close').catch(() => {});
    dashboardClient?.close();
    for (const timer of proxyTimers) clearTimeout(timer);
    for (const socket of proxySockets) socket.destroy();
    if (proxy) await new Promise(resolve => proxy.close(resolve));
    if (gateway) await gateway.stop(); else if (bridge) await bridge.stop();
    fixture.closeAllConnections(); await new Promise(resolve => fixture.close(resolve));
    if (browser.exitCode === null) await Promise.race([new Promise(resolve => browser.once('exit', resolve)), wait(3000)]);
    if (browser.exitCode === null) browser.kill();
    // A browser helper may retain the inherited stderr pipe after the browser
    // exits. Release our read end once the fixture no longer needs diagnostics.
    browser.stderr?.destroy();
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });
  try {
  try {
    await until(async () => (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(1000) })).ok, 45000);
  } catch (error) {
    throw new Error(`Isolated browser debugger did not start within 45 seconds: ${path.basename(chrome)}, exit=${browser.exitCode}; ${browserOutput || 'no browser stderr'}`, { cause: error });
  }
  bridge = new DesktopBridge({ port: debugPort, targetFilter: target => target.url?.includes('/fixture-app') });
  try { await until(async () => { await bridge.connect(); return bridge.state === 'ready'; }); }
  catch (error) { throw new Error(`Fixture App attachment failed: ${JSON.stringify(bridge.diagnostics)}; ${browserOutput || 'no browser stderr'}`, { cause: error }); }
  assert.equal(bridge.snapshot.version, 'fixture-1');
  const nativeRequest = bridge.request.bind(bridge);
  bridge.request = async (operation, args) => {
    const result = await nativeRequest(operation, args);
    if (operation === 'connect') await wait(100); // SSE startup traffic precedes the connect HTTP response.
    return result;
  };
  const asarPath = path.join(dir, 'app.asar');
  const runtimeDir = path.join(dir, 'runtime');
  let startupLogo = '<svg class="startup-loader__base" viewBox="0 0 21 21" hidden><path d="M0 0L21 21Z"/></svg>';
  if (process.env.CODEX2WEB_UI_PREVIEW_APP_ASAR) {
    const reader = new AsarReader(process.env.CODEX2WEB_UI_PREVIEW_APP_ASAR);
    try {
      const icon = extractStartupIcon(reader.read('webview/index.html').toString('utf8'));
      if (!icon) throw new Error('Preview App startup icon is unavailable');
      startupLogo = icon.toString().replace('<svg ', '<svg class="startup-loader__base" hidden ');
    } finally { reader.close(); }
  }
  const leb128 = value => { const bytes = []; do { let byte = value & 127; value >>>= 7; if (value) byte |= 128; bytes.push(byte); } while (value); return Buffer.from(bytes); };
  const customPayload = Buffer.alloc(5001), fixtureWasm = Buffer.concat([Buffer.from([0, 97, 115, 109, 1, 0, 0, 0, 0]), leb128(customPayload.length), customPayload]);
  const fixtureWasmScript = `const encoded=atob("${fixtureWasm.toString('base64')}"),bytes=new Uint8Array(encoded.length);for(let i=0;i<encoded.length;i++)bytes[i]=encoded.charCodeAt(i);new WebAssembly.Module(bytes);`;
  writeAsar(asarPath, { 'webview/index.html': webHtml.replace('</body>', `<script src="/assets/test-root.js"></script>${startupLogo}</body>`),
    'webview/assets/pdf.worker.min.abcdef0123.mjs': 'export const ready = true; self.postMessage(ready);',
    ['webview/' + fileTreeChunk]: `
      const a={jsx:(component,props)=>component(props)},u={A:props=>props.rows};
      export const views={WorkspaceFileTreeContent: function(e,X,Y,r,et){
        if(r?.source!=="last-turn"&&(X?.isPending&&(X.isEnabled||X.isFetching)||null!=Y&&(void 0===r||et?.isPending)))return null;
        return Y ? ['Changes',...e.rows] : (0,a.jsx)(u.A,{...e});
      }};
    `,
    'webview/assets/test.css': 'body{color:red}', 'webview/assets/test-root.js': 'window.rootAssetLoaded=true;', 'webview/assets/async/416112.fixture.js': fixtureWasmScript });
  gateway = await startGateway({ port: 0, bridge, dataRoot: runtimeDir, clientResumeMs: 2000,
    networkInterfaces: () => ({ ethernet: [{ address: '192.168.1.20', internal: false }], vpn: [{ address: '100.86.0.2', internal: false }, { address: 'fd00::7', internal: false }], ipv6: Array.from({ length: 10 }, (_, i) => ({ address: `2408:8256:2682:3fd2:abcd:1234:5678:${i + 10}`, internal: false })) }),
    settingsFile: path.join(runtimeDir, 'settings.json'), metadataFile: path.join(runtimeDir, 'gateway.json'), app: { asarPath, version: 'fixture-1', fingerprint: 'fixture-hash' } });
  const index = await fetch(gateway.address);
  const cookie = index.headers.get('set-cookie').split(';')[0];
  const status = await (await fetch(`${gateway.address}/api/status`, { headers: { cookie } })).json();
  assert.equal((await fetch(`${gateway.address}/api/password`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{"password":"test-only-password"}' })).status, 403);
  assert.equal((await fetch(`${gateway.address}/api/status`, { headers: { cookie, Origin: 'http://malicious.example' } })).status, 403);
  const html = await (await fetch(`${gateway.address}/codex/index.html`, { headers: { cookie } })).text();
  assert.ok(html.includes('/bridge.js')); assert.ok(html.includes('mapped-ui'));
  assert.match(html, /rel="icon"[^>]*href="\/favicon.svg"/);
  const favicon = await fetch(`${gateway.address}/favicon.svg`);
  assert.equal(favicon.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await favicon.text(), extractStartupIcon(startupLogo).toString());
  assert.equal(await (await fetch(`${gateway.address}/codex/assets/test.css`, { headers: { cookie } })).text(), 'body{color:red}');
  // Open a separate real browser page for the mapped UI; it is not the App target.
  const target = await bridge.client.command('Target.createTarget', { url: gateway.address });
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  client = await new CdpClient(pages.find(page => page.id === target.targetId).webSocketDebuggerUrl).connect();
  await client.command('Page.enable');
  await until(() => client.evaluate('Boolean(window.__C2W_I18N__&&window.__C2W_THEME__)'));
  await t.test('PWA manifest, launcher icons and service worker are available on the gateway', async () => {
    await until(() => client.evaluate('Boolean(navigator.serviceWorker?.controller)'));
    const info = await client.evaluate(`(async()=>{
      const manifest = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json();
      const icons = await Promise.all(manifest.icons.map(async icon => {
        const image = new Image(); image.src = icon.src; await image.decode();
        return [image.naturalWidth,image.naturalHeight];
      }));
      return {display:manifest.display,scope:manifest.scope,start:manifest.start_url,icons,
        cacheCount:(await caches.keys()).length, worker:new URL(navigator.serviceWorker.controller.scriptURL).pathname};
    })()`);
    assert.deepEqual(info,{display:'standalone',scope:'/',start:'/?launch=pwa',icons:[[192,192],[512,512],[512,512]],cacheCount:0,worker:'/sw.js'});
    const result = await client.command('Page.getAppManifest');
    assert.deepEqual(result.errors.filter(error => error.critical), []);
    assert.equal(new URL(result.url).pathname, '/manifest.webmanifest');
  });
  assert.equal(await client.evaluate('window.__C2W_I18N__.language===window.__C2W_I18N__.detect(navigator.language)'), true, 'first visit detects the browser language');
  await client.evaluate('window.__C2W_I18N__.setLanguage("zh-CN")');
  await until(() => client.evaluate('Boolean(document.querySelector("#open-workspace") && !document.querySelector("#open-workspace").hidden)'));
  await until(() => client.evaluate('document.querySelector(".brand-mark img").naturalWidth>0'));
  assert.equal(await client.evaluate('document.querySelector(".connection .actions #stop-open")!==null'), true, 'stop gateway is beside the connection action');
  assert.equal(await client.evaluate('getComputedStyle(document.querySelector("#stop-open")).backgroundColor!==getComputedStyle(document.querySelector("#connect")).backgroundColor'), true, 'stop gateway has a distinct background');
  assert.equal(await client.evaluate('!document.querySelector("#storage-panel").open&&!document.querySelector(".diagnostics-card details")&&document.querySelector(".terminal pre").clientHeight>0&&!document.querySelector("footer")'), true, 'files are collapsed and terminal diagnostics are always visible');
  assert.equal(await client.evaluate('document.querySelector(".project-links").getBoundingClientRect().y<document.querySelector(".connection").getBoundingClientRect().y'), true);
  const contrasts = await client.evaluate(`(()=>{
    const luminance=rgb=>{const parts=rgb.match(/[\\d.]+/g).slice(0,3).map(Number).map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4});return parts[0]*.2126+parts[1]*.7152+parts[2]*.0722};
    const results=[];for(const mode of ['light','dark'])for(const color of __C2W_THEME__.colors){__C2W_THEME__.choose(mode,color.id);const style=getComputedStyle(document.querySelector('#open-workspace')),a=luminance(style.color),b=luminance(style.backgroundColor);results.push({mode,color:color.id,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)});}return results;
  })()`);
  assert.equal(contrasts.length, 28);
  for (const value of contrasts) assert.ok(value.ratio>=4.5, `${value.mode} ${value.color} text contrast ${value.ratio}`);
  await client.evaluate('document.querySelector("#theme-colors").open=true;document.querySelector("[data-theme-color=purple]").click();document.querySelector("[data-theme-mode=dark]").click();document.querySelector("#language-toggle").click()');
  await until(() => client.evaluate('document.documentElement.lang==="en"&&document.querySelector("#step-title").textContent==="Codex App connected"'));
  await reloadGateway();
  await until(() => client.evaluate('window.__C2W_THEME__?.preference.mode==="dark"&&window.__C2W_THEME__?.preference.color==="purple"&&window.__C2W_I18N__?.language==="en"&&document.querySelector("#open-workspace")&&!document.querySelector("#open-workspace").hidden'));
  assert.equal(await client.evaluate('document.documentElement.dataset.theme'), 'dark', 'saved explicit dark mode wins over system preference');
  await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await client.evaluate('document.querySelector("[data-theme-mode=system]").click()');
  await until(() => client.evaluate('document.documentElement.dataset.theme==="light"'));
  await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await until(() => client.evaluate('document.documentElement.dataset.theme==="dark"'));
  await client.evaluate('document.querySelector("[data-theme-mode=light]").click()');
  assert.equal(await client.evaluate('document.documentElement.dataset.theme'), 'light');
  for (const [locale, expected] of [['zh-CN','zh-CN'], ['zh-TW','en'], ['fr-FR','en']]) {
    const override = await client.command('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.removeItem('codex2web.language');Object.defineProperty(navigator,'language',{value:${JSON.stringify(locale)},configurable:true})` });
    await reloadGateway();
    await until(() => client.evaluate(`window.__C2W_I18N__?.language===${JSON.stringify(expected)}&&document.querySelector('#language-toggle')`));
    await client.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: override.identifier });
  }
  await client.evaluate('window.__C2W_I18N__.setLanguage("zh-CN");window.__C2W_THEME__.choose("system","green")');
  await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await until(() => client.evaluate('document.querySelector("#gateway-state").textContent==="网关运行中"'));
  await client.evaluate('document.querySelector("#storage-panel").open=true');
  await client.evaluate('document.querySelector("#stop-open").click()');
  assert.equal(await client.evaluate('document.querySelector("#stop-dialog").open'), true);
  await client.evaluate('document.querySelector("#stop-cancel").click()');
  await client.evaluate('document.querySelector("#password").value="fixture-browser-password";document.querySelector("#access-form").requestSubmit()');
  assert.equal(await client.evaluate('document.querySelector("#network-consent").validity.valueMissing'), true);
  assert.equal((await (await fetch(`${gateway.address}/api/status`, { headers: { cookie } })).json()).lan, false);
  await client.evaluate('document.querySelector("#network-consent").checked=true;document.querySelector("#access-form").requestSubmit()');
  await until(() => client.evaluate('document.querySelector("#lan-state").textContent==="已开启"'));
  assert.equal(await client.evaluate('document.querySelector("#network-consent-fields").hidden'), true);
  await until(() => client.evaluate('document.querySelectorAll(".address-row").length===13'));
  assert.equal(await client.evaluate('(()=>{const list=document.querySelector(".address-list");list.scrollTop=100;window.addressProbe=list;render(current);return list===document.querySelector(".address-list")&&list.scrollTop===100})()'), true, 'status polling preserves address list and scroll position');
  await until(() => client.evaluate('document.querySelectorAll(".storage-item").length>=8'));
  fs.mkdirSync(path.join(runtimeDir, 'attachments'), { recursive: true });
  const upload = path.join(runtimeDir, 'attachments', 'preview.txt'); fs.writeFileSync(upload, 'isolated preview upload');
  fs.writeFileSync(path.join(runtimeDir, 'gateway.log'), 'Fixture gateway connected.\n');
  const savedSettings = fs.readFileSync(path.join(runtimeDir, 'settings.json'), 'utf8');
  await client.evaluate('document.querySelector("#cache-open").click();document.querySelector("#cache-confirm").click()');
  await until(() => client.evaluate('document.querySelector("#storage-feedback").textContent.includes("已释放")&&!document.querySelector("#cache-dialog").open'));
  assert.equal(fs.readFileSync(path.join(runtimeDir, 'settings.json'), 'utf8'), savedSettings);
  assert.equal(fs.readFileSync(upload, 'utf8'), 'isolated preview upload');
  assert.equal(await client.evaluate('document.querySelector("#gateway-state").textContent'), '网关运行中');
  await client.evaluate('storageStatus(true)');
  assert.equal(await client.evaluate('document.querySelector("#storage-root").textContent'), runtimeDir);
  const protectedPath = 'D:\\测试\\绿色\\复制\\settings.json';
  await client.evaluate(`document.querySelector('#storage-root').textContent=${JSON.stringify(protectedPath)};window.__C2W_I18N__.setLanguage('en')`);
  assert.equal(await client.evaluate('document.querySelector("#storage-root").textContent'), protectedPath, 'language switching cannot translate real paths');
  await client.evaluate('window.__C2W_I18N__.setLanguage("zh-CN");storageStatus(true)');
  await client.command('Page.bringToFront');
  let previewDir;
  if (process.env.CODEX2WEB_UI_PREVIEW_DIR) {
    previewDir = path.resolve(process.env.CODEX2WEB_UI_PREVIEW_DIR);
    const allowed = path.join(PROJECT_ROOT, 'outputs');
    if (previewDir !== allowed && !previewDir.startsWith(allowed + path.sep)) throw new Error('Unsafe preview directory');
    fs.mkdirSync(previewDir, { recursive: true });
  }
  for (const [width, height, mobile] of [[2400, 1350, false], [1920, 1080, false], [1366, 768, false], [1024, 768, false], [844, 390, true], [390, 844, true], [320, 568, true]]) {
    await client.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: width === 390 ? 'dark' : 'light' }] });
    await client.evaluate(`window.__C2W_I18N__.setLanguage(${width === 390 ? '"en"' : '"zh-CN"'});window.__C2W_THEME__.choose('system',${width === 390 ? '"purple"' : '"green"'});document.querySelector('#storage-panel').open=false`);
    await client.evaluate('scrollTo(0,0)');
    await client.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const layout = await client.evaluate('(()=>{const a=document.querySelector(".connection").getBoundingClientRect(),b=document.querySelector(".remote-access").getBoundingClientRect(),s=document.querySelector(".storage-card").getBoundingClientRect(),list=document.querySelector(".address-list");return {overflow:document.documentElement.scrollWidth>innerWidth,sideBySide:Math.abs(a.y-b.y)<2&&b.x>a.x,mainWidth:document.querySelector("main").getBoundingClientRect().width,connectionHeight:a.height,storageTop:s.y,remoteBottom:b.bottom,remoteLeft:b.x,storageRight:s.right,listScrolls:list.scrollHeight>list.clientHeight}})()');
    assert.equal(layout.overflow, false, `${width}x${height} must not scroll horizontally`);
    assert.equal(layout.sideBySide, width > 640, `${width}x${height} uses the appropriate column layout`);
    assert.ok(layout.mainWidth >= Math.min(width * .75, 1500), `${width}x${height} should use the available width`);
    assert.equal(layout.listScrolls, true, 'many addresses use their own scroll area');
    if (width > 1100) {
      assert.ok(layout.storageTop < layout.remoteBottom, 'address sidebar cannot push file statistics below the fold');
      assert.ok(layout.storageRight < layout.remoteLeft, 'file statistics stay beside the access sidebar');
      assert.ok(layout.connectionHeight < 350, 'the connection card must not stretch to the address list height');
    }
    const expanded = await client.evaluate('(()=>{document.querySelector("#storage-panel").open=true;document.querySelector("#diagnostics").textContent+="\\n"+"Fixture diagnostic line\\n".repeat(30);const s=document.querySelector(".storage-card").getBoundingClientRect(),c=document.querySelector(".connection").getBoundingClientRect(),d=document.querySelector(".diagnostics-card").getBoundingClientRect();return {storageTop:s.y,gap:d.y-c.bottom,diagnosticsAbove:d.bottom<=s.y,overflow:document.documentElement.scrollWidth>innerWidth}})()');
    assert.equal(expanded.storageTop, layout.storageTop, 'opening files does not move the terminal or file heading');
    assert.equal(expanded.diagnosticsAbove, true, 'diagnostics appear before file statistics');
    assert.equal(expanded.overflow, false);
    if (width > 640) assert.ok(expanded.gap<=16, 'diagnostics sit directly beneath the connection action');
    await client.evaluate('document.querySelector("#storage-panel").open=false;document.querySelector("#theme-colors").open=true');
    await client.evaluate('new Promise(resolve=>setTimeout(resolve,50))');
    const popover = await client.evaluate('(()=>{const r=document.querySelector(".color-popover").getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}})()');
    assert.ok(popover.left>=0&&popover.right<=width&&popover.top>=0&&popover.bottom<=height, `${width}x${height} palette fits the viewport`);
    await client.evaluate('document.querySelector("#theme-colors").open=false');
    if (previewDir && [1920, 390].includes(width)) {
      const metrics = await client.command('Page.getLayoutMetrics');
      const screenshot = await client.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height: Math.ceil(metrics.cssContentSize.height), scale: 1 } });
      const file = path.join(previewDir, `launch-center-v0.2.0-${width === 1920 ? 'desktop' : 'mobile-dark'}.png`);
      fs.writeFileSync(file, Buffer.from(screenshot.data, 'base64'));
      console.log(`UI preview: ${file} (${fs.statSync(file).size} bytes)`);
    }
    await client.evaluate('render(current)');
  }
  await client.command('Emulation.clearDeviceMetricsOverride');
  await client.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await client.evaluate('window.__C2W_I18N__.setLanguage("zh-CN");window.__C2W_THEME__.choose("system","green")');
  await client.evaluate('document.querySelector("#access-form").requestSubmit()');
  await until(() => client.evaluate('document.querySelector("#lan-state").textContent==="仅本机"'));
  const link = await client.evaluate('(()=>{const r=document.querySelector("#open-workspace").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
  await client.command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...link });
  await client.command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...link });
  const workspace = await until(async () => (await bridge.client.command('Target.getTargets')).targetInfos.find(page => page.openerId === target.targetId && page.url === `${gateway.address}/codex/index.html`));
  assert.equal(await client.evaluate('location.href'), `${gateway.address}/`, 'opening a workspace preserves the launch center');
  dashboardClient = client;
  const workspacePages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  client = await new CdpClient(workspacePages.find(page => page.id === workspace.targetId).webSocketDebuggerUrl).connect();
  await client.command('Page.enable');
  await until(() => client.evaluate('typeof window.probePort === "function"'));
  assert.equal(await client.evaluate('document.querySelector("#codex2web-home")'), null);
  assert.equal(await client.evaluate('window.rootAssetLoaded'), true);
  await t.test('read-only workbook uses only cell text, supports paging and leaves native preview alone', async () => {
    await client.evaluate(`(() => {
      const panel = document.createElement('aside');
      panel.id = 'workbook-fixture'; panel.dataset.appShellFocusArea = 'right-panel';
      panel.style.cssText = 'position:fixed;top:0;right:0;width:350px;height:400px';
      panel.innerHTML = '<div data-app-shell-tab-panel-controller="right" data-tab-id="file:D:/test.xlsx"><button data-viewer-action-menu-trigger>Menu</button></div>';
      document.body.append(panel);
      // This fixture's App Host echoes the two messages in order.
      const { port1, port2 } = new MessageChannel();
      window.postMessage({ type: 'connect-app-host', port: port1 }, location.origin, [port1]);
      port2.postMessage(['push', ['pipeline', -1, ['readBinary'], [{ hostId: 'local', maxBytes: 41943040, path: 'D:/test.xlsx' }]]]);
      port2.postMessage(['resolve', 1, { contentsBase64: '${workbookFixture().toString('base64')}' }]);
      window.fixtureWorkbookPort = port2;
    })()`);
    await until(() => client.evaluate('!!document.querySelector("#workbook-fixture .codex2web-workbook-open")'));
    await client.evaluate('document.querySelector("#workbook-fixture .codex2web-workbook-open").click()');
    await until(() => client.evaluate('!!document.querySelector(".codex2web-workbook td")'));
    const view = await client.evaluate(`(async () => {
      const d = document.querySelector('.codex2web-workbook'), select = d.querySelector('select');
      const facts = () => Array.from(d.querySelectorAll('td'), cell => cell.textContent).filter(Boolean);
      const first = facts(), sheets = Array.from(select.options, s => s.text);
      const injected = !!d.querySelector('img');
      select.selectedIndex = 1; await select.onchange();
      const size = d.querySelectorAll('tbody tr').length;
      d.querySelector('input').value = '2'; d.querySelector('input').onchange();
      const end = facts().at(-1);
      d.close();
      document.getElementById('workbook-fixture').remove();
      window.fixtureWorkbookPort.close();
      return { first, sheets, injected, size, end };
    })()`);
    assert.deepEqual(view, { first: ['Text only', '3', '<img src=x>'], sheets: ['First', 'Second'], injected: false, size: 80, end: '89' });
  });
  await t.test('CSV text-editor reads bind by full path and keep multiline cells as inert text', async () => {
    const sample = 'name,value,empty,formula\r\n"测试,表","一\n二",,=1+2\r\n' + '0001,unchanged,,text\n'.repeat(54000);
    await client.evaluate(`(() => {
      const panel = document.createElement('aside');
      panel.id = 'csv-fixture'; panel.dataset.appShellFocusArea = 'right-panel';
      panel.style.cssText = 'position:fixed;top:0;right:0;width:350px;height:400px';
      panel.innerHTML = '<div data-app-shell-tab-panel-controller="right" data-tab-id="text-editor:local:/D:/other/test.CSV">Other</div>' +
        '<div data-app-shell-tab-panel-controller="right" data-tab-id="text-editor:local:/D:/project/test.CSV"><button data-find-in-files>Find</button></div>';
      document.body.append(panel);
      const { port1, port2 } = new MessageChannel();
      window.postMessage({ type: 'connect-app-host', port: port1 }, location.origin, [port1]);
      const text = 'name,value,empty,formula\\r\\n"测试,表","一\\n二",,=1+2\\r\\n' + '0001,unchanged,,text\\n'.repeat(54000);
      const bytes = new TextEncoder().encode(text);
      window.csvEcho = false;
      port2.onmessage = ({ data }) => {
        if (data[0] === 'resolve') window.csvEcho = data[2].etag === 'v1' &&
          data[2].bytes[1] instanceof Uint8Array && new TextDecoder().decode(data[2].bytes[1]) === text;
      };
      port2.postMessage(['push', ['pipeline', -10, [], [{ maxBytes: 41943040, path: '/D:/project/test.CSV' }]]]);
      port2.postMessage(['resolve', 1, { bytes: ['bytes', bytes], etag: 'v1' }]);
      window.fixtureCsvPort = port2;
    })()`);
    try {
      await until(() => client.evaluate('window.csvEcho && !!document.querySelector("#csv-fixture .codex2web-workbook-open")'));
      assert.equal(await client.evaluate('window.__C2W_METRICS__.documents.bytes'), Buffer.byteLength(sample));
      assert.equal(await client.evaluate('document.querySelectorAll("#csv-fixture > div:first-child .codex2web-workbook-open").length'), 0);
      await client.evaluate('document.querySelector("#csv-fixture .codex2web-workbook-open").click()');
      await until(() => client.evaluate('!!document.querySelector(".codex2web-workbook td")'));
      const values = await client.evaluate(`(() => {
        const d = document.querySelector('.codex2web-workbook');
        const row = Array.from(d.querySelectorAll('tbody tr:nth-child(2) td'), e => e.textContent);
        const last = d.querySelector('input'); last.value = last.max; last.onchange();
        const n = d.querySelector('tbody tr:last-child th').textContent;
        d.close();
        return { row, n };
      })()`);
      assert.deepEqual(values, { row: ['测试,表', '一\n二', '', '=1+2'], n: '54002' });
    } finally { await client.evaluate('document.getElementById("csv-fixture").remove();window.fixtureCsvPort.close()'); }
  });
  await t.test('authenticated PDF worker starts as a module in a real browser', async () => {
    assert.equal(await client.evaluate(`new Promise((resolve, reject) => {
      const worker = new Worker('/assets/pdf.worker.min.abcdef0123.mjs', { type: 'module' });
      worker.onmessage = e => { worker.terminate(); resolve(e.data); };
      worker.onerror = () => { worker.terminate(); reject(new Error('PDF module did not start')); };
    })`), true);
  });
  assert.equal(await client.evaluate('window.probeMoveBefore()'), true);
  await t.test('Files tab renders directory rows while Git is pending, then includes changes when ready', async () => {
    const result = await client.evaluate(`(async () => {
      const url = ${JSON.stringify('/' + fileTreeChunk)};
      const original = await (await fetch(url)).text(); // Warm the immutable original before the import.
      const { views } = await import(url);
      const render = views.WorkspaceFileTreeContent;
      const props = { rows: ['src/', 'README.md'] };
      return { original: original.includes(')))return null;'),
        rootPending: render(props, {isEnabled:true,isPending:true}),
        comparisonPending: render(props, {}, {}, {}, {isPending:true}),
        ready: render(props, {}, {}, {}, {isPending:false}) };
    })()`);
    assert.deepEqual(result, { original:true, rootPending:['src/', 'README.md'],
      comparisonPending:['src/', 'README.md'], ready:['Changes', 'src/', 'README.md'] });
  });
  await t.test('file tree diagnostics count reachable rows in light and shadow DOM', async () => {
    const counts = await client.evaluate(`(() => {
      const inspect = ${inspectWorkspaceTree};
      const panel = document.createElement('aside');
      panel.style.cssText = 'position:fixed;top:60px;left:20px;width:200px;z-index:2147483647';
      panel.innerHTML = '<div role="treeitem" style="height:28px">Normal</div><file-tree-container></file-tree-container>';
      document.body.append(panel);
      try {
        const host = panel.querySelector('file-tree-container');
        host.style.display = 'block';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = '<div role="treeitem" style="height:28px">Folder</div><div role="treeitem" hidden>Hidden</div>';
        const before = inspect(panel);
        host.hidden = true;
        host.style.display = 'none';
        return [before, inspect(panel)];
      } finally { panel.remove(); }
    })()`);
    assert.deepEqual(counts, [
      { hosts: 1, shadowRoots: 1, rows: 3, reachable: 2 },
      { hosts: 1, shadowRoots: 1, rows: 3, reachable: 1 },
    ]);
  });
  await t.test('legacy WebViews receive URL and asynchronous WASM compatibility', async () => {
    const override = await client.command('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{const NativeModule=WebAssembly.Module,NativeInstance=WebAssembly.Instance;function BlockedModule(value){const size=value?.byteLength??value?.length??0;if(size>4096)throw new RangeError('synchronous wasm compile blocked by fixture');return new NativeModule(value)}function BlockedInstance(){throw new RangeError('synchronous wasm instantiate blocked by fixture')}BlockedModule.prototype=NativeModule.prototype;BlockedInstance.prototype=NativeInstance.prototype;Object.setPrototypeOf(BlockedModule,NativeModule);Object.setPrototypeOf(BlockedInstance,NativeInstance);Object.defineProperty(WebAssembly,'Module',{value:BlockedModule,configurable:true,writable:true});Object.defineProperty(WebAssembly,'Instance',{value:BlockedInstance,configurable:true,writable:true});Object.defineProperty(URL,'parse',{value:undefined,configurable:true,writable:true});Object.defineProperty(URL,'canParse',{value:undefined,configurable:true,writable:true})})()` });
    try {
      const previous = await client.evaluate('performance.timeOrigin');
      await client.command('Page.reload');
      await until(() => client.evaluate(`performance.timeOrigin!==${JSON.stringify(previous)}&&typeof window.probePort==='function'`));
      assert.deepEqual(await client.evaluate(`(async()=>{const wasmCompat=await __C2W_WASM_COMPAT_READY__,response=await fetch('/api/compat/highlighter-wasm'),bytes=await response.arrayBuffer(),module=new WebAssembly.Module(bytes),instance=new WebAssembly.Instance(module,{});return{absolute:URL.parse('https://example.test/a')?.href,relative:URL.parse('./b','https://example.test/a/')?.href,invalid:URL.parse('::::'),valid:URL.canParse('/c','https://example.test'),invalidCheck:URL.canParse('::::'),wasmCompat,wasmBytes:bytes.byteLength,wasmModule:module instanceof WebAssembly.Module,wasmInstance:instance instanceof WebAssembly.Instance}})()`),
        { absolute: 'https://example.test/a', relative: 'https://example.test/a/b', invalid: null, valid: true, invalidCheck: false, wasmCompat: true, wasmBytes: fixtureWasm.length, wasmModule: true, wasmInstance: true });
    } finally { await client.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: override.identifier }); }
  });
  await t.test('tablet summary and tabs remain separate when the native titlebar anchor cannot resolve', async () => {
    await client.command('Emulation.setDeviceMetricsOverride', { width: 1123, height: 700, deviceScaleFactor: 2, mobile: false });
    await client.evaluate(`document.body.insertAdjacentHTML('beforeend', '<section id="fixture-titlebar" data-app-shell-titlebar style="position:fixed;inset:0 0 auto;height:42px;z-index:10000"><div data-app-shell-main-titlebar class="me-[anchor-size(--titlebar-end-controls_inline)]" style="position:absolute;inset:0;display:flex;justify-content:end"><button id="fixture-summary">Summary</button></div><div data-app-shell-header-slot="end" style="position:absolute;inset-inline-end:0"><button id="fixture-tabs" class="[anchor-name:--titlebar-end-controls]" style="anchor-name:none;width:41px;height:42px">Tabs</button></div></section>')`);
    const hasSeparateTargets = () => client.evaluate(`(() => {
      const summary = document.querySelector('#fixture-summary'), tabs = document.querySelector('#fixture-tabs');
      const a = summary.getBoundingClientRect(), b = tabs.getBoundingClientRect();
      return a.right <= b.left && document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2) === summary
        && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === tabs;
    })()`);
    try {
      await until(hasSeparateTargets);
      await client.evaluate("document.querySelector('#fixture-tabs').style.width = '80px'");
      await until(hasSeparateTargets);
      await client.evaluate("document.querySelector('#fixture-tabs').remove()");
      await until(() => client.evaluate("getComputedStyle(document.querySelector('#fixture-summary').parentElement).marginInlineEnd === '0px'"));
    } finally {
      await client.evaluate("document.querySelector('#fixture-titlebar').remove()");
    }
  });
  await client.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await client.command('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await t.test('the keyboard fits the workspace once without moving an already visible composer', async () => {
    const result = await client.evaluate(`(async () => {
      const root = document.createElement('div');
      root.id = 'root';
      root.style.cssText = 'position:fixed;inset:0;height:100svh;overflow:hidden;z-index:100000';
      root.innerHTML = '<div data-app-shell-frame style="--codex-window-zoom:1;position:relative;height:calc(100svh / var(--codex-window-zoom))">' +
        '<div data-codex-composer-root style="position:absolute;bottom:12px;width:100%;height:90px">' +
        '<div id="ime-edit" data-codex-composer="true" data-virtualkeyboard="true" contenteditable="true" style="height:48px"></div>' +
        '<button type="button" aria-label="Send">Send</button></div></div>';
      document.body.append(root);
      const editor = root.querySelector('#ime-edit'), action = root.querySelector('button');
      const vv = visualViewport, initial = document.documentElement.clientHeight;
      const sync = async (height, offsetTop = 0, scale = 1) => {
        for (const [k,v] of Object.entries({height,offsetTop,scale})) Object.defineProperty(vv,k,{configurable:true,value:v});
        vv.dispatchEvent(new Event('resize'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return root.querySelector('[data-app-shell-frame]').offsetHeight;
      };
      try {
        editor.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));
        editor.focus();
        const focused = document.activeElement === editor;
        const small = initial - 310;
        const zoom = await sync(small,0,1.5), panned = await sync(small,310);
        const fitted = await sync(small), again = await sync(small);
        const visible = editor.getBoundingClientRect().bottom <= small && action.getBoundingClientRect().bottom <= small;
        const partial = await sync(small,60);
        const restored = await sync(initial);
        await sync(small);
        action.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'touch'}));
        editor.blur();
        const untilClick = await sync(initial);
        action.click();
        const afterClick = await sync(initial);
        return { initial, focused, zoom, panned, fitted, again, visible, partial, restored, untilClick, afterClick };
      } finally {
        for (const k of ['height','offsetTop','scale']) delete vv[k];
        root.remove(); vv.dispatchEvent(new Event('resize'));
      }
    })()`);
    const { initial } = result;
    assert.deepEqual(result, { initial, focused: true, zoom: initial, panned: initial, fitted: initial - 310,
      again: initial - 310, visible: true, partial: initial - 250, restored: initial, untilClick: initial - 310, afterClick: initial });
  });
  await t.test('mobile right tabs clear the clip layer and reveal an off-screen selection', async () => {
    const fixture = `<section id="tab-layout-probe">
      <aside data-app-shell-focus-area="right-panel" style="width:320px;height:400px"></aside>
      <header data-app-shell-titlebar style="position:fixed;inset:0 0 auto;height:46px;z-index:2147483601">
        <div data-app-shell-header-slot="start"><button style="width:40px">Open</button></div>
        <div style="position:absolute;inset:0;clip-path:inset(0 78px 0 66px)">
          <div data-app-shell-focus-area="right-panel" style="position:absolute;inset:0 0 0 auto;width:320px">
            <div class="absolute" style="position:absolute;inset:0 auto 0 0;width:320px">
              <div data-app-shell-tab-row style="display:flex;height:100%;padding-inline-start:8px">
                <div data-app-shell-tab-strip-controller="right" style="display:flex;overflow:clip;min-width:0">
                  <div role="presentation" style="display:flex;width:max-content">
                    <div data-app-shell-tab-controller="right"><button role="tab" aria-selected="true">Changes</button></div>
                  </div>
                </div>
                <div><div class="pe-8.5" style="padding-inline-end:34px"></div></div>
                <i style="flex:0 0 78px"></i>
              </div>
            </div>
          </div>
        </div>
        <div data-app-shell-header-slot="end"><button>Hide tabs</button></div>
      </header></section>`;
    await client.evaluate(`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(fixture)})`);
    const read = () => client.evaluate(`(() => {
      const header = document.querySelector('#tab-layout-probe header');
      const rail = header.querySelector('[data-app-shell-tab-strip-controller]');
      const active = rail.querySelector('[aria-selected=true]');
      const r = active.getBoundingClientRect(), view = rail.getBoundingClientRect();
      const label = document.createRange(); label.selectNodeContents(active);
      const text = label.getBoundingClientRect();
      return { gap: view.left - header.querySelector('button').getBoundingClientRect().right,
        hits: [text.left + 1, text.right - 1].every(x => active.contains(document.elementFromPoint(x, (text.top + text.bottom) / 2))),
        reserved: rail.nextElementSibling.getBoundingClientRect().width, scroll: rail.scrollLeft,
        within: r.left >= view.left - 1 && r.right <= view.right + 1 };
    })()`);
    try {
      await until(async () => { const s = await read(); return s.hits && s.gap === 4 && s.reserved === 0; });
      await client.evaluate(`(() => {
        const tab = document.querySelector('#tab-layout-probe [data-app-shell-tab-controller]');
        for (let i = 0; i < 4; i++) tab.parentNode.append(tab.cloneNode(true));
        for (const el of tab.parentNode.querySelectorAll('button')) el.setAttribute('aria-selected','false');
        tab.parentNode.lastElementChild.firstElementChild.setAttribute('aria-selected','true');
      })()`);
      await until(async () => { const s = await read(); return s.hits && s.scroll > 0 && s.within; });
      // A second menu row must not intercept clicks on the CSV viewer header.
      await client.evaluate(`(() => {
        const root = document.querySelector('#tab-layout-probe');
        root.querySelector('header').style.top = '36px';
        root.querySelector('aside').innerHTML = '<button style="position:absolute;top:8px;left:180px;height:28px">Read table</button>';
      })()`);
      await until(() => client.evaluate(`(() => {
        const button = document.querySelector('#tab-layout-probe aside button');
        const rect = button.getBoundingClientRect();
        return rect.top >= 82 && button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      })()`));
    } finally {
      await client.evaluate("document.querySelector('#tab-layout-probe').remove()");
    }
  });
  await t.test('a phone document selection makes room once, without hiding manually reopened files', async () => {
    await client.evaluate(`(() => {
      const right = document.createElement('aside');
      right.id = 'fixture-document'; right.dataset.appShellFocusArea = 'right-panel';
      right.innerHTML = '<div data-app-shell-tab-panel-controller="right">' +
        '<button data-viewer-selected="true" aria-pressed="true" aria-label="Hide files">Files</button>' +
        '<file-tree-container></file-tree-container><div id="fixture-viewer">Preview</div></div>';
      const tree = right.querySelector('file-tree-container').attachShadow({ mode: 'open' });
      tree.innerHTML = '<div role="treeitem" data-item-type="file">Select</div>';
      const toggle = right.querySelector('button');
      toggle.onclick = () => { toggle.ariaPressed = String(toggle.ariaPressed !== 'true'); };
      document.body.append(right);
    })()`);
    try {
      for (const [name, panel, pressed] of [
        ['notes.txt', 'text-preview', 'true'], ['test.docx', 'docx-preview-panel', 'false'],
        ['test.PDF', 'artifact-pdf-preview-panel', 'false'],
        ['test.xlsx', 'popcorn-electron-workbook-panel', 'false'],
        ['test.CSV', 'popcorn-electron-workbook-panel', 'false'],
        ['test.pptx', 'popcorn-electron-presentation-panel', 'false'],
      ]) {
        await client.evaluate(`(() => {
          const row = document.querySelector('#fixture-document file-tree-container').shadowRoot.firstElementChild;
          row.dataset.itemPath = ${JSON.stringify(name)};
          row.click();
          document.querySelector('#fixture-viewer').dataset.testid = ${JSON.stringify(panel)};
        })()`);
        await wait(180);
        const button = 'document.querySelector("#fixture-document button")';
        assert.equal(await client.evaluate(button + '.ariaPressed'), pressed, name);
        if (pressed === 'false') {
          await client.evaluate(button + '.click()');
          await wait(180);
          assert.equal(await client.evaluate(button + '.ariaPressed'), 'true');
        }
      }
    } finally { await client.evaluate('document.getElementById("fixture-document").remove()'); }
  });
  await client.evaluate('window.installMobileSidebarFixture();document.querySelector("#fixture-sidebar-toggle").click()');
  await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-full-sidebar-hidden")&&getComputedStyle(document.querySelector("#fixture-sidebar-shell")).display==="none"&&getComputedStyle(document.querySelector("#fixture-sidebar-toggle")).display!=="none"&&document.querySelector("#fixture-sidebar-main").getBoundingClientRect().width>=389'));
  await client.evaluate('document.querySelector("#fixture-sidebar-toggle").click()');
  await until(() => client.evaluate('!document.documentElement.hasAttribute("data-c2w-full-sidebar-hidden")&&document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")&&getComputedStyle(document.querySelector("#fixture-sidebar-shell")).position==="fixed"&&document.querySelector("#fixture-sidebar-shell").getBoundingClientRect().width>=389&&getComputedStyle(document.querySelector("#fixture-sidebar-separator")).display==="none"&&Boolean(document.querySelector(".codex2web-mobile-panel-close"))'));
  await client.evaluate('document.querySelector("#fixture-project-row").click()');
  assert.equal(await client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")'), true, 'project expansion must keep the left panel open');
  await t.test('touching a mobile thread title closes the sidebar, but its action buttons do not', async () => {
    await client.evaluate(`(() => {
      const row = document.createElement('div');
      row.setAttribute('role', 'button');
      row.setAttribute('data-app-action-sidebar-thread-row', '');
      row.setAttribute('data-app-action-sidebar-thread-id', 'local:fixture');
      row.style.cssText = 'position:fixed;top:230px;left:20px;display:flex;height:48px;width:320px;z-index:10';
      row.innerHTML = '<div data-thread-title-trigger style="flex:1"><span data-thread-title><span id="mobile-title">Conversation</span></span></div>' +
        '<button id="mobile-pin"><span>Pin</span></button><div role="button" id="mobile-more" aria-haspopup="menu">More</div>';
      window.mobileRowClicks = [];
      row.onclick = e => window.mobileRowClicks.push(e.target.closest('[id]').id);
      document.querySelector('#fixture-secondary-sidebar').append(row);
    })()`);
    for (const [index, id] of ['mobile-pin', 'mobile-more', 'mobile-title'].entries()) {
      const point = await client.evaluate(`(() => {
        const el = document.getElementById("${id}"), rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
      })()`);
      assert.ok(point, id + ' must be reachable by touch');
      await client.command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await client.command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await until(() => client.evaluate(`window.mobileRowClicks.length > ${index}`), 2000);
      if (id !== 'mobile-title') {
        await wait(150);
        assert.equal(await client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")'), true, id);
      }
    }
    assert.deepEqual(await client.evaluate('window.mobileRowClicks'), ['mobile-pin', 'mobile-more', 'mobile-title']);
    await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-full-sidebar-hidden")'), 2000);
    await client.evaluate('document.getElementById("mobile-title").closest("[data-app-action-sidebar-thread-row]").remove();document.getElementById("fixture-sidebar-toggle").click()');
    await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")'));
  });
  await client.evaluate('document.querySelector("#fixture-conversation").click()');
  await until(() => client.evaluate('window.fixtureConversationNavigations===1&&document.documentElement.hasAttribute("data-c2w-full-sidebar-hidden")'));
  await client.evaluate('document.querySelector("#fixture-sidebar-toggle").click()');
  await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")'));
  await client.evaluate(`(() => {
    const action = document.querySelector('#fixture-new-chat');
    action.style.cssText = 'position:fixed;top:54px;left:8px;width:345px;height:30px;z-index:10';
    document.querySelector('#fixture-sidebar-shell nav').append(action);
  })()`);
  await wait(220);
  const newChatPoint = await client.evaluate(`(() => {
    const e = document.querySelector('#fixture-new-chat'), box = e.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    return box.width && e.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
  })()`);
  assert.ok(newChatPoint, 'the New Chat navigation row near the titlebar must remain visible');
  await client.command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [newChatPoint] });
  await client.command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(() => client.evaluate('window.fixtureNewChats===1&&document.documentElement.hasAttribute("data-c2w-full-sidebar-hidden")'));
  await client.evaluate('document.querySelector("#fixture-sidebar-toggle").click()');
  await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")'));
  await client.evaluate(`(()=>{const frame=document.querySelector('#fixture-sidebar-layout');for(const [index,[id,label]] of [['fixture-mobile-back','返回'],['fixture-mobile-forward','前进'],['fixture-mobile-new-chat','新聊天'],['fixture-mobile-edit','编辑']].entries()){const button=document.createElement('button');button.id=id;button.setAttribute('aria-label',label);button.style.cssText='position:fixed;top:0;left:'+index*40+'px';frame.append(button);}const toggle=document.querySelector('#fixture-right-full-toggle'),header=document.createElement('div'),svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),label=document.createElement('span');header.id='fixture-right-header';header.setAttribute('data-app-shell-focus-area','right-panel');header.style.cssText='width:300px;height:46px';label.id='fixture-right-full-label';label.textContent='退出全屏视图';toggle.append(svg,label);header.append(toggle);frame.append(header);})()`);
  await until(() => client.evaluate('getComputedStyle(document.querySelector("#fixture-mobile-back")).display==="none"&&getComputedStyle(document.querySelector("#fixture-mobile-forward")).display==="none"&&getComputedStyle(document.querySelector("#fixture-mobile-new-chat")).display==="none"&&getComputedStyle(document.querySelector("#fixture-mobile-edit")).display!=="none"'));
  await client.evaluate(`(()=>{const right=document.querySelector('#fixture-right-panel'),content=document.createElement('div'),tab=document.createElement('div'),empty=document.createElement('div'),input=document.createElement('input');content.id='fixture-right-content';content.style.cssText='position:absolute;top:0;bottom:0;left:0;width:300px';tab.setAttribute('role','tabpanel');empty.id='fixture-right-new-tab';empty.style.cssText='display:flex;flex-direction:column;padding-top:190px;width:100%';input.placeholder='搜索文件或输入 URL';empty.append(input);tab.append(empty);content.append(tab);right.replaceChildren(content);})()`);
  await client.evaluate(`(() => {
    const panel = document.querySelector("#fixture-right-panel");
    // Its absolute content needs a sized containing block, like the native aside.
    panel.style.position = "relative";
    panel.style.height = "240px";
    panel.hidden = false;
    document.querySelector("#fixture-right-full-toggle").hidden = false;
  })()`);
  await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-right-panel-open")&&!window.fixtureRightPromotions&&document.querySelector("#fixture-sidebar-main").getAttribute("data-app-shell-workspace-layout")==="split"&&getComputedStyle(document.querySelector("#fixture-right-panel")).position==="fixed"&&document.querySelector("#fixture-right-panel").getBoundingClientRect().width>=389&&document.querySelector("#fixture-right-panel").getBoundingClientRect().right>=389&&document.querySelector("#fixture-right-content").hasAttribute("data-c2w-mobile-thread-right-content")&&document.querySelector("#fixture-right-content").getBoundingClientRect().width>=389&&document.querySelector("#fixture-right-new-tab").hasAttribute("data-c2w-mobile-right-new-tab")&&parseFloat(getComputedStyle(document.querySelector("#fixture-right-new-tab")).paddingTop)<=60&&!document.querySelector("#fixture-right-header").hasAttribute("data-c2w-mobile-thread-right-header")&&getComputedStyle(document.querySelector("#fixture-right-header")).position!=="fixed"&&getComputedStyle(document.querySelector("#fixture-sidebar-main")).display==="none"&&!document.querySelector(".codex2web-mobile-panel-close")&&getComputedStyle(document.querySelector("#fixture-mobile-back")).display==="none"&&getComputedStyle(document.querySelector("#fixture-mobile-forward")).display==="none"&&getComputedStyle(document.querySelector("#fixture-mobile-new-chat")).display==="none"&&getComputedStyle(document.querySelector("#fixture-mobile-edit")).display==="none"&&document.querySelector("#fixture-right-full-toggle").getBoundingClientRect().width<=32&&getComputedStyle(document.querySelector("#fixture-right-full-label")).display==="none"'));
  await client.evaluate(`(() => {
    const toggle = document.querySelector('#fixture-right-full-toggle');
    toggle.dataset.appShellWorkspaceLayoutToggle = 'main';
    toggle.dataset.appShellFocusArea = 'main';
    toggle.setAttribute('aria-pressed', 'true');
    toggle.setAttribute('aria-label', '隐藏标签页');
    const other = toggle.cloneNode(false);
    other.id = 'fixture-unrelated-main';
    other.setAttribute('aria-label', 'Other action');
    toggle.before(other);
  })()`);
  await wait(250);
  assert.equal(await client.evaluate(`(() => {
    const toggle = document.querySelector('#fixture-right-full-toggle');
    const other = document.querySelector('#fixture-unrelated-main');
    return toggle.hasAttribute('data-c2w-mobile-right-full-toggle') && toggle.offsetWidth === 32 &&
      !other.hasAttribute('data-c2w-mobile-right-full-toggle') && !window.fixtureRightPromotions;
  })()`), true, 'only the active main-area tab toggle receives the mobile layout');
  await client.evaluate('document.querySelector("#fixture-unrelated-main").remove()');
  await client.evaluate('document.querySelector("#fixture-right-panel").setAttribute("aria-hidden","true");document.querySelector("#fixture-right-full-toggle").hidden=true;document.querySelector("#fixture-right-full-toggle").setAttribute("aria-pressed","false");document.querySelector("#fixture-sidebar-main").setAttribute("data-app-shell-workspace-layout","split")');
  await until(() => client.evaluate('!document.documentElement.hasAttribute("data-c2w-mobile-right-panel-open")&&!window.fixtureRightPromotions&&document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")&&Boolean(document.querySelector(".codex2web-mobile-panel-close"))'));
  await wait(250);
  assert.equal(await client.evaluate('document.querySelector("#fixture-right-full-toggle").hasAttribute("data-c2w-mobile-right-full-toggle")'), false);
  assert.equal(await client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-right-panel-open")||getComputedStyle(document.querySelector("#fixture-sidebar-main")).display==="none"'), false, 'an aria-hidden mounted right panel must not re-hide the conversation layout');
  await client.evaluate('document.querySelector(".codex2web-mobile-panel-close").click()');
  await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-full-sidebar-hidden")&&!document.querySelector(".codex2web-mobile-panel-close")'));
  await client.evaluate('document.querySelector("#fixture-sidebar-toggle").click()');
  await until(() => client.evaluate('document.documentElement.hasAttribute("data-c2w-mobile-left-panel-open")'));
  await client.evaluate('window.installTouchFocusFixture();document.querySelector("#fixture-touch-composer").focus()');
  assert.equal(await client.evaluate('document.activeElement?.id'), '', 'touch route startup must not focus the composer');
  await client.evaluate('document.querySelector("#fixture-touch-composer").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"touch"}));document.querySelector("#fixture-touch-composer").focus()');
  assert.equal(await client.evaluate('document.activeElement?.id'), 'fixture-touch-composer', 'direct touch must focus the composer');
  await client.evaluate('(()=>{const send=document.querySelector("#fixture-touch-send"),composer=document.querySelector("#fixture-touch-composer");window.fixtureTouchSent=0;send.addEventListener("click",()=>window.fixtureTouchSent++);send.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"touch"}));send.click();composer.focus()})()');
  assert.equal(await client.evaluate('window.fixtureTouchSent'), 1, 'the first touch click must reach the send handler');
  assert.notEqual(await client.evaluate('document.activeElement?.id'), 'fixture-touch-composer', 'send completion must not refocus the touch composer');
  await client.evaluate('document.querySelector("#fixture-sidebar-toggle").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"touch"}));document.querySelector("#fixture-sidebar-toggle").click();document.querySelector("#fixture-touch-composer").focus()');
  assert.notEqual(await client.evaluate('document.activeElement?.id'), 'fixture-touch-composer', 'sidebar navigation must close and suppress the touch composer');
  await client.evaluate('document.querySelector("#fixture-touch-search").focus()');
  assert.notEqual(await client.evaluate('document.activeElement?.id'), 'fixture-touch-search', 'sidebar search must not autofocus after navigation');
  await client.evaluate('document.querySelector("#fixture-touch-search").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"touch"}));document.querySelector("#fixture-touch-search").focus()');
  assert.equal(await client.evaluate('document.activeElement?.id'), 'fixture-touch-search', 'direct touch must focus sidebar search');
  assert.equal(await client.evaluate('window.__C2W_MOBILE_COMPOSER__.collapse()'), true);
  await until(() => client.evaluate('document.querySelector("#fixture-touch-root").hasAttribute("data-c2w-composer-collapsed")&&Boolean(document.querySelector(".codex2web-composer-capsule"))'));
  await client.evaluate('document.querySelector(".codex2web-composer-capsule").click()');
  await until(() => client.evaluate('!document.querySelector("#fixture-touch-root").hasAttribute("data-c2w-composer-collapsed")&&!document.querySelector(".codex2web-composer-capsule")'));
  await t.test('a double tap applies only a visible composer prediction through Tab', async () => {
    const points = await client.evaluate(`(() => {
      const root = document.querySelector('#fixture-touch-root');
      const editor = document.querySelector('#fixture-touch-composer');
      const control = document.querySelector('#fixture-touch-send');
      const area = document.createElement('div');
      area.setAttribute('data-composer-input-layout', '');
      root.style.cssText = 'position:fixed;top:190px;left:24px;width:315px;z-index:2147483647;background:white';
      area.style.cssText = 'width:310px;height:86px';
      editor.style.cssText = 'width:238px;height:54px;padding:6px';
      editor.before(area);
      area.append(editor);
      window.fixtureSuggestionTabs = 0;
      window.offerFixtureSuggestion = (hidden = false) => {
        const ghost = document.createElement('span'), text = document.createElement('span');
        ghost.dataset.cumberbatch = '';
        ghost.inert = true;
        ghost.hidden = hidden;
        ghost.setAttribute('aria-hidden', 'true');
        text.className = 'cumberbatch-content';
        text.textContent = '整理这段代码';
        ghost.append(text);
        editor.replaceChildren(ghost);
      };
      editor.addEventListener('keydown', event => {
        if (event.key !== 'Tab') return;
        window.fixtureSuggestionTabs++;
        const prediction = editor.querySelector('[data-cumberbatch]:not([hidden]) .cumberbatch-content');
        if (!prediction) return;
        event.preventDefault();
        editor.textContent = prediction.textContent;
      });
      window.offerFixtureSuggestion();
      window.fixturePredictionTouchAction = getComputedStyle(area).touchAction;
      const editorRect = editor.getBoundingClientRect(), controlRect = control.getBoundingClientRect();
      const text = { x: editorRect.left + 17, y: editorRect.top + 17 };
      return { text, padding: { x: editorRect.left + 278, y: text.y }, control: { x: controlRect.left + controlRect.width / 2, y: controlRect.top + controlRect.height / 2 } };
    })()`);
    const touch = (type, ...touchPoints) => client.command('Input.dispatchTouchEvent', { type, touchPoints });
    const tap = async point => { await touch('touchStart', point); await touch('touchEnd'); };
    const tabs = () => client.evaluate('window.fixtureSuggestionTabs');
    assert.equal(await client.evaluate('window.fixturePredictionTouchAction'), 'manipulation');
    await tap(points.padding);
    assert.equal(await tabs(), 0, 'one tap leaves the prediction in place');
    await tap(points.padding);
    assert.equal(await tabs(), 1);
    assert.equal(await client.evaluate('document.querySelector("#fixture-touch-composer").textContent'), '整理这段代码');
    assert.equal(await client.evaluate('document.querySelector("#fixture-touch-composer [data-cumberbatch]") === null && window.fixtureTouchSent === 1'), true);

    await tap(points.text);
    await tap(points.text);
    assert.equal(await tabs(), 1, 'ordinary draft text must not receive a synthetic Tab');
    await client.evaluate('window.offerFixtureSuggestion(true)');
    await tap(points.text);
    await tap(points.text);
    assert.equal(await tabs(), 1, 'a hidden prediction does not qualify');
    await client.evaluate('window.offerFixtureSuggestion()');
    await tap(points.control);
    await tap(points.control);
    assert.equal(await tabs(), 1, 'taps on a composer control do not apply the prediction');
    await touch('touchStart', points.text);
    await touch('touchMove', { x: points.text.x, y: points.text.y + 28 });
    await touch('touchEnd');
    await tap(points.text);
    assert.equal(await tabs(), 1, 'a drag cannot count as the first tap');
  });
  await client.evaluate('document.querySelector("#fixture-touch-host").remove();document.querySelector("#fixture-touch-search").remove()');
  await client.command('Emulation.setTouchEmulationEnabled', { enabled: false });
  await client.command('Emulation.clearDeviceMetricsOverride');
  await client.evaluate('document.querySelector("#fixture-sidebar-toggle").click()');
  await until(() => client.evaluate('!document.documentElement.hasAttribute("data-c2w-full-sidebar-hidden")&&getComputedStyle(document.querySelector("#fixture-sidebar-shell")).display!=="none"'));
  await client.evaluate('document.querySelector("#fixture-sidebar-toggle").click();document.querySelector("#fixture-sidebar-toggle").remove();document.querySelector("#fixture-sidebar-layout").remove()');
  await client.evaluate('window.installAttachmentFixture();document.querySelector("#fixture-attachment-button").click()');
  assert.deepEqual(await client.evaluate('[...document.querySelectorAll("#codex2web-attachment-menu button")].map(button=>button.textContent)'), ['选择文件', '选择文件夹']);
  assert.equal(await client.evaluate('window.nativeAttachmentCalls'), 0, 'browser picker must prevent the desktop App file dialog');
  await client.evaluate(`(()=>{const original=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(){this.dataset.pickerOpened='true';};document.querySelector('#codex2web-attachment-menu button').click();HTMLInputElement.prototype.click=original;const input=document.querySelector('#codex2web-file-picker'),transfer=new DataTransfer();transfer.items.add(new File(['phone attachment'],'phone.txt',{type:'text/plain'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await until(() => client.evaluate('Boolean(window.browserAttachmentDrop?.[0]?.path)'));
  const browserAttachment = await client.evaluate('window.browserAttachmentDrop[0]');
  assert.equal(browserAttachment.name, 'phone.txt');
  assert.match(browserAttachment.path, /attachments/);
  await client.evaluate('document.querySelector("#fixture-attachment-button").remove();document.querySelector("#fixture-attachment-editor").remove();document.querySelector("#codex2web-file-picker")?.remove();document.querySelector("#codex2web-folder-picker")?.remove();document.querySelector("#codex2web-attachment-menu")?.remove()');
  await client.command('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await client.command('Emulation.setTouchEmulationEnabled', { enabled: false });
  await client.evaluate('localStorage.removeItem("codex2web.conversationWidth");document.documentElement.style.removeProperty("--thread-content-responsive-max-width");window.installConversationWidthFixture()');
  await until(() => client.evaluate('Boolean(document.querySelector("#fixture-width-layout .codex2web-width-button:not([hidden])"))'));
  await client.evaluate('document.querySelector("#fixture-width-layout .codex2web-width-button").click()');
  await until(() => client.evaluate('Boolean(document.querySelector("#codex2web-width-panel input[type=range]"))'));
  await client.evaluate('(()=>{const range=document.querySelector("#codex2web-width-panel input[type=range]");range.value="900";range.dispatchEvent(new Event("input",{bubbles:true}));})()');
  await until(() => client.evaluate('document.documentElement.style.getPropertyValue("--thread-content-responsive-max-width")==="900px"&&Math.round(document.querySelector("#fixture-transcript").getBoundingClientRect().width)===900'));
  assert.equal(await client.evaluate('localStorage.getItem("codex2web.conversationWidth")'), '900');
  await client.evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  assert.equal(await client.evaluate('(()=>{const button=document.querySelector("#fixture-width-layout .codex2web-width-button");return !button.classList.contains("active")&&!button.hasAttribute("aria-pressed")&&!document.querySelector("#codex2web-width-panel")})()'), true, 'the width button highlight clears when its panel closes');
  await client.evaluate('document.querySelector("#fixture-width-layout .codex2web-width-button").click()');
  await until(() => client.evaluate('Boolean(document.querySelector("#codex2web-width-panel"))'));
  await client.evaluate('[...document.querySelectorAll("#codex2web-width-panel button")].find(button=>/^(自动|Auto)$/.test(button.textContent)).click()');
  await until(() => client.evaluate('document.documentElement.style.getPropertyValue("--thread-content-responsive-max-width")==="100%"&&Math.round(document.querySelector("#fixture-transcript").getBoundingClientRect().width)===1160'));
  assert.equal(await client.evaluate('localStorage.getItem("codex2web.conversationWidth")'), 'auto');
  await client.evaluate('document.querySelector("#codex2web-width-panel .codex2web-width-presets button:nth-last-child(2)").click()');
  await until(() => client.evaluate('!document.documentElement.style.getPropertyValue("--thread-content-responsive-max-width")&&Math.round(document.querySelector("#fixture-transcript").getBoundingClientRect().width)===640'));
  assert.equal(await client.evaluate('localStorage.getItem("codex2web.conversationWidth")'), null);
  await client.command('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 10, configuration: 'mobile' });
  await until(() => client.evaluate('matchMedia("(pointer: coarse)").matches && !document.querySelector("#fixture-width-layout .codex2web-width-button").hidden'));
  await client.command('Emulation.setTouchEmulationEnabled', { enabled: false });
  await until(() => client.evaluate('!document.querySelector("#fixture-width-layout .codex2web-width-button").hidden'));
  await client.evaluate('document.querySelector("#fixture-width-layout").remove();document.querySelector("#codex2web-width-panel")?.remove()');
  await client.command('Emulation.clearDeviceMetricsOverride');
  assert.equal(await client.evaluate('window.opener === null'), true);
  assert.equal(await client.evaluate('window.__C2W_METRICS__.transport'), 'websocket');
  await t.test('startup combines only adjacent unsent batches for the same port', async () => {
    await client.evaluate(`(async () => {
      const loader = document.body.appendChild(document.createElement('div'));
      loader.className = 'startup-loader';
      loader.id = 'fixture-startup-loader';
      window.startupProbeReplies = [[], []];
      window.startupProbePorts = await Promise.all([0, 1].map(index => new Promise(resolve => {
        const {port1, port2} = new MessageChannel();
        port2.onmessage = event => {
          if (event.data.type === 'host-ready') resolve(port2);
          else startupProbeReplies[index].push(event.data.sequence);
        };
        window.postMessage({type: 'connect-app-host', port: port1}, location.origin, [port1]);
      })));
    })()`);
    const normalRequest = bridge.request;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    bridge.request = async (operation, args) => {
      if (operation === 'call' && args[2]?.[0]?.batch === 'fixture-startup-gate') await gate;
      return normalRequest(operation, args);
    };
    try {
      await until(() => client.evaluate('__C2W_METRICS__.pending===0'));
      // Fill the request window so each probe enters the unsent queue.
      await client.evaluate("void (window.startupProbeCalls=window.probeCalls(64,'fixture-startup-gate'))");
      await until(() => client.evaluate('__C2W_METRICS__.pending===64 && __C2W_METRICS__.queued===0'));
      const requests = await client.evaluate('__C2W_METRICS__.requests');
      for (const [sequence, [port, expectedQueue]] of [[0, 1], [0, 1], [1, 2], [0, 3], [0, 3], [0, 4]].entries()) {
        if (sequence === 4) await client.evaluate('window.__C2W_CONFIG__.startupBatchUntilComposer=true;document.getElementById("fixture-startup-loader").remove()');
        if (sequence === 5) {
          await client.evaluate(`(() => {
            const editor = document.body.appendChild(document.createElement('div'));
            editor.id = 'fixture-startup-editor'; editor.contentEditable = 'true'; editor.dataset.codexComposer = 'true';
            editor.style.cssText = 'width:100px;height:30px';
          })()`);
          await wait(130);
        }
        await client.evaluate(`startupProbePorts[${port}].postMessage({sequence:${sequence}})`);
        await until(() => client.evaluate(`__C2W_METRICS__.requests === ${requests + sequence + 1}`));
        assert.equal(await client.evaluate('__C2W_METRICS__.queued'), expectedQueue);
      }
      release();
      await client.evaluate('startupProbeCalls');
      await until(() => client.evaluate('startupProbeReplies[0].length===5 && startupProbeReplies[1].length===1'));
      assert.deepEqual(await client.evaluate('startupProbeReplies'), [[0, 1, 3, 4, 5], [2]]);
    } finally {
      release();
      bridge.request = normalRequest;
      await client.evaluate('delete window.__C2W_CONFIG__.startupBatchUntilComposer;document.getElementById("fixture-startup-loader")?.remove();document.getElementById("fixture-startup-editor")?.remove();startupProbePorts.forEach(port => port.close())');
    }
  });
  const startupBurst = await client.evaluate('window.probeBurst(1200)');
  assert.deepEqual(startupBurst.values, Array.from({ length: 1200 }, (_, i) => i));
  const calls = await client.evaluate('window.probeCalls(1200)');
  assert.deepEqual(calls, Array.from({ length: 1200 }, (_, i) => i));
  await bridge.client.evaluate('window.received=[]');
  await client.evaluate("void (window.managerPriorityFlood=window.probeCalls(300,'manager-priority'))");
  await wait(100);
  const managerPressure = await client.evaluate('({pending:window.__C2W_METRICS__.pending,queued:window.__C2W_METRICS__.queued})');
  assert.ok(managerPressure.pending >= 32 && managerPressure.queued > 25, `manager priority fixture did not create pressure: ${JSON.stringify(managerPressure)}`);
  assert.deepEqual(await client.evaluate('window.probeAppServerManager()'), { ready: true, echo: true });
  const callsBeforeManager = await bridge.client.evaluate("window.received.filter(value=>value.type==='flow-probe').length");
  assert.ok(callsBeforeManager < 300, `manager traffic waited behind ${callsBeforeManager} startup calls`);
  assert.deepEqual(await client.evaluate('window.managerPriorityFlood'), Array.from({ length: 300 }, (_, i) => i));
  const lateDelivery = await client.evaluate('window.probeSerialHttp(2,50)');
  assert.deepEqual(lateDelivery.values, [0,1], 'an HTTP dispatch acknowledgement cannot end the test before delayed SSE delivery');
  assert.equal(await client.evaluate('window.__C2W_METRICS__.peakPending<=64&&window.__C2W_METRICS__.queued===0&&!document.querySelector("#codex2web-status")'), true, 'startup requests use flow control without a disconnect notice');
  assert.equal(await client.evaluate('(()=>{const original=window.WebSocket;window.WebSocket=function WrappedSocket(){};return electronBridge.sendMessageFromView({type:"flow-probe",sequence:7}).then(value=>{window.WebSocket=original;return value})})()'), 7, 'later UI constructor instrumentation must not change the gateway connection');
  await client.evaluate('document.querySelector("#send").click()');
  await until(() => client.evaluate('document.querySelector("#output").textContent==="映射消息"'));
  await t.test('public links open in this browser while local and explicit App targets use the bridge', async () => {
    const url = `http://${linkHost}:${fixture.address().port}${linkPath}`;
    const point = await client.evaluate(`(() => {
      const link = document.createElement('a');
      link.id = 'fixture-public-link';
      link.href = ${JSON.stringify(url)};
      link.textContent = 'Open fixture website';
      link.style.cssText = 'position:fixed;top:100px;left:40px;z-index:2147483647';
      link.onclick = event => {
        event.preventDefault();
        void electronBridge.sendMessageFromView({ type: 'open-in-browser', url: link.href, source: 'manual', initiator: 'markdown_link_click' });
      };
      document.body.append(link);
      const rect = link.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await client.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await client.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    const tab = await until(async () => (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(target => target.url === url));
    const tabClient = await new CdpClient(tab.webSocketDebuggerUrl).connect();
    try {
      await until(() => tabClient.evaluate('document.title === "current browser link"'));
      assert.equal(await tabClient.evaluate('window.opener === null && document.referrer === ""'), true);
    } finally {
      tabClient.close();
      await client.command('Target.closeTarget', { targetId: tab.id }).catch(() => {});
      await client.command('Page.bringToFront');
      await client.evaluate('document.querySelector("#fixture-public-link").remove()');
    }
    assert.deepEqual(await bridge.client.evaluate('received.filter(value => value.type === "open-in-browser")'), []);

    const browserUrls = ['https://example.com/docs', 'http://8.8.8.8/', 'http://[2606:4700:4700::1111]/'];
    const desktopLinks = [
      ...['/local/thread', 'file:///C:/example.txt', `${gateway.address}/codex/index.html`, 'http://localhost.:9400/',
        'http://127.1:9400/', 'http://10.1.2.3/', 'http://172.31.2.3/', 'http://192.168.1.2/', 'http://100.64.1.2/',
        'http://169.254.1.2/', 'http://[::1]/', 'http://[fd00::1]/', 'http://[fe80::1]/',
        'http://[::ffff:192.168.1.2]/', 'http://devbox/', 'http://devbox.local/', 'http://devbox.home.arpa/'].map(url => ({ url })),
      { url: 'https://example.com/preview', openTarget: 'in-app-browser' },
      { url: 'https://example.com/login', externalReturnSource: 'fixture-return' },
      { url: 'https://example.com/tab', targetChromeTabId: 3 },
      { url: 'https://example.com/automation', source: 'agent' },
    ];
    const observed = await client.evaluate(`(async () => {
      const opened = [], original = window.open;
      window.open = (...args) => { opened.push(args); return null; };
      try {
        for (const message of ${JSON.stringify([...browserUrls.map(url => ({ url })), ...desktopLinks])}) {
          await electronBridge.sendMessageFromView({ type: 'open-in-browser', source: 'manual', ...message });
        }
      } finally { window.open = original; }
      return opened;
    })()`);
    assert.deepEqual(observed, browserUrls.map(url => [url, '_blank', 'noopener,noreferrer']));
    assert.deepEqual(await bridge.client.evaluate('received.filter(value => value.type === "open-in-browser")'),
      desktopLinks.map(message => ({ type: 'open-in-browser', source: 'manual', ...message })));
  });
  assert.deepEqual(await client.evaluate('window.probePort("git")'), { bytes: [1, 2, 255], integer: '777777777777777777' });
  assert.deepEqual(await client.evaluate('window.probePort("app-host")'), { bytes: [1, 2, 255], integer: '777777777777777777' });
  assert.deepEqual(await client.evaluate('window.probeAppHostStartup()'), { ready: true, echo: true });
  assert.deepEqual(await client.evaluate('window.probeAppServerManager()'), { ready: true, echo: true });
  assert.deepEqual(await client.evaluate('window.probeWorker()'), { workerId: 'fixture-worker', echo: { sequence: 9 } });
  assert.equal(await client.evaluate('window.electronBridge.getSharedObjectSnapshotValue("theme")'), 'light');
  assert.equal(await client.evaluate('window.electronBridge.isNewFeatureEnabled() === false'), true);
  assert.equal(await client.evaluate('window.electronBridge.getLiveCounter()'), 42);
  const beforeGetters = await client.evaluate('window.__C2W_METRICS__.syncFallbacks');
  assert.equal(await client.evaluate('window.electronBridge.getPlatform()'), 'win32');
  assert.equal(await client.evaluate('window.__C2W_METRICS__.syncFallbacks'), beforeGetters);
  await bridge.client.evaluate('window.liveCounter=43');
  assert.equal(await client.evaluate('window.electronBridge.getLiveCounter()'), 43);
  await client.evaluate('window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:false}));window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:false}))');
  const afterBackground = await client.evaluate('window.probeBurst(20)');
  assert.deepEqual(afterBackground.values, Array.from({ length: 20 }, (_, i) => i), 'a non-BFCache mobile pagehide must suspend rather than destroy native ports');
  await client.command('Page.navigate', { url: gateway.address });
  await until(async () => (await bridge.request('inspect')).ports === 0);
  assert.equal((await bridge.request('inspect')).pendingGitRequests, 0);
  assert.equal((await bridge.request('inspect')).workerSubscriptions, 0);
  assert.equal(status.bridge.state, 'ready');
  // Add 100 ms in each direction at the TCP stream, preserving packet order.
  // This affects both WebSocket data and the legacy HTTP/SSE fallback equally.
  let pauseProxy = false, dropUpstream = false, droppedFrames = 0;
  let wsDownstream, silentDownstream;
  proxy = net.createServer(downstream => {
    if (pauseProxy) { downstream.destroy(); return; }
    const upstream = net.connect(gateway.server.address().port, '127.0.0.1');
    for (const socket of [downstream, upstream]) { socket.setNoDelay(true); proxySockets.add(socket); socket.on('close', () => proxySockets.delete(socket)); socket.on('error', () => {}); }
    const forward = (source, target, count) => {
      source.on('data', data => {
        if (!count && data.subarray(0, 16).toString().startsWith('GET /api/socket?')) wsDownstream = downstream;
        if (downstream === silentDownstream) return;
        if (!count && dropUpstream) { droppedFrames++; return; }
        if (count) downstreamBytes += data.length; else upstreamBytes += data.length;
        const timer = setTimeout(() => { proxyTimers.delete(timer); if (!target.destroyed) target.write(data); }, 100);
        proxyTimers.add(timer);
      });
      source.on('end', () => {
        const timer = setTimeout(() => { proxyTimers.delete(timer); target.end(); }, 100); proxyTimers.add(timer);
      });
    };
    forward(downstream, upstream, false); forward(upstream, downstream, true);
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const remoteAddress = `http://127.0.0.1:${proxy.address().port}`;
  await client.command('Page.navigate', { url: `${remoteAddress}/codex/index.html` });
  await until(() => client.evaluate('typeof window.probeBurst==="function"&&window.__C2W_METRICS__?.transport==="websocket"'));
  const pipelined = await client.evaluate('window.probeBurst(20)');
  assert.deepEqual(pipelined.values, Array.from({ length: 20 }, (_, i) => i));
  assert.ok(pipelined.elapsed < 2000, `pipelined burst took ${pipelined.elapsed} ms`);
  const remoteStartup = await client.evaluate('window.probeBurst(1200)');
  assert.deepEqual(remoteStartup.values, Array.from({ length: 1200 }, (_, i) => i));
  const bytesBefore = downstreamBytes;
  const uploadBefore = upstreamBytes;
  assert.equal(await client.evaluate('window.probeLargeEvent(256000)'), 256000);
  const compressedBytes = downstreamBytes - bytesBefore;
  const uploadBytes = upstreamBytes - uploadBefore;
  assert.ok(compressedBytes < 25600, `large repetitive update used ${compressedBytes} bytes downstream`);
  assert.ok(uploadBytes < 25600, `large repetitive upload used ${uploadBytes} bytes upstream`);
  const resumeOrigin = await client.evaluate('performance.timeOrigin');
  const resumeCount = await client.evaluate('window.__C2W_METRICS__.reconnects');
  for (const socket of [...proxySockets]) socket.destroy();
  await until(() => client.evaluate(`performance.timeOrigin===${JSON.stringify(resumeOrigin)}&&window.__C2W_METRICS__.reconnects>${resumeCount}&&!document.querySelector('#codex2web-status:not([hidden])')`));
  const resumed = await client.evaluate('window.probeBurst(20)');
  assert.deepEqual(resumed.values, pipelined.values, 'an idle mobile disconnect resumes in place');
  await t.test('foreground probe replaces a silent TCP connection without waiting for server heartbeat expiry', async () => {
    assert.ok(wsDownstream);
    const count = await client.evaluate('window.__C2W_METRICS__.reconnects');
    silentDownstream = wsDownstream;
    try {
      await client.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))");
      await until(() => client.evaluate(`window.__C2W_METRICS__.reconnects>${count}`), 12000);
      assert.equal(await client.evaluate('performance.timeOrigin'), resumeOrigin);
    } finally { silentDownstream = null; }
  });
  await t.test('background replies and desktop events resume on the same document and MessagePort', async () => {
    const owner = await client.evaluate('window.__C2W_CONFIG__.clientId');
    // Keep both ends of this exact port across the simulated lock screen.
    await bridge.client.evaluate(`addEventListener('message', function remember(e) {
      if(e.data?.type!=='connect-app-host') return;
      window.offlinePort=e.ports[0] || e.data.port; removeEventListener('message',remember);
    })`);
    await client.evaluate(`(() => {const {port1,port2}=new MessageChannel();
      window.recoveryEvents=[]; window.streamingPort=port2; port2.onmessage=e=>recoveryEvents.push(e.data);
      window.postMessage({type:'connect-app-host',port:port1},location.origin,[port1]);})()`);
    await until(() => bridge.client.evaluate('Boolean(window.offlinePort)'));
    await client.evaluate("void (window.offlineReply=electronBridge.sendMessageFromView({type:'hold-until-reconnect'}))");
    await until(() => bridge.client.evaluate('Boolean(window.finishRecoveryCall)'));
    pauseProxy = true;
    await client.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))");
    await client.command('Page.setWebLifecycleState', {state:'frozen'});
    try {
      for (const socket of [...proxySockets]) socket.destroy();
      await bridge.client.evaluate("offlinePort.postMessage({chunk:1}); offlinePort.postMessage({chunk:2}); finishRecoveryCall()");
      await wait(150);
    } finally {
      pauseProxy = false;
      await client.command('Page.setWebLifecycleState', {state:'active'});
      // Thawing a renderer does not necessarily bring a tab to the foreground.
      await dashboardClient.command('Page.bringToFront');
      await client.command('Page.bringToFront');
    }
    assert.equal(await client.evaluate('document.visibilityState'), 'visible');
    await client.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))");
    await until(() => client.evaluate('recoveryEvents.some(e=>e.chunk===2)'));
    assert.equal(await client.evaluate('window.offlineReply'), 'original reply');
    assert.equal(await client.evaluate('performance.timeOrigin'), resumeOrigin);
    assert.equal(await client.evaluate('window.__C2W_CONFIG__.clientId'), owner);
    assert.equal(await bridge.client.evaluate("received.filter(v=>v.type==='hold-until-reconnect').length"), 1);
    await client.evaluate("window.streamingPort.postMessage({chunk:3})");
    await until(() => client.evaluate('recoveryEvents.some(e=>e.chunk===3)'));
    assert.deepEqual(await client.evaluate('recoveryEvents.filter(e=>e.chunk).map(e=>e.chunk)'), [1,2,3]);
  });
  await t.test('resume the unaccepted suffix in order and execute it once on the original page', async () => {
    await until(() => client.evaluate('__C2W_METRICS__.pending===0 && __C2W_METRICS__.queued===0'));
    const owner = await client.evaluate('__C2W_CONFIG__.clientId');
    await client.evaluate("const draft=document.createElement('textarea'); draft.id='lock-draft'; draft.value='draft before lock'; document.body.append(draft)");
    await bridge.client.evaluate('window.finishRecoveryCall=null');
    await client.evaluate("void (window.acceptedReply=electronBridge.sendMessageFromView({type:'hold-until-reconnect',batch:'resume-order'}))");
    await until(() => bridge.client.evaluate('Boolean(window.finishRecoveryCall)'));
    dropUpstream = true;
    try {
      await client.evaluate(`void (window.missingReplies=Promise.all(Array.from({length:70},(_,sequence)=>
        electronBridge.sendMessageFromView({type:'flow-probe',batch:'resume-order',sequence,text:sequence===2?'x'.repeat(12000):''}))))`);
      await until(async () => droppedFrames > 0 && await client.evaluate('__C2W_METRICS__.pending===64 && __C2W_METRICS__.queued===7'));
      assert.equal(await bridge.client.evaluate("received.filter(v=>v.batch==='resume-order').length"), 1);
      await client.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))");
      await client.command('Page.setWebLifecycleState', {state:'frozen'});
      for (const socket of [...proxySockets]) socket.destroy();
    } finally {
      dropUpstream = false;
      await client.command('Page.setWebLifecycleState', {state:'active'});
      await client.command('Page.bringToFront');
      await client.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))");
    }
    const ordered = Array.from({length:70}, (_, i) => i);
    assert.deepEqual(await client.evaluate('window.missingReplies'), ordered);
    await bridge.client.evaluate('window.finishRecoveryCall()');
    assert.equal(await client.evaluate('window.acceptedReply'), 'original reply');
    assert.deepEqual(await bridge.client.evaluate("received.filter(v=>v.batch==='resume-order').map(v=>v.sequence??-1)"), [-1,...ordered]);
    assert.equal(await bridge.client.evaluate("received.find(v=>v.batch==='resume-order' && v.sequence===2).text.length"), 12000);
    assert.equal(await client.evaluate('performance.timeOrigin'), resumeOrigin);
    assert.equal(await client.evaluate('__C2W_CONFIG__.clientId'), owner);
    assert.equal(await client.evaluate("document.querySelector('#lock-draft').value"), 'draft before lock');
    assert.equal(await client.evaluate('__C2W_METRICS__.requeuedUnaccepted'), 63);
    await client.evaluate('window.streamingPort.postMessage({chunk:4})');
    await until(() => client.evaluate('recoveryEvents.some(e=>e.chunk===4)'));
  });
  await t.test('a real gap in downstream history still rebuilds the workspace', async () => {
    const owner = await client.evaluate('__C2W_CONFIG__.clientId');
    await client.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))");
    for (const socket of [...proxySockets]) socket.destroy();
    await wait(150);
    bridge.emit('event', {type:'event', clientId:owner, channel:'fixture-history', args:['x'.repeat(4*1024*1024)]});
    await dashboardClient.command('Page.bringToFront');
    await client.command('Page.bringToFront');
    await client.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))");
    await until(() => client.evaluate(`performance.timeOrigin!==${JSON.stringify(resumeOrigin)} && window.__C2W_METRICS__?.transport==='websocket'`));
    assert.equal(await client.evaluate('window.__C2W_METRICS__.loadCause'), 'history-gap');
    assert.deepEqual((await client.evaluate('window.probeBurst(20)')).values, pipelined.values);
  });
  const fallbackScript = await client.command('Page.addScriptToEvaluateOnNewDocument', { source: 'window.WebSocket=undefined' });
  await client.command('Page.navigate', { url: `${remoteAddress}/codex/index.html` });
  await until(() => client.evaluate('typeof window.probeBurst==="function"&&window.__C2W_METRICS__?.transport==="http"'));
  const fallback = await client.evaluate('window.probeBurst(20)');
  assert.deepEqual(fallback.values, pipelined.values);
  assert.ok(fallback.elapsed < 2500, `batched HTTP fallback took ${fallback.elapsed} ms`);
  const fallbackStartup = await client.evaluate('window.probeBurst(1200)');
  assert.deepEqual(fallbackStartup.values, Array.from({ length: 1200 }, (_, i) => i));
  await t.test('SSE resumes from its processed cursor with the same open page', async () => {
    const owner = await client.evaluate('window.__C2W_CONFIG__.clientId');
    const origin = await client.evaluate('performance.timeOrigin');
    await client.evaluate("window.sseRecovery=[];window.addEventListener('message',e=>{if(e.data?.fixtureChunk)window.sseRecovery.push(e.data.fixtureChunk)})");
    pauseProxy = true;
    for (const socket of [...proxySockets]) socket.destroy();
    try {
      await wait(100);
      for (const chunk of [1,2]) bridge.emit('event', {type:'event', clientId:owner, channel:'window-message', args:[{fixtureChunk:chunk}]});
    } finally { pauseProxy = false; }
    await client.evaluate("window.dispatchEvent(new Event('online'))");
    await until(() => client.evaluate('window.sseRecovery.length===2'));
    assert.equal(await client.evaluate('performance.timeOrigin'), origin);
    assert.deepEqual(await client.evaluate('window.sseRecovery'), [1,2]);
  });
  const fallbackBefore = downstreamBytes;
  const fallbackUploadBefore = upstreamBytes;
  assert.equal(await client.evaluate('window.probeLargeEvent(256000)'), 256000);
  assert.ok(downstreamBytes - fallbackBefore < 25600, 'SSE fallback must decompress and flush large updates immediately');
  assert.ok(upstreamBytes - fallbackUploadBefore < 25600, 'HTTP fallback must support gzip uploads');
  const legacy = await client.evaluate('window.probeSerialHttp(20)');
  assert.deepEqual(legacy.values, pipelined.values);
  assert.ok(legacy.elapsed > Math.max(pipelined.elapsed, fallback.elapsed) * 3, `serial HTTP ${legacy.elapsed} ms vs WebSocket ${pipelined.elapsed} / batched HTTP ${fallback.elapsed} ms`);
  console.log(`Simulated 200 ms RTT: 20 ordered messages WebSocket ${Math.round(pipelined.elapsed)} ms, batched HTTP fallback ${Math.round(fallback.elapsed)} ms, serial HTTP baseline ${Math.round(legacy.elapsed)} ms; 256 KB repeated payload ${uploadBytes} bytes upstream / ${compressedBytes} bytes downstream.`);
  await client.command('Page.removeScriptToEvaluateOnNewDocument', { identifier: fallbackScript.identifier });
  await t.test('PWA launch from an external site recovers an existing Strict session without a second login', async () => {
    const dirPwa = path.join(dir, 'pwa-fixture');
    const proxyPort = await availablePort(), origin = 'http://localhost:' + proxyPort;
    const settingsFile = path.join(dirPwa, 'settings.json');
    const fixturePassword = 'test-only-pwa-password';
    new Auth(settingsFile).setPassword(fixturePassword);
    const fixtureBridge = Object.assign(new EventEmitter(), {
      state: 'ready', diagnostics: [], snapshot: {}, log() {}, closeClient() {}, async stop() {},
      async request(method) { return method === 'bootstrap' ? { methods: [], synchronousGetters: [], shared: {} } : true; },
    });
    const app = await startGateway({ port: 0, bridge: fixtureBridge, dataRoot: dirPwa, settingsFile, clientResumeMs: 500,
      app: { asarPath, version: 'fixture-1', fingerprint: 'pwa-fixture' },
      proxy: { enabled: true, origin, port: proxyPort } });
    const connections = new Set();
    app.proxyServer.on('connection', socket => {
      connections.add(socket);
      socket.once('close', () => connections.delete(socket));
    });
    // Leave the main suite's existing SSE connection in its original tab.
    const tab = await bridge.client.command('Target.createTarget', { url: 'about:blank' });
    const page = await until(async () => (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(t => t.id === tab.targetId));
    const client = await new CdpClient(page.webSocketDebuggerUrl).connect();
    const launches = [], probes = [];
    let logins = 0;
    app.proxyServer.on('request', req => {
      if (req.url === '/?launch=pwa') launches.push(Boolean(app.auth.getSession(req)));
      if (req.url === '/api/pwa-session') probes.push(Boolean(app.auth.getSession(req)));
      if (req.url === '/api/login') logins++;
    });
    const launch = async () => {
      await client.command('Page.navigate', { url: gateway.address + '/' });
      await until(() => client.evaluate('location.hostname==="127.0.0.1" && !!document.getElementById("open-workspace")'));
      await client.evaluate(`(() => { const link = document.createElement('a'); link.href = ${JSON.stringify(origin + '/?launch=pwa')}; document.body.append(link); link.click(); })()`);
    };
    const hasForm = () => client.evaluate('location.hostname==="localhost" && document.getElementById("login-form")?.hidden===false');
    const inWorkspace = () => client.evaluate('location.hostname==="localhost" && location.pathname==="/codex/index.html" && !!window.__C2W_CONFIG__');
    try {
      await launch();
      await until(hasForm);
      assert.deepEqual(probes, [false]);
      await client.evaluate(`document.getElementById('password').value=${JSON.stringify(fixturePassword)};document.getElementById('login-form').requestSubmit()`);
      await until(inWorkspace);
      await until(() => client.evaluate('Boolean(navigator.serviceWorker?.controller)'));
      assert.equal(logins, 1);
      await launch();
      await until(inWorkspace);
      assert.deepEqual(launches, [false, false], 'both external launches had no Strict cookie');
      assert.deepEqual(probes, [false, true], 'the second same-origin probe saw the valid session');
      assert.equal(logins, 1);
      app.auth.sessions.clear();
      await launch();
      await until(hasForm);
      assert.deepEqual(probes, [false, true, false], 'an expired session cannot auto-login');
      assert.equal(logins, 1);
    } finally {
      await bridge.client.command('Target.closeTarget', { targetId: tab.targetId }).catch(() => {});
      client.close();
      for (const socket of connections) socket.destroy();
      await app.stop();
    }
  });
  await t.test('gateway reattaches when the desktop replaces its document on the same CDP port', async () => {
    const before = bridge.client;
    await before.command('Page.reload').catch(() => {});
    await until(() => bridge.client !== before);
    await until(() => bridge.state === 'ready' && bridge.client && bridge.client !== before, 25000);
    assert.equal(await bridge.client.evaluate('Boolean(globalThis.__codex2webAgent?.bootstrap)'), true);
  });
  } catch (error) { console.error(error.stack); throw error; }
});
