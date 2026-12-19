// @vitest-environment jsdom
// Value: protects=a read choice Brief saved tells the sidebar's unread count to re-read, and a failed save neither tells it nor keeps the choice; fails_when=the READ_STATE_CHANGED dispatch is dropped, fires before the save settles or on a failed save; why_new=no test covers useReadState; useInboxFilterCounts.test.ts covers only the listener; seam=none
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InspectionItem } from '../../../shared/web/sourceInspection';
import {
  READ_STATE_CHANGED,
  inboxFilterCounts,
  useInboxFilterCounts,
  useInboxFilterCountsOwner,
} from './useInboxFilterCounts';
import type { InboxFilterAccountCount } from '../../../shared/web/inboxConversations';
import { useReadState, type ChosenGroup, type ReadState } from './useReadState';
import type { ChatLocalChange, ChatReadJob } from '../../../shared/web/chat';
import { setBriefForTests } from './brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = { id: 'gmail:1', timestamp: Date.now(), unread: true } as InspectionItem;
let host: HTMLDivElement, root: Root, state: ReadState | undefined;
function Probe(): null {
  state = useReadState([row], null);
  return null;
}
const heard = vi.fn();
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  window.addEventListener(READ_STATE_CHANGED, heard);
  heard.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.removeEventListener(READ_STATE_CHANGED, heard);
});

it('drops the read action on a held item when it expires', async () => {
  await act(async () => root.render(React.createElement(Probe)));
  expect(state!.unreadOf({ ...row, timestamp: Date.now() - 32 * 86400000 })).toBeUndefined();
  expect(state!.unreadOf({ ...row, timestamp: null })).toBeUndefined();
});

it('tells the sidebar once a read choice is saved, not before', async () => {
  let save: () => void = () => undefined;
  const setRecordRead = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        save = resolve;
      }),
  );
  setBriefForTests({ setRecordRead });
  await act(async () => root.render(React.createElement(Probe)));
  act(() => state!.mark(row.id, true));
  expect(setRecordRead).toHaveBeenCalledWith(row.id, true);
  expect(state!.unreadOf(row)).toBe(false);
  expect(heard).not.toHaveBeenCalled();
  await act(async () => save());
  expect(heard).toHaveBeenCalledTimes(1);
});

it('a choice Brief could not save falls back to the list and tells the sidebar nothing', async () => {
  setBriefForTests({
    setRecordRead: vi.fn(async () => {
      throw new Error('database is locked');
    }),
  });
  await act(async () => root.render(React.createElement(Probe)));
  await act(async () => state!.mark(row.id, true));
  expect(state!.unreadOf(row)).toBe(true);
  expect(state!.delta).toBe(0);
  expect(heard).not.toHaveBeenCalled();
});

it('an explicit unread choice survives rejection of an earlier automatic read', async () => {
  let reject: (error: Error) => void = () => {};
  setBriefForTests({ setRecordRead: vi.fn(() => new Promise<void>((_, r) => (reject = r))) });
  await act(async () => root.render(React.createElement(Probe)));
  act(() => state!.mark(row.id, true));
  act(() => {
    state!.chooseUnread(row.id);
  });
  await act(async () => reject(Error('old request failed')));
  expect(state!.unreadOf(row)).toBe(true);
  expect(state!.error).toBe('');
});
it('explicit unread before visibility suppresses automatic marking and failed choices can retry', async () => {
  const save = vi.fn().mockRejectedValueOnce(Error('locked')).mockResolvedValue(undefined);
  setBriefForTests({ setRecordRead: save });
  function Open({ id }: { id: string | null }) {
    state = useReadState([row], id, row.id);
    return null;
  }
  await act(async () => root.render(React.createElement(Open, { id: null })));
  act(() => {
    state!.chooseUnread(row.id);
  });
  await act(async () => root.render(React.createElement(Open, { id: row.id })));
  expect(save).not.toHaveBeenCalled();
  await act(async () => state!.mark(row.id, true));
  expect(state!.error).toContain('Could not save');
  await act(async () => state!.retry());
  expect(state!.unreadOf(row)).toBe(false);
});

it('an explicit unread choice retires a failed automatic read so Retry cannot mark it read again', async () => {
  const save = vi.fn().mockRejectedValueOnce(Error('locked')).mockResolvedValue(undefined);
  setBriefForTests({ setRecordRead: save });
  function Open() {
    state = useReadState([row], row.id, row.id);
    return null;
  }
  await act(async () => root.render(React.createElement(Open)));
  expect(save).toHaveBeenCalledWith(row.id, true);
  expect(state!.error).toContain('Could not save');
  act(() => {
    state!.chooseUnread(row.id);
  });
  expect(state!.unreadOf(row)).toBe(true);
  expect(state!.error).toBe('');
  await act(async () => state!.retry());
  expect(save).toHaveBeenCalledTimes(1);
});

