(() => {
  if (globalThis.__C2W_TOUCH_FOCUS__) return;
  const composerSelector = '[data-codex-composer="true"][data-virtualkeyboard="true"][contenteditable="true"]';
  const composerSurfaceSelector = '[data-composer-input-layout],[data-rich-text-layout]';
  const touchMedia = matchMedia('(pointer: coarse) and (hover: none)');
  const compactMedia = matchMedia('(max-width: 1024px)');
  const textEntrySelector = `${composerSelector},textarea,input:not([type]),input[type="text"],input[type="search"],input[type="url"],input[type="email"],input[type="tel"],input[type="number"],input[type="password"],[contenteditable="true"][role="textbox"],[role="searchbox"]`;
  const focusDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'focus');
  const nativeFocus = focusDescriptor?.value || HTMLElement.prototype.focus;
  let suppressUntil = Number.POSITIVE_INFINITY, allowUntil = 0, stopped = false;
  let suppressions = 0, observer = null, targetCount = 0;
  const seenTargets = new WeakSet();
  const clock = () => performance.now();
  const touchMode = () => touchMedia.matches || Number(navigator.maxTouchPoints || 0) > 0 && compactMedia.matches;
  const isTextEntry = element => element instanceof HTMLElement && element.matches(textEntrySelector);
  const closestTextEntry = element => element instanceof Element ? element.closest(textEntrySelector) : null;

  function arm(milliseconds = 1600) {
    if (!touchMode()) return;
    if (suppressUntil !== Number.POSITIVE_INFINITY) suppressUntil = Math.max(suppressUntil, clock() + milliseconds);
  }
  function block(milliseconds = 2400) {
    if (!touchMode()) return;
    allowUntil = 0;
    if (suppressUntil !== Number.POSITIVE_INFINITY) suppressUntil = Math.max(suppressUntil, clock() + milliseconds);
  }
  function allow(milliseconds = 1400) { allowUntil = Math.max(allowUntil, clock() + milliseconds); }
  function shouldSuppress(element) {
    const now = clock();
    return touchMode() && isTextEntry(element) && now < suppressUntil && now >= allowUntil;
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
  function isPrimaryComposerAction(target) {
    const action = target instanceof Element ? target.closest('button,[role="button"]') : null;
    if (!action?.closest('[data-codex-composer-root]') || action.hasAttribute('data-composer-navigation-target')) return false;
    const classes = String(action.className || '');
    return /\bsize-token-button-composer\b/.test(classes) && /\bbg-composer-primary\b/.test(classes) || /^(?:发送|Send|停止|Stop)$/i.test(actionLabel(action));
  }
  function pointerDown(event) {
    if (!touchMode()) return;
    if (closestTextEntry(event.target) || event.target instanceof Element && event.target.closest(composerSurfaceSelector)) { allow(); return; }
    const active = document.activeElement;
    if (isPrimaryComposerAction(event.target)) {
      block(4000);
      return;
    }
    if (isNavigationAction(event.target)) {
      block(2400);
      if (isTextEntry(active)) active.blur();
    } else if (!isTextEntry(active)) arm();
  }
  function primaryActionClick(event) {
    if (!touchMode() || !isPrimaryComposerAction(event.target)) return;
    block(4000);
    const active = document.activeElement;
    if (!isTextEntry(active)) return;
    setTimeout(() => { if (!stopped && document.activeElement === active) active.blur(); }, 0);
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
  function scanFocusTargets() {
    if (stopped) return;
    let added = false;
    for (const target of document.querySelectorAll(textEntrySelector)) {
      if (seenTargets.has(target)) continue;
      seenTargets.add(target); targetCount++; added = true;
    }
    if (!added) return;
    if (suppressUntil === Number.POSITIVE_INFINITY) suppressUntil = clock() + 2200;
    else arm(2000);
  }
  function start() {
    if (stopped || observer) return;
    document.addEventListener('pointerdown', pointerDown, true);
    document.addEventListener('click', primaryActionClick, true);
    document.addEventListener('keydown', keyDown, true);
    document.addEventListener('focusin', focusIn, true);
    observer = new MutationObserver(scanFocusTargets);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['contenteditable', 'data-codex-composer', 'data-virtualkeyboard', 'role', 'type'] });
    scanFocusTargets();
  }
  if (document.body) start(); else addEventListener('DOMContentLoaded', start, { once: true });

  globalThis.__C2W_TOUCH_FOCUS__ = {
    inspect: () => ({ active: touchMode(), allowUntil, composer: Boolean(document.querySelector(composerSelector)), suppressions, suppressUntil, targets: targetCount }),
    stop() {
      if (stopped) return;
      stopped = true; observer?.disconnect(); observer = null;
      document.removeEventListener('pointerdown', pointerDown, true);
      document.removeEventListener('click', primaryActionClick, true);
      document.removeEventListener('keydown', keyDown, true);
      document.removeEventListener('focusin', focusIn, true);
      if (HTMLElement.prototype.focus === guardedFocus) Object.defineProperty(HTMLElement.prototype, 'focus', { ...focusDescriptor, value: nativeFocus });
    },
  };
})();
