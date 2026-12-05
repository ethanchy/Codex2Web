(() => {
  const cfg = window.__C2W_CONFIG__;
  if (!cfg?.dotDiagnostics) return;

  const transports = new WeakMap(), queue = [];
  let connectionId = 0, seq = 0, timer = null, sending = false, failures = 0, stopped = false, providerReady = false;
  const time = () => Math.round(performance.now());
  const schedule = (delay = 200) => {
    if (!stopped && !sending && timer === null && queue.length) timer = setTimeout(flush, delay);
  };
  const enqueue = item => {
    if (stopped) return;
    queue.push({ seq: ++seq, ...item });
    if (queue.length > 64) queue.shift();
    schedule();
  };
  async function flush() {
    timer = null;
    if (stopped || !queue.length) return;
    sending = true;
    const events = queue.splice(0, 16);
    try {
      const response = await fetch('/api/dot-diagnostics', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-C2W-CSRF': cfg.csrf },
        body: JSON.stringify({ clientId: cfg.clientId, events }),
        credentials: 'same-origin', redirect: 'error', keepalive: true, signal: globalThis.AbortSignal?.timeout?.(8000),
      });
      if (response.status >= 400 && response.status < 500) { stopped = true; queue.length = 0; return; }
      if (!response.ok) throw new Error();
      failures = 0;
    } catch {
      if (++failures < 3) {
        queue.unshift(...events);
        if (queue.length > 64) queue.splice(0, queue.length - 64);
      } else failures = 0;
    } finally {
      sending = false;
      schedule(failures ? failures * 1000 : 200);
    }
  }

  const meta = (stage, state) => enqueue({ connection: 0, attempt: 0, stage, state, ms: time() });
  meta('collector', cfg.dotDiagnostics === 'active' ? 'ready' : 'unsupported');
  if (cfg.dotDiagnostics !== 'active') return;

  function get(transport) {
    let state = transports.get(transport);
    if (!state) { state = { connection: 0, buffered: [] }; transports.set(transport, state); }
    return state;
  }

  window.__C2W_DOT_TRACE__ = {
    providerReady() { if (!providerReady) { providerReady = true; meta('provider', 'ready'); } },
    watch(transport, attempt) {
      const state = get(transport);
      if (state.connection) return;
      state.connection = ++connectionId;
      for (const item of state.buffered) enqueue({ connection: state.connection, ...item });
      state.buffered.length = 0;
      enqueue({ connection: state.connection, attempt, stage: 'subscription', state: 'observed', ms: time() });
    },
    event(transport, attempt, stage, state, code) {
      const entry = get(transport);
      const item = { attempt, stage, state, ms: time() };
      if (Number.isInteger(code) && code >= 1000 && code <= 4999) item.code = code;
      if (entry.connection) enqueue({ connection: entry.connection, ...item });
      else {
        // The official client can resolve a shared socket before Dot asks to
        // subscribe. Keep only recent phase flags and publish only if it does.
        entry.buffered.push(item);
        if (entry.buffered.length > 8) entry.buffered.shift();
      }
    },
  };
})();