it('rolls back a failed chat unread write to the prior local choice while keeping its visibility fence', async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  setBriefForTests({ setRecordRead: save });
  function Open({ id }: { id: string | null }) {
    state = useReadState([row], id, row.id);
    return null;
  }
  await act(async () => root.render(React.createElement(Open, { id: null })));
  await act(async () => state!.mark(row.id, true));
  expect(state!.unreadOf(row)).toBe(false);
  let settle!: (saved: boolean) => void;
  act(() => {
    settle = state!.chooseUnread(row.id);
  });
  expect(state!.unreadOf(row)).toBe(true);
  act(() => settle(false));
  expect(state!.unreadOf(row)).toBe(false);
  await act(async () => root.render(React.createElement(Open, { id: row.id })));
  expect(save).toHaveBeenCalledTimes(1);
});

it('ignores stale unread settlement after a newer choice for the same message', async () => {
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined) });
  await act(async () => root.render(React.createElement(Probe)));
  let stale!: (saved: boolean) => void;
  act(() => {
    stale = state!.chooseUnread(row.id);
    state!.mark(row.id, true);
  });
  expect(state!.unreadOf(row)).toBe(false);
  act(() => stale(false));
  expect(state!.unreadOf(row)).toBe(false);
  let first!: (saved: boolean) => void, latest!: (saved: boolean) => void;
  act(() => {
    first = state!.chooseUnread(row.id);
    latest = state!.chooseUnread(row.id);
  });
  act(() => first(false));
  expect(state!.unreadOf(row)).toBe(true);
  act(() => latest(false));
  expect(state!.unreadOf(row)).toBe(true);
});

// Value: protects=choosing an Inbox group marks its target read at once, chats also start the conversation Mark read job, and the row and count show it until the list carries it; fails_when=choose writes for a read group, a chat skips the job, a failed save or job leaves the row drawn read, a finished job leaves the sidebar stale, or a later opening marks the target twice; why_new=read on choosing (speed-inbox-and-unread D5) is new; seam=none
const chatRef = { source: 'slack', accountId: 'S', nativeConversationId: 'C' } as const;
const runningJob: ChatReadJob = { id: 'j', state: 'running', total: 3, processed: 0, skipped: 0, error: null };
const target = { id: 't', timestamp: Date.now(), unread: true } as InspectionItem;
interface GroupProps {
  listed: ReadonlyMap<string, number>;
  jobs?: readonly ChatReadJob[];
  rows?: readonly InspectionItem[];
  opened?: string | null;
  opening?: string | null;
}
function Group({ listed, jobs = [], rows = [], opened = null, opening = opened }: GroupProps): null {
  state = useReadState(rows, opened, opening, { listed, jobs });
  return null;
}
const listed2 = new Map([['g', 2]]);
const mailGroup = (unreadCount: number): ChosenGroup => ({
  key: 'g',
  targetId: 't',
  unreadCount,
  targetUnread: unreadCount > 0,
  chat: null,
});

it('choosing an unread mail group marks only its target and leaves the rest of the group unread', async () => {
  const setRecordRead = vi.fn().mockResolvedValue(undefined),
    markChatConversationRead = vi.fn();
  setBriefForTests({ setRecordRead, markChatConversationRead });
  await act(async () => root.render(React.createElement(Group, { listed: listed2 })));
  await act(async () => state!.choose(mailGroup(2)));
  expect(setRecordRead).toHaveBeenCalledTimes(1);
  expect(setRecordRead).toHaveBeenCalledWith('t', true);
  expect(markChatConversationRead).not.toHaveBeenCalled();
  expect(state!.groupUnread('g')).toBe(true);
  expect(state!.delta).toBe(-1);
});

it('choosing a mail group with one unread message draws it read', async () => {
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead: vi.fn() });
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 1]]) })));
  await act(async () => state!.choose(mailGroup(1)));
  expect(state!.groupUnread('g')).toBe(false);
  expect(state!.delta).toBe(-1);
});

it('choosing a chat group marks the target and starts the conversation Mark read job', async () => {
  const setRecordRead = vi.fn().mockResolvedValue(undefined),
    markChatConversationRead = vi.fn().mockResolvedValue(runningJob);
  setBriefForTests({ setRecordRead, markChatConversationRead });
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 3]]) })));
  await act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 3, targetUnread: true, chat: chatRef }));
  expect(setRecordRead).toHaveBeenCalledWith('t', true);
  expect(markChatConversationRead).toHaveBeenCalledWith(chatRef);
  expect(state!.groupUnread('g')).toBe(false);
  expect(state!.delta).toBe(-3);
});

it('choosing a group with nothing unread writes nothing', async () => {
  const setRecordRead = vi.fn().mockResolvedValue(undefined),
    markChatConversationRead = vi.fn().mockResolvedValue(runningJob);
  setBriefForTests({ setRecordRead, markChatConversationRead });
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 0]]) })));
  await act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 0, targetUnread: false, chat: chatRef }));
  expect(setRecordRead).not.toHaveBeenCalled();
  expect(markChatConversationRead).not.toHaveBeenCalled();
  expect(state!.groupUnread('g')).toBeUndefined();
});

