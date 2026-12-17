// Online-only gateway. Never store an authenticated page, snapshot, message,
// API response or credential. Offline fallback is for entry navigations only.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  // Older gateways marked the hashed PDF module immutable for a year but
  // served it as binary. Refresh only that stale HTTP cache entry, without
  // promoting arbitrary responses to scripts or clearing site/login data.
  if (request.destination === 'worker') {
    const url = new URL(request.url);
    if (url.origin !== self.location.origin || !/\/assets\/pdf\.worker(?:\.min)?\.[a-f0-9]+\.mjs$/i.test(url.pathname)) return;
    event.respondWith(fetch(request).then(response => {
      if (response.ok && /^application\/octet-stream(?:;|$)/i.test(response.headers.get('Content-Type') || '')) {
        return fetch(request, { cache: 'reload' });
      }
      return response;
    }));
    return;
  }
  if (request.mode !== 'navigate' || request.destination !== 'document') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !['/', '/codex/', '/codex/index.html'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(() => new Response(`<!doctype html>
    <html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Codex2Web · 暂时无法连接</title>
    <style>html{color-scheme:light dark;font:16px/1.6 system-ui}body{max-width:28rem;margin:20vh auto;padding:0 1.5rem}h1{font-size:1.4rem}a{display:inline-block;padding:.6rem 1.2rem;border:1px solid;border-radius:.6rem;color:inherit;text-decoration:none}</style></head>
    <body><h1>暂时无法连接 Codex2Web</h1><p>请检查网络，并确认主电脑和网关正在运行。</p>
    <a href="/?launch=pwa">重新连接</a></body></html>`, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" },
  })));
});
