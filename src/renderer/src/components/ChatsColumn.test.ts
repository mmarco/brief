// @vitest-environment jsdom
/**
 * Sidebar → Chats (D51): one-line entries, relative time and delete action.
 *
 * Deleting is a confirm-then-cascade, so the test pins that a refused confirm
 * deletes nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { CHATS_COPY, ChatsColumn, relativeTime, briefDateGroup } from './ChatsColumn.js';
import type { ChatSummary } from '../../../shared/web/types.js';
import { formatListDate } from '../lib/listDate';
import { setBriefForTests } from '../lib/brief.js';

const h = React.createElement;
const NOW = Date.UTC(2026, 8, 15, 12, 0);
const MINUTE = 60_000;

let container: HTMLDivElement;
let root: Root;

function chat(overrides: Partial<ChatSummary> = {}): ChatSummary {
  return {
    id: 'chat-1',
    title: 'Q3 launch timing',
    titleIsCustom: false,
    lastActiveAt: NOW - 2 * 60 * MINUTE,
    messageCount: 4,
    hasRemovedSources: false,
    streaming: false,
    ...overrides,
  };
}

function stubBrief(
  rows: ChatSummary[],
  /** Pass a rejecting impl to drive the delete-failed branch. */
  deleteImpl?: (chatId: string) => Promise<void>,
): {
  list: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
} {
  const list = vi.fn(async () => ({ rows, nextCursor: null }));
  const remove = deleteImpl === undefined ? vi.fn(async () => undefined) : vi.fn(deleteImpl);
  setBriefForTests({
    listChats: list,
    deleteChat: remove,
    onChatsChanged: () => () => undefined,
  });
  return { list, remove };
}

const testId = (id: string): HTMLElement | null => container.querySelector(`[data-testid="${id}"]`);

