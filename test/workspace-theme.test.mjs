import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { useBrowserTheme, workspaceThemeChunk } from '../src/workspace-theme.mjs';
import { themeFixture } from './helpers/theme-fixture.mjs';

for (const [callStyle, source] of [
  ['indirect', themeFixture],
  ['direct', themeFixture.replace('return(0,u.We)(e)', 'return u.next(e)').replace('(0,u.PN)()', 'u.read()')],
]) test('workspace appearance follows browser changes without subscribing to Desktop: ' + callStyle, () => {
  const bytes = Buffer.from(source);
  const hook = useBrowserTheme(bytes).toString('utf8');
  assert.equal(bytes.toString(), source);
  for (const desktop of ['light', 'dark']) {
    let browser = desktop === 'light' ? 'dark' : 'light', current, unsubscribe;
    const listeners = new Set();
    const electronBridge = {
      getSystemThemeVariant: () => browser,
      subscribeToSystemThemeVariant(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
    const modules = {
      BxtS: { PN: () => desktop, We: () => assert.fail('should not subscribe to App Host') },
      hooks: { useSyncExternalStore(subscribe, read) {
        unsubscribe = subscribe(() => { current = read(); });
        return current = read();
      } },
    };
    const theme = {};
    runInNewContext('(' + hook + ')', { window: { electronBridge } }).dDkj({}, theme, id => modules[id]);
    assert.equal(theme.resolve(theme.preference(null, null, desktop)), browser);
    assert.equal(theme.resolve(theme.preference(desktop, null, browser)), desktop, 'preview override remains usable');
    browser = desktop;
    for (const notify of listeners) notify();
    assert.equal(current, browser);
    unsubscribe();
    assert.equal(listeners.size, 0);
  }
});

test('unknown builds, missing assets and changed hooks remain untouched', () => {
  const chunk = 'assets/async/448563.6989a96064.js';
  const archive = { entry: name => name === 'webview/' + chunk };
  assert.equal(workspaceThemeChunk('04d37431e2ee593292e3', archive), chunk);
  assert.equal(workspaceThemeChunk('unverified', archive), null);
  assert.equal(workspaceThemeChunk('04d37431e2ee593292e3', { entry: () => null }), null);
  for (const source of [themeFixture.repeat(2), themeFixture.replace('u.PN', 'other.PN'), themeFixture.replace('gTKF:', 'other:')]) {
    const bytes = Buffer.from(source);
    assert.equal(useBrowserTheme(bytes), bytes);
  }
});
