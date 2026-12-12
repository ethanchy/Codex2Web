import test from 'node:test';
import assert from 'node:assert/strict';
import { preloadTags, startupPreloads } from '../src/startup-preloads.mjs';

test('startup preloads reuse existing resource URLs within the matching build and memory budget', () => {
  const script = 'assets/async/400187.2ef54b8a93.js';
  const style = 'assets/async/c3db79ed303e.css';
  const entries = new Map([
    ['webview/' + script, { size: 10 * 1024 * 1024 }],
    ['webview/' + style, { size: 2 * 1024 * 1024 }],
    ['webview/assets/async/992878.a005cf454b.js', { size: 5 * 1024 * 1024 }],
  ]);
  const archive = { entry: name => entries.get(name) };
  const files = startupPreloads('8fe9cbdf8719612fa139', archive);
  assert.deepEqual(files, [script, style]);
  assert.equal(preloadTags(files), `<link rel="preload" as="script" href="/${script}"><link rel="preload" as="style" href="/${style}">`);
  assert.deepEqual(startupPreloads('another-build', archive), []);
});

test('the updated Desktop build preloads its own measured JS and stylesheet only', () => {
  const files = ['assets/async/710843.f4148803f3.js', 'assets/async/1fb245946cf5.css',
    'assets/async/766965.5c9c8179e0.js', 'assets/async/938697.dc954367ad.js'];
  const archive = { entry: name => files.some(file => `webview/${file}` === name) && { size: 1024 } };
  assert.deepEqual(startupPreloads('81c9403b9a9f9becaeed', archive), files);
  assert.deepEqual(startupPreloads('8fe9cbdf8719612fa139', archive), []);
  assert.deepEqual(startupPreloads('unknown-build', archive), []);
  assert.deepEqual(startupPreloads('81c9403b9a9f9becaeed', { entry: name => name === `webview/${files[1]}` && { size: 1024 } }), [files[1]]);
});

test('26.1209 preloads all four measured assets within the original byte limit', () => {
  const entries = new Map([
    ['webview/assets/async/448563.6989a96064.js', 8827960],
    ['webview/assets/async/6b01a35fad9b.css', 1677833],
    ['webview/assets/async/897228.23e5da3446.js', 2487679],
    ['webview/assets/async/925098.bb78be93a0.js', 1850738],
  ]);
  const archive = { entry: name => entries.has(name) && { size: entries.get(name) } };
  assert.deepEqual(startupPreloads('04d37431e2ee593292e3', archive), [...entries.keys()].map(k => k.slice(8)));
  assert.deepEqual(startupPreloads('81c9403b9a9f9becaeed', archive), []);
});
