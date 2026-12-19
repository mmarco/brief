import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../../../shared/web/chat';
import { albumHdCopies, albumRuns, messageRunPosition, spanRunPosition } from './messageRuns';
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

// messaging-polish D3: album rows group only by WhatsApp's stored album link, sender and conversation.
describe('albumRuns', () => {
  const wa = (
    id: string,
    offset: number,
    over: { albumKey?: string; hdOfKey?: string; sender?: string; chat?: string } = {},
  ): ChatMessage =>
    message(id, offset, {
      conversation: { source: 'whatsapp', accountId: 'phone', nativeConversationId: over.chat ?? '120363001@g.us' },
      // Partial detail isolates the links and sender evidence consumed by the pure run function.
      detail: {
        source: 'whatsapp',
        participants: [
          { role: 'sender', address: over.sender ?? '+15550003333', self: false, name: 'Bo', contact: null },
        ],
        albumKey: over.albumKey ?? null,
        hdOfKey: over.hdOfKey ?? null,
      } as unknown as ChatMessage['detail'],
    });
  it('same albumKey, sender and conversation group', () => {
    const rows = [
      wa('before', 0),
      wa('a1', 1000, { albumKey: 'ALBUM1' }),
      wa('a2', 2000, { albumKey: 'ALBUM1' }),
      wa('a3', 3000, { albumKey: 'ALBUM1' }),
      wa('after', 4000),
    ];
    expect(albumRuns(rows)).toEqual([
      { messageId: 'before' },
      { albumKey: 'ALBUM1', memberIds: ['a1', 'a2', 'a3'] },
      { messageId: 'after' },
    ]);
    // Another sender or another conversation with the same link is not the same album.
    expect(
      albumRuns([wa('a1', 0, { albumKey: 'ALBUM1' }), wa('a2', 1, { albumKey: 'ALBUM1', sender: '+1555' })]),
    ).toEqual([{ messageId: 'a1' }, { messageId: 'a2' }]);
    expect(
      albumRuns([wa('a1', 0, { albumKey: 'ALBUM1' }), wa('a2', 1, { albumKey: 'ALBUM1', chat: 'x@g.us' })]),
    ).toEqual([{ messageId: 'a1' }, { messageId: 'a2' }]);
  });
  it('no albumKey does not group', () => {
    // Two photos from one sender seconds apart, without a link: never inferred as an album.
    expect(albumRuns([wa('p1', 0), wa('p2', 2000), message('slack', 3000)])).toEqual([
      { messageId: 'p1' },
      { messageId: 'p2' },
      { messageId: 'slack' },
    ]);
  });
  it('two albumKeys stay apart', () => {
    const rows = [
      wa('a1', 0, { albumKey: 'ALBUM1' }),
      wa('a2', 1000, { albumKey: 'ALBUM1' }),
      wa('b1', 2000, { albumKey: 'ALBUM2' }),
      wa('b2', 3000, { albumKey: 'ALBUM2' }),
    ];
    expect(albumRuns(rows)).toEqual([
      { albumKey: 'ALBUM1', memberIds: ['a1', 'a2'] },
      { albumKey: 'ALBUM2', memberIds: ['b1', 'b2'] },
    ]);
  });
  it('members at the window edge group only loaded members', () => {
    // Members 1 and 2 are older than the loaded window: nothing fetches them, and the loaded ones still group.
    const rows = [wa('a3', 0, { albumKey: 'ALBUM1' }), wa('a4', 1000, { albumKey: 'ALBUM1' }), wa('next', 2000)];
    const before = JSON.stringify(rows);
    expect(albumRuns(rows)).toEqual([{ albumKey: 'ALBUM1', memberIds: ['a3', 'a4'] }, { messageId: 'next' }]);
    expect(JSON.stringify(rows)).toBe(before);
    // One loaded member is a plain message.
    expect(albumRuns([wa('a4', 0, { albumKey: 'ALBUM1' }), wa('next', 1000)])).toEqual([
      { messageId: 'a4' },
      { messageId: 'next' },
    ]);
    expect(albumRuns([])).toEqual([]);
  });
  it('an HD copy of an album member is not drawn as its own row', () => {
    const rows = [
      wa('a1', 0, { albumKey: 'ALBUM1' }),
      wa('a2', 1000, { albumKey: 'ALBUM1' }),
      wa('h2', 1500, { hdOfKey: 'a2' }),
      wa('a3', 2000, { albumKey: 'ALBUM1' }),
    ];
    // The HD copy neither draws a row nor breaks the album; its member gets it.
    expect(albumRuns(rows)).toEqual([{ albumKey: 'ALBUM1', memberIds: ['a1', 'a2', 'a3'] }]);
    expect([...albumHdCopies(rows)].map(([member, copy]) => [member, copy.id])).toEqual([['a2', 'h2']]);
    // The HD copy of a photo outside an album keeps its own row.
    const single = [wa('p1', 0), wa('h1', 1000, { hdOfKey: 'p1' })];
    expect(albumRuns(single)).toEqual([{ messageId: 'p1' }, { messageId: 'h1' }]);
    expect(albumHdCopies(single).size).toBe(0);
  });
  it('places an album row in a sender run by its first and last member', () => {
    const rows = [wa('m0', 0), wa('a1', 1000, { albumKey: 'ALBUM1' }), wa('a2', 2000, { albumKey: 'ALBUM1' })];
    expect(spanRunPosition(rows, 1, 2)).toBe('last');
    expect(spanRunPosition(rows.slice(1), 0, 1)).toBe('single');
  });
});
