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
const only = (source, regex) => {
  const matches = [...source.matchAll(regex)];
  return matches.length === 1 ? matches[0] : null;
};

export function useBrowserTheme(bytes) {
  const start = bytes.indexOf(startMarker);
  if (start < 0 || bytes.lastIndexOf(startMarker) !== start) return bytes;
  const fragment = bytes.toString('utf8', start, start + 2048);
  const boundary = fragment.match(/\}\),[\w$]{4}:\(function\(e,t,n\)\{/);
  if (!boundary) return bytes;
  let hook = fragment.slice(0, boundary.index);
  if (boundary[0] !== endMarker && (!hook.includes('prefers-color-scheme: dark') || !hook.includes('.theme)'))) return bytes;
  const end = start + Buffer.byteLength(hook);
  // Bind calls to the same imported store. Both (0,alias.member)(...) and
  // alias.member(...) occur in shipped builds, with different export names.
  const store = only(hook, /([\w$]+)=[\w$]+\("BxtS"\)/g)?.[1];
  const preference = only(hook, /return ([\w$]+\?\?[\w$]+\?\?)[\w$]+\?\?"system"/g);
  if (!store || !preference || !hook.includes('useSyncExternalStore')) return bytes;
  const calls = [...hook.matchAll(/(?:\(0,([\w$]+)\.[\w$]+\)|\b([\w$]+)\.[\w$]+)\(([\w$]*)\)/g)]
    .filter(m => (m[1] ?? m[2]) === store);
  const get = calls.find(m => !m[3] && hook[m.index - 1] === '=');
  const watch = calls.find(m => m[3] && hook.slice(0, m.index).trimEnd().endsWith('return'));
  if (calls.length !== 2 || !get || !watch) return bytes;
  // Preserve context/preview overrides and the original hook order.
  hook = hook.replace(preference[0], () => 'return ' + preference[1] + '"system"')
    .replace(watch[0], () => ' window.electronBridge.subscribeToSystemThemeVariant(' + watch[3] + ')')
    .replace(get[0], 'window.electronBridge.getSystemThemeVariant()');
  return Buffer.concat([bytes.subarray(0, start), Buffer.from(hook), bytes.subarray(end)]);
}
