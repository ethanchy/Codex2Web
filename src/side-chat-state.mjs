const routeKinds = new Set(['local-thread', 'chatgpt-thread']);
const tabTypes = new Set(['side-conversation', 'work-side-conversation']);
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);

function text(value, name, max = 512, optional = false) {
  if (optional && value == null) return null;
  if (typeof value !== 'string' || !value.length || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new Error(`Invalid ${name}`);
  return value;
}

function safeValue(value, depth = 0, budget = { nodes: 0 }) {
  if (++budget.nodes > 2048 || depth > 8) throw new Error('Side chat state is too complex');
  if (value == null || typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new Error('Invalid side chat number'); return value; }
  if (typeof value === 'string') { if (value.length > 16384) throw new Error('Side chat value is too long'); return value; }
  if (Array.isArray(value)) {
    if (value.length > 128) throw new Error('Side chat array is too long');
    return value.map(item => safeValue(item, depth + 1, budget));
  }
  if (typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('Invalid side chat value');
  const entries = Object.entries(value);
  if (entries.length > 128) throw new Error('Side chat object is too large');
  const output = {};
  for (const [key, item] of entries) {
    if (!key || key.length > 128 || forbiddenKeys.has(key) || /[\x00-\x1f\x7f]/.test(key)) throw new Error('Invalid side chat key');
    output[key] = safeValue(item, depth + 1, budget);
  }
  return output;
}

export function sideChatStateKey(state) {
  const parent = state?.parent;
  return `${parent?.routeKind || ''}\0${parent?.hostId || ''}\0${parent?.conversationId || ''}`;
}

export function normalizeSideChatState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schema !== 1) throw new Error('Invalid side chat state');
  const routeKind = text(value.parent?.routeKind, 'side chat route', 32);
  if (!routeKinds.has(routeKind)) throw new Error('Invalid side chat route');
  const parent = { routeKind, conversationId: text(value.parent?.conversationId, 'parent conversation', 256),
    hostId: text(value.parent?.hostId, 'parent host', 128, true) };
  if (!Array.isArray(value.tabs) || value.tabs.length > 24) throw new Error('Invalid side chat tabs');
  const keys = new Set(), ids = new Set();
  const tabs = value.tabs.map(item => {
    if (!item || typeof item !== 'object' || !tabTypes.has(item.type)) throw new Error('Invalid side chat tab');
    const type = item.type;
    const key = text(item.key, 'side chat key', 768);
    const tabId = text(item.tabId, 'side chat tab ID', 768);
    if (keys.has(key) || ids.has(tabId)) throw new Error('Duplicate side chat tab');
    keys.add(key); ids.add(tabId);
    const content = safeValue(item.content);
    if (!content || content.kind !== type) throw new Error('Invalid side chat content');
    if (type === 'side-conversation') {
      text(content.conversationId, 'side chat conversation', 256);
      text(content.hostId, 'side chat host', 128, true);
      if (content.clientThreadId != null) text(content.clientThreadId, 'side chat client thread', 512);
    } else {
      text(content.sideChat?.conversationId, 'work side chat conversation', 256);
      text(content.sideChat?.clientThreadId, 'work side chat client thread', 512);
    }
    return { type, key, tabId, title: typeof item.title === 'string' ? item.title.slice(0, 512) : '',
      tabKind: typeof item.tabKind === 'string' ? item.tabKind.slice(0, 768) : null,
      durableRoute: item.durableRoute == null ? null : safeValue(item.durableRoute), content };
  });
  const activeKey = value.activeKey == null ? null : text(value.activeKey, 'active side chat', 768);
  if (activeKey != null && !keys.has(activeKey)) throw new Error('Active side chat is missing');
  if (typeof value.open !== 'boolean') throw new Error('Invalid side chat visibility');
  const normalized = { schema: 1, parent, tabs, activeKey, open: value.open && activeKey != null };
  if (Buffer.byteLength(JSON.stringify(normalized)) > 128 * 1024) throw new Error('Side chat state is too large');
  return normalized;
}
