import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecentConversation, recentConversationKey, recentInitialRoute } from '../src/recent-conversation.mjs';

test('recent conversation state keeps only a bounded official route', () => {
  const input = { schema: 99, routeKind: 'local-thread', conversationId: 'thread-1', hostId: null,
    pathname: '/local/thread-1', search: '?mode=default', ignored: { unsafe: true } };
  assert.deepEqual(normalizeRecentConversation(input), { schema: 1, routeKind: 'local-thread', conversationId: 'thread-1', routeConversationId: 'thread-1',
    clientThreadId: null, hostId: null, pathname: '/local/thread-1', routeTemplate: null, search: '?mode=default' });
  assert.equal(recentConversationKey(input), 'local-thread\0\0thread-1');
});

test('recent conversation state rejects unsafe or incomplete routes', () => {
  for (const value of [null, {}, { routeKind: 'new-thread-panel', conversationId: 'x', pathname: '/new', search: '' },
    { routeKind: 'local-thread', conversationId: '../x', pathname: '/local/x', search: '' },
    { routeKind: 'local-thread', conversationId: 'x', pathname: '//external.example/x', search: '' },
    { routeKind: 'local-thread', conversationId: 'x', pathname: '/local/x', routeTemplate: 'bad', search: '' },
    { routeKind: 'local-thread', conversationId: 'x', pathname: '/local/x', clientThreadId: '\n', search: '' },
    { routeKind: 'chatgpt-thread', conversationId: 'x', pathname: '/c/x', search: 'bad' },
    { routeKind: 'chatgpt-thread', conversationId: 'x', hostId: '\n', pathname: '/c/x', search: '' }]) {
    assert.throws(() => normalizeRecentConversation(value));
  }
});

test('startup routes are limited to measured builds and canonical local threads', () => {
  const id = '00000000-0000-4000-8000-000000000042';
  const recent = normalizeRecentConversation({ routeKind: 'local-thread', conversationId: id, pathname: `/local/${id}`,
    routeTemplate: '/local/:conversationId', search: '' });
  assert.equal(recentInitialRoute(recent, 'another-build'), null);
  for (const fingerprint of ['8fe9cbdf8719612fa139', '81c9403b9a9f9becaeed', '04d37431e2ee593292e3']) {
    assert.equal(recentInitialRoute(recent, fingerprint), `/local/${id}`);
    for (const change of [{ hostId: 'remote' }, { search: '?tab=files' }, { routeKind: 'chatgpt-thread' },
      { routeTemplate: null }, { routeConversationId: 'another-id' }, { pathname: '/settings' }]) {
      assert.equal(recentInitialRoute({ ...recent, ...change }, fingerprint), null);
    }
  }
});