// Value: protects=a group whose target is read but whose older message is unread is not drawn read, counted down or written for mail, and a chat still reads its whole conversation without writing the target; fails_when=choose assumes the target is unread whenever unreadCount > 0; why_new=final review finding 3 (speed-inbox-and-unread); seam=none
it('choosing a mail group whose target is read writes nothing and leaves the row and count as listed', async () => {
  const setRecordRead = vi.fn().mockResolvedValue(undefined),
    markChatConversationRead = vi.fn();
  setBriefForTests({ setRecordRead, markChatConversationRead });
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 1]]) })));
  await act(async () => state!.choose({ ...mailGroup(1), targetUnread: false }));
  expect(setRecordRead).not.toHaveBeenCalled();
  expect(markChatConversationRead).not.toHaveBeenCalled();
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
});
it('choosing a chat group whose target is read starts the job without writing the target', async () => {
  const setRecordRead = vi.fn().mockResolvedValue(undefined),
    markChatConversationRead = vi.fn().mockResolvedValue(runningJob);
  setBriefForTests({ setRecordRead, markChatConversationRead });
  await act(async () => root.render(React.createElement(Group, { listed: listed2 })));
  await act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 2, targetUnread: false, chat: chatRef }));
  expect(setRecordRead).not.toHaveBeenCalled();
  expect(markChatConversationRead).toHaveBeenCalledWith(chatRef);
  expect(state!.groupUnread('g')).toBe(false);
  expect(state!.delta).toBe(-2);
});

it('the list wins once it carries a different unread count for the chosen group', async () => {
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead: vi.fn() });
  await act(async () => root.render(React.createElement(Group, { listed: listed2 })));
  await act(async () => state!.choose(mailGroup(2)));
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 1]]) })));
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
});

it('a chosen group whose read could not be saved returns to unread with the notice', async () => {
  setBriefForTests({ setRecordRead: vi.fn().mockRejectedValue(Error('locked')), markChatConversationRead: vi.fn() });
  await act(async () => root.render(React.createElement(Group, { listed: listed2 })));
  await act(async () => state!.choose(mailGroup(2)));
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
  expect(state!.error).toBe('Could not save this read choice.');
});

it('a failed chat Mark read job returns the group to unread and Retry starts it again', async () => {
  // A restarted job has its own ID.
  const markChatConversationRead = vi
    .fn()
    .mockResolvedValueOnce(runningJob)
    .mockResolvedValue({ ...runningJob, id: 'j2' });
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead });
  const listed = new Map([['g', 3]]);
  await act(async () => root.render(React.createElement(Group, { listed })));
  await act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 3, targetUnread: true, chat: chatRef }));
  expect(state!.groupUnread('g')).toBe(false);
  await act(async () =>
    root.render(
      React.createElement(Group, { listed, jobs: [{ ...runningJob, state: 'failed', error: 'chat-read-failed' }] }),
    ),
  );
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
  expect(state!.error).toBe('Could not save this read choice.');
  await act(async () => state!.retry());
  expect(markChatConversationRead).toHaveBeenCalledTimes(2);
  expect(markChatConversationRead).toHaveBeenLastCalledWith(chatRef);
  expect(state!.error).toBe('');
});

// Value: protects=a chat Mark read job a worker crash paused (nothing resumes it) ends the chosen group's overlay
// and offers Retry, so the row is not drawn read while messages stay unread; fails_when=paused leaves the overlay
// running for the session; why_new=final review B Important 1 (the worker's resume was removed)
it('a paused chat Mark read job returns the group to unread and Retry starts it again', async () => {
  const markChatConversationRead = vi
    .fn()
    .mockResolvedValueOnce(runningJob)
    .mockResolvedValue({ ...runningJob, id: 'j2' });
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead });
  const listed = new Map([['g', 3]]);
  await act(async () => root.render(React.createElement(Group, { listed })));
  await act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 3, targetUnread: true, chat: chatRef }));
  expect(state!.groupUnread('g')).toBe(false);
  await act(async () =>
    root.render(React.createElement(Group, { listed, jobs: [{ ...runningJob, state: 'paused', processed: 1 }] })),
  );
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
  expect(state!.error).toBe('Could not save this read choice.');
  await act(async () => state!.retry());
  expect(markChatConversationRead).toHaveBeenCalledTimes(2);
});

it('a finished chat Mark read job tells the sidebar once', async () => {
  setBriefForTests({
    setRecordRead: vi.fn().mockResolvedValue(undefined),
    markChatConversationRead: vi.fn().mockResolvedValue(runningJob),
  });
  const listed = new Map([['g', 3]]);
  await act(async () => root.render(React.createElement(Group, { listed })));
  await act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 3, targetUnread: true, chat: chatRef }));
  heard.mockClear();
  const jobs = [{ ...runningJob, state: 'complete' as const, processed: 3 }];
  await act(async () => root.render(React.createElement(Group, { listed, jobs })));
  await act(async () => root.render(React.createElement(Group, { listed, jobs: [...jobs] })));
  expect(heard).toHaveBeenCalledTimes(1);
});

it('Mark unread right after choosing stops the chosen-group overlay and counts the target again', async () => {
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead: vi.fn() });
  await act(async () => root.render(React.createElement(Group, { listed: listed2, rows: [target] })));
  await act(async () => state!.choose(mailGroup(2)));
  expect(state!.delta).toBe(-1);
  act(() => {
    state!.chooseUnread('t');
  });
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.unreadOf(target)).toBe(true);
  expect(state!.delta).toBe(0);
});

