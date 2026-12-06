import { expect, it } from 'vitest';
import type { ChatMessage } from '../../../../shared/web/chat';
import { messageRunPosition } from './messageRuns';
const epoch = new Date(2026, 9, 12, 12).getTime();
const message = (id: string, offset: number, overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  nativeId: id,
  conversation: { source: 'slack', accountId: 'workspace', nativeConversationId: 'channel' },
  timestamp: epoch + offset,
  order: id,
  direction: 'incoming',
  context: 'work',
  preview: 'message',
  bodyMd: 'message',
  abbreviated: false,
  deleted: false,
  unread: false,
  who: null,
  parentId: null,
  replyCount: null,
  // Partial detail isolates stable identity evidence consumed by the pure run function.
  detail: {
    source: 'slack',
    system: false,
    participants: [{ role: 'sender', address: 'U1', self: false, name: 'Alex', bot: false, contact: null }],
  } as ChatMessage['detail'],
  ...overrides,
});
it('joins exact adjacent sender evidence without sorting or mutating messages', () => {
  const messages = [message('a', 0), message('b', 60000), message('c', 120000)];
  const before = JSON.stringify(messages);
  expect(messages.map((_, i) => messageRunPosition(messages, i))).toEqual(['first', 'middle', 'last']);
  expect(JSON.stringify(messages)).toBe(before);
});
it('uses an inclusive five minute boundary and breaks beyond it', () => {
  expect(messageRunPosition([message('a', 0), message('b', 300000)], 0)).toBe('first');
  expect(messageRunPosition([message('a', 0), message('b', 300001)], 0)).toBe('single');
});
it.each([
  { deleted: true },
  { detail: null },
  { timestamp: epoch - 1 },
  { timestamp: epoch + 86400000 },
  { direction: 'outgoing' as const },
  { parentId: 'another-thread' },
  { conversation: { source: 'slack' as const, accountId: 'other', nativeConversationId: 'channel' } },
  { conversation: { source: 'slack' as const, accountId: 'workspace', nativeConversationId: 'other' } },
  {
    detail: {
      source: 'slack',
      system: true,
      participants: [{ role: 'sender', address: 'U1' }],
    } as ChatMessage['detail'],
  },
  {
    detail: {
      source: 'slack',
      system: false,
      participants: [{ role: 'sender', address: 'U2', name: 'Alex' }],
    } as ChatMessage['detail'],
  },
])('breaks on identity, time and source boundaries (%j)', (override) => {
  const rows = [message('a', 0), message('b', 1000, override)];
  expect(rows.map((_, i) => messageRunPosition(rows, i))).toEqual(['single', 'single']);
});
it('handles missing neighbors and invalid indexes safely', () => {
  expect(messageRunPosition([], 0)).toBe('single');
  expect(messageRunPosition([message('a', 0)], -1)).toBe('single');
  expect(messageRunPosition([message('a', 0)], 5)).toBe('single');
});
