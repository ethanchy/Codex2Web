import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { renderTreeWhileGitLoads } from '../src/workspace-file-tree.mjs';
import { resolveDesktopProfile, profileStatus } from '../src/desktop-compat.mjs';
import { recentInitialRoute } from '../src/recent-conversation.mjs';
import { PROJECT_ROOT } from '../src/paths.mjs';
import { startGateway } from '../src/server.mjs';
import { writeAsar } from './helpers/asar-fixture.mjs';
import { themeFixture } from './helpers/theme-fixture.mjs';

const id = '00000000-0000-4000-8000-000000000042';
const recent = { routeKind: 'local-thread', conversationId: id, routeConversationId: id,
  pathname: '/local/' + id, routeTemplate: '/local/:conversationId', search: '', hostId: 'local' };

// Synthetic repacks deliberately have different IDs, hashes and fingerprints.
function fixture(offset, { ambiguous = false, brokenTheme = false, brokenDot = false, noRoute = false, split = false, wrongImport = false } = {}) {
  const data = {}, refs = [], hash = (12345678 + offset).toString(16).padStart(10, '0');
  const loader = 'assets/123.' + hash + '.js';
  const chunk = (num, body, big = false) => {
    const n = num + offset;
    const file = 'assets/async/' + n + '.' + hash + '.js';
    refs.push(n + ':"' + hash + '"');
    data['webview/' + file] = Buffer.from(('export const __rspack_esm_ids=[' + n + '];export const __webpack_modules__=' + body).padEnd(big ? 560000 : 0));
    return file;
  };
  const dot = 'BCjz:(function(e,t,n){/*chatgpt_pubsub_topic_subscribed chatgpt_pubsub_transport_opened*/class T{getTopic(e){let t=this.topics.get(e);return t}async open(){let t=await this.getUrl();let n=new WebSocket(t);this.socket=n,n.open()}}}),Abcd:(function(e,t,n){})';
  const provider = split ? dot.replace('class T', 'n.d(t,{},{fresh:function(a,b,c){return client(b,c).getTopic(a)}});class T') : dot;
  const main = chunk(10, '{XXJV:(function(){}),QcW8:(function(){}),' + (brokenDot ? provider.replace('this.socket=n', 'this.socket=q') : provider) +
    (split ? '};/* .startup-loader */' : '};/* .startup-loader "calpico-chatgpt-messaging" /celsius/ws/user */') + (brokenTheme ? '' : themeFixture), true);
  if (split) chunk(21, '{Chat(e,t,r){var svc=r("' + (wrongImport ? 'fake' : 'BCjz') +
    '");return svc.fresh(topic??("all"===type?"calpico-chatgpt-messaging-all":"calpico-chatgpt-messaging"),()=>api.safeGet("/celsius/ws/user",{}).then(e=>e.websocket_url),key)}}');
  const tree = chunk(11, `{lvap(t,e,i){let u=(0,l._U)(tn,h);let d=void 0===u?p:u;if(void 0===d||void 0===u&&h?.showChanges&&null!=h.comparisonTarget&&null!=d&&!tr(d.comparison,h.comparisonTarget))return null;return(0,n.jsx)(x.b,{...o,includeHidden:!0})}}`);
  const routeSource = '{tSEg:(function(e,t,n){return "RouteScope"})}';
  const route = chunk(12, routeSource, true);
  if (ambiguous) chunk(15, routeSource, true);
  const pdfPanel = chunk(16, '{PdfPreviewPanel:async function(o){/*artifact-pdf-preview-panel*/let a=function(e){try{return decode(e)}catch{return null}}(o);if(null==a)return void h("error");let c=ea.pdfWorkerSrc;(r=new Worker(c,{type:"module"})).addEventListener("error",u),l=t.PDFWorker.create({port:r}),(n=t.getDocument({data:a,worker:l})).onPassword=prompt}}');
  const init = chunk(13, '{initializeApp:".startup-loader /local/:conversationId",run(){n.e(' + (offset + 11) + ');n.e(' + (offset + 16) + ')}}', true);
  chunk(31, split ? '{zTux:(function(t,e,n){return {sideChatTabType:1}})}' : '{zTux(t,e,n){return {sideChatTabType:1}}}');
  chunk(32, '{tjIF(t,e,n){return {LocalConversationSideChatTab:1}}}');
  chunk(33, `{async go(){let[{openLocalConversationSideChat:v},{LocalConversationSideChatTab:T}]=await Promise.all([Promise.all([a.e(${offset+31})]).then(()=>a("zTux")),a.e(${offset+32}).then(()=>a("tjIF"))])}}`);
  const style = 'assets/async/' + hash + 'ab.css';
  refs.push((offset + 14) + ':"' + hash + 'ab"');
  data['webview/' + style] = Buffer.from('[data-theme]{--app-color-background-surface:white;--app-color-text-foreground:black}'.padEnd(150000));
  data['webview/' + loader] = Buffer.from('/* __webpack_require__ assets/async/ ' + (noRoute ? '' : 'meta[name="initial-route"] initialRoute content.trim()') + ' */const map={' + refs.join(',') + '};');
  data['webview/index.html'] = Buffer.from(`<html><head><meta name="codex-primary-runtime-preload" content="/${main}"></head><body><script type="module" src="/${loader}"></script></body></html>`);
  let reads = 0;
  const archive = { entry(name) { return data[name] && { size: data[name].length }; }, read(name) { reads++; return data[name]; } };
  return { data, main, tree, pdfPanel, init, route, style, archive, reads: () => reads };
}