it('Mark unread through mark (U, the header button) also stops the chosen-group overlay', async () => {
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead: vi.fn() });
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 1]]), rows: [target] })));
  await act(async () => state!.choose(mailGroup(1)));
  expect(state!.groupUnread('g')).toBe(false);
  await act(async () => state!.mark('t', false));
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
});

it('opening a chosen target does not mark it a second time', async () => {
  const setRecordRead = vi.fn().mockResolvedValue(undefined);
  setBriefForTests({ setRecordRead, markChatConversationRead: vi.fn() });
  await act(async () =>
    root.render(React.createElement(Group, { listed: listed2, rows: [target], opened: null, opening: null })),
  );
  await act(async () => state!.choose(mailGroup(2)));
  await act(async () =>
    root.render(React.createElement(Group, { listed: listed2, rows: [target], opened: 't', opening: 't' })),
  );
  expect(setRecordRead).toHaveBeenCalledTimes(1);
});

// Value: protects=a chosen group's overlay ends the first time a list read carries another count, so new unread mail that brings the count back is shown; fails_when=the overlay is kept and reapplies when the count returns to its base; why_new=review finding r1-2 (speed-inbox-and-unread); seam=none
it('a chosen group the list caught up with stays caught up when its count returns to the chosen base', async () => {
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead: vi.fn() });
  await act(async () => root.render(React.createElement(Group, { listed: listed2 })));
  await act(async () => state!.choose(mailGroup(2)));
  expect(state!.groupUnread('g')).toBe(true);
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 1]]) })));
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 2]]) })));
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
});

// Value: protects=a chat Mark read job settles only for the choice that started it, so a superseded job's failure neither undoes a newer choice nor offers Retry; fails_when=a late failure of an older job drops the newer overlay, sets the error, or Retry restarts an obsolete choice; why_new=review finding r1-3 (speed-inbox-and-unread); seam=none
const job = (id: string, state: ChatReadJob['state'] = 'running'): ChatReadJob => ({ ...runningJob, id, state });
const chatGroup: ChosenGroup = { key: 'g', targetId: 't', unreadCount: 3, targetUnread: true, chat: chatRef };
const listed3 = new Map([['g', 3]]);
it('a superseded chat job failing changes nothing, and the current one still offers Retry', async () => {
  const markChatConversationRead = vi
    .fn()
    .mockResolvedValueOnce(job('j1'))
    .mockResolvedValueOnce(job('j2'))
    .mockResolvedValue(job('j3'));
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead });
  await act(async () => root.render(React.createElement(Group, { listed: listed3 })));
  await act(async () => state!.choose(chatGroup));
  await act(async () => state!.choose(chatGroup));
  await act(async () => root.render(React.createElement(Group, { listed: listed3, jobs: [job('j1', 'failed')] })));
  expect(state!.error).toBe('');
  expect(state!.groupUnread('g')).toBe(false);
  await act(async () => state!.retry());
  expect(markChatConversationRead).toHaveBeenCalledTimes(2);
  await act(async () =>
    root.render(React.createElement(Group, { listed: listed3, jobs: [job('j2', 'failed'), job('j1', 'failed')] })),
  );
  expect(state!.error).toBe('Could not save this read choice.');
  expect(state!.groupUnread('g')).toBeUndefined();
  await act(async () => state!.retry());
  expect(markChatConversationRead).toHaveBeenCalledTimes(3);
  expect(markChatConversationRead).toHaveBeenLastCalledWith(chatRef);
});
// Value: protects=a chosen chat row stays read while its conversation Mark read job runs, though the target's own save re-reads the list with a partial count; fails_when=the overlay retires on the first count change while the job runs (the row turns bold again mid-job), or the overlay outlives the job once the list carries the saved state; why_new=final review finding 2 (speed-inbox-and-unread); seam=none
it('a chosen chat row stays read while its job runs, and the list wins after the job completes', async () => {
  setBriefForTests({
    setRecordRead: vi.fn().mockResolvedValue(undefined),
    markChatConversationRead: vi.fn().mockResolvedValue(job('j1')),
  });
  await act(async () => root.render(React.createElement(Group, { listed: listed3 })));
  await act(async () => state!.choose(chatGroup));
  // The target's save re-reads page 1 before the job has read the rest.
  await act(async () => root.render(React.createElement(Group, { listed: listed2, jobs: [job('j1')] })));
  expect(state!.groupUnread('g')).toBe(false);
  expect(state!.delta).toBe(-2);
  // The job completes before the list re-reads: the row does not flicker back to unread.
  await act(async () => root.render(React.createElement(Group, { listed: listed2, jobs: [job('j1', 'complete')] })));
  expect(state!.groupUnread('g')).toBe(false);
  // The re-read after the job carries the saved state: the entry is gone and the list's value draws.
  await act(async () =>
    root.render(React.createElement(Group, { listed: new Map([['g', 0]]), jobs: [job('j1', 'complete')] })),
  );
  expect(state!.groupUnread('g')).toBeUndefined();
  expect(state!.delta).toBe(0);
  await act(async () =>
    root.render(React.createElement(Group, { listed: new Map([['g', 1]]), jobs: [job('j1', 'complete')] })),
  );
  expect(state!.groupUnread('g')).toBeUndefined();
});

