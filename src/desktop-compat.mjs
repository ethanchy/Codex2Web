import { dotSocketChunkFor, relayDotSocketAsset } from './dot-socket.mjs';
import { workspaceThemeChunk, useBrowserTheme } from './workspace-theme.mjs';
import { fileTreeChunkFor, renderTreeWhileGitLoads } from './workspace-file-tree.mjs';
import { adaptPdfPanel } from './pdf-range.mjs';
import { startupPreloads, boundedPreloads } from './startup-preloads.mjs';
import { supportsInitialRoute } from './recent-conversation.mjs';
import { sidePanelBindings, topicFactoryExport, usesDotProvider } from './desktop-bindings.mjs';

// Never execute an unknown bundle here. Resolve candidates from the entry
// page and the loader's manifest, then check each feature independently.
const profiles = new WeakMap();
const MiB = 1024 * 1024;
const one = values => values.length === 1 ? values[0] : null;
const scriptPattern = /<script\b[^>]*\bsrc=["']\/?(assets\/[\w-]+\.[a-f\d]{8,}\.js)["']/gi;
const primaryPattern = /<meta\b[^>]*\bname=["']codex-primary-runtime-preload["'][^>]*\bcontent=["']\/?(assets\/async\/\d+\.[\da-f]{8,}\.js)["']/i;

export function resolveDesktopProfile(fingerprint, archive) {
  const prior = profiles.get(archive);
  if (prior?.fingerprint === fingerprint) return prior;
  // Retain the measured profiles for older releases without requiring their
  // different loaders to follow today's packaging conventions.
  const pinned = supportsInitialRoute(fingerprint);
  const profile = {
    fingerprint, source: pinned ? 'measured' : 'discovered',
    preloads: startupPreloads(fingerprint, archive),
    dot: dotSocketChunkFor(fingerprint, archive), theme: workspaceThemeChunk(fingerprint, archive),
    tree: fileTreeChunkFor(fingerprint, archive), initialRoute: pinned,
    batchUntilComposer: ['81c9403b9a9f9becaeed', '04d37431e2ee593292e3'].includes(fingerprint),
    loader: null, sideChunks: null, tabChunks: null, sideBindings: null, fallback: {},
  };
  if (!pinned) {
    try { discover(profile, archive); }
    catch { profile.fallback.inventory = 'resource-read-failed'; }
    for (const key of ['dot', 'theme', 'tree', 'initialRoute', 'batchUntilComposer', 'sideChunks', 'tabChunks']) {
      if (!profile[key]) profile.fallback[key] ??= 'unverified-structure';
    }
    if (profile.preloads.length < 4) profile.fallback.preloads = 'incomplete-or-over-budget';
  }
  profiles.set(archive, profile);
  return profile;
}

function discover(profile, archive) {
  const entry = file => archive.entry('webview/' + file);
  const size = file => {
    const value = entry(file);
    return value && !value.link && !value.unpacked && Number.isSafeInteger(value.size) ? value.size : 0;
  };
  let remaining = 160 * MiB;
  function read(file, limit) {
    const amount = size(file);
    if (!amount || amount < 0 || amount > limit) return null;
    if (amount > remaining) { profile.fallback.inventory = 'scan-budget'; return null; }
    remaining -= amount;
    try { return archive.read('webview/' + file); }
    catch { profile.fallback.inventory = 'resource-read-failed'; return null; }
  }
  const html = read('index.html', 2 * MiB)?.toString('utf8') || '';
  const loaders = [];
  for (const [, file] of [...html.matchAll(scriptPattern)].slice(0, 24)) {
    const text = read(file, 4 * MiB)?.toString('utf8');
    if (text?.includes('__webpack_require__') && text.includes('assets/async/')) loaders.push({ file, text });
  }
  const loader = one(loaders);
  if (!loader) { profile.fallback.loader = loaders.length ? 'ambiguous-loader' : 'unknown-loader'; return; }
  profile.loader = loader.file;
  const manifest = new Set();
  for (const [, id, hash] of loader.text.matchAll(/\b(\d{1,9}):["']([\da-f]{8,32})["']/gi)) {
    manifest.add('assets/async/' + id + '.' + hash + '.js');
    manifest.add('assets/async/' + hash + '.css');
  }
  const primary = html.match(primaryPattern)?.[1];
  const js = [], css = [];
  for (const file of manifest) {
    const length = size(file);
    if (!length) continue;
    if (file.endsWith('.css')) {
      if (length >= 128 * 1024 && length <= 4 * MiB) css.push(file);
    } else js.push({ file, length, id: Number(file.split('/').pop().split('.')[0]) });
  }
  function jsBytes(item) {
    if (item.bytes) return item.bytes;
    const bytes = read(item.file, 16 * MiB);
    if (!bytes || !bytes.includes('__rspack_esm_ids=[' + item.id + ']') || !bytes.includes('__webpack_modules__')) return null;
    return bytes;
  }
  const found = { main: [], init: [], route: [], style: [] };
  const largeConsumers = [];
  for (const item of js) {
    // Only startup-size candidates and the declared primary runtime. Do not
    // walk every lazy module on each navigation, or guess by size alone.
    if (item.file !== primary && item.length < 512 * 1024) continue;
    const b = jsBytes(item);
    if (!b) continue;
    // Keep only relevant bytes during this scan. The returned profile
    // contains filenames and export names, never copies of the App code.
    if (item.file === primary || (!primary && b.includes('XXJV:(function') && b.includes('QcW8:(function'))) found.main.push({ ...item, bytes: b });
    if (b.includes('initializeApp:') && b.includes('.startup-loader') && b.includes('/local/:conversationId')) found.init.push({ ...item, bytes: b });
    if (b.includes('tSEg:(function') && b.includes('"RouteScope"')) found.route.push({ ...item, bytes: b });
    if (b.includes('"BCjz"') && b.includes('calpico-chatgpt-messaging') && b.includes('/celsius/ws/user')) largeConsumers.push(b);
  }
  for (const file of css) {
    const b = read(file, 4 * MiB);
    if (b?.includes('--app-color-background-surface') && b.includes('--app-color-text-foreground') && b.includes('[data-theme')) found.style.push({ file });
  }
  const main = one(found.main), route = one(found.route), init = one(found.init), style = one(found.style);
  for (const [key, matches] of Object.entries(found)) {
    if (!one(matches)) profile.fallback[key] = matches.length ? 'ambiguous' : 'missing';
  }
  if (main) {
    const b = jsBytes(main);
    if (b?.includes('chatgpt_pubsub_topic_subscribed') && relayDotSocketAsset(b) !== b) {
      if (b.includes('"calpico-chatgpt-messaging"') && b.includes('/celsius/ws/user')) profile.dot = main.file;
      else {
        // Only the provider is adapted, even when multiple entry points
        // subscribe via independent lazy copies of the same messaging API.
        const key = topicFactoryExport(b);
        const linked = key && (largeConsumers.some(bytes => usesDotProvider(bytes, key)) || js.some(item => {
          if (item.length >= 512 * 1024 || item.length < 256) return false;
          const consumer = jsBytes(item);
          return consumer && usesDotProvider(consumer, key);
        }));
        if (linked) profile.dot = main.file;
        else profile.fallback.dot = 'unverified-topic-link';
      }
    }
    if (b && useBrowserTheme(b) !== b) profile.theme = main.file;
    if (route && b?.includes('XXJV:(function') && b.includes('QcW8:(function')) {
      profile.sideChunks = [main.id, route.id];
      const routeBytes = jsBytes(route);
      if (routeBytes) profile.sideBindings = sidePanelBindings(b, routeBytes);
      profile.tabChunks = findSideTabChunks(js, jsBytes);
    }
    profile.batchUntilComposer = Boolean(b?.includes('.startup-loader') && init);
  }
  profile.initialRoute = Boolean(route && init && loader.text.includes('meta[name="initial-route"]') &&
    loader.text.includes('initialRoute') && loader.text.includes('content.trim()'));
  profile.preloads = boundedPreloads([main, style, route, init].filter(Boolean).map(x => x.file), archive);

  // Search only modules referenced by the verified application initializer.
  const initSource = init && jsBytes(init)?.toString('utf8');
  const dependencies = new Set(Array.from((initSource || '').matchAll(/\.e\((\d+)\)/g), m => Number(m[1])));
  const trees = [], pdfPanels = [];
  for (const item of js) {
    if (!dependencies.has(item.id) || item.length > 1024 * 1024) continue;
    const b = jsBytes(item);
    if (b?.includes('includeHidden:!0') && b.includes('comparisonTarget') &&
        renderTreeWhileGitLoads(b, item.file) !== b) trees.push(item.file);
    if (b && adaptPdfPanel(b) !== b) pdfPanels.push(item.file);
  }
  if (one(trees)) profile.tree = trees[0];
  else if (trees.length > 1) profile.fallback.tree = 'ambiguous';
  profile.pdfPanel = one(pdfPanels);
  if (pdfPanels.length > 1) profile.fallback.pdfPanel = 'ambiguous';
}

function findSideTabChunks(js, read) {
  const byId = new Map(js.map(item => [item.id, item]));
  const matches = (id, marker, name) => {
    const item = byId.get(id);
    if (!item || item.length > 512 * 1024) return false;
    const b = read(item);
    return b && b.includes(name) && (b.includes(marker + '(') || b.includes(marker + ':(function('));
  };
  const type = id => matches(id, 'zTux', 'sideChatTabType:');
  const component = id => matches(id, 'tjIF', 'LocalConversationSideChatTab:');
  if (type(117392) && component(768444)) return [117392, 768444];
  // The lazy import site is authoritative when multiple chunks bundle the
  // same tab types. Never load a random copy from another UI surface.
  const pairs = new Map();
  for (const item of js) {
    if (item.length > 32 * 1024) continue;
    const bytes = read(item);
    if (!bytes?.includes('openLocalConversationSideChat') || !bytes.includes('LocalConversationSideChatTab')) continue;
    const pattern = /Promise\.all\(\[([\w$.,()]{1,500})\]\)\.then\(\(\)=>[\w$]+\("zTux"\)\),[\w$]+\.e\((\d+)\)\.then\(\(\)=>[\w$]+\("tjIF"\)\)/g;
    for (const [, group, id] of bytes.toString('utf8').matchAll(pattern)) {
      const types = Array.from(group.matchAll(/\.e\((\d+)\)/g), m => Number(m[1])).filter(type);
      if (one(types) && component(Number(id))) pairs.set(types[0] + ':' + id, [types[0], Number(id)]);
    }
  }
  return one([...pairs.values()]);
}

export function profileStatus(profile) {
  return { source: profile.source, preloads: profile.preloads.length, dotRelaySupported: !!profile.dot,
    browserTheme: !!profile.theme, fileTree: !!profile.tree, pdfRanges: !!profile.pdfPanel, initialRoute: profile.initialRoute,
    batchUntilComposer: profile.batchUntilComposer, sideChatModules: profile.sideBindings ? 'linked' : 'runtime',
    fallback: profile.fallback };
}
