import { describe, expect, it, vi } from 'vitest';
import { createChatsIpc, createChatsBroadcast } from './chats';
import type { ReaderPort } from '../workers/reader-protocol';

interface FakeWindow {
  isDestroyed: () => boolean;
  webContents: { send: (channel: string, payload: unknown) => void };
}

describe('createChatsBroadcast', () => {
  it('tells every live window, with an increasing seq', () => {
    const sent: { channel: string; payload: unknown }[] = [];
    const win = (): FakeWindow => ({
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    });
    const announce = createChatsBroadcast(
      () => [win(), win()] as unknown as Parameters<typeof createChatsBroadcast>[0] extends () => infer W ? W : never,
    );
    announce();
    announce();
    expect(sent.map((s) => s.channel)).toEqual([
      'brief:chats-changed',
      'brief:chats-changed',
      'brief:chats-changed',
      'brief:chats-changed',
    ]);
    expect(sent.map((s) => (s.payload as { seq: number }).seq)).toEqual([1, 1, 2, 2]);
  });

  it('skips a destroyed window and survives one that throws mid-send', () => {
    const good: { payload: unknown }[] = [];
    const windows = [
      { isDestroyed: () => true, webContents: { send: () => expect.unreachable('destroyed') } },
      {
        isDestroyed: () => false,
        webContents: {
          send: () => {
            throw new Error('window went away');
          },
        },
      },
      { isDestroyed: () => false, webContents: { send: (_c: string, p: unknown) => good.push({ payload: p }) } },
    ];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const announce = createChatsBroadcast(() => windows as never);
    expect(() => announce()).not.toThrow();
    expect(good).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('saved Ask display routing', () => {
  it('announces a saved branch change after the new head is available', async () => {
    const { open } = await import('../../db/index');
    const { createChatWithFirstTurn, insertAssistantMessage } = await import('../../db/ask/chats');
    const db = open(':memory:');
    try {
      const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'Question' }, 1);
      const first = insertAssistantMessage(db, { parentMessageId: userMessageId }, 2);
      const second = insertAssistantMessage(db, { parentMessageId: userMessageId }, 3);
      const send = vi.fn();
      const { handlers } = createChatsIpc({
        db: () => db,
        reader: () => ({}) as ReaderPort,
        windows: () => [{ isDestroyed: () => false, webContents: { send } }] as never,
        abortChat: () => {},
      });
      const result = handlers.switchBranch({} as never, { chatId, messageId: second.assistantMessageId, delta: -1 });
      expect(result?.chat.headMessageId).toBe(first.assistantMessageId);
      expect(send).toHaveBeenCalledWith('brief:chats-changed', { seq: 1 });
    } finally {
      db.close();
    }
  });

  it('uses the scoped reader for lists and saved snapshots', async () => {
    const reads: unknown[] = [];
    const reader = {
      read: async (name: string, ...args: unknown[]) => {
        reads.push([name, ...args]);
        return name === 'listChats' ? { rows: [], nextCursor: null } : null;
      },
    } as ReaderPort;
    const { handlers } = createChatsIpc({
      db: () => ({}) as never,
      reader: () => reader,
      windows: () => [],
      abortChat: () => {},
    });
    await handlers.listChats({} as never, { cursor: null });
    await handlers.getChat({} as never, 'saved');
    expect(reads).toEqual([
      ['listChats', { cursor: null }],
      ['getChat', 'saved'],
    ]);
  });
});

// complete-uat-ws10-navigation-recovery D7: a saved launch location naming a deleted Ask chat becomes Priorities.
describe('deleteChat', () => {
  it('deleteChat clears a location naming the chat', async () => {
    const { open } = await import('../../db/index');
    const { setLaunchLocation } = await import('../../db/launchLocation');
    const db = open(':memory:');
    try {
      for (const id of ['chat-1', 'chat-2'])
        db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES(?, 'Q', 1, 1)").run(id);
      const saved = () => (db.prepare('SELECT href FROM app_launch_location').get() as { href: string }).href;
      const { handlers } = createChatsIpc({
        db: () => db,
        reader: () => ({}) as ReaderPort,
        windows: () => [],
        abortChat: () => {},
      });
      setLaunchLocation(db, '/ask/chat-1', 1);
      handlers.deleteChat({} as never, 'chat-2');
      expect(saved()).toBe('/ask/chat-1');
      handlers.deleteChat({} as never, 'chat-1');
      expect(saved()).toBe('/');
    } finally {
      db.close();
    }
  });
});