test('unseen repacks resolve independent adapters by manifest and structure, once per archive', () => {
  for (const offset of [600, 9000]) {
    const f = fixture(offset), fp = 'test-' + offset;
    const p = resolveDesktopProfile(fp, f.archive);
    assert.deepEqual(p.fallback, {});
    assert.equal(p.dot, f.main);
    assert.equal(p.theme, f.main);
    assert.equal(p.tree, f.tree);
    assert.equal(p.pdfPanel, f.pdfPanel);
    assert.deepEqual(p.sideChunks, [offset + 10, offset + 12]);
    assert.deepEqual(p.tabChunks, [offset + 31, offset + 32]);
    assert.deepEqual(p.preloads, [f.main, f.style, f.route, f.init]);
    assert.ok(p.batchUntilComposer);
    assert.equal(recentInitialRoute(recent, fp, p.initialRoute), recent.pathname);
    assert.equal(recentInitialRoute({ ...recent, hostId: 'other' }, fp, p.initialRoute), null);
    const count = f.reads();
    assert.equal(resolveDesktopProfile(fp, f.archive), p);
    assert.equal(f.reads(), count);
  }
});

test('discovers a renamed workspace tree and only enters the plain view for pending normal workspaces', () => {
  const f = fixture(5500);
  const component = `({renamed(props,live){
    const api={read:()=>live},store={},react={jsx:(type,p)=>p},view={plain:1};let pending,{workspace:w}=props;
    pending=w&&!w.isOverview?{hostId:w.hostId,root:w.root,environmentId:w.environmentId,comparisonRoot:w.comparisonRoot,comparisonTarget:w.comparisonTarget,showChanges:w.showChanges}:null;
    let query=pending,result=api.read(store.git,query);if(void 0===result)return null;if(null==result){return w?(0,react.jsx)(view.plain,{...w,includeHidden:!0}):null}
    return (0,react.jsx)(2,{tree:result,input:query,workspace:w})
  }})`;
  const key = 'webview/' + f.tree;
  const header = f.data[key].toString().split('__webpack_modules__=')[0];
  f.data[key] = Buffer.from(header + '__webpack_modules__=' + component);
  const profile = resolveDesktopProfile('new-tree-layout', f.archive);
  assert.equal(profile.tree, f.tree);
  const original = runInNewContext(component).renamed;
  const patched = renderTreeWhileGitLoads(Buffer.from(component), f.tree);
  const render = runInNewContext(patched.toString()).renamed;
  const workspace = { root: 'fixture', hostId: 'local' };
  assert.equal(original({ workspace }), null);
  assert.equal(render({ workspace }).root, workspace.root);
  assert.equal(render({ workspace }, null).includeHidden, true);
  const ready = { entries: ['loaded'] };
  assert.equal(render({ workspace }, ready).tree, ready);
  for (const opt of [{ isOverview: true }, { showChanges: true }, { comparisonTarget: { source: 'last-turn' } }]) {
    assert.equal(render({ workspace: { ...workspace, ...opt } }), null);
  }
  assert.equal(render({ workspace: null }), null);
  for (const src of [component.repeat(2), component.replace('store.git,query', 'store.git,other'),
    component.replace('...w,', '...other,'), component.replace('tree:result', 'tree:other'),
    component.replace('!w.isOverview', '!w.isSomething'), patched.toString()]) {
    const raw = Buffer.from(src);
    assert.equal(renderTreeWhileGitLoads(raw, f.tree), raw);
  }
});