it('a chat job failing after Mark unread of its target sets no error and no Retry', async () => {
  const markChatConversationRead = vi.fn().mockResolvedValue(job('j1'));
  setBriefForTests({ setRecordRead: vi.fn().mockResolvedValue(undefined), markChatConversationRead });
  await act(async () => root.render(React.createElement(Group, { listed: listed3 })));
  await act(async () => state!.choose(chatGroup));
  act(() => {
    state!.chooseUnread('t');
  });
  await act(async () => root.render(React.createElement(Group, { listed: listed3, jobs: [job('j1', 'failed')] })));
  expect(state!.error).toBe('');
  await act(async () => state!.retry());
  expect(markChatConversationRead).toHaveBeenCalledTimes(1);
});

// Value: protects=each read choice moves the Inbox counts at once (lib/useInboxFilterCounts.ts) by exactly what it
// changes, for its own account, until a count read carries it, and a failed save or job takes it back; fails_when=a
// choice moves no count before the re-read, moves it twice (choose plus its own target mark), moves it for a row that
// was already read, or keeps it after a failure; why_new=consolidate-inbox-filters 6.5 fix 1; seam=the count store
const pendingCount = () => inboxFilterCounts.snapshot().pending.reduce((n, p) => n + p.by, 0);
it('read choices pend their count change in the Inbox count store until saved, and drop it on failure', async () => {
  inboxFilterCounts.clear();
  let save!: () => void;
  const setRecordRead = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => (save = resolve)));
  setBriefForTests({ setRecordRead, markChatConversationRead: vi.fn() });
  const mailRow = { id: 'm', timestamp: Date.now(), unread: true, source: 'gmail', accountId: 'G' } as InspectionItem;
  await act(async () => root.render(React.createElement(Group, { listed: listed2, rows: [mailRow] })));
  await act(async () => state!.choose({ ...mailGroup(2), account: { source: 'gmail', accountId: 'G' } }));
  // Choosing the group pends its target once, not again for the target's own mark.
  expect(inboxFilterCounts.snapshot().pending).toMatchObject([
    { source: 'gmail', accountId: 'G', by: -1, savedAfter: null },
  ]);
  await act(async () => save());
  expect(inboxFilterCounts.snapshot().pending[0]?.savedAfter).not.toBeNull();
  inboxFilterCounts.clear();
  // A row marked read pends -1; marked unread again, +1. An already read row pends nothing.
  setRecordRead.mockResolvedValue(undefined);
  await act(async () => state!.mark('m', true));
  await act(async () => state!.mark('m', true));
  expect(pendingCount()).toBe(-1);
  await act(async () => state!.mark('m', false));
  expect(pendingCount()).toBe(0);
  expect(inboxFilterCounts.snapshot().pending).toHaveLength(2);
  inboxFilterCounts.clear();
  setRecordRead.mockRejectedValueOnce(Error('locked'));
  await act(async () => state!.mark('m', true));
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
});
it("a chat group's choice pends its target with its save and the rest with its Mark read job", async () => {
  inboxFilterCounts.clear();
  setBriefForTests({
    setRecordRead: vi.fn().mockResolvedValue(undefined),
    markChatConversationRead: vi.fn().mockResolvedValue(runningJob),
  });
  await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 3]]) })));
  await act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 3, targetUnread: true, chat: chatRef }));
  expect(inboxFilterCounts.snapshot().pending).toMatchObject([
    { source: 'slack', accountId: 'S', by: -1, job: null },
    { source: 'slack', accountId: 'S', by: -2, job: 'j', savedAfter: null },
  ]);
  expect(inboxFilterCounts.snapshot().pending[0]?.savedAfter).not.toBeNull();
  await act(async () =>
    root.render(
      React.createElement(Group, { listed: new Map([['g', 3]]), jobs: [{ ...runningJob, state: 'failed' }] }),
    ),
  );
  expect(inboxFilterCounts.snapshot().pending).toMatchObject([{ by: -1 }]);
});

