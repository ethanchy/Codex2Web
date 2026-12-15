const identifier = /^[^\s/?#\\\x00-\x1f\x7f]{1,256}$/;
const localThreadUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const initialRouteBuilds = new Set(['8fe9cbdf8719612fa139', '81c9403b9a9f9becaeed', '04d37431e2ee593292e3']);

export function normalizeRecentConversation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的最近会话。');
  if (!['local-thread', 'chatgpt-thread'].includes(value.routeKind)) throw new Error('不支持的最近会话类型。');
  if (typeof value.conversationId !== 'string' || !identifier.test(value.conversationId)) throw new Error('无效的最近会话 ID。');
  const hostId = value.hostId == null ? null : value.hostId;
  if (hostId !== null && (typeof hostId !== 'string' || !identifier.test(hostId))) throw new Error('无效的最近会话主机。');
  const clientThreadId = value.clientThreadId == null ? null : value.clientThreadId;
  if (clientThreadId !== null && (typeof clientThreadId !== 'string' || clientThreadId.length > 512 || /[\x00-\x1f\x7f]/.test(clientThreadId))) throw new Error('无效的客户端会话 ID。');
  const routeConversationId = value.routeConversationId == null ? value.conversationId : value.routeConversationId;
  if (typeof routeConversationId !== 'string' || !identifier.test(routeConversationId)) throw new Error('无效的路由会话 ID。');
  if (typeof value.pathname !== 'string' || value.pathname.length > 2048 || !value.pathname.startsWith('/') || value.pathname.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(value.pathname)) throw new Error('无效的最近会话路径。');
  const routeTemplate = value.routeTemplate == null ? null : value.routeTemplate;
  if (routeTemplate !== null && (typeof routeTemplate !== 'string' || routeTemplate.length > 2048 || !routeTemplate.startsWith('/') || /[\\\x00-\x1f\x7f]/.test(routeTemplate))) throw new Error('无效的最近会话路由模板。');
  const search = value.search == null ? '' : value.search;
  if (typeof search !== 'string' || search.length > 2048 || search && !search.startsWith('?') || /[\x00-\x1f\x7f]/.test(search)) throw new Error('无效的最近会话参数。');
  return { schema: 1, routeKind: value.routeKind, conversationId: value.conversationId, routeConversationId, clientThreadId, hostId, pathname: value.pathname, routeTemplate, search };
}

export function recentConversationKey(value) {
  const normalized = normalizeRecentConversation(value);
  return `${normalized.routeKind}\0${normalized.hostId || ''}\0${normalized.conversationId}`;
}

export const supportsInitialRoute = fingerprint => initialRouteBuilds.has(fingerprint);

export function recentInitialRoute(value, fingerprint, supported = supportsInitialRoute(fingerprint)) {
  // The measured Desktop renderer accepts an initial-route meta element.
  // Only seed the canonical local route; other entries still use the sidebar.
  if (!supported || value?.routeKind !== 'local-thread' ||
      (value.hostId != null && value.hostId !== 'local') || value.search || value.routeTemplate !== '/local/:conversationId' ||
      !localThreadUuid.test(value.conversationId) || value.routeConversationId !== value.conversationId) return null;
  const route = `/local/${value.conversationId}`;
  return value.pathname === route ? route : null;
}
