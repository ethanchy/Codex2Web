(() => {
  if (globalThis.__C2W_MOBILE_COMPOSER__) return;
  const editorSelector = '[data-codex-composer="true"][data-virtualkeyboard="true"][contenteditable="true"]';
  const composerRootSelector = '[data-codex-composer-root]';
  const rootSelector = `${composerRootSelector}[data-composer-placement="thread"]`;
  const inputAreaSelector = '[data-composer-input-layout],[data-rich-text-layout]';
  const predictionSelector = '[data-cumberbatch] .cumberbatch-content';
  const controlSelector = 'button,a,input,select,textarea,[role="button"],[role="menuitem"],[role="option"]';
  const maxTapMs = 300, doubleTapMs = 350, maxTouchTravel = 12, maxTapSeparation = 30;
  const touchMedia = matchMedia('(pointer: coarse) and (hover: none)');
  const compactMedia = matchMedia('(max-width: 1024px)');
  const records = new Set();
  let collapsed = false, gesture = null, observer = null, stopped = false;
  let suggestionTouch = null, previousTap = null;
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

  function predictionAt(target) {
    if (!(target instanceof Element) || target.closest(controlSelector)) return null;
    const root = target.closest(composerRootSelector);
    if (!root || root.hasAttribute('data-c2w-composer-collapsed') || root.closest('[data-app-shell-active-page="false"]')) return null;
    const editor = target.closest(editorSelector) || target.closest(inputAreaSelector)?.querySelector(editorSelector);
    if (!editor || editor.closest(composerRootSelector) !== root) return null;
    const hint = editor.querySelector(predictionSelector);
    const text = hint?.textContent?.trim();
    return text && hint.getClientRects().length && getComputedStyle(hint).visibility === 'visible' ? { editor, text } : null;
  }

  const nearTouch = (tap, touch, distance) => touch && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) <= distance;
  function clearSuggestionTaps() { suggestionTouch = null; previousTap = null; }
  function startSuggestionTap(event) {
    const prediction = event.touches.length === 1 ? predictionAt(event.target) : null;
    if (!prediction) { clearSuggestionTaps(); return; }
    const touch = event.touches[0];
    suggestionTouch = { ...prediction, id: touch.identifier, x: touch.clientX, y: touch.clientY, at: performance.now() };
  }
  function finishSuggestionTap(event) {
    const started = suggestionTouch;
    suggestionTouch = null;
    if (!started) return;
    const touch = touchById(event.changedTouches, started.id), now = performance.now();
    if (event.defaultPrevented || event.touches.length || !nearTouch(started, touch, maxTouchTravel) || now - started.at > maxTapMs) {
      clearSuggestionTaps(); return;
    }
    const prediction = predictionAt(event.target);
    if (prediction?.editor !== started.editor || prediction.text !== started.text) { clearSuggestionTaps(); return; }
    const last = previousTap;
    previousTap = { ...prediction, x: touch.clientX, y: touch.clientY, at: now };
    if (last?.editor !== prediction.editor || last.text !== prediction.text || now - last.at > doubleTapMs || !nearTouch(last, touch, maxTapSeparation)) return;
    previousTap = null;
    if (document.getSelection?.()?.isCollapsed === false) return;

    // Invoke the prediction editor's regular Tab command, which only edits the draft.
    const keyboardEvent = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true });
    if (!prediction.editor.dispatchEvent(keyboardEvent) && event.cancelable) event.preventDefault();
  }
  function cancelTouch() { clearSwipe(); clearSuggestionTaps(); }
  function touchStart(event) {
    startSuggestionTap(event);
    if (!touchMode() || collapsed || event.touches.length !== 1) return;
    const editor = event.target instanceof Element ? event.target.closest(editorSelector) : null;
    const root = editor?.closest(rootSelector); if (!editor || !root) return;
    const selection = editor.ownerDocument.getSelection?.();
    if (selection && !selection.isCollapsed || editor.scrollTop > 1 || editor.parentElement?.scrollTop > 1) return;
    const touch = event.touches[0];
    gesture = { id: touch.identifier, root, startX: touch.clientX, startY: touch.clientY, lastY: touch.clientY, startedAt: performance.now(), dragging: false };
  }
  function touchMove(event) {
    if (suggestionTouch && (event.touches.length !== 1 || !nearTouch(suggestionTouch, touchById(event.touches, suggestionTouch.id), maxTouchTravel))) clearSuggestionTaps();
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
    finishSuggestionTap(event);
    if (!gesture) return;
    const current = gesture, touch = touchById(event.changedTouches, current.id);
    const dy = (touch?.clientY ?? current.lastY) - current.startY, duration = performance.now() - current.startedAt;
    clearSwipe();
    if (current.dragging && dy >= 52 && duration <= 1400) { event.preventDefault(); collapse(current.root); }
  }
  // Leave native keyboard resizing/panning enabled. Some standalone windows
  // only resize the visual viewport; others expose actual keyboard geometry.
  function installKeyboardFit() {
    const viewport = globalThis.visualViewport;
    const keyboard = navigator.virtualKeyboard;
    if (!viewport && !keyboard) return;
    const html = document.documentElement;
    const events = new AbortController();
    const options = { signal: events.signal, passive: true };
    let owner, frame, settle, hold;
    function reset() {
      if (!owner) return;
      owner = null;
      html.removeAttribute('data-c2w-keyboard-fit');
      html.style.removeProperty('--c2w-keyboard-bottom');
    }
    function measure() {
      frame = 0;
      if (hold) return;
      const editor = document.activeElement;
      if (document.hidden || !touchMode() || !editor?.matches?.(editorSelector) ||
          Math.abs((viewport?.scale || 1) - 1) > 0.02) return reset();
      const composer = editor.closest(composerRootSelector);
      if (!composer || composer.hasAttribute('data-c2w-composer-collapsed')) return reset();
      const box = composer.getBoundingClientRect();
      if (!box.width || !box.height) return reset();

      // These coordinates share the layout viewport origin. A browser that
      // has already resized or scrolled to reveal the editor owes no inset.
      const height = html.clientHeight;
      let bottom = height;
      if (viewport?.height > 0 && height - viewport.height >= Math.max(90, Math.min(140, height * 0.15))) {
        bottom = Math.min(bottom, viewport.height + Math.max(0, viewport.offsetTop || 0));
      }
      const rect = keyboard?.boundingRect;
      if (rect?.height > 0 && rect.width > 0) {
        const top = rect.top ?? rect.y, left = rect.left ?? rect.x;
        if (top > 0 && top + rect.height > box.top && left < box.right && left + rect.width > box.left) {
          bottom = Math.min(bottom, top);
        }
      }
      // Don't re-test the already lifted box as if the keyboard had closed.
      if (bottom >= height - 1 || (composer !== owner && box.bottom <= bottom + 1)) return reset();
      owner = composer;
      html.style.setProperty('--c2w-keyboard-bottom', Math.floor(bottom) + 'px');
      html.toggleAttribute('data-c2w-keyboard-fit', true);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    function refresh() {
      schedule();
      clearTimeout(settle);
      settle = setTimeout(schedule, 260);
    }
    function release() {
      if (!hold) return;
      clearTimeout(hold); hold = null; refresh();
    }
    function clear() {
      clearTimeout(hold); hold = null;
      clearTimeout(settle); cancelAnimationFrame(frame); frame = 0;
      reset();
    }
    // On touch, a button press may blur the editor before click. Hold the
    // layout until dispatch so the send button can't move out from under it.
    document.addEventListener('pointerdown', event => {
      if (!owner || !owner.contains(event.target) || !event.target.closest?.('button,[role="button"]')) return;
      clearTimeout(hold); hold = setTimeout(release, 700);
    }, { ...options, capture: true });
    for (const event of ['click', 'pointercancel']) document.addEventListener(event, release, { ...options, capture: true });
    for (const event of ['focusin', 'focusout', 'visibilitychange']) document.addEventListener(event, refresh, options);
    for (const event of ['resize', 'pageshow', 'orientationchange']) addEventListener(event, refresh, options);
    addEventListener('pagehide', clear, options);
    viewport?.addEventListener('resize', refresh, options);
    viewport?.addEventListener('scroll', schedule, options);
    keyboard?.addEventListener('geometrychange', refresh, options);
    schedule();
    return { check() { if (owner && !owner.isConnected) reset(); }, stop() { events.abort(); clear(); } };
  }
  let keyboardFit;
  function mediaChanged() { if (!touchMode()) expand(); else syncRoots(); }
  function start() {
    if (stopped || observer) return;
    document.addEventListener('touchstart', touchStart, { capture: true, passive: true });
    document.addEventListener('touchmove', touchMove, { capture: true, passive: false });
    document.addEventListener('touchend', touchEnd, { capture: true, passive: false });
    document.addEventListener('touchcancel', cancelTouch, true);
    keyboardFit = installKeyboardFit();
    observer = new MutationObserver(() => { keyboardFit?.check(); syncRoots(); });
    observer.observe(document.body, { childList: true, subtree: true });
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
      stopped = true; cancelTouch(); expand(); observer?.disconnect(); observer = null;
      keyboardFit?.stop();
      document.removeEventListener('touchstart', touchStart, true); document.removeEventListener('touchmove', touchMove, true);
      document.removeEventListener('touchend', touchEnd, true); document.removeEventListener('touchcancel', cancelTouch, true);
      touchMedia.removeEventListener?.('change', mediaChanged); compactMedia.removeEventListener?.('change', mediaChanged);
    },
  };
})();
