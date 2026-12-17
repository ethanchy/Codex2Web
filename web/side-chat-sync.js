(() => {
  const schema = 1;
  const retryChunks = [518418, 117392, 522926, 768444];
  const skipKeys = new Set(['SideChatTab', 'retrySetup', '__proto__', 'prototype', 'constructor']);

  function copy(value, depth = 0, seen = new WeakSet()) {
    if (value == null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return value.slice(0, 16384);
    if (typeof value !== 'object' || depth > 8 || seen.has(value)) return undefined;
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, 128).map(item => copy(item, depth + 1, seen)).filter(item => item !== undefined);
    const output = {};
    for (const [key, item] of Object.entries(value).slice(0, 128)) {
      if (skipKeys.has(key) || typeof item === 'function' || typeof item === 'symbol') continue;
      const next = copy(item, depth + 1, seen); if (next !== undefined) output[key] = next;
    }
    return output;
  }

  function parentOf(route) {
    if (!['local-thread', 'chatgpt-thread'].includes(route?.routeKind)) return null;
    const conversationId = route.conversationId || route.routeConversationId;
    if (typeof conversationId !== 'string' || !conversationId) return null;
    return { routeKind: route.routeKind, conversationId, hostId: typeof route.hostId === 'string' ? route.hostId : null };
  }
  function recentOf(route) {
    const parent = parentOf(route);
    if (!parent || typeof route.pathname !== 'string' || !route.pathname.startsWith('/')) return null;
    return { ...parent, routeConversationId: typeof route.routeConversationId === 'string' ? route.routeConversationId : parent.conversationId,
      clientThreadId: typeof route.clientThreadId === 'string' ? route.clientThreadId : null, pathname: route.pathname,
      routeTemplate: typeof route.routeTemplate === 'string' ? route.routeTemplate : null, search: typeof route.search === 'string' ? route.search : '' };
  }
  const parentKey = parent => `${parent?.routeKind || ''}\0${parent?.hostId || ''}\0${parent?.conversationId || ''}`;
  const visible = element => {
    if (!element || element.closest?.('[data-app-shell-active-page="false"]')) return false;
    const rect = element.getBoundingClientRect?.(); return Boolean(rect && rect.width > 0 && rect.height > 0);
  };
  const officialUiReady = () => {
    const root = document.getElementById?.('root');
    return Boolean(root && !root.querySelector?.('.startup-loader'));
  };

  globalThis.__codex2webInstallSideChatSync = function installSideChatSync(options = {}) {
    let stopped = false, runtime = null, current = null, unsubscribe = null, applying = false, bindTimer = null;
    let tabFactoryPromise;
    let lastHash = '', lastRecentKey = '', initialBound = false, resumeFinished = false, resumeDeadline = 0, resumeSidebarExpanded = false;
    const pending = new Map();
    const status = { available: false, bound: false, resumed: false, error: '', parent: null, tabs: 0 };
    const report = error => { status.error = String(error?.message || error).slice(0, 500); options.report?.(status.error); };

    const registered = (require, ids) => ids.every(id => typeof require.m?.[id] === 'function' || Boolean(require.c?.[id]?.exports));
    async function loadBundledModules(require, read, chunks = retryChunks) {
      const ready = read();
      if (ready) return ready;
      for (const chunk of chunks) {
        try {
          await require.e(chunk);
          const loaded = read();
          if (loaded) return loaded;
        } catch {}
      }
      return null;
    }

    async function loadRuntime() {
      if (runtime) return runtime;
      let require;
      for (const script of [...document.querySelectorAll('script[type="module"][src]')].reverse()) {
        try { const module = await import(script.src); if (typeof module.__webpack_require__ === 'function') { require = module.__webpack_require__; break; } } catch {}
      }
      if (!require) throw new Error('Official UI module loader is unavailable');
      // Use verified chunk IDs only as lazy import hints. The actual exported
      // controller, not a filename or Desktop version, selects the calling convention.
      const hints = options.coreChunks || installSideChatSync.coreChunks;
      const tabHints = options.tabChunks || installSideChatSync.tabChunks;
      const pair = value => Array.isArray(value) && value.length === 2 && value.every(id => Number.isSafeInteger(id) && id > 0);
      const hasChunk = id => /\/\d+\.[a-f0-9]{8,}\.js$/i.test(require.u?.(id) || '');
      const coreChunks = pair(hints) ? hints :
        hasChunk(897228) ? [448563, 897228] : hasChunk(766965) ? [710843, 766965] : retryChunks;
      const tabChunks = pair(tabHints) ? tabHints : coreChunks === retryChunks ? retryChunks : [117392, 768444];
      if (!await loadBundledModules(require, () => registered(require, ['XXJV', 'tSEg', 'QcW8']), coreChunks)) throw new Error('Official thread panel modules are unavailable');
      const threadPanel = require('XXJV'), routes = require('tSEg'), shell = require('QcW8');
      const keys = options.bindings || installSideChatSync.bindings;
      const readExport = (module, key) => Object.hasOwn(module, key) ? module[key] : undefined;
      const routeToken = readExport(routes, keys?.route ?? 'GD');
      const openSignal = readExport(shell, keys?.open ?? 'yN');
      const splitPanel = (keys != null || typeof threadPanel.A0 !== 'function') && registered(require, ['ZU27']);
      // 26.1209 exposes one right-panel controller and drops the target
      // argument from both commands. Use the original scope and tab signals.
      const panel = splitPanel ? readExport(require('ZU27'), keys?.controller ?? 'It') :
        !keys && typeof threadPanel.A0 === 'function' ? threadPanel.A0('right') : null;
      const activate = splitPanel ? readExport(threadPanel, keys?.activate ?? 'Xr') : threadPanel.activateThreadPanelTab;
      const hide = readExport(threadPanel, keys?.hide ?? 'W3');
      if (!panel?.tabs$ || !panel.activeTab$ || typeof panel.openTab !== 'function' || typeof panel.closeTab !== 'function' ||
          !routeToken || !openSignal || typeof activate !== 'function' || typeof hide !== 'function')
        throw new Error('Official thread panel controller is unavailable');
      const activateTab = (scope, id) => splitPanel ? activate(scope, id, { focusArea: 'right-panel' })
        : activate(scope, 'right', id, { focusArea: 'right-panel' });
      const hidePanel = scope => splitPanel ? hide(scope) : hide(scope, 'right');
      runtime = { require, routeToken, openSignal, panel, tabChunks, activateTab, hidePanel };
      status.available = true; status.error = '';
      return runtime;
    }

    function loadTabFactory({ require, tabChunks }) {
      // Reading the current route and observing existing tabs only needs the
      // panel controller. Load the renderer for a tab when we must create it.
      if (!tabFactoryPromise) tabFactoryPromise = (async () => {
        const factory = await loadBundledModules(require, () => {
          if (!registered(require, ['zTux', 'tjIF'])) return null;
          const type = require('zTux').sideChatTabType;
          const component = require('tjIF').LocalConversationSideChatTab;
          return type && typeof component === 'function' ? { type, component } : null;
        }, tabChunks);
        if (!factory) throw new Error('Official side chat modules are unavailable');
        return factory;
      })().catch(error => { tabFactoryPromise = null; throw error; });
      return tabFactoryPromise;
    }

    function scopeFrom(element, routeToken) {
      const key = Object.getOwnPropertyNames(element || {}).find(name => name.startsWith('__reactFiber$'));
      const matches = candidate => candidate?.scope === routeToken && candidate?.node?.token === routeToken &&
        typeof candidate.get === 'function' && typeof candidate.set === 'function' && typeof candidate.watch === 'function';
      for (let fiber = key ? element[key] : null, depth = 0; fiber && depth < 140; fiber = fiber.return, depth++) {
        const contextValue = fiber.memoizedProps?.value;
        if (matches(contextValue)) return contextValue;
        for (let hook = fiber.memoizedState, index = 0; hook && index < 256; hook = hook.next, index++) {
          const value = hook.memoizedState;
          if (matches(value)) return value;
          if (matches(value?.current)) return value.current;
          // The updated Desktop stores route scope in a memo tuple. Do not
          // accept the query scopes or other objects in neighbouring hooks.
          if (Array.isArray(value)) {
            if (matches(value[0])) return value[0];
            if (matches(value[1])) return value[1];
          }
        }
      }
      return null;
    }

    function findScope(routeToken, allowUnbound = false) {
      const selector = '[data-app-shell-focus-area="right-panel"],[class*="transcriptContent-"],[data-codex-composer-root],[data-app-shell-main-titlebar],[data-app-shell-workspace-layout-toggle]';
      const candidates = [...document.querySelectorAll(selector)].filter(visible);
      let fallback = null;
      for (const element of candidates) {
        const scope = scopeFrom(element, routeToken); if (!scope) continue;
        if (parentOf(scope.value)) return scope;
        fallback ||= scope;
      }
      return allowUnbound ? fallback : null;
    }

    function conversationIdForRow(element) {
      const threadKey = element.getAttribute?.('data-app-action-sidebar-thread-id');
      if (threadKey?.startsWith('local:')) return threadKey.slice(6);
      const key = Object.getOwnPropertyNames(element || {}).find(name => name.startsWith('__reactFiber$'));
      for (let fiber = key ? element[key] : null, depth = 0; fiber && depth < 18; fiber = fiber.return, depth++) {
        for (const props of [fiber.memoizedProps, fiber.pendingProps]) {
          if (typeof props?.conversationId === 'string') return props.conversationId;
          const threadKey = props?.['data-app-action-sidebar-thread-id'] || props?.dataAttributes?.['data-app-action-sidebar-thread-id'];
          if (typeof threadKey === 'string') return threadKey.startsWith('local:') ? threadKey.slice(6) : props?.conversationId || null;
        }
      }
      return null;
    }

    function findRecentRow(conversationId) {
      const rows = document.querySelectorAll('[data-interactive-row-button="true"],[role="button"][data-app-action-sidebar-thread-row][data-app-action-sidebar-thread-id]');
      const matches = [...rows].filter(element => conversationIdForRow(element) === conversationId);
      return matches.find(visible) || matches[0] || null;
    }

    function expandMobileSidebarForResume() {
      if (resumeSidebarExpanded || !matchMedia('(max-width: 700px)').matches) return false;
      const toggle = [...document.querySelectorAll('button,[role="button"]')].find(element => /^(显示侧边栏|show sidebar)$/i.test(String(element.getAttribute('aria-label') || element.getAttribute('title') || element.textContent || '').trim()));
      if (!toggle) return false;
      resumeSidebarExpanded = true; toggle.click(); return true;
    }

    function serializeTab(tab) {
      const content = tab?.props?.content;
      if (content?.kind === 'side-conversation' && typeof content.conversationId === 'string') {
        const hostId = typeof content.hostId === 'string' ? content.hostId : null;
        return { type: content.kind, key: `local:${encodeURIComponent(hostId || '')}:${encodeURIComponent(content.conversationId)}`, tabId: String(tab.tabId),
          title: typeof tab.title === 'string' ? tab.title : '', tabKind: typeof tab.kind === 'string' ? tab.kind : null,
          durableRoute: copy(tab.durableRoute) ?? null,
          content: { kind: content.kind, clientThreadId: typeof content.clientThreadId === 'string' ? content.clientThreadId : null,
            conversationId: content.conversationId, hostId, lockedCollaborationMode: copy(content.lockedCollaborationMode) ?? null,
            persistent: Boolean(content.persistent), durable: copy(content.durable) ?? null,
            openingFailed: Boolean(content.openingFailed), target: 'right', disableAutoFocus: true } };
      }
      if (content?.kind === 'work-side-conversation' && typeof content.sideChat?.conversationId === 'string') {
        const sideChat = copy(content.sideChat);
        return { type: content.kind, key: `work:${encodeURIComponent(sideChat.accountId || '')}:${encodeURIComponent(sideChat.conversationId)}`, tabId: String(tab.tabId),
          title: typeof tab.title === 'string' ? tab.title : sideChat.title || '', tabKind: typeof tab.kind === 'string' ? tab.kind : null,
          durableRoute: copy(tab.durableRoute) ?? null, content: { kind: content.kind, sideChat, target: 'right' } };
      }
      return null;
    }

    function snapshot(scope, tabs, active, open) {
      const parent = parentOf(scope.value); if (!parent) return null;
      const serialized = tabs.map(serializeTab).filter(Boolean);
      const activeTab = serialized.find(tab => tab.tabId === active?.tabId);
      return { schema, parent, tabs: serialized, activeKey: activeTab?.key || null, open: Boolean(activeTab && open) };
    }

    function reportRecent(scope) {
      const recent = recentOf(scope?.value); if (!recent) return;
      const key = `${parentKey(recent)}\0${recent.pathname}\0${recent.search}`;
      if (key === lastRecentKey) return;
      lastRecentKey = key; Promise.resolve(options.onParentChange?.(recent)).catch(report);
    }

    async function restoreRecent(scope) {
      // A direct initial route can land on a thread without a sidebar click.
      // Once there, returning home means New Chat, never another cold start.
      if (parentOf(scope?.value)) resumeFinished = true;
      if (resumeFinished || !options.recentConversation) return false;
      if (!resumeDeadline) {
        resumeDeadline = Date.now() + 15000;
        options.onRecentTiming?.('sidebarLookupMs');
      }
      const row = findRecentRow(options.recentConversation.conversationId);
      if (!row) {
        expandMobileSidebarForResume();
        if (Date.now() < resumeDeadline) setTimeout(scheduleBind, 120);
        else resumeFinished = true;
        return false;
      }
      resumeFinished = true;
      options.onRecentTiming?.('sidebarNavigateMs');
      row.click(); status.resumed = true; scheduleBind(); return true;
    }

    function publish(scope, tabs, active, open, initial = false) {
      if (stopped || applying || current?.scope !== scope) return;
      reportRecent(scope);
      const state = snapshot(scope, tabs, active, open); if (!state) return;
      const hash = JSON.stringify(state); status.tabs = state.tabs.length; status.parent = state.parent;
      if (hash === lastHash) return;
      lastHash = hash;
      if (initial && !options.emitInitial) return;
      Promise.resolve(options.send?.(state)).catch(report);
    }

    function observe(scope, rt) {
      let first = true;
      unsubscribe = scope.watch(({ get }) => {
        const tabs = get(rt.panel.tabs$), active = get(rt.panel.activeTab$), open = get(rt.openSignal);
        const initial = first; first = false;
        queueMicrotask(() => publish(scope, tabs, active, open, initial));
      });
    }

    function applyNow(state, scope, rt, factory) {
      if (parentKey(state.parent) !== parentKey(parentOf(scope.value))) return false;
      applying = true;
      try {
        const local = scope.get(rt.panel.tabs$).map(tab => ({ tab, wire: serializeTab(tab) })).filter(item => item.wire);
        const localByKey = new Map(local.map(item => [item.wire.key, item]));
        const remoteKeys = new Set(state.tabs.map(tab => tab.key));
        for (const remote of state.tabs) {
          if (localByKey.has(remote.key)) continue;
          const content = copy(remote.content);
          if (remote.type === 'side-conversation') content.SideChatTab = factory.component;
          rt.panel.openTab(scope, factory.type, { id: remote.tabId, kind: remote.tabKind || undefined,
            title: remote.title, durableRoute: remote.durableRoute || undefined, props: { content }, target: 'right',
            revealAndFocus: false, preserveFocus: true, openedInBackground: true });
        }
        for (const item of local) if (!remoteKeys.has(item.wire.key)) rt.panel.closeTab(scope, item.tab.tabId, { recordCloseUndo: false });
        const refreshed = scope.get(rt.panel.tabs$).map(tab => ({ tab, wire: serializeTab(tab) })).filter(item => item.wire);
        const active = refreshed.find(item => item.wire.key === state.activeKey);
        if (active && state.open) rt.activateTab(scope, active.tab.tabId);
        else if (!state.open) {
          const localActive = serializeTab(scope.get(rt.panel.activeTab$));
          if (localActive) rt.hidePanel(scope);
        }
        const finalState = snapshot(scope, scope.get(rt.panel.tabs$), scope.get(rt.panel.activeTab$), scope.get(rt.openSignal));
        lastHash = finalState ? JSON.stringify(finalState) : JSON.stringify(state);
        status.tabs = finalState?.tabs.length || 0;
        return true;
      } finally { applying = false; }
    }

    async function applyPending(scope, rt) {
      if (stopped || current?.scope !== scope) return false;
      const key = parentKey(parentOf(scope.value));
      let state = pending.get(key);
      if (!state) return false;
      const localKeys = new Set(scope.get(rt.panel.tabs$).map(tab => serializeTab(tab)?.key));
      let factory;
      if (state.tabs.some(tab => !localKeys.has(tab.key))) {
        factory = await loadTabFactory(rt);
        if (stopped || current?.scope !== scope || parentKey(parentOf(scope.value)) !== key) return false;
        // A newer state may arrive while the optional chunks are loading.
        state = pending.get(key);
        if (!state) return false;
      }
      pending.delete(key);
      return applyNow(state, scope, rt, factory);
    }

    async function bind() {
      if (stopped) return;
      if (!officialUiReady()) return;
      try {
        const rt = await loadRuntime(), scope = findScope(rt.routeToken, true);
        const key = scope ? parentKey(parentOf(scope.value)) : '';
        if (!scope) return;
        if (!Array.isArray(scope.get(rt.panel.tabs$)) || typeof scope.get(rt.openSignal) !== 'boolean')
          throw new Error('Official thread panel signals are unavailable');
        if (current?.node === scope.node && current.key === key) {
          if (!await restoreRecent(scope) && current?.key === key) await applyPending(current.scope, rt);
          return;
        }
        unsubscribe?.(); unsubscribe = null;
        current = { scope, node: scope.node, key };
        status.bound = true; status.parent = parentOf(scope.value);
        if (await restoreRecent(scope)) return;
        reportRecent(scope);
        await applyPending(scope, rt).catch(report);
        if (stopped || current?.scope !== scope || current.key !== parentKey(parentOf(scope.value))) return;
        observe(scope, rt); initialBound = true;
      } catch (error) { report(error); }
    }

    function scheduleBind() {
      if (stopped || bindTimer) return;
      bindTimer = setTimeout(() => { bindTimer = null; void bind(); }, 80);
    }

    const observer = new MutationObserver(scheduleBind);
    const start = () => { if (stopped) return; observer.observe(document.body, { childList: true, subtree: true }); scheduleBind(); };
    if (document.body) start(); else addEventListener('DOMContentLoaded', start, { once: true });
    const interval = setInterval(() => {
      if (stopped) return;
      if (!runtime || !current?.node || !initialBound) { scheduleBind(); return; }
      const scope = findScope(runtime.routeToken, true), key = scope ? parentKey(parentOf(scope.value)) : '';
      if (!scope || scope.node !== current.node || key !== current.key) scheduleBind();
    }, 1500);

    return {
      cancelRecentRestore() { resumeFinished = true; },
      hasLocalThread(conversationId) {
        if (!officialUiReady()) return false;
        const active = parentOf(current?.scope?.value);
        if (active?.routeKind === 'local-thread' && active.conversationId === conversationId &&
            (active.hostId === null || active.hostId === 'local')) return true;
        return Boolean(findRecentRow(conversationId));
      },
      async apply(state) {
        if (!state?.parent) return false;
        const key = parentKey(state.parent); pending.set(key, state);
        if (!officialUiReady()) { scheduleBind(); return false; }
        try {
          const rt = await loadRuntime();
          if (!current?.scope || current.key !== key) { scheduleBind(); return false; }
          return await applyPending(current.scope, rt);
        } catch (error) { report(error); return false; }
      },
      inspect: () => ({ ...status, pending: pending.size }),
      stop() { stopped = true; clearInterval(interval); clearTimeout(bindTimer); observer.disconnect(); unsubscribe?.(); unsubscribe = null; current = null; },
    };
  };
})();