test('split messaging only enables the relay for a verified import and factory call', () => {
  const f = fixture(1200, { split: true });
  const p = resolveDesktopProfile('split', f.archive);
  assert.equal(p.dot, f.main);
  assert.deepEqual(p.tabChunks, [1231, 1232]);
  assert.deepEqual(p.fallback, {});
  const bad = fixture(1400, { split: true, wrongImport: true });
  const unsupported = resolveDesktopProfile('split-unknown', bad.archive);
  assert.equal(unsupported.dot, null);
  assert.equal(unsupported.fallback.dot, 'unverified-topic-link');
  assert.equal(unsupported.theme, bad.main);
  assert.deepEqual(unsupported.tabChunks, [1431, 1432]);
});

test('ambiguous, missing or changed modules disable only the affected features', () => {
  const f = fixture(700, { ambiguous: true, brokenTheme: true });
  const p = resolveDesktopProfile('new', f.archive);
  assert.equal(p.dot, f.main);
  assert.equal(p.theme, null);
  assert.equal(p.tree, f.tree);
  assert.equal(p.initialRoute, false);
  assert.equal(p.sideChunks, null);
  assert.equal(profileStatus(p).fallback.route, 'ambiguous');
  const g = fixture(800, { brokenDot: true, noRoute: true });
  delete g.data['webview/' + g.tree];
  const other = resolveDesktopProfile('next', g.archive);
  assert.equal(other.tree, null);
  assert.equal(other.theme, g.main);
  assert.equal(other.dot, null);
  assert.equal(other.initialRoute, false);
  assert.deepEqual(other.sideChunks, [810, 812]);
  assert.equal(other.preloads.length, 4);
});

test('an independent App can start before or after the gateway; reconnect swaps profiles, not a pending update', async t => {
  class Desktop extends EventEmitter {
    state = 'disconnected'; diagnostics = []; snapshot = {};
    async connect(profile) { this.profile = profile; this.state = 'ready'; }
    async request(method, ids) { assert.equal(method, 'bootstrap'); return { knownRecentThread: ids?.[0] === id }; }
    closeClient() {} log() {} async stop() {}
  }
  const work = path.join(PROJECT_ROOT, 'work');
  fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, 'desktop-compat-'));
  let gateway;
  t.after(async () => {
    await gateway?.stop();
    const target = fs.realpathSync(dir);
    if (!target.startsWith(fs.realpathSync(work) + path.sep)) throw new Error('Unsafe fixture path');
    fs.rmSync(target, { recursive: true, force: true });
  });
  const versions = [fixture(100), fixture(500)];
  const builds = versions.map((f, i) => {
    const asarPath = path.join(dir, i + '.asar');
    writeAsar(asarPath, f.data);
    return { asarPath, version: 'fixture-' + i, fingerprint: 'build-' + i };
  });
  let installed = builds[0];
  fs.writeFileSync(path.join(dir, 'recent-conversation.json'), JSON.stringify(recent));
  const bridge = new Desktop();
  gateway = await startGateway({ port: 0, dataRoot: dir, bridge, discoverApp: () => installed });
  const cookie = (await fetch(gateway.address)).headers.get('set-cookie').split(';')[0];
  const get = p => fetch(gateway.address + p, { headers: { cookie } });
  const { csrf, compatibility } = await (await get('/api/status')).json();
  assert.equal(compatibility.preloads, 4);
  const connect = () => fetch(gateway.address + '/api/connect', { method: 'POST', headers: { cookie, 'X-C2W-CSRF': csrf } });
  const html = async () => (await get('/codex/')).text();
  assert.ok((await html()).includes(versions[0].main));
  installed = builds[1];
  await connect();
  assert.equal(gateway.app.fingerprint, 'build-0', 'a live renderer still owns its package');
  bridge.state = 'disconnected'; bridge.emit('reset');
  assert.equal((await connect()).status, 200);
  assert.equal(gateway.app.fingerprint, 'build-1');
  assert.equal(bridge.profile.dot, versions[1].main);
  const updated = await html();
  assert.ok(!updated.includes(versions[0].main));
  assert.ok(updated.includes(versions[1].main));
  assert.ok(updated.includes('name="initial-route"'));
  assert.ok(updated.includes('"sideChatCoreChunks":[510,512]'));
  assert.ok(updated.includes('"sideChatTabChunks":[531,532]'));
  assert.equal((await get('/codex/_v/build-0/index.html')).status, 409);
  assert.equal((await get('/' + versions[0].main)).status, 404);
});
