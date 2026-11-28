import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PROJECT_ROOT } from '../src/paths.mjs';

test('touch focus guard blocks automatic text entry focus but preserves direct touch, keyboard and desktop input', async () => {
  let now = 100, coarse = false, compact = true, mutationCallback;
  const timers = [];
  const navigator = { maxTouchPoints: 5 };
  const listeners = new Map();
  class FakeElement {
    constructor({ composer = false, composerRoot = false, textInput = false, action = false, navigation = false, label = '', className = '' } = {}) {
      this.composer = composer; this.textInput = textInput; this.action = action; this.navigation = navigation; this.label = label;
      this.composerRoot = composerRoot; this.className = className; this.focusCalls = 0; this.blurCalls = 0; this.ownerDocument = null; this.textContent = label; this.parentElement = null;
    }
    matches(selector) {
      if (this.composer && selector.includes('data-codex-composer')) return true;
      if (this.composerRoot && selector.includes('data-codex-composer-root')) return true;
      if (this.textInput && selector.includes('input')) return true;
      if (selector.includes('data-app-shell-workspace-layout-toggle')) return false;
      return false;
    }
    closest(selector) {
      for (let element = this; element; element = element.parentElement) {
        if ((element.composer && selector.includes('data-codex-composer')) || element.textInput && selector.includes('input') || element.composerRoot && selector.includes('data-codex-composer-root')) return element;
        if (selector.startsWith('button,') && element.action) return element;
        if (selector.includes('应用导航') && element.navigation) return element;
      }
      return null;
    }
    getAttribute(name) { return name === 'aria-label' ? this.label : null; }
    hasAttribute(name) { return name === 'data-composer-navigation-target' ? false : false; }
    focus() { this.focusCalls++; this.ownerDocument.activeElement = this; }
    blur() { this.blurCalls++; this.ownerDocument.activeElement = this.ownerDocument.body; }
  }
  const body = new FakeElement(), composerRoot = new FakeElement({ composerRoot: true }), composer = new FakeElement({ composer: true }),
    send = new FakeElement({ action: true, label: '发送', className: 'size-token-button-composer bg-composer-primary' }),
    search = new FakeElement({ textInput: true }), nav = new FakeElement({ action: true, navigation: true, label: '新建会话' });
  composer.parentElement = composerRoot; send.parentElement = composerRoot;
  const document = {
    body, activeElement: body,
    querySelector: selector => selector.includes('data-codex-composer') ? composer : null,
    querySelectorAll: () => [composer, search],
    addEventListener(type, fn) { let set = listeners.get(type); if (!set) listeners.set(type, set = new Set()); set.add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type, event) { for (const fn of listeners.get(type) || []) fn(event); },
  };
  for (const element of [body, composerRoot, composer, send, search, nav]) element.ownerDocument = document;
  const context = vm.createContext({ document, Element: FakeElement, HTMLElement: FakeElement,
    MutationObserver: class { constructor(fn) { mutationCallback = fn; } observe() {} disconnect() {} },
    matchMedia: query => ({ get matches() { return query.includes('max-width') ? compact : coarse; } }), navigator, performance: { now: () => now },
    queueMicrotask, setTimeout: fn => (timers.push(fn), timers.length), addEventListener() {}, globalThis: null });
  context.globalThis = context;
  vm.runInContext(fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'touch-focus.js'), 'utf8'), context);

  composer.focus();
  assert.equal(composer.focusCalls, 0, 'initial programmatic focus is blocked');
  document.dispatch('pointerdown', { target: composer });
  composer.focus();
  assert.equal(composer.focusCalls, 1, 'direct touch intent permits focus');

  now = 220;
  document.dispatch('pointerdown', { target: send });
  assert.equal(composer.blurCalls, 0, 'pointerdown must not move the button before its click is delivered');
  composer.focus();
  assert.equal(composer.focusCalls, 1, 'send completion cannot refocus the composer');
  let sent = 0; document.addEventListener('click', () => { sent++; });
  document.dispatch('click', { target: send });
  assert.equal(sent, 1, 'the first click reaches the official send handler');
  assert.equal(composer.blurCalls, 0, 'blur waits until click propagation finishes');
  for (const timer of timers.splice(0)) timer();
  assert.equal(composer.blurCalls, 1, 'composer blurs after the send click is delivered');
  document.dispatch('pointerdown', { target: composer }); composer.focus();
  assert.equal(composer.focusCalls, 2, 'the next direct composer touch still focuses');

  now = 3000;
  document.dispatch('pointerdown', { target: nav });
  assert.equal(composer.blurCalls, 2, 'navigation closes an already focused touch composer');
  composer.focus();
  assert.equal(composer.focusCalls, 2, 'navigation-triggered composer focus is blocked');
  search.focus();
  assert.equal(search.focusCalls, 0, 'navigation-triggered sidebar search focus is blocked');
  document.dispatch('pointerdown', { target: search });
  search.focus();
  assert.equal(search.focusCalls, 1, 'directly touching the sidebar search permits focus');

  document.dispatch('keydown', { key: 'Tab', isComposing: false });
  composer.focus();
  assert.equal(composer.focusCalls, 3, 'external keyboard intent permits focus');
  compact = false; navigator.maxTouchPoints = 0; now = 6000; mutationCallback(); composer.focus();
  assert.equal(composer.focusCalls, 4, 'desktop pointer mode preserves official focus behavior');
  assert.ok(context.__C2W_TOUCH_FOCUS__.inspect().suppressions >= 3);
  context.__C2W_TOUCH_FOCUS__.stop();
});