// Value: protects=a chat choice moves the Unread count by exactly the conversation's unread messages, never more,
// through its target's save and its job's progress, and its job settles the change after the Inbox page has gone;
// fails_when=the target is counted twice, a reply that carries part of the job is lowered by the whole job again, or
// a change whose page unmounted stays pending (count low, then counted twice) or survives a failed job;
// why_new=consolidate-inbox-filters 6.5 fix round 2; seam=the count store's owner hearing the job's events
describe('a chat choice through the Inbox counts', () => {
  let counts: ReturnType<typeof useInboxFilterCounts>;
  let chatLocal: ((change: ChatLocalChange) => void) | undefined;
  let countRows: InboxFilterAccountCount[];
  let sequence = 0;
  const rowsWith = (unread: number): InboxFilterAccountCount[] => [
    { source: 'slack', accountId: 'S', all: 20, unread, threadsWithNewReplies: 0, starred: 0, drafts: 0, sent: 0 },
  ];
  function Shell({ page }: { page: boolean }): React.ReactElement | null {
    useInboxFilterCountsOwner();
    counts = useInboxFilterCounts();
    return page ? React.createElement(Group, { listed: new Map([['g', 3]]) }) : null;
  }
  const unread = () => counts.sum({ kind: 'source', source: 'slack', accountId: null }, 'unread');
  const flush = async () => {
    for (let i = 0; i < 4; i++) await act(async () => {});
  };
  const jobEvent = async (job: Partial<ChatReadJob>) => {
    await act(async () =>
      chatLocal!({ sequence: ++sequence, kind: 'read', accountIds: ['S'], readJob: { ...runningJob, ...job } }),
    );
    await flush();
  };
  const choose = () =>
    act(async () => state!.choose({ key: 'g', targetId: 't', unreadCount: 3, targetUnread: true, chat: chatRef }));
  beforeEach(async () => {
    inboxFilterCounts.clear();
    countRows = rowsWith(10);
    setBriefForTests({
      setRecordRead: vi.fn().mockResolvedValue(undefined),
      markChatConversationRead: vi.fn().mockResolvedValue({ ...runningJob, total: 2 }),
      inboxFilterCounts: vi.fn(async () => countRows),
      onSourceDataChanged: () => () => undefined,
      onConnectorStatusChanged: () => () => undefined,
      onInboxLocalChanged: () => () => undefined,
      onChatLocalChanged: (cb: (change: ChatLocalChange) => void) => ((chatLocal = cb), () => undefined),
    });
    await act(async () => root.render(React.createElement(Shell, { page: true })));
    await flush();
    expect(unread()).toBe(10);
  });
  it('drops by exactly the conversation through the target save and the job progress', async () => {
    // The account holds more unread than the conversation, so no clamp can hide a second count of the target.
    countRows = rowsWith(9); // what the re-read after the target's save finds
    await choose();
    expect(unread()).toBe(7);
    await flush();
    expect(unread()).toBe(7);
    countRows = rowsWith(8); // the job has read one of the other two
    await jobEvent({ processed: 1 });
    await act(async () => window.dispatchEvent(new Event('focus')));
    await flush();
    expect(unread()).toBe(7);
    countRows = rowsWith(7);
    await jobEvent({ state: 'complete', processed: 2 });
    expect(unread()).toBe(7);
    expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  });
  it('a job that completes after the Inbox page has gone settles its change', async () => {
    countRows = rowsWith(9);
    await choose();
    await flush();
    await act(async () => root.render(React.createElement(Shell, { page: false })));
    countRows = rowsWith(7);
    await jobEvent({ state: 'complete', processed: 2 });
    expect(unread()).toBe(7);
    expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  });
  it('a job that fails after the Inbox page has gone takes its change back', async () => {
    countRows = rowsWith(9);
    await choose();
    await flush();
    await act(async () => root.render(React.createElement(Shell, { page: false })));
    await jobEvent({ state: 'failed' });
    expect(unread()).toBe(9);
    expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  });
});

// Value: protects=a host that cannot tell whether a record is in Inbox (Ask's thread pane) saves read choices without
// moving the Inbox counts optimistically, and still asks the counts to re-read once a save lands; fails_when=pendCounts
// false still pends a mark, an unread choice or a chosen group, or stops the READ_STATE_CHANGED re-read;
// why_new=merge review of #181 Minor 1; seam=inboxFilterCounts.snapshot().pending
it('pendCounts false saves choices without pending Inbox count changes', async () => {
  inboxFilterCounts.clear();
  const setRecordRead = vi.fn(async () => {});
  setBriefForTests({ setRecordRead, markChatConversationRead: vi.fn(() => new Promise(() => {})) });
  const held = {
    id: 'gmail:held',
    timestamp: Date.now(),
    unread: true,
    source: 'gmail',
    accountId: 'G',
  } as InspectionItem;
  function Ask(): null {
    state = useReadState([held], null, null, { pendCounts: false });
    return null;
  }
  await act(async () => root.render(React.createElement(Ask)));
  act(() => state!.mark(held.id, true));
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  await act(async () => undefined);
  expect(heard).toHaveBeenCalledTimes(1);
  let done!: (saved: boolean) => void;
  act(() => {
    done = state!.chooseUnread(held.id);
  });
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  act(() => done(true));
  act(() =>
    state!.choose({
      key: 'g',
      targetId: 'gmail:other',
      unreadCount: 2,
      targetUnread: true,
      chat: { source: 'slack', accountId: 'S', nativeConversationId: 'C' },
      account: { source: 'gmail', accountId: 'G' },
    }),
  );
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
});

