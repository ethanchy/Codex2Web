import assert from 'node:assert/strict';
import test from 'node:test';
import { sidePanelBindings, topicFactoryExport, usesDotProvider } from '../src/desktop-bindings.mjs';

const route = 'tSEg:(function(e,t,n){let scope=lib.z("RouteScope",{key:lookup});n.d(t,{},{token:scope})}),Temp:(function(){})';
const panel = 'XXJV:(function(e,t,n){var pane=n("ZU27"),route=n("tSEg");n.d(t,{},' +
  '{hide:function(s){s.get(route.flag)||pane.close(s)},pick:function(s,id,{restoreFocus:v=!1,focusArea:f="right-panel"}={})' +
  '{let tab=s.get(pane.ctrl.tabById$,id);pane.ctrl.activateTab(s,id)}})}),' +
  'ZU27:(function(e,t,n){var vis=n("gbrq");n.d(t,{},{close:function(s){let v=s.get(vis.seen)&&"restore"!==s.get(ctx.mode)}})}),' +
  'gbrq:(function(e,t,n){var shell=n("QcW8");n.d(t,{seen:()=>shell.shown})}),Next:(function(){})';

test('resolve renamed panel exports using the route, activation and visibility dependency chain', () => {
  const from = (src, rt = route) => sidePanelBindings(Buffer.from(src), Buffer.from(rt));
  assert.deepEqual(from(panel), { route: 'token', controller: 'ctrl', activate: 'pick', hide: 'hide', open: 'shown' });
  for (const inconsistent of [panel.replace('vis.seen', 'vis.unknown'), panel.replace('pane.ctrl.activateTab', 'pane.other.activateTab'),
    panel.replace('"gbrq"', '"nope"'), panel.replace('"right-panel"', '"left-panel"'), panel + panel]) {
    assert.equal(from(inconsistent), null);
  }
  assert.equal(from(panel, route.replace('token:scope', 'token:scope,second:scope')), null);
});

test('a topic string alone, unrelated import or wrong export cannot claim a Dot provider', () => {
  const main = Buffer.from('BCjz:(function(e,t,n){n.d(t,{},{join:function(a,b,c){return m(b,c).getTopic(a)}})}),Next:(function(){})');
  const key = topicFactoryExport(main);
  assert.equal(key, 'join');
  const subscriber = 'Chat(t,e,i){var client=i("BCjz");return client.join("calpico-chatgpt-messaging",()=>request.safeGet("/celsius/ws/user",{}))}';
  assert.ok(usesDotProvider(Buffer.from(subscriber), key));
  assert.ok(usesDotProvider(Buffer.from(subscriber.replace('client.join(', '(0,client.join)(')), key));
  for (const source of [subscriber.replace('client.join', 'other.join'), subscriber.replace('client.join', 'client.bad'),
    subscriber.replace('/celsius/ws/user', '/different'), subscriber.replace('BCjz', 'fake')]) {
    assert.equal(usesDotProvider(Buffer.from(source), key), false);
  }
});
