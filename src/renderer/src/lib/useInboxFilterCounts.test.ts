// @vitest-environment jsdom
// Value: protects=one count read feeds every Inbox count, summed per source choice, re-read on the changes that move it
// without a read per event, with pending/failed/paused states that never show a wrong number; fails_when=a choice
// sums another choice's accounts, a burst reads per event, a failure clears the last value, or a Disconnect keeps a row
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  MAX_WAIT_MS,
  QUIET_MS,
  READ_STATE_CHANGED,
  inboxFilterCounts,
  sumInboxCounts,
  useInboxFilterCounts,
  useInboxFilterCountsOwner,
} from './useInboxFilterCounts';
import { setBriefForTests } from './brief.js';
import type { InboxFilterAccountCount, InboxLocalChange } from '../../../shared/web/inboxConversations';
import type { ChatLocalChange, ChatReadJob } from '../../../shared/web/chat';
import type { ComposeStatus } from '../../../shared/web/emailCompose';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row = (source: InboxFilterAccountCount['source'], accountId: string, n: number): InboxFilterAccountCount => ({
  source,
  accountId,
  all: n * 10,
  unread: n,
  threadsWithNewReplies: source === 'slack' ? n : 0,
  starred: n,
  drafts: n,
  sent: n,
});
const ROWS = [
  row('gmail', 'G1', 3),
  row('gmail', 'G2', 1),
  row('apple-mail', 'A', 2),
  row('slack', 'S', 4),
  row('whatsapp', 'W', 5),
];

let host: HTMLDivElement, root: Root;
let reads: ReturnType<typeof vi.fn>;
let sourceChanged: (() => void) | undefined,
  inboxLocal: ((change: InboxLocalChange) => void) | undefined,
  chatLocal: ((change: ChatLocalChange) => void) | undefined,
  composeChanged: ((status: ComposeStatus) => void) | undefined;
let seen: ReturnType<typeof useInboxFilterCounts>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => {});
};
const job = (state: ChatReadJob['state']): ChatReadJob => ({ id: 'j', state }) as ChatReadJob;