// complete-uat-ws10-navigation-recovery D5: an address Brief opens by itself (launch restoration, a crash reload) is
// the document's entry, and marks nothing read on display until the user acts.
describe('the document entry', () => {
  const second = { id: 'gmail:2', timestamp: Date.now(), unread: true } as InspectionItem;
  async function renderAt(save: ReturnType<typeof vi.fn>, opened: string | null) {
    setBriefForTests({ setRecordRead: save });
    const { MemoryRouter } = await import('react-router-dom');
    const { NavigationHistoryProvider } = await import('./navigationHistoryContext');
    function Open({ id }: { id: string | null }) {
      state = useReadState([row, second], id, id);
      return null;
    }
    const tree = (id: string | null) =>
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox?record=gmail%3A1'] },
        React.createElement(NavigationHistoryProvider, null, React.createElement(Open, { id })),
      );
    await act(async () => root.render(tree(opened)));
    return (id: string | null) => act(async () => root.render(tree(id)));
  }

  it('entry display marks nothing', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    await renderAt(save, row.id);
    expect(save).not.toHaveBeenCalled();
    expect(state!.unreadOf(row)).toBe(true);
  });

  it('choosing after entry marks the conversation, and another opening marks on display', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const reopen = await renderAt(save, row.id);
    expect(save).not.toHaveBeenCalled();
    await act(async () =>
      state!.choose({ key: 'g1', targetId: row.id, unreadCount: 1, targetUnread: true, chat: null }),
    );
    expect(save).toHaveBeenCalledWith(row.id, true);
    // Previous/Next: another opening in the same visit is the user's, so it marks once displayed.
    await reopen(second.id);
    expect(save).toHaveBeenCalledWith(second.id, true);
  });

  it('explicit unread survives the entry', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const reopen = await renderAt(save, row.id);
    act(() => {
      state!.chooseUnread(row.id);
    });
    await reopen(row.id);
    expect(save.mock.calls.filter(([, read]) => read === true)).toEqual([]);
    expect(state!.unreadOf(row)).toBe(true);
  });
});

// Review finding 1: returning to the entry visit by Back marks normally, even when the page in between has no read host.
it('Back to the entry visit after a page without a read host marks on display', async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  setBriefForTests({ setRecordRead: save });
  const { MemoryRouter, useLocation } = await import('react-router-dom');
  const { NavigationHistoryProvider, useNavigationHistory } = await import('./navigationHistoryContext');
  let navigation!: ReturnType<typeof useNavigationHistory>;
  function Open() {
    state = useReadState([row], row.id, row.id);
    return null;
  }
  function View() {
    navigation = useNavigationHistory();
    return useLocation().pathname === '/inbox' ? React.createElement(Open) : null;
  }
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox?record=gmail%3A1'] },
        React.createElement(NavigationHistoryProvider, null, React.createElement(View)),
      ),
    ),
  );
  expect(save).not.toHaveBeenCalled();
  await act(async () => navigation.navigate('/contact/c1', { intent: 'drilldown' }));
  await act(async () => navigation.go(-1));
  expect(save).toHaveBeenCalledWith(row.id, true);
});

// Row read actions (harmonize-inbox-view-controls D7): whole-conversation Mark as read for mail and chats, Mark as unread
// of the row's target, each drawn and counted at once with rollback.
describe('row read actions', () => {
  const mailRef = { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 'thread' } } as const;
  const mail = (unreadCount: number, targetUnread = unreadCount > 0): ChosenGroup => ({
    key: 'g',
    targetId: 't',
    unreadCount,
    targetUnread,
    chat: null,
    conversation: mailRef,
    account: { source: 'gmail', accountId: 'G' },
  });
  // Value: protects=Mark as read on a mail row reads the whole thread through one call and draws it read at once,
  // even when its target is already read (spec "Mark a mail thread read from the row"); fails_when=only the target is
  // written, the row stays unread, or a double click writes twice; why_new=5.2
  it('marks a whole mail thread read through one call, draws it read at once, and ignores a repeat while pending', async () => {
    let answer: (value: { marked: number }) => void = () => undefined;
    const markInboxConversationRead = vi.fn(() => new Promise<{ marked: number }>((r) => (answer = r))),
      setRecordRead = vi.fn().mockResolvedValue(undefined);
    setBriefForTests({ markInboxConversationRead, setRecordRead, markChatConversationRead: vi.fn() });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 3]]) })));
    act(() => state!.markGroupRead(mail(3, false)));
    act(() => state!.markGroupRead(mail(3, false)));
    expect(markInboxConversationRead).toHaveBeenCalledTimes(1);
    expect(markInboxConversationRead).toHaveBeenCalledWith(mailRef, undefined);
    expect(setRecordRead).not.toHaveBeenCalled();
    expect(state!.groupUnread('g')).toBe(false);
    expect(state!.delta).toBe(-3);
    await act(async () => answer({ marked: 3 }));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(state!.groupUnread('g')).toBe(false);
  });
  // Value: protects=Mark as read on a chat row is the existing whole-conversation job; fails_when=a chat row calls the
  // mail operation; why_new=5.2
  it('marks a chat conversation read through its Mark read job', async () => {
    const markInboxConversationRead = vi.fn(),
      markChatConversationRead = vi.fn().mockResolvedValue(runningJob);
    setBriefForTests({
      markInboxConversationRead,
      markChatConversationRead,
      setRecordRead: vi.fn().mockResolvedValue(undefined),
    });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 2]]) })));
    await act(async () =>
      state!.markGroupRead({ key: 'g', targetId: 't', unreadCount: 2, targetUnread: true, chat: chatRef }),
    );
    expect(markChatConversationRead).toHaveBeenCalledWith(chatRef);
    expect(markInboxConversationRead).not.toHaveBeenCalled();
    expect(state!.groupUnread('g')).toBe(false);
  });
  // Value: protects=a refused mail read restores the row and reports a failed action that Retry repeats; fails_when=the
  // row stays drawn read or Retry does nothing; why_new=5.2
  it('restores a mail row whose read was refused, and Retry repeats the call', async () => {
    const markInboxConversationRead = vi
      .fn()
      .mockRejectedValueOnce(new Error('database is locked'))
      .mockResolvedValue({ marked: 2 });
    setBriefForTests({ markInboxConversationRead, setRecordRead: vi.fn(), markChatConversationRead: vi.fn() });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 2]]) })));
    await act(async () => state!.markGroupRead(mail(2)));
    expect(state!.groupUnread('g')).toBeUndefined();
    expect(state!.delta).toBe(0);
    expect(state!.error).toBe('Could not save this read choice.');
    await act(async () => state!.retry());
    expect(markInboxConversationRead).toHaveBeenCalledTimes(2);
    expect(state!.error).toBe('');
  });
  // Value: protects=Mark as unread on a read row writes the target unread and draws the row unread at once
  // (spec "Inbox rows offer read actions on hover"); fails_when=the row stays drawn read until a re-read; why_new=5.2
  it('marks a read mail row unread through its target and draws it unread at once', async () => {
    const setRecordRead = vi.fn().mockResolvedValue(undefined);
    setBriefForTests({ setRecordRead, markInboxConversationRead: vi.fn(), markChatConversationRead: vi.fn() });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 0]]) })));
    await act(async () => state!.markGroupUnread(mail(0)));
    expect(setRecordRead).toHaveBeenCalledWith('t', false);
    expect(state!.groupUnread('g')).toBe(true);
    expect(state!.delta).toBe(1);
  });
});

