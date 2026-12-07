// Captured from the startup waterfall of the matching Desktop UI. A new
// package fingerprint uses its own resource discovery until measured.
const preloads = new Map([
  ['8fe9cbdf8719612fa139', [
    'assets/async/400187.2ef54b8a93.js',
    'assets/async/c3db79ed303e.css',
    'assets/async/992878.a005cf454b.js',
    'assets/async/334728.54c7a8a753.js',
  ]],
  // Desktop 26.1201.41126: the common UI chunk gates the App Host handshake;
  // the async stylesheet is requested in the same startup wave.
  ['81c9403b9a9f9becaeed', [
    'assets/async/710843.f4148803f3.js',
    'assets/async/1fb245946cf5.css',
  ]],
]);
const modulePreloads = new Set(['assets/async/710843.f4148803f3.js']);

export function startupPreloads(fingerprint, archive) {
  const files = [];
  let bytes = 0;
  for (const relative of preloads.get(fingerprint) || []) {
    const entry = archive.entry(`webview/${relative}`);
    if (!entry || !Number.isSafeInteger(entry.size) || entry.size < 1 || bytes + entry.size > 16 * 1024 * 1024) continue;
    files.push(relative);
    bytes += entry.size;
  }
  return files;
}

export function preloadTags(files) {
  // These paths match the original absolute script and stylesheet requests.
  return files.map(file => modulePreloads.has(file)
    ? `<link rel="modulepreload" href="/${file}">`
    : `<link rel="preload" as="${file.endsWith('.css') ? 'style' : 'script'}" href="/${file}">`).join('');
}