async function mount(): Promise<void> {
  act(() => {
    root.render(h(MemoryRouter, null, h(ChatsColumn, { now: NOW })));
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  setBriefForTests(null);
});

describe('relativeTime', () => {
  it('reads as a sidebar would show it', () => {
    expect(relativeTime(NOW, NOW)).toBe('just now');
    expect(relativeTime(NOW - 30 * 1000, NOW)).toBe('just now');
    expect(relativeTime(NOW - 5 * MINUTE, NOW)).toBe('5m');
    expect(relativeTime(NOW - 3 * 60 * MINUTE, NOW)).toBe('3h');
    expect(relativeTime(NOW - 3 * 24 * 60 * MINUTE, NOW)).toBe('3d');
    expect(relativeTime(NOW - 21 * 24 * 60 * MINUTE, NOW)).toBe('3w');
  });

  it('never reports a negative age for a clock that moved', () => {
    expect(relativeTime(NOW + 5 * MINUTE, NOW)).toBe('just now');
  });
});

describe('ChatsColumn', () => {
  it('keeps its first list in flight and queues one quiet revalidation for early events', async () => {
    let finishInitial!: (page: { rows: ChatSummary[]; nextCursor: null }) => void;
    let changed: (() => void) | undefined;
    const foreground = vi.fn(
      () =>
        new Promise<{ rows: ChatSummary[]; nextCursor: null }>((resolve) => {
          finishInitial = resolve;
        }),
    );
    const background = vi.fn(async () => ({ rows: [chat({ id: 'fresh', title: 'Fresh chat' })], nextCursor: null }));
    setBriefForTests({
      listChats: foreground,
      backgroundReads: { listChats: background },
      onChatsChanged: (callback: () => void) => {
        changed = callback;
        return () => {};
      },
    });
    await mount();
    act(() => {
      changed?.();
      changed?.();
    });
    expect(foreground).toHaveBeenCalledTimes(1);
    await act(async () => finishInitial({ rows: [chat({ id: 'old', title: 'Old chat' })], nextCursor: null }));
    expect(background).toHaveBeenCalledTimes(1);
    expect(testId('chat-row-fresh')).not.toBeNull();
    expect(testId('chat-row-old')).toBeNull();
  });

  it('does not let a late quiet list replace an explicit delete readback', async () => {
    let changed: (() => void) | undefined;
    let finishQuiet!: (page: { rows: ChatSummary[]; nextCursor: null }) => void;
    let deleted = false;
    const foreground = vi.fn(async () => ({
      rows: deleted ? [chat({ id: 'survivor', title: 'Survivor' })] : [chat()],
      nextCursor: null,
    }));
    const background = vi.fn(
      () =>
        new Promise<{ rows: ChatSummary[]; nextCursor: null }>((resolve) => {
          finishQuiet = resolve;
        }),
    );
    setBriefForTests({
      listChats: foreground,
      backgroundReads: { listChats: background },
      onChatsChanged: (callback: () => void) => {
        changed = callback;
        return () => {};
      },
      deleteChat: async () => {
        deleted = true;
      },
    });
    await mount();
    act(() => changed?.());
    expect(background).toHaveBeenCalledTimes(1);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => testId('chat-delete-chat-1')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(testId('chat-row-chat-1')).toBeNull();
    await act(async () => finishQuiet({ rows: [chat({ id: 'stale' })], nextCursor: null }));
    expect(testId('chat-row-survivor')).not.toBeNull();
    expect(testId('chat-row-stale')).toBeNull();
    confirm.mockRestore();
  });

  it('invites a first question when there are no chats', async () => {
    stubBrief([]);
    await mount();
    expect(container.textContent).toContain(CHATS_COPY.empty);
  });

  it('shows a single title/time entry, keeps the message count accessible, and links to the chat', async () => {
    stubBrief([chat()]);
    await mount();
    const row = testId('chat-row-chat-1')!;
    const link = row.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/ask/chat-1');
    expect(link.querySelector('.chats__title')?.textContent).toBe('Q3 launch timing');
    expect(link.querySelector('.chats__meta')?.textContent).toBe(formatListDate(chat().lastActiveAt, false, NOW));
    expect(link.textContent).toContain('4 messages');
    expect(row.querySelector('.chats__delete')?.getAttribute('aria-label')).toBe('Delete chat: Q3 launch timing');
    expect(testId('chats-new')).toBeNull();
    expect(row.textContent).not.toContain('Rename');
  });

  it('shows the opening question and answer preview on a Contact-linked session', async () => {
    stubBrief([
      chat({
        id: 'linked',
        title: 'Designer loop?',
        contactId: 'jonas',
        contactName: 'Jonas Berg',
        openingQuestion: 'What did Jonas decide?',
        answerPreview: 'Jonas approved the smaller pilot.',
      }),
      chat({ id: 'plain', title: 'Q3 launch timing' }),
    ]);
    await mount();
    const linked = testId('chat-row-linked')!;
    expect(linked.querySelector('.chats__title')?.textContent).toBe('What did Jonas decide?');
    expect(linked.querySelector('.chats__preview')?.textContent).toBe('Jonas approved the smaller pilot.');
    expect(linked.querySelector('.chats__contact')).toBeNull();
    expect(linked.querySelector('a')?.getAttribute('href')).toBe('/ask/linked');
    expect(testId('chat-row-plain')!.querySelector('.chats__contact')).toBeNull();
  });

  it('marks a chat whose sources Brief no longer has', async () => {
    stubBrief([chat({ hasRemovedSources: true })]);
    await mount();
    expect(testId('chat-removed-chat-1')!.getAttribute('title')).toBe(CHATS_COPY.removedSources);
  });

  it('deletes only after the confirm is accepted', async () => {
    const { remove } = stubBrief([chat()]);
    await mount();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    act(() => {
      testId('chat-delete-chat-1')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(remove).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    act(() => {
      testId('chat-delete-chat-1')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(remove).toHaveBeenCalledWith('chat-1');
    confirm.mockRestore();
  });

  it('says so when the delete fails, and keeps the row', async () => {
    // A rejected deleteChat used to close the confirm dialog and do nothing
    // visible, so the chat and its saved copies of every source looked gone
    // and were not. A chat whose parent chain outran SQLite's trigger depth
    // hit exactly this.
    stubBrief([chat()], async () => {
      throw new Error('too many levels of trigger recursion');
    });
    await mount();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    act(() => {
      testId('chat-delete-chat-1')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(testId('chats-delete-error')?.textContent).toContain('trigger recursion');
    // The row is still there, because the chat still is.
    expect(testId('chat-row-chat-1')).not.toBeNull();
    confirm.mockRestore();
  });
});

it('groups saved Ask sessions by their actual activity dates and retains their existing URLs', async () => {
  const now = new Date(2026, 8, 18, 12).getTime();
  expect(briefDateGroup(now - MINUTE, now)).toBe('Today');
  expect(briefDateGroup(now - 24 * 60 * MINUTE, now)).toBe('Yesterday');
  expect(briefDateGroup(now - 3 * 24 * 60 * MINUTE, now)).toBe('This week');
  expect(briefDateGroup(now - 8 * 24 * 60 * MINUTE, now)).toBe('Earlier');
  stubBrief([chat(), chat({ id: 'old', lastActiveAt: NOW - 8 * 24 * 60 * MINUTE })]);
  await mount();
  expect(container.querySelectorAll('.chat-rail-heading')).toHaveLength(2);
  expect(container.querySelector('a[href="/ask/chat-1"]')).not.toBeNull();
  expect(container.querySelectorAll('.chat-rail-heading--first')).toHaveLength(1);
  expect(container.querySelector('.chat-rail-heading')?.classList.contains('chat-rail-heading--first')).toBe(true);
  expect(container.querySelector('.assistant-list__header button')?.textContent).toContain('New conversation');
});
