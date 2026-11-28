import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSideChatState, sideChatStateKey } from '../src/side-chat-state.mjs';

const localState = {
  schema: 1,
  parent: { routeKind: 'local-thread', conversationId: 'parent-1', hostId: null },
  tabs: [{ type: 'side-conversation', key: 'local:local:child-1', tabId: 'sidechat:child-1', title: 'Side chat',
    tabKind: 'sidechat:client-1', durableRoute: null,
    content: { kind: 'side-conversation', clientThreadId: 'client-1', conversationId: 'child-1', hostId: 'local',
      persistent: false, durable: null, lockedCollaborationMode: { mode: 'default' }, target: 'right', disableAutoFocus: true } }],
  activeKey: 'local:local:child-1', open: true,
};

test('side chat state accepts temporary local and work conversations without changing their lifecycle', () => {
  const local = normalizeSideChatState(localState);
  assert.equal(local.tabs[0].content.persistent, false);
  assert.equal(local.tabs[0].content.conversationId, 'child-1');
  assert.equal(local.open, true);
  assert.equal(sideChatStateKey(local), 'local-thread\0\0parent-1');
  const work = normalizeSideChatState({ schema: 1,
    parent: { routeKind: 'chatgpt-thread', conversationId: 'parent-cloud', hostId: null },
    tabs: [{ type: 'work-side-conversation', key: 'work:account:child-cloud', tabId: 'sidechat:work:client-cloud', title: 'Cloud side chat', tabKind: null, durableRoute: null,
      content: { kind: 'work-side-conversation', sideChat: { backend: 'chatgpt', parentConversationId: 'parent-cloud', clientThreadId: 'client-cloud', conversationId: 'child-cloud', accountId: 'account', userId: 'user', title: 'Cloud side chat' }, target: 'right' } }],
    activeKey: null, open: false });
  assert.equal(work.tabs[0].content.sideChat.parentConversationId, 'parent-cloud');
  assert.equal(work.open, false);
});

test('side chat state rejects route confusion, duplicates, missing active tabs and unsafe nested values', () => {
  assert.throws(() => normalizeSideChatState({ ...localState, parent: { ...localState.parent, routeKind: 'home' } }), /route/);
  assert.throws(() => normalizeSideChatState({ ...localState, tabs: [localState.tabs[0], localState.tabs[0]] }), /Duplicate/);
  assert.throws(() => normalizeSideChatState({ ...localState, activeKey: 'missing' }), /missing/);
  assert.throws(() => normalizeSideChatState({ ...localState, tabs: [{ ...localState.tabs[0], content: { ...localState.tabs[0].content, dangerous: new Date() } }] }), /Invalid side chat value/);
  assert.throws(() => normalizeSideChatState({ ...localState, open: 'yes' }), /visibility/);
});
