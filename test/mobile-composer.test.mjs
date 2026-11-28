import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PROJECT_ROOT } from '../src/paths.mjs';

test('downward touch gesture collapses the composer without destroying it and the capsule restores it', () => {
  let now = 0, mutationCallback, createdButton;
  const listeners = new Map();
  class FakeStyle { setProperty(name, value) { this[name] = value; } removeProperty(name) { delete this[name]; } }
  class FakeElement {
    constructor(kind) { this.kind = kind; this.attributes = new Map(); this.isConnected = true; this.style = new FakeStyle(); this.scrollTop = 0; this.handlers = new Map(); this.parentElement = null; }
    matches(selector) {
      if (selector.includes('data-codex-composer-root')) return this.kind === 'root';
      if (selector.includes('data-codex-composer')) return this.kind === 'editor';
      return false;
    }
    closest(selector) { for (let element = this; element; element = element.parentElement) if (element.matches(selector) || selector.includes('data-mcp-app-scroll-host') && element.kind === 'host') return element; return null; }
    setAttribute(name, value = '') { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    hasAttribute(name) { return this.attributes.has(name); }
    querySelector(selector) { return selector.includes('data-c2w-composer-collapsed') && root.hasAttribute('data-c2w-composer-collapsed') ? root : null; }
    after(element) { element.parentElement = this.parentElement; element.isConnected = true; createdButton = element; }
    addEventListener(type, fn) { this.handlers.set(type, fn); }
    dispatch(type, event = {}) { this.handlers.get(type)?.({ preventDefault() {}, stopPropagation() {}, ...event }); }
    remove() { this.isConnected = false; }
    blur() { this.blurred = true; document.activeElement = document.body; }
  }
  const body = new FakeElement('body'), host = new FakeElement('host'), wrapper = new FakeElement('wrapper'), root = new FakeElement('root'), editor = new FakeElement('editor');
  host.parentElement = body; wrapper.parentElement = host; root.parentElement = wrapper; editor.parentElement = root;
  const document = {
    body, activeElement: editor, documentElement: { lang: 'zh-CN' },
    getSelection: () => ({ isCollapsed: true }),
    querySelector: selector => selector.includes('data-codex-composer') ? editor : null,
    querySelectorAll: selector => selector.includes('data-codex-composer-root') ? [root] : [],
    createElement: () => new FakeElement('button'),
    addEventListener(type, fn) { let set = listeners.get(type); if (!set) listeners.set(type, set = new Set()); set.add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type, event) { for (const fn of listeners.get(type) || []) fn(event); },
  };
  for (const element of [body, host, wrapper, root, editor]) element.ownerDocument = document;
  const media = { matches: true, addEventListener() {}, removeEventListener() {} };
  const context = vm.createContext({ document, Element: FakeElement, HTMLElement: FakeElement, navigator: { maxTouchPoints: 5, language: 'zh-CN' },
    matchMedia: () => media, MutationObserver: class { constructor(fn) { mutationCallback = fn; } observe() {} disconnect() {} },
    performance: { now: () => now }, addEventListener() {}, globalThis: null });
  context.globalThis = context;
  vm.runInContext(fs.readFileSync(path.join(PROJECT_ROOT, 'web', 'mobile-composer.js'), 'utf8'), context);

  const touch = (identifier, x, y) => ({ identifier, clientX: x, clientY: y });
  let prevented = 0;
  document.dispatch('touchstart', { target: editor, touches: [touch(1, 50, 100)] });
  now = 240; document.dispatch('touchmove', { touches: [touch(1, 52, 170)], preventDefault() { prevented++; } });
  document.dispatch('touchend', { changedTouches: [touch(1, 52, 170)], preventDefault() { prevented++; } });
  assert.equal(context.__C2W_MOBILE_COMPOSER__.inspect().collapsed, true);
  assert.equal(root.hasAttribute('data-c2w-composer-collapsed'), true);
  assert.equal(host.hasAttribute('data-c2w-composer-collapsed-host'), true);
  assert.equal(editor.blurred, true);
  assert.ok(prevented >= 2);
  assert.equal(createdButton.getAttribute('aria-label'), '展开输入框');
  createdButton.dispatch('click');
  assert.equal(context.__C2W_MOBILE_COMPOSER__.inspect().collapsed, false);
  assert.equal(root.hasAttribute('data-c2w-composer-collapsed'), false);
  assert.equal(host.hasAttribute('data-c2w-composer-collapsed-host'), false);

  mutationCallback();
  context.__C2W_MOBILE_COMPOSER__.stop();
});