beforeEach(() => {
  vi.useFakeTimers();
  inboxFilterCounts.clear();
  reads = vi.fn(async () => ROWS);
  sourceChanged = inboxLocal = chatLocal = composeChanged = undefined;
  setBriefForTests({
    inboxFilterCounts: reads,
    onSourceDataChanged: (cb: () => void) => ((sourceChanged = cb), () => undefined),
    onConnectorStatusChanged: () => () => undefined,
    onInboxLocalChanged: (cb: (change: InboxLocalChange) => void) => ((inboxLocal = cb), () => undefined),
    onChatLocalChanged: (cb: (change: ChatLocalChange) => void) => ((chatLocal = cb), () => undefined),
    onComposeStatus: (cb: (status: ComposeStatus) => void) => ((composeChanged = cb), () => undefined),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function Probe(): null {
  useInboxFilterCountsOwner();
  seen = useInboxFilterCounts();
  return null;
}
const mount = () => act(async () => root.render(React.createElement(Probe)));

it('sums for every choice, and the two groups add up to All sources', () => {
  expect(sumInboxCounts(null, { kind: 'all' }, 'unread')).toBeNull();
  expect(sumInboxCounts(ROWS, { kind: 'all' }, 'unread')).toBe(15);
  const email = sumInboxCounts(ROWS, { kind: 'group', group: 'email' }, 'unread'),
    messaging = sumInboxCounts(ROWS, { kind: 'group', group: 'messaging' }, 'unread');
  expect([email, messaging]).toEqual([6, 9]);
  expect(sumInboxCounts(ROWS, { kind: 'source', source: 'gmail', accountId: null }, 'starred')).toBe(4);
  expect(sumInboxCounts(ROWS, { kind: 'source', source: 'gmail', accountId: 'G2' }, 'starred')).toBe(1);
  expect(sumInboxCounts(ROWS, { kind: 'group', group: 'email' }, 'threadsWithNewReplies')).toBe(0);
  // An account the rows do not hold (gone, or removing) counts nothing rather than borrowing its source's total.
  expect(sumInboxCounts(ROWS, { kind: 'source', source: 'gmail', accountId: 'gone' }, 'unread')).toBe(0);
  expect(sumInboxCounts(ROWS, { kind: 'source', source: 'imessage', accountId: null }, 'all')).toBe(0);
});

it('reports pending as no number, then the sums', async () => {
  let reply!: (rows: InboxFilterAccountCount[]) => void;
  reads.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
  await mount();
  expect(seen.sum({ kind: 'all' }, 'unread')).toBeNull();
  expect(seen.error).toBe(false);
  await act(async () => reply(ROWS));
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
  expect(seen.sum({ kind: 'group', group: 'messaging' }, 'threadsWithNewReplies')).toBe(4);
});

it('re-reads Drafts counts after a private compose status change', async () => {
  await mount();
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
  await act(async () =>
    composeChanged?.({
      composeId: 'c1',
      revision: 2,
      localSavedRevision: 2,
      providerSavedRevision: null,
      operationId: 'save-2',
      state: 'local',
    }),
  );
  await flush();
  expect(reads).toHaveBeenCalledTimes(2);
});

it('a first read that fails shows no number and says so', async () => {
  reads.mockRejectedValueOnce(new Error('reader-unavailable'));
  await mount();
  await flush();
  expect(seen).toMatchObject({ rows: null, error: true });
  expect(seen.sum({ kind: 'all' }, 'starred')).toBeNull();
});

it('a failed re-read keeps the last value and says so; the next good read clears the error', async () => {
  await mount();
  await flush();
  reads.mockRejectedValueOnce(new Error('reader-unavailable'));
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  await flush();
  expect(seen).toMatchObject({ error: true });
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
  await act(async () => window.dispatchEvent(new Event('focus')));
  await flush();
  expect(seen.error).toBe(false);
});

it('coalesces a burst of source changes into one read after the quiet period', async () => {
  await mount();
  await flush();
  reads.mockClear();
  await act(async () => {
    for (let i = 0; i < 5; i++) sourceChanged?.();
  });
  await act(async () => vi.advanceTimersByTime(QUIET_MS - 1));
  expect(reads).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
});

it('an import that never pauses still re-reads once per MAX_WAIT_MS, not per change', async () => {
  await mount();
  await flush();
  reads.mockClear();
  // Main announces commits up to every 150 ms while an import runs.
  for (let t = 0; t < MAX_WAIT_MS; t += 150)
    await act(async () => {
      sourceChanged?.();
      vi.advanceTimersByTime(150);
    });
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
});

it('a star, a Chat favorite, draft or read re-reads; the source choice and Chat navigation do not', async () => {
  await mount();
  await flush();
  reads.mockClear();
  await act(async () => inboxLocal?.({ sequence: 1, kind: 'inbox-navigation', accountIds: [] }));
  await act(async () => chatLocal?.({ sequence: 1, kind: 'navigation', accountIds: [] }));
  await act(async () => chatLocal?.({ sequence: 2, kind: 'files', accountIds: ['S'] }));
  await act(async () => vi.advanceTimersByTime(QUIET_MS * 5));
  await flush();
  expect(reads).not.toHaveBeenCalled();
  for (const change of [
    () => inboxLocal?.({ sequence: 2, kind: 'stars', accountIds: ['G1'] }),
    () => chatLocal?.({ sequence: 3, kind: 'favorites', accountIds: ['S'] }),
    () => chatLocal?.({ sequence: 4, kind: 'drafts', accountIds: ['S'] }),
    () => chatLocal?.({ sequence: 5, kind: 'follow', accountIds: ['S'] }),
    () => chatLocal?.({ sequence: 6, kind: 'read', accountIds: ['S'] }),
  ]) {
    reads.mockClear();
    await act(async () => change());
    await flush();
    expect(reads).toHaveBeenCalledTimes(1);
  }
});

it("a read job's progress coalesces like source changes; its end re-reads at once", async () => {
  await mount();
  await flush();
  reads.mockClear();
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      inboxLocal?.({ sequence: i + 1, kind: 'inbox-mark-all-read', accountIds: ['G1'], readJob: job('running') });
      chatLocal?.({ sequence: i + 1, kind: 'read', accountIds: ['S'], readJob: job('running') });
    }
  });
  await flush();
  expect(reads).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(QUIET_MS));
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
  await act(async () =>
    inboxLocal?.({ sequence: 9, kind: 'inbox-mark-all-read', accountIds: ['G1'], readJob: job('complete') }),
  );
  await flush();
  expect(reads).toHaveBeenCalledTimes(2);
});

it('a consumer remount (compact sheet) reads nothing and shows the cached sums', async () => {
  function Consumer(): null {
    seen = useInboxFilterCounts();
    return null;
  }
  function Shell({ open }: { open: boolean }): JSX.Element {
    useInboxFilterCountsOwner();
    return React.createElement(React.Fragment, null, open ? React.createElement(Consumer) : null);
  }
  const render = (open: boolean) => act(async () => root.render(React.createElement(Shell, { open })));
  await render(true);
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
  await render(false);
  await render(true);
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
});

