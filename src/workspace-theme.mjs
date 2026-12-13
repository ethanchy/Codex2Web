// Desktop 26.1209.22210: the workspace moved its system appearance out of
// electronBridge and into an App Host store. Adapt the browser copy only.
export const themeVariant = 'browser-theme-1';
const themeChunk = 'assets/async/448563.6989a96064.js';

export function workspaceThemeChunk(fingerprint, archive) {
  return fingerprint === '04d37431e2ee593292e3' && archive.entry('webview/' + themeChunk) ? themeChunk : null;
}

export function workspaceThemeImports(base, chunk) {
  const url = '/' + chunk + '?c2w=' + themeVariant;
  return Object.fromEntries(['/' + chunk, '/codex/' + chunk, base + chunk].map(key => [key, url]));
}

const startMarker = 'dDkj:(function(e,t,n){';
const endMarker = '}),gTKF:(function(e,t,n){';
const changes = [
  // Preserve the official context overrides (e.g. previews), not the desktop
  // preference. The original hook still selects the two palettes and fonts.
  ['return n??l??u??"system"', 'return n??l??"system"'],
  ['return(0,u.We)(e)', 'return window.electronBridge.subscribeToSystemThemeVariant(e)'],
  ['t=(0,u.PN)()', 't=window.electronBridge.getSystemThemeVariant()'],
];

export function useBrowserTheme(bytes) {
  const start = bytes.indexOf(startMarker);
  if (start < 0 || bytes.lastIndexOf(startMarker) !== start) return bytes;
  const fragment = bytes.toString('utf8', start, start + 2048);
  const boundary = fragment.match(/\}\),[\w$]{4}:\(function\(e,t,n\)\{/);
  if (!boundary) return bytes;
  let hook = fragment.slice(0, boundary.index);
  if (boundary[0] !== endMarker && (!hook.includes('prefers-color-scheme: dark') || !hook.includes('.oKj.theme'))) return bytes;
  const end = start + Buffer.byteLength(hook);
  if (!hook.includes('u=n("BxtS")') || !hook.includes('useSyncExternalStore') ||
      !changes.every(([key]) => hook.includes(key) && hook.indexOf(key) === hook.lastIndexOf(key))) return bytes;
  for (const [key, replacement] of changes) hook = hook.replace(key, replacement);
  return Buffer.concat([bytes.subarray(0, start), Buffer.from(hook), bytes.subarray(end)]);
}