// Final review Important 1 and 2 (harmonize-inbox-view-controls): a row's read actions follow what the row shows, not
// the list's last counts, ignore input while a read runs, and settle on what main marked.
describe('row read actions follow the row as shown', () => {
  const mailRef = { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 'thread' } } as const;
  const stale = (unreadCount: number): ChosenGroup => ({
    key: 'g',
    targetId: 't',
    unreadCount,
    targetUnread: unreadCount > 0,
    chat: null,
    conversation: mailRef,
    account: { source: 'gmail', accountId: 'G' },
  });
  // Value: protects=Mark as read right after Mark as unread reads the row, though the list still says it was read;
  // fails_when=the stale count (0) makes Mark as read do nothing; why_new=final review Important 1
  it('marks a row read right after marking it unread, before the list re-reads', async () => {
    const markInboxConversationRead = vi.fn().mockResolvedValue({ marked: 1 }),
      setRecordRead = vi.fn().mockResolvedValue(undefined);
    setBriefForTests({ markInboxConversationRead, setRecordRead, markChatConversationRead: vi.fn() });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 0]]) })));
    await act(async () => state!.markGroupUnread(stale(0)));
    expect(state!.groupUnread('g')).toBe(true);
    await act(async () => state!.markGroupRead(stale(0)));
    expect(markInboxConversationRead).toHaveBeenCalledTimes(1);
    // Saved and settled: the row draws read (the overlay, or the list's own read value once it ends).
    expect(state!.groupUnread('g') ?? false).toBe(false);
    expect(state!.delta).toBe(0);
  });
  // Value: protects=Mark as unread right after Mark as read counts the target back; fails_when=the stale targetUnread
  // pends nothing; why_new=final review Important 1
  it('marks a row unread right after marking it read, counting the target back', async () => {
    setBriefForTests({
      markInboxConversationRead: vi.fn().mockResolvedValue({ marked: 3 }),
      setRecordRead: vi.fn().mockResolvedValue(undefined),
      markChatConversationRead: vi.fn(),
    });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 3]]) })));
    await act(async () => state!.markGroupRead(stale(3)));
    await act(async () => state!.markGroupUnread(stale(3)));
    expect(state!.groupUnread('g')).toBe(true);
    expect(state!.delta).toBe(-2);
  });
  // Value: protects=a row reports itself busy while its read runs, so a second click cannot turn into Mark as unread;
  // fails_when=the toggle accepts input mid-read; why_new=final review Important 1 (double click)
  it('reports the group busy while its read runs', async () => {
    let answer: (value: { marked: number }) => void = () => undefined;
    setBriefForTests({
      markInboxConversationRead: vi.fn(() => new Promise<{ marked: number }>((r) => (answer = r))),
      setRecordRead: vi.fn(),
      markChatConversationRead: vi.fn(),
    });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 2]]) })));
    act(() => state!.markGroupRead(stale(2)));
    expect(state!.groupBusy('g')).toBe(true);
    await act(async () => answer({ marked: 2 }));
    expect(state!.groupBusy('g')).toBe(false);
  });
  // Value: protects=when main marked fewer messages than the row showed, the row is not drawn read and the counts
  // re-read; fails_when=the overlay keeps a row drawn read that nothing saved; why_new=final review Important 2, D7
  it('ends the overlay and re-reads when main marked fewer messages than the row showed', async () => {
    setBriefForTests({
      markInboxConversationRead: vi.fn().mockResolvedValue({ marked: 0 }),
      setRecordRead: vi.fn(),
      markChatConversationRead: vi.fn(),
    });
    await act(async () => root.render(React.createElement(Group, { listed: new Map([['g', 2]]) })));
    await act(async () => state!.markGroupRead(stale(2)));
    expect(state!.groupUnread('g')).toBeUndefined();
    expect(state!.delta).toBe(0);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
