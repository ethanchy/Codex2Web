(() => {
  if (!window.isSecureContext || window.top !== window.self) return;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const button = document.getElementById('install-pwa');
  if (button && !standalone) {
    let prompt;
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      prompt = event;
      button.hidden = false;
    });
    window.addEventListener('appinstalled', () => { prompt = null; button.hidden = true; });
    button.addEventListener('click', async () => {
      const current = prompt;
      if (!current) return;
      button.hidden = true;
      prompt = null;
      try { await current.prompt(); } catch { /* The browser menu remains available. */ }
    });
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
      // A blocked service worker must not prevent normal gateway access.
    });
  }
})();