it('pause drops every row at once and discards a reply that started before it', async () => {
  await mount();
  await flush();
  let reply!: (rows: InboxFilterAccountCount[]) => void;
  reads.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  let resume!: () => void;
  act(() => {
    resume = inboxFilterCounts.pause();
  });
  expect(seen.rows).toBeNull();
  expect(seen.sum({ kind: 'all' }, 'unread')).toBeNull();
  await act(async () => reply(ROWS));
  expect(seen.rows).toBeNull();
  // Nothing is read while main removes the account.
  reads.mockClear();
  await act(async () => {
    sourceChanged?.();
    window.dispatchEvent(new Event(READ_STATE_CHANGED));
    vi.advanceTimersByTime(QUIET_MS * 5);
  });
  await flush();
  expect(reads).not.toHaveBeenCalled();
  expect(seen.rows).toBeNull();
  await act(async () => resume());
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
});

// Value: protects=Review Focus 2 (a removing account is never drawn during a Disconnect); fails_when=a hint queued
// behind a read in flight starts after pause() and its reply is stored while paused; why_new=the test above has no
// hint waiting behind the read when the pause begins; seam=createSingleFlight's newest-waits-behind-outstanding
it('a hint waiting behind a read when the pause begins neither reads nor stores rows while paused', async () => {
  await mount();
  await flush();
  reads.mockClear();
  let first!: (rows: InboxFilterAccountCount[]) => void;
  const second = vi.fn(async () => ROWS);
  reads.mockImplementationOnce(() => new Promise((resolve) => (first = resolve))).mockImplementationOnce(second);
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(reads).toHaveBeenCalledTimes(1);
  let resume!: () => void;
  act(() => {
    resume = inboxFilterCounts.pause();
  });
  await act(async () => first(ROWS));
  await flush();
  expect(second).not.toHaveBeenCalled();
  expect(seen.rows).toBeNull();
  expect(inboxFilterCounts.snapshot().rows).toBeNull();
  await act(async () => resume());
  await flush();
  expect(reads).toHaveBeenCalledTimes(2);
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
});

it('clear() empties the store and tells its subscribers', async () => {
  await mount();
  await flush();
  expect(seen.rows).not.toBeNull();
  act(() => inboxFilterCounts.clear());
  expect(seen.rows).toBeNull();
});

it('pauses nest: only the last resume reads, and a second resume call does nothing', async () => {
  await mount();
  await flush();
  reads.mockClear();
  let first!: () => void, second!: () => void;
  act(() => {
    first = inboxFilterCounts.pause();
    second = inboxFilterCounts.pause();
  });
  await act(async () => first());
  await act(async () => first());
  await flush();
  expect(reads).not.toHaveBeenCalled();
  await act(async () => second());
  await flush();
  expect(reads).toHaveBeenCalledTimes(1);
});

it('unmounting the owner unsubscribes and drops a pending quiet read', async () => {
  await mount();
  await flush();
  reads.mockClear();
  await act(async () => sourceChanged?.());
  act(() => root.unmount());
  await act(async () => {
    vi.advanceTimersByTime(QUIET_MS * 5);
    window.dispatchEvent(new Event(READ_STATE_CHANGED));
  });
  expect(reads).not.toHaveBeenCalled();
  root = createRoot(host);
});

