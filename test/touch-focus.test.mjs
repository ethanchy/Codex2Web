import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PROJECT_ROOT } from '../src/paths.mjs';

test('touch focus guard blocks automatic composer focus but preserves direct touch, keyboard and other inputs', async () => {
  let now = 100, touch = true, mutationCallback;
  const listeners = new Map();
  class FakeElement {
    constructor({ composer = false, action = false, navigation = false, label = '' } = {}) {
      this.composer = composer; this.action = action; this.navigation = navigation; this.label = label;
      this.focusCalls = 0; this.blurCalls = 0; this.ownerDocument = null; this.textContent = label;
    }
    matches(selector) {
      if (selector.includes('data-codex-composer')) return this.composer;
      if (selector.includes('data-app-shell-workspace-layout-toggle')) return false;
      return false;
    }
    closest(selector) {
      if (selector.includes('data-codex-composer')) return this.composer ? this : null;
      if (selector.startsWith('button,')) return this.action ? this : null;
      if (selector.includes('应用导航')) return this.navigation ? this : null;
      return null;
    }
    getAttribute(name) { return name === 'aria-label' ? this.label : null; }
    focus() { this.focusCalls++; this.ownerDocument.activeElement = this; }
    blur() { this.blurCalls++; this.ownerDocument.activeElement = this.ownerDocument.body; }
  }
  const body = new FakeElement(), composer = new FakeElement({ composer: true }), search = new FakeElement(), nav = new FakeElement({ action: true, navigation: true, label: '新建会话' });
  const document = {
    body, activeElement: body,
    querySelector: selector => selector.includes('data-codex-composer') ? composer : null,
    addEventListener(type, fn) { let set = listeners.get(type); if (!set) listeners.set(type, set = new Set()); set.add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type, event) { for (const fn of listeners.get(type) || []) fn(event); },
  };
  for (const element of [body, composer, search, nav]) element.ownerDocument = document;
  const context = vm.createContext({ document, Element: FakeElement, HTMLElement: FakeElement,
    MutationObserver: class { constructor(fn) { mutationCallback = fn; } observe() {} disconnect() {} },
    matchMedia: () => ({ get matches() { return touch; } }), performance: { now: () => now },
    queueMicrotask, addEventListener() {}, globalThis: null });
  context.globalThis = context;
  vm.runInContext(fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'touch-focus.js'), 'utf8'), context);

  composer.focus();
  assert.equal(composer.focusCalls, 0, 'initial programmatic focus is blocked');
  document.dispatch('pointerdown', { target: composer });
  composer.focus();
  assert.equal(composer.focusCalls, 1, 'direct touch intent permits focus');

  now = 3000;
  document.dispatch('pointerdown', { target: nav });
  assert.equal(composer.blurCalls, 1, 'navigation closes an already focused touch composer');
  composer.focus();
  assert.equal(composer.focusCalls, 1, 'navigation-triggered automatic focus is blocked');
  search.focus();
  assert.equal(search.focusCalls, 1, 'non-composer inputs are untouched');

  document.dispatch('keydown', { key: 'Tab', isComposing: false });
  composer.focus();
  assert.equal(composer.focusCalls, 2, 'external keyboard intent permits focus');
  touch = false; now = 6000; mutationCallback(); composer.focus();
  assert.equal(composer.focusCalls, 3, 'desktop pointer mode preserves official focus behavior');
  assert.ok(context.__C2W_TOUCH_FOCUS__.inspect().suppressions >= 2);
  context.__C2W_TOUCH_FOCUS__.stop();
});
