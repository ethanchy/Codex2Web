import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROJECT_ROOT } from '../src/paths.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('side chat adapter restores and synchronizes tabs without loading unused tab components at startup', { timeout: 5000 }, async () => {
  const routeToken = {}, tabsSignal = {}, activeSignal = {}, openSignal = {};
  let tabs = [], active = null, open = false;
  let rowClicks = 0;
  const watchers = new Set();
  const notify = () => { for (const watcher of watchers) watcher({ get: signal => scope.get(signal) }); };
  const scope = {
    scope: routeToken, node: { token: routeToken },
    value: { routeKind: 'new-thread-panel', pathname: '/new', search: '' },
    get(signal) { if (signal === tabsSignal) return tabs; if (signal === activeSignal) return active; if (signal === openSignal) return open; return null; },
    set() {},
    watch(fn) { watchers.add(fn); fn({ get: signal => this.get(signal) }); return () => watchers.delete(fn); },
  };
  function LocalConversationSideChatTab() {}
  const sideChatTabType = { kind: 'local-side-chat' };
  const panel = {
    tabs$: tabsSignal, activeTab$: activeSignal,
    openTab(_scope, type, options) {
      const tab = { tabId: options.id, title: options.title, kind: options.kind, durableRoute: options.durableRoute,
        props: options.props, tabType: type };
      tabs = [...tabs, tab]; notify(); return tab.tabId;
    },
    closeTab(_scope, id) { tabs = tabs.filter(tab => tab.tabId !== id); if (active?.tabId === id) active = null; notify(); },
  };
  const threadPanel = {
    A0: () => panel,
    activateThreadPanelTab(_scope, _target, id) { active = tabs.find(tab => tab.tabId === id) || null; open = Boolean(active); notify(); return Boolean(active); },
    W3() { open = false; notify(); },
  };
  const modules = { zTux: { sideChatTabType }, tjIF: { LocalConversationSideChatTab }, XXJV: threadPanel,
    tSEg: { GD: routeToken }, QcW8: { yN: openSignal } };
  let requireCalls = 0;
  const fakeRequire = id => { requireCalls++; if (!(id in modules)) throw new Error(`missing ${id}`); return modules[id]; };
  fakeRequire.e = async () => {};
  fakeRequire.m = Object.fromEntries(Object.keys(modules).map(id => [id, () => {}]));
  globalThis.__fakeSideChatRequire = fakeRequire;
  const moduleUrl = `data:text/javascript,export const __webpack_require__=globalThis.__fakeSideChatRequire`;
  const rowProps = { conversationId: 'parent', dataAttributes: { 'data-app-action-sidebar-thread-id': 'local:parent' } };
  const element = { __reactFiber$fixture: { memoizedState: { memoizedState: { current: scope }, next: null }, return: { memoizedProps: rowProps, return: null } },
    getBoundingClientRect: () => ({ width: 800, height: 600 }), closest: () => null,
    click() { rowClicks++; scope.value = { routeKind: 'local-thread', conversationId: 'parent', routeConversationId: 'parent', clientThreadId: 'local:parent',
      hostId: null, pathname: '/local/parent', routeTemplate: '/local/:conversationId', search: '' }; mutationCallback?.(); } };
  const previous = { document: globalThis.document, MutationObserver: globalThis.MutationObserver };
  const adapters = [];
  let startupVisible = true, mutationCallback;
  globalThis.document = {
    body: {},
    getElementById(id) { return id === 'root' ? { querySelector: selector => selector === '.startup-loader' && startupVisible ? {} : null } : null; },
    querySelectorAll(selector) { return selector.startsWith('script') ? [{ src: moduleUrl }] : [element]; },
  };
  globalThis.MutationObserver = class { constructor(callback) { mutationCallback = callback; } observe() {} disconnect() {} };
  try {
    await import(`${pathToFileURL(path.join(PROJECT_ROOT, 'web', 'side-chat-sync.js')).href}?test=${Date.now()}`);
    const sent = [];
    const recent = [];
    const milestones = [];
    const adapter = globalThis.__codex2webInstallSideChatSync({ emitInitial: false, send: state => sent.push(state),
      recentConversation: { routeKind: 'local-thread', conversationId: 'parent', hostId: null, pathname: '/local/parent', search: '' },
      onParentChange: value => recent.push(value), onRecentTiming: name => milestones.push(name) });
    adapters.push(adapter);
    const state = { schema: 1, parent: { routeKind: 'local-thread', conversationId: 'parent', hostId: null },
      tabs: [{ type: 'side-conversation', key: 'local:local:child', tabId: 'sidechat:child', title: 'Temporary', tabKind: 'sidechat:client-child', durableRoute: null,
        content: { kind: 'side-conversation', clientThreadId: 'client-child', conversationId: 'child', hostId: 'local', persistent: false, durable: null, target: 'right' } }],
      activeKey: 'local:local:child', open: true };
    assert.equal(await adapter.apply(state), false);
    await wait(120);
    assert.equal(requireCalls, 0, 'official modules must stay untouched while the startup loader is visible');
    assert.equal(rowClicks, 0);
    assert.equal(adapter.hasLocalThread('parent'), false);
    assert.equal(tabs.length, 0);
    startupVisible = false; mutationCallback();
    await wait(260);
    assert.equal(rowClicks, 1);
    assert.deepEqual(milestones, ['sidebarLookupMs', 'sidebarNavigateMs']);
    assert.equal(adapter.hasLocalThread('parent'), true);
    assert.equal(adapter.hasLocalThread('unlisted'), false);
    assert.equal(scope.value.conversationId, 'parent');
    assert.equal(scope.value.clientThreadId, 'local:parent');
    assert.equal(scope.value.routeConversationId, 'parent');
    assert.equal(scope.value.routeTemplate, '/local/:conversationId');
    assert.equal(recent.at(-1).conversationId, 'parent');
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].props.content.persistent, false);
    assert.equal(tabs[0].props.content.SideChatTab, LocalConversationSideChatTab);
    assert.equal(open, true);
    panel.closeTab(scope, 'sidechat:child');
    await wait(20);
    assert.equal(sent.at(-1).tabs.length, 0);
    adapter.stop();

    const otherScope = { ...scope, scope: {}, node: { token: {} }, value: { ...scope.value, conversationId: 'wrong' } };
    element.__reactFiber$fixture.memoizedState.memoizedState = [otherScope, scope];
    fakeRequire.u = id => id === 766965 ? 'assets/async/766965.5c9c8179e0.js' : undefined;
    delete fakeRequire.m.tSEg;
    delete fakeRequire.m.zTux;
    delete fakeRequire.m.tjIF;
    const chunks = [];
    const started = Promise.withResolvers(), finish = Promise.withResolvers();
    fakeRequire.e = async id => {
      chunks.push(id);
      if (id === 766965) fakeRequire.m.tSEg = () => {};
      if (id === 117392) {
        started.resolve();
        await finish.promise;
        fakeRequire.m.zTux = () => {};
      }
      if (id === 768444) fakeRequire.m.tjIF = () => {};
    };
    const quiet = globalThis.__codex2webInstallSideChatSync({ emitInitial: false });
    adapters.push(quiet);
    await wait(140);
    assert.equal(quiet.inspect().parent?.conversationId, 'parent');
    assert.deepEqual(chunks, [710843, 766965], 'the new route binds from a tuple, without importing tab creators');

    const superseded = quiet.apply(state);
    await started.promise;
    const empty = { ...state, tabs: [], activeKey: null, open: false };
    const cleared = await quiet.apply(empty);
    finish.resolve();
    assert.equal(cleared, true);
    assert.equal(await superseded, false);
    assert.equal(tabs.length, 0, 'an older snapshot must not reopen a cleared tab after loading');
    assert.equal(await quiet.apply(state), true);
    assert.deepEqual(chunks, [710843, 766965, 117392, 768444]);
    assert.equal(tabs[0].props.content.SideChatTab, LocalConversationSideChatTab);
    quiet.stop();

    // Desktop 26.1209 split the right panel and dropped the target parameter.
    tabs = []; active = null; open = false; chunks.length = 0;
    const commands = [];
    modules.ZU27 = { It: panel };
    modules.XXJV = {
      Xr(current, id, options) {
        assert.equal(current, scope);
        assert.equal(options.focusArea, 'right-panel');
        commands.push(['activate', id]);
        return threadPanel.activateThreadPanelTab(current, 'right', id);
      },
      W3(current) {
        assert.equal(current, scope);
        assert.equal(arguments.length, 1);
        commands.push(['hide']);
        threadPanel.W3();
      },
    };
    fakeRequire.u = id => 'assets/async/' + id + '.new-build.js';
    for (const key of ['tSEg', 'zTux', 'tjIF']) delete fakeRequire.m[key];
    fakeRequire.e = async id => {
      chunks.push(id);
      const key = ({ 901: 'ZU27', 902: 'tSEg', 903: 'zTux', 904: 'tjIF' })[id];
      if (key) fakeRequire.m[key] = () => {};
    };
    const updated = globalThis.__codex2webInstallSideChatSync({ coreChunks: [901, 902], tabChunks: [903, 904],
      emitInitial: false, send: value => sent.push(value),
      recentConversation: { routeKind: 'local-thread', conversationId: 'parent' }, onParentChange: value => recent.push(value) });
    adapters.push(updated);
    await wait(160);
    assert.equal(updated.inspect().bound, true);
    assert.equal(updated.inspect().parent?.conversationId, 'parent');
    assert.equal(rowClicks, 1, 'already on the correct thread, no fallback navigation');
    assert.deepEqual(chunks, [901, 902]);
    assert.equal(await updated.apply(state), true);
    assert.equal(active.tabId, 'sidechat:child');
    assert.deepEqual(chunks, [901, 902, 903, 904]);
    assert.equal(await updated.apply({ ...state, open: false }), true);
    assert.deepEqual(commands, [['activate', 'sidechat:child'], ['hide']]);
    const work = { type: 'work-side-conversation', key: 'work:fixture:workchild', tabId: 'work-tab', title: 'Fixture',
      content: { kind: 'work-side-conversation', sideChat: { accountId: 'fixture', conversationId: 'workchild', clientThreadId: 'client-work' } } };
    assert.equal(await updated.apply({ ...state, tabs: [work], activeKey: work.key }), true);
    assert.equal(active.tabId, 'work-tab');
    assert.equal(tabs.length, 1);
    panel.closeTab(scope, 'work-tab');
    await wait(20);
    assert.equal(sent.at(-1).tabs.length, 0);
    assert.equal(updated.inspect().error, '');
    // A successful initial route is also a completed restore. New Chat
    // must not navigate back to the last thread, even if its row is visible.
    const parent = scope.value;
    scope.value = { routeKind: 'new-thread-panel', pathname: '/new', search: '' };
    mutationCallback();
    await wait(190);
    assert.equal(rowClicks, 1, 'do not restore the last thread again on New Chat');
    assert.equal(updated.inspect().parent, null);
    updated.stop();

    const mobile = { ...element, __reactFiber$fixture: undefined,
      getAttribute: name => name === 'data-app-action-sidebar-thread-id' ? 'local:parent' : null };
    const originalQuery = document.querySelectorAll;
    document.querySelectorAll = selector => selector.includes('data-interactive-row-button') ?
      (selector.includes('data-app-action-sidebar-thread-row') ? [mobile] : []) : originalQuery(selector);
    const restore = () => globalThis.__codex2webInstallSideChatSync({ emitInitial: false,
      send() {}, recentConversation: { routeKind: 'local-thread', conversationId: 'parent' } });
    const cancelled = restore();
    adapters.push(cancelled);
    cancelled.cancelRecentRestore();
    await wait(160);
    assert.equal(rowClicks, 1, 'explicit navigation wins even before the first bind');
    cancelled.stop();
    const fallback = restore();
    adapters.push(fallback);
    await wait(240);
    assert.equal(rowClicks, 2, 'the mobile thread row is still usable for a genuine cold start');
    assert.equal(fallback.inspect().resumed, true);
    assert.equal(fallback.inspect().parent?.conversationId, 'parent');
    fallback.stop();
    document.querySelectorAll = originalQuery;
    scope.value = parent;
    const keys = { route: 'token', controller: 'ctrl', open: 'shown', activate: 'select', hide: 'collapse' };
    modules.tSEg = { token: routeToken };
    modules.QcW8 = { shown: openSignal };
    modules.ZU27 = { ctrl: panel };
    modules.XXJV = { select: modules.XXJV.Xr, collapse: modules.XXJV.W3 };
    const renamed = globalThis.__codex2webInstallSideChatSync({ bindings: keys, emitInitial: false,
      send: value => sent.push(value) });
    adapters.push(renamed);
    await wait(160);
    assert.equal(renamed.inspect().bound, true);
    assert.equal(await renamed.apply(state), true);
    assert.equal(active.tabId, 'sidechat:child');
    assert.equal(await renamed.apply({ ...state, open: false }), true);
    assert.deepEqual(commands.slice(-2), [['activate', 'sidechat:child'], ['hide']]);
    assert.equal(renamed.inspect().error, '');
  } finally {
    for (const adapter of adapters) adapter.stop();
    globalThis.document = previous.document;
    globalThis.MutationObserver = previous.MutationObserver;
    delete globalThis.__fakeSideChatRequire;
    delete globalThis.__codex2webInstallSideChatSync;
  }
});