// Value: protects=a read choice made in Brief moves the Unread count at once, for the accounts the choice covers,
// until a count read that started after the choice was saved carries it, and a failed save moves nothing;
// fails_when=the count waits for the re-read, a re-read that started before the save drops the change, the change is
// counted twice once the re-read carries it, or it shows under a choice that does not cover its account;
// why_new=consolidate-inbox-filters 6.5 fix 1 (the Unread count drops at once on the sidebar and in the list head)
it('a pending read choice moves the Unread count at once until a read started after its save carries it', async () => {
  let reply!: (rows: InboxFilterAccountCount[]) => void;
  await mount();
  await flush();
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
  const pending = inboxFilterCounts.pend({ source: 'gmail', accountId: 'G1', by: -1 });
  await act(async () => {});
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(14);
  expect(seen.sum({ kind: 'group', group: 'email' }, 'unread')).toBe(5);
  expect(seen.sum({ kind: 'source', source: 'gmail', accountId: 'G2' }, 'unread')).toBe(1);
  expect(seen.sum({ kind: 'group', group: 'messaging' }, 'unread')).toBe(9);
  expect(seen.sum({ kind: 'all' }, 'all')).toBe(150);
  // A read that started before the save answers with the old figure: the change still shows.
  reads.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
  await act(async () => window.dispatchEvent(new Event('focus')));
  await act(async () => pending.saved());
  await act(async () => reply(ROWS));
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(14);
  // The read the save asks for carries it: counted once.
  const saved = ROWS.map((r) => (r.accountId === 'G1' ? { ...r, unread: r.unread - 1 } : r));
  reads.mockImplementation(async () => saved);
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  await flush();
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(14);
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
});
it('a failed save drops its pending change, and a count never goes below zero', async () => {
  await mount();
  await flush();
  const failed = inboxFilterCounts.pend({ source: 'whatsapp', accountId: 'W', by: -5 });
  const more = inboxFilterCounts.pend({ source: 'whatsapp', accountId: 'W', by: -3 });
  await act(async () => {});
  expect(seen.sum({ kind: 'source', source: 'whatsapp', accountId: null }, 'unread')).toBe(0);
  await act(async () => failed.failed());
  expect(seen.sum({ kind: 'source', source: 'whatsapp', accountId: null }, 'unread')).toBe(2);
  await act(async () => more.failed());
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
});
it('a change tied to a Mark read job settles from the job, even when the job ended before it was tied', async () => {
  await mount();
  await flush();
  // The job ended (the owner heard it) before the page tied the change to it: saved at once.
  const late = inboxFilterCounts.pend({ source: 'slack', accountId: 'S', by: -2 });
  inboxFilterCounts.jobUpdate({ ...job('complete'), id: 'done', processed: 2 });
  act(() => late.job('done'));
  expect(inboxFilterCounts.snapshot().pending[0]?.savedAfter).not.toBeNull();
  // A job that fails takes its change back as the owner hears it.
  const failing = inboxFilterCounts.pend({ source: 'whatsapp', accountId: 'W', by: -1 });
  act(() => failing.job('f'));
  expect(seen.sum({ kind: 'source', source: 'whatsapp', accountId: null }, 'unread')).toBe(4);
  await act(async () =>
    chatLocal!({ sequence: 1, kind: 'read', accountIds: ['W'], readJob: { ...job('failed'), id: 'f' } }),
  );
  expect(inboxFilterCounts.snapshot().pending.some((value) => value.accountId === 'W')).toBe(false);
  // The re-read the job's end asks for carries the saved change.
  await flush();
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  expect(seen.sum({ kind: 'all' }, 'unread')).toBe(15);
});
// Value: protects=a Mark read job a worker crash paused (nothing resumes it) takes its change back, so the next count
// read shows the true Unread figure and nothing stays pending; fails_when=paused is not settled and the job's
// unprocessed remainder keeps the count low for the session; why_new=final review B Important 1 (no resume path)
it('a change tied to a Mark read job that pauses is taken back, and the next read shows the true number', async () => {
  const at = (n: number) => ROWS.map((r) => (r.accountId === 'W' ? { ...r, unread: n } : r));
  const whatsapp = { kind: 'source', source: 'whatsapp', accountId: null } as const;
  reads.mockImplementation(async () => at(10));
  await mount();
  await flush();
  const conversation = inboxFilterCounts.pend({ source: 'whatsapp', accountId: 'W', by: -10 });
  act(() => conversation.job('p'));
  expect(seen.sum(whatsapp, 'unread')).toBe(0);
  // The job reads 4 of the 10, and a read after that carries them.
  reads.mockImplementation(async () => at(6));
  await act(async () =>
    chatLocal!({ sequence: 1, kind: 'read', accountIds: ['W'], readJob: { ...job('running'), id: 'p', processed: 4 } }),
  );
  await act(async () => vi.advanceTimersByTime(QUIET_MS));
  await flush();
  expect(seen.sum(whatsapp, 'unread')).toBe(0);
  // The worker crashed: the job is paused for good and its remaining 6 stay unread.
  await act(async () =>
    chatLocal!({ sequence: 2, kind: 'read', accountIds: ['W'], readJob: { ...job('paused'), id: 'p', processed: 4 } }),
  );
  await flush();
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  expect(seen.sum(whatsapp, 'unread')).toBe(6);
  await act(async () => window.dispatchEvent(new Event('focus')));
  await flush();
  expect(seen.sum(whatsapp, 'unread')).toBe(6);
});
