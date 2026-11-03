import test from 'node:test';
import assert from 'node:assert/strict';
import { extractStartupIcon } from '../src/icon.mjs';

test('favicon reuses only the App startup geometry and falls back when unavailable', () => {
  assert.equal(extractStartupIcon('<html><svg><path d="M0 0Z"/></svg></html>'), null);
  const icon = extractStartupIcon('<svg class="startup-loader__base" viewBox="0 0 21 21" onload="evil()"><script>evil()</script><path d="M0 0L21 21Z" onclick="evil()"/></svg>').toString();
  assert.match(icon, /viewBox="0 0 21 21"/);
  assert.match(icon, /d="M0 0L21 21Z"/);
  assert.match(icon, /prefers-color-scheme:dark/);
  assert.doesNotMatch(icon, /evil|script|onload|onclick/);
});
