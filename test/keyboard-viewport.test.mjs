import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/mobile-composer.js', import.meta.url), 'utf8');

function fixture({ touch = true, visual = true, keyboard = true } = {}) {
  const callbacks = new Map(), timers = new Map();
  let id = 0;
  const viewport = Object.assign(new EventTarget(), { height: 820, offsetTop: 0, scale: 1 });
  const vk = Object.assign(new EventTarget(), { boundingRect: { height: 0 }, overlaysContent: false });
  const style = { setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; } };
  const html = { style, clientHeight: 820, toggleAttribute() {}, removeAttribute() {} };
  const bottom = () => parseFloat(style['--c2w-keyboard-bottom']) || html.clientHeight;
  const composer = {
    isConnected: true, hasAttribute: () => false, closest: () => null, contains: () => true,
    getBoundingClientRect: () => ({ top: bottom() - 114, bottom: bottom() - 16, left: 10, right: 390, width: 380, height: 98 }),
  };
  const editor = { matches: selector => selector.includes('data-codex-composer='), closest: () => composer };
  const document = Object.assign(new EventTarget(), { documentElement: html, body: {}, activeElement: editor, hidden: false });
  const media = Object.assign(new EventTarget(), { matches: touch });
  const win = new EventTarget();
  const ctx = vm.createContext({ window: win, document, AbortController, performance,
    visualViewport: visual ? viewport : undefined, navigator: { maxTouchPoints: touch ? 5 : 0, virtualKeyboard: keyboard ? vk : undefined },
    matchMedia: () => media, MutationObserver: class { observe() {} disconnect() {} },
    addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win),
    requestAnimationFrame(fn) { callbacks.set(++id, fn); return id; }, cancelAnimationFrame: n => callbacks.delete(n),
    setTimeout(fn) { timers.set(++id, fn); return id; }, clearTimeout: n => timers.delete(n) });
  win.visualViewport = ctx.visualViewport;
  vm.runInContext(source, ctx);
  function frame(target = viewport, type = 'resize') {
    target.dispatchEvent(new Event(type));
    const todo = [...callbacks.values()]; callbacks.clear();
    for (const fn of todo) fn();
    return style['--c2w-keyboard-bottom'];
  }
  return { frame, composer, html, viewport, vk, document, win, stop: () => ctx.__C2W_MOBILE_COMPOSER__.stop() };
}

test('only the residual obstruction is compensated, and repeated events do not oscillate', () => {
  const f = fixture();
  f.viewport.height = 502;
  assert.equal(f.frame(), '502px');
  assert.equal(f.frame(), '502px');
  f.viewport.offsetTop = 120;
  assert.equal(f.frame(f.viewport, 'scroll'), '622px');
  f.viewport.offsetTop = 318;
  assert.equal(f.frame(f.viewport, 'scroll'), undefined, 'native pan already reveals the composer');
  f.viewport.offsetTop = 0;
  assert.equal(f.frame(), '502px');
  f.html.clientHeight = 502;
  assert.equal(f.frame(f.win), undefined, 'native resize takes over during the animation');
  f.html.clientHeight = 820;
  f.composer.getBoundingClientRect = () => ({ bottom: 486, top: 388, width: 380, height: 98 });
  assert.equal(f.frame(), undefined, 'a composer already moved by the browser must stay put');
  f.stop();
});

test('keyboard bounds are passive and never added to a visual viewport inset', () => {
  const f = fixture();
  f.vk.boundingRect = { x: 0, y: 502, width: 400, height: 318 };
  assert.equal(f.frame(f.vk, 'geometrychange'), '502px');
  f.viewport.height = 502;
  assert.equal(f.frame(), '502px');
  f.vk.boundingRect = { x: 0, y: 480, width: 400, height: 340 };
  assert.equal(f.frame(f.vk, 'geometrychange'), '480px');
  f.viewport.height = 820;
  f.vk.boundingRect = { height: 0 };
  assert.equal(f.frame(f.vk, 'geometrychange'), undefined);
  f.vk.boundingRect = { x: 420, y: 480, width: 65, height: 340 };
  assert.equal(f.frame(f.vk, 'geometrychange'), undefined);
  assert.equal(f.vk.overlaysContent, false);
  f.stop();
});

test('zoom, browser tools, non-composer focus, desktop and cleanup do not move the app', () => {
  const f = fixture({ keyboard: false });
  f.viewport.height = 760;
  assert.equal(f.frame(), undefined);
  f.viewport.height = 500;
  f.viewport.scale = 1.6;
  assert.equal(f.frame(), undefined);
  f.viewport.scale = 1;
  assert.equal(f.frame(), '500px');
  f.document.activeElement = f.document.body;
  assert.equal(f.frame(f.document, 'focusout'), undefined);
  f.stop();
  const desktop = fixture({ touch: false });
  desktop.viewport.height = 500;
  assert.equal(desktop.frame(), undefined);
  desktop.stop();
  const overlay = fixture({ visual: false });
  overlay.vk.boundingRect = { x: 0, y: 502, width: 400, height: 318 };
  assert.equal(overlay.frame(overlay.vk, 'geometrychange'), '502px');
  overlay.stop();
  assert.equal(overlay.frame(overlay.vk, 'geometrychange'), undefined);
});
