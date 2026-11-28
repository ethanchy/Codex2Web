(() => {
  if (globalThis.__C2W_TOUCH_FOCUS__) return;
  const composerSelector = '[data-codex-composer="true"][data-virtualkeyboard="true"][contenteditable="true"]';
  const composerSurfaceSelector = '[data-composer-input-layout],[data-rich-text-layout]';
  const touchMedia = matchMedia('(pointer: coarse) and (hover: none)');
  const focusDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'focus');
  const nativeFocus = focusDescriptor?.value || HTMLElement.prototype.focus;
  let suppressUntil = Number.POSITIVE_INFINITY, allowUntil = 0, lastComposer = null, stopped = false;
  let suppressions = 0, observer = null;
  const clock = () => performance.now();
  const touchMode = () => touchMedia.matches;
  const isComposer = element => element instanceof HTMLElement && element.matches(composerSelector);
  const closestComposer = element => element instanceof Element ? element.closest(composerSelector) : null;

  function arm(milliseconds = 1600) {
    if (!touchMode()) return;
    if (suppressUntil !== Number.POSITIVE_INFINITY) suppressUntil = Math.max(suppressUntil, clock() + milliseconds);
  }
  function allow(milliseconds = 1400) { allowUntil = Math.max(allowUntil, clock() + milliseconds); }
  function shouldSuppress(element) {
    const now = clock();
    return touchMode() && isComposer(element) && now < suppressUntil && now >= allowUntil;
  }
  function guardedFocus(...args) {
    if (shouldSuppress(this)) { suppressions++; return; }
    return Reflect.apply(nativeFocus, this, args);
  }
  Object.defineProperty(HTMLElement.prototype, 'focus', { ...focusDescriptor, configurable: true, value: guardedFocus });

  function actionLabel(element) {
    return String(element?.getAttribute?.('aria-label') || element?.getAttribute?.('title') || element?.textContent || '').trim();
  }
  function isNavigationAction(target) {
    const action = target instanceof Element ? target.closest('button,a,[role="button"],[role="link"],[role="tab"]') : null;
    if (!action) return false;
    if (action.matches('[data-app-shell-workspace-layout-toggle],[data-c2w-sidebar-toggle]')) return true;
    if (action.closest('[aria-label="应用导航"],[aria-label="App navigation"]')) return true;
    return /(?:侧边栏|side\s*bar|侧边聊天|side\s*chat|新建.{0,4}(?:会话|聊天)|new\s+(?:chat|thread))/i.test(actionLabel(action));
  }
  function pointerDown(event) {
    if (!touchMode()) return;
    if (closestComposer(event.target) || event.target instanceof Element && event.target.closest(composerSurfaceSelector)) { allow(); return; }
    const active = document.activeElement;
    if (isNavigationAction(event.target)) {
      arm(2400);
      if (isComposer(active)) active.blur();
    } else if (!isComposer(active)) arm();
  }
  function keyDown(event) {
    if (!touchMode() || event.isComposing || ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    allow(1800);
  }
  function focusIn(event) {
    const target = event.target;
    if (!shouldSuppress(target)) return;
    queueMicrotask(() => {
      if (!stopped && document.activeElement === target && shouldSuppress(target)) { suppressions++; target.blur(); }
    });
  }
  function scanComposer() {
    if (stopped) return;
    const composer = document.querySelector(composerSelector);
    if (composer === lastComposer) return;
    lastComposer = composer;
    if (!composer) return;
    if (suppressUntil === Number.POSITIVE_INFINITY) suppressUntil = clock() + 2200;
    else arm(2000);
  }
  function start() {
    if (stopped || observer) return;
    document.addEventListener('pointerdown', pointerDown, true);
    document.addEventListener('keydown', keyDown, true);
    document.addEventListener('focusin', focusIn, true);
    observer = new MutationObserver(scanComposer);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['contenteditable', 'data-codex-composer', 'data-virtualkeyboard'] });
    scanComposer();
  }
  if (document.body) start(); else addEventListener('DOMContentLoaded', start, { once: true });

  globalThis.__C2W_TOUCH_FOCUS__ = {
    inspect: () => ({ active: touchMode(), allowUntil, composer: Boolean(lastComposer), suppressions, suppressUntil }),
    stop() {
      if (stopped) return;
      stopped = true; observer?.disconnect(); observer = null;
      document.removeEventListener('pointerdown', pointerDown, true);
      document.removeEventListener('keydown', keyDown, true);
      document.removeEventListener('focusin', focusIn, true);
      if (HTMLElement.prototype.focus === guardedFocus) Object.defineProperty(HTMLElement.prototype, 'focus', { ...focusDescriptor, value: nativeFocus });
    },
  };
})();
