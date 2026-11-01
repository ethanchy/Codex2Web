import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DesktopBridge } from '../../src/desktop-bridge.mjs';
import { CdpClient } from '../../src/cdp.mjs';
import { writeAsar } from '../helpers/asar-fixture.mjs';
import { startGateway } from '../../src/server.mjs';
import { PROJECT_ROOT } from '../../src/paths.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 15000) { const end = Date.now() + timeout; while (Date.now() < end) { try { const result = await fn(); if (result) return result; } catch {} await wait(100); } throw new Error('Condition timed out'); }
async function availablePort() { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port; }

const desktopHtml = `<!doctype html><title>fixture-app</title><script>
window.received=[];
window.electronBridge={
isNewFeatureEnabled:()=>false,getLiveCounter:()=>42,
getSentryInitOptions:()=>({appVersion:'fixture-1'}),getBuildFlavor:()=>'prod',getSystemThemeVariant:()=>'light',getAppSessionId:()=>'fixture-session',getInitialSidebarBootstrap:()=>null,getSharedObjectSnapshotValue:key=>key==='theme'?'light':undefined,
sendMessageFromView:async value=>{received.push(value);window.dispatchEvent(new MessageEvent('message',{data:{type:'echo',text:value.text}}));},
connectGitWorker:async requestId=>{const {port1,port2}=new MessageChannel();port2.onmessage=e=>port2.postMessage(e.data);port2.start();window.postMessage({type:'codex_desktop:git-worker-port',requestId},location.origin,[port1]);return true;}
};
addEventListener('message',e=>{if(e.data?.type==='connect-app-host'){const p=e.data.port||e.ports[0];p.onmessage=e=>p.postMessage(e.data);p.start();p.postMessage({type:'host-ready'});}});
</script>`;
const webHtml = `<!doctype html><html><head><title>mapped-ui</title></head><body><button id="send">发送</button><pre id="output"></pre><script>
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
document.querySelector('#send').onclick=()=>electronBridge.sendMessageFromView({type:'test-message',text:'映射消息'});
addEventListener('message',e=>{if(e.data?.type==='echo')document.querySelector('#output').textContent=e.data.text;});
</script></body></html>`;

test('direct App attachment, mapped browser input, native Git ports and connection cleanup', { timeout: 90000 }, async t => {
  const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
  if (!chrome) { t.skip('No installed browser for protocol conformance test'); return; }
  const work = path.join(PROJECT_ROOT, 'work'); fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'integration-'));
  const fixture = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(desktopHtml); });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const debugPort = await availablePort();
  let browser;
  try { browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--disable-extensions', '--disable-sync', '--disable-default-apps', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(dir, 'profile')}`, `http://127.0.0.1:${fixture.address().port}/fixture-app`], { windowsHide: true, stdio: 'ignore' }); }
  catch (error) { console.error('BROWSER SPAWN', error); fixture.close(); throw error; }
  let bridge, gateway, client;
  t.after(async () => {
    if (client) await client.command('Browser.close').catch(() => {});
    if (gateway) await gateway.stop(); else if (bridge) await bridge.stop();
    fixture.closeAllConnections(); await new Promise(resolve => fixture.close(resolve));
    if (browser.exitCode === null) await Promise.race([new Promise(resolve => browser.once('exit', resolve)), wait(3000)]);
    if (browser.exitCode === null) browser.kill();
    if (!fs.realpathSync(dir).startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe cleanup');
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  });
  try {
  await until(async () => (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).ok);
  bridge = new DesktopBridge({ port: debugPort, targetFilter: target => target.url?.includes('/fixture-app') });
  await until(async () => { await bridge.connect(); return bridge.state === 'ready'; });
  assert.equal(bridge.snapshot.version, 'fixture-1');
  const nativeRequest = bridge.request.bind(bridge);
  bridge.request = async (operation, args) => {
    const result = await nativeRequest(operation, args);
    if (operation === 'connect') await wait(100); // SSE startup traffic precedes the connect HTTP response.
    return result;
  };
  const asarPath = path.join(dir, 'app.asar');
  writeAsar(asarPath, { 'webview/index.html': webHtml, 'webview/assets/test.css': 'body{color:red}' });
  gateway = await startGateway({ port: 0, bridge, settingsFile: path.join(dir, 'settings.json'), metadataFile: path.join(dir, 'gateway.json'), app: { asarPath, version: 'fixture-1', fingerprint: 'fixture-hash' } });
  const index = await fetch(gateway.address);
  const cookie = index.headers.get('set-cookie').split(';')[0];
  const status = await (await fetch(`${gateway.address}/api/status`, { headers: { cookie } })).json();
  assert.equal((await fetch(`${gateway.address}/api/password`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{"password":"test-only-password"}' })).status, 403);
  assert.equal((await fetch(`${gateway.address}/api/status`, { headers: { cookie, Origin: 'http://malicious.example' } })).status, 403);
  const html = await (await fetch(`${gateway.address}/codex/index.html`, { headers: { cookie } })).text();
  assert.ok(html.includes('/bridge.js')); assert.ok(html.includes('mapped-ui'));
  assert.equal(await (await fetch(`${gateway.address}/codex/assets/test.css`, { headers: { cookie } })).text(), 'body{color:red}');
  // Open a separate real browser page for the mapped UI; it is not the App target.
  const target = await bridge.client.command('Target.createTarget', { url: gateway.address });
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  client = await new CdpClient(pages.find(page => page.id === target.targetId).webSocketDebuggerUrl).connect();
  await client.command('Page.enable');
  await until(() => client.evaluate('Boolean(document.querySelector("#open-workspace"))'));
  await client.command('Page.navigate', { url: `${gateway.address}/codex/index.html` });
  await until(() => client.evaluate('typeof window.probePort === "function"'));
  await client.evaluate('document.querySelector("#send").click()');
  await until(() => client.evaluate('document.querySelector("#output").textContent==="映射消息"'));
  assert.deepEqual(await client.evaluate('window.probePort("git")'), { bytes: [1, 2, 255], integer: '777777777777777777' });
  assert.deepEqual(await client.evaluate('window.probePort("app-host")'), { bytes: [1, 2, 255], integer: '777777777777777777' });
  assert.deepEqual(await client.evaluate('window.probeAppHostStartup()'), { ready: true, echo: true });
  assert.equal(await client.evaluate('window.electronBridge.getSharedObjectSnapshotValue("theme")'), 'light');
  assert.equal(await client.evaluate('window.electronBridge.isNewFeatureEnabled() === false'), true);
  assert.equal(await client.evaluate('window.electronBridge.getLiveCounter()'), 42);
  await client.command('Page.navigate', { url: gateway.address });
  await until(async () => (await bridge.request('inspect')).ports === 0);
  assert.equal((await bridge.request('inspect')).pendingGitRequests, 0);
  assert.equal(status.bridge.state, 'ready');
  } catch (error) { console.error(error.stack); throw error; }
});
