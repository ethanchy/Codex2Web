(() => {
  if (globalThis.__C2W_MOBILE_COMPOSER__) return;
  const editorSelector = '[data-codex-composer="true"][data-virtualkeyboard="true"][contenteditable="true"]';
  const rootSelector = '[data-codex-composer-root][data-composer-placement="thread"]';
  const touchMedia = matchMedia('(pointer: coarse) and (hover: none)');
  const compactMedia = matchMedia('(max-width: 1024px)');
  const records = new Set();
  let collapsed = false, gesture = null, observer = null, stopped = false;
  const touchMode = () => touchMedia.matches || Number(navigator.maxTouchPoints || 0) > 0 && compactMedia.matches;
  const text = (chinese, english) => (document.documentElement.lang || navigator.language || '').toLowerCase().startsWith('zh') ? chinese : english;

  function makeCapsule(root) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'codex2web-composer-capsule';
    const label = text('展开输入框', 'Expand composer'); button.setAttribute('aria-label', label); button.title = label;
    button.innerHTML = '<span aria-hidden="true" class="codex2web-composer-capsule-handle"></span><svg aria-hidden="true" viewBox="0 0 20 12"><path d="m4 9 6-6 6 6"/></svg>';
    button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); expand(); });
    root.after(button); return button;
  }
  function collapseRoot(root) {
    if (!root.isConnected || root.hasAttribute('data-c2w-composer-collapsed')) return;
    const host = root.closest('[data-mcp-app-scroll-host]');
    const capsule = makeCapsule(root);
    root.setAttribute('data-c2w-composer-collapsed', ''); host?.setAttribute('data-c2w-composer-collapsed-host', '');
    records.add({ root, host, capsule });
  }
  function syncRoots() {
    if (stopped) return;
    for (const record of [...records]) {
      if (record.root.isConnected && record.capsule.isConnected) continue;
      record.capsule.remove(); records.delete(record);
    }
    if (!collapsed || !touchMode()) return;
    for (const root of document.querySelectorAll(rootSelector)) collapseRoot(root);
  }
  function collapse(root) {
    if (!touchMode() || !root) return false;
    collapsed = true;
    document.activeElement instanceof HTMLElement && document.activeElement.blur();
    collapseRoot(root); syncRoots(); return true;
  }
  function expand() {
    collapsed = false;
    for (const record of [...records]) {
      record.root.removeAttribute('data-c2w-composer-collapsed'); record.capsule.remove();
      if (!record.host?.querySelector('[data-c2w-composer-collapsed]')) record.host?.removeAttribute('data-c2w-composer-collapsed-host');
      records.delete(record);
    }
  }
  function clearSwipe() {
    gesture?.root?.removeAttribute('data-c2w-composer-swiping');
    gesture?.root?.style.removeProperty('--c2w-composer-swipe-y'); gesture = null;
  }
  function touchById(list, id) {
    for (let index = 0; index < list.length; index++) if (list[index]?.identifier === id) return list[index];
    return null;
  }
  function touchStart(event) {
    if (!touchMode() || collapsed || event.touches.length !== 1) return;
    const editor = event.target instanceof Element ? event.target.closest(editorSelector) : null;
    const root = editor?.closest(rootSelector); if (!editor || !root) return;
    const selection = editor.ownerDocument.getSelection?.();
    if (selection && !selection.isCollapsed || editor.scrollTop > 1 || editor.parentElement?.scrollTop > 1) return;
    const touch = event.touches[0];
    gesture = { id: touch.identifier, root, startX: touch.clientX, startY: touch.clientY, lastY: touch.clientY, startedAt: performance.now(), dragging: false };
  }
  function touchMove(event) {
    if (!gesture) return;
    const touch = touchById(event.touches, gesture.id); if (!touch) return clearSwipe();
    const dx = touch.clientX - gesture.startX, dy = touch.clientY - gesture.startY;
    gesture.lastY = touch.clientY;
    if (dy < -8 || Math.abs(dx) > Math.max(18, dy * .9)) return clearSwipe();
    if (dy > 12 && dy > Math.abs(dx) * 1.2) {
      gesture.dragging = true; event.preventDefault();
      gesture.root.setAttribute('data-c2w-composer-swiping', '');
      gesture.root.style.setProperty('--c2w-composer-swipe-y', `${Math.min(22, dy * .28)}px`);
    }
  }
  function touchEnd(event) {
    if (!gesture) return;
    const current = gesture, touch = touchById(event.changedTouches, current.id);
    const dy = (touch?.clientY ?? current.lastY) - current.startY, duration = performance.now() - current.startedAt;
    clearSwipe();
    if (current.dragging && dy >= 52 && duration <= 1400) { event.preventDefault(); collapse(current.root); }
  }
  function mediaChanged() { if (!touchMode()) expand(); else syncRoots(); }
  function start() {
    if (stopped || observer) return;
    document.addEventListener('touchstart', touchStart, { capture: true, passive: true });
    document.addEventListener('touchmove', touchMove, { capture: true, passive: false });
    document.addEventListener('touchend', touchEnd, { capture: true, passive: false });
    document.addEventListener('touchcancel', clearSwipe, true);
    observer = new MutationObserver(syncRoots); observer.observe(document.body, { childList: true, subtree: true });
    touchMedia.addEventListener?.('change', mediaChanged); compactMedia.addEventListener?.('change', mediaChanged);
    syncRoots();
  }
  if (document.body) start(); else addEventListener('DOMContentLoaded', start, { once: true });

  globalThis.__C2W_MOBILE_COMPOSER__ = {
    collapse: () => { const editor = document.querySelector(editorSelector); return collapse(editor?.closest(rootSelector)); },
    expand,
    inspect: () => ({ active: touchMode(), collapsed, capsules: [...records].filter(record => record.capsule.isConnected).length }),
    stop() {
      if (stopped) return;
      stopped = true; clearSwipe(); expand(); observer?.disconnect(); observer = null;
      document.removeEventListener('touchstart', touchStart, true); document.removeEventListener('touchmove', touchMove, true);
      document.removeEventListener('touchend', touchEnd, true); document.removeEventListener('touchcancel', clearSwipe, true);
      touchMedia.removeEventListener?.('change', mediaChanged); compactMedia.removeEventListener?.('change', mediaChanged);
    },
  };
})();
