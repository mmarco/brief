/**
 * The priorities IPC domain (add-inbox-priorities task 4.5, D3, D8, D9, D10): every request through its handler over an
 * in-memory profile and the in-process reader, with a fake priority runtime.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { inboxConversationOfRecord } from '../../db/inbox/inboxConversations';
import { setConversationDone } from '../../db/inbox/conversationDone';
import { setConversationAttention } from '../../db/inbox/attentionConversationRules';
import { setDefaultLevels } from '../../db/contacts/contactGroups';
import {
  addPriority,
  answerPriorityDayPrompt,
  listPriorities,
  priorityState,
  setPriorityToday,
} from '../../db/inbox/priorities';
import { writeWithoutHolding } from '../../db/writeRetry';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import { createEventSender } from './events';
import { inProcessReader } from './testing/reader';
import { createPrioritiesIpc, type PrioritiesIpcDeps } from './priorities';

vi.mock('../../db/writeRetry', async (orig) => {
  const actual = await orig<typeof import('../../db/writeRetry')>();
  return { ...actual, writeWithoutHolding: vi.fn(actual.writeWithoutHolding) };
});
const writes = vi.mocked(writeWithoutHolding);

/** Main's clock in the machine's zone: 1 December 2026, 09:30 local, and the evening before. */
const TODAY = new Date(2026, 11, 1, 9, 30).getTime();
const START_OF_TODAY = new Date(2026, 11, 1).getTime();
const YESTERDAY = new Date(2026, 10, 30, 18).getTime();
const e = {} as never;

let db: Db;
let clock: number;
beforeEach(() => {
  db = open(':memory:');
  clock = TODAY;
  // reset_at starts as the migration time (the wall clock): start the done counts at 0 instead, on an earlier day.
  answerPriorityDayPrompt(db, 'reset', '2026-11-29', 0);
  writes.mockClear();
});
afterEach(() => db.close());

/** A fake priority runtime: its status, its listeners and the matcher's notifyChange, recorded. */
function fakeRuntime() {
  const statusListeners = new Set<(status: PriorityMatchingStatus) => void>();
  const announceListeners = new Set<() => void>();
  const runtime = {
    summaries: { summarize: vi.fn(async () => []) },
    current: { state: 'idle' } as PriorityMatchingStatus,
    matcher: { notifyChange: vi.fn() },
    status: () => runtime.current,
    onStatus: vi.fn((listener: (status: PriorityMatchingStatus) => void) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    }),
    onAnnounce: vi.fn((listener: () => void) => {
      announceListeners.add(listener);
      return () => announceListeners.delete(listener);
    }),
    reportStatus: (status: PriorityMatchingStatus) => statusListeners.forEach((listener) => listener(status)),
    reportAnnounce: () => announceListeners.forEach((listener) => listener()),
  };
  return runtime;
}

function harness(over: Partial<PrioritiesIpcDeps> = {}) {
  const announce = vi.fn(),
    send = vi.fn(),
    reads: string[] = [];
  const runtime = fakeRuntime();
  const ipc = createPrioritiesIpc({
    db: () => db,
    reader: () => inProcessReader(() => db, reads as never),
    send,
    announce,
    runtime,
    now: () => clock,
    ...over,
  });
  return { ipc, announce, send, reads, runtime, notifyChange: runtime.matcher.notifyChange };
}

const texts = () => listPriorities(db).map((p) => [p.quadrant, p.rank, p.text]);

it('passes delivered row IDs to the summary coordinator', async () => {
  const { ipc, runtime } = harness();
  const request = { mode: 'prioritized', bucket: 'attention', limit: 25 } as const;
  expect(await ipc.summarizeInboxPriorityRows(e, request, 'generation', 'priority', ['already-shown'])).toEqual([]);
  expect(runtime.summaries.summarize).toHaveBeenCalledWith(request, 'generation', 'priority', ['already-shown']);
});

describe('the priority writes', () => {
  // Value: protects=a text add and a text edit are saved through main's write path, announce `priorities` and wake the
  // matcher, which asks again only when it is told (D4); fails_when=a write skips the write path, announces nothing or
  // leaves a new text unasked; why_new=task 4.5; seam=createPrioritiesIpc over the real owners
  it('adds and edits a text through the write path, announces priorities and wakes the matcher', async () => {
    const { ipc, announce, notifyChange } = harness();
    const added = await ipc.addPriority(e, { quadrant: 2, text: 'Define pricing increments' });
    expect(added).toEqual({ ok: true, priority: expect.objectContaining({ quadrant: 2, rank: 0 }) });
    if (!added.ok) throw new Error('expected a saved priority');
    expect(added.priority.text).toBe('Define pricing increments');
    expect(texts()).toEqual([[2, 0, 'Define pricing increments']]);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls).toEqual([['priorities']]);
    expect(notifyChange).toHaveBeenCalledTimes(1);

    clock = TODAY + 1000;
    const edited = await ipc.editPriorityText(e, { id: added.priority.id, text: 'Define pricing\nincrements for Pro' });
    expect(edited).toEqual({
      ok: true,
      priority: expect.objectContaining({ id: added.priority.id, text: 'Define pricing increments for Pro' }),
    });
    expect(edited.ok && edited.priority.textUpdatedAt).toBe(TODAY + 1000);
    expect(writes).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenLastCalledWith('priorities');
    expect(notifyChange).toHaveBeenCalledTimes(2);
  });

  it('rebuilds for active-set changes and only announces a pure display change', async () => {
    const { ipc, announce, notifyChange } = harness();
    const first = addPriority(db, 1, 'Ship the release', 1);
    const second = addPriority(db, 1, 'Hire a designer', 1);

    expect(await ipc.movePriority(e, { id: second.id, to: { quadrant: 3, index: 0 } })).toEqual({ ok: true });
    expect(texts()).toEqual([
      [1, 0, 'Ship the release'],
      [3, 0, 'Hire a designer'],
    ]);
    expect(await ipc.setPriorityToday(e, { id: first.id, marked: true })).toEqual({ ok: true });
    expect(listPriorities(db)[0]?.todayMarkedAt).toBe(TODAY);
    expect(await ipc.clearPriorityTodayMarks()).toEqual({ ok: true });
    expect(listPriorities(db).every((p) => p.todayMarkedAt === null)).toBe(true);
    expect(await ipc.answerPriorityDayPrompt(e, { choice: 'keep' })).toEqual({ ok: true });
    // The day is main's local civil day.
    expect(priorityState(db).promptDay).toBe('2026-12-01');
    expect(await ipc.answerPriorityDayPrompt(e, { choice: 'reset' })).toEqual({ ok: true });
    expect(priorityState(db).resetAt).toBe(TODAY);
    expect(await ipc.removePriority(e, { id: first.id })).toEqual({ ok: true });
    expect(texts()).toEqual([[3, 0, 'Hire a designer']]);

    expect(writes).toHaveBeenCalledTimes(6);
    expect(announce.mock.calls).toEqual(Array.from({ length: 6 }, () => ['priorities']));
    expect(notifyChange).toHaveBeenCalledTimes(2);
  });

  // Value: protects=a refused write reaches the window as `{ ok: false, reason }`, not a thrown error, and changes and
  // announces nothing (spec "Limit", "Empty text"); fails_when=a PriorityRejected is thrown through IPC, or a refusal
  // announces or wakes the matcher; why_new=task 4.5; seam=createPrioritiesIpc
  it('returns a refused write as ok false with its reason, and announces nothing', async () => {
    const { ipc, announce, notifyChange } = harness();
    expect(await ipc.addPriority(e, { quadrant: 1, text: '  \n ' })).toEqual({ ok: false, reason: 'empty' });
    expect(await ipc.addPriority(e, { quadrant: 1, text: 'x'.repeat(201) })).toEqual({ ok: false, reason: 'too-long' });
    expect(await ipc.editPriorityText(e, { id: 'missing', text: 'New text' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await ipc.movePriority(e, { id: 'missing', to: { quadrant: 2, index: 0 } })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await ipc.setPriorityToday(e, { id: 'missing', marked: true })).toEqual({ ok: false, reason: 'not-found' });
    expect(await ipc.removePriority(e, { id: 'missing' })).toEqual({ ok: false, reason: 'not-found' });
    for (let n = 0; n < 20; n++) addPriority(db, 4, `Priority ${n}`, 1);
    expect(await ipc.addPriority(e, { quadrant: 1, text: 'The 21st' })).toEqual({ ok: false, reason: 'limit' });
    expect(listPriorities(db)).toHaveLength(20);
    expect(announce).not.toHaveBeenCalled();
    expect(notifyChange).not.toHaveBeenCalled();
  });

  // Value: protects=any other failure propagates as a code, as the Inbox handlers do, and announces nothing;
  // fails_when=a database error becomes `ok: false`, leaks its message, or announces; why_new=task 4.5;
  // seam=createPrioritiesIpc
  it('lets any other failure propagate as a code and announces nothing', async () => {
    const { ipc, announce, notifyChange } = harness();
    db.exec(
      "CREATE TRIGGER fail_priority BEFORE INSERT ON inbox_priorities BEGIN SELECT RAISE(ABORT,'disk I/O error'); END",
    );
    await expect(ipc.addPriority(e, { quadrant: 1, text: 'Ship the release' })).rejects.toThrow(/^reader-unavailable$/);
    const closed = harness({ db: () => undefined });
    await expect(closed.ipc.clearPriorityTodayMarks()).rejects.toThrow('priorities-unavailable');
    await expect(closed.ipc.listPriorities()).rejects.toThrow('priorities-unavailable');
    expect(announce).not.toHaveBeenCalled();
    expect(notifyChange).not.toHaveBeenCalled();
    expect(closed.announce).not.toHaveBeenCalled();
  });
});

describe('the priorities read', () => {
  // Unknown senders use By priority. The fixture gives each test conversation its explicit Always rule.
  beforeEach(() => setDefaultLevels(db, { unknown: 'usual' }, 1));
  /** An incoming iMessage chat that waits by an Always fact, done at `at`. */
  const alwaysChatDone = (key: string, at: number) => {
    const record = seedRecord(db, 'imessage', key, {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.chatKey = `${key}-chat`;
          p.timestamp = at - 60_000;
        }
      },
    });
    const conversation = inboxConversationOfRecord(db, record.id)!;
    setConversationAttention(db, conversation, 'always', at - 60_000);
    setConversationDone(db, conversation, at - 60_000, at);
  };

  // Value: protects=the Priorities page reads its list and the new-day prompt on the reader lane, with the day from
  // main's clock (D10, spec "A new day asks to keep or reset"); fails_when=the read runs on main's connection, or the
  // prompt ignores the answer of today, a Today mark from yesterday or a counted Done from yesterday; why_new=task 4.5;
  // seam=createPrioritiesIpc over the in-process reader
  it('lists the priorities on the reader and asks nothing on a day with nothing to ask', async () => {
    const { ipc, reads } = harness();
    addPriority(db, 2, 'Define pricing increments', 1);
    const view = await ipc.listPriorities();
    expect(view.priorities.map((p) => p.text)).toEqual(['Define pricing increments']);
    expect(view.dayPrompt).toBe(false);
    expect(reads).toEqual(['prioritiesView']);
    expect(writes).not.toHaveBeenCalled();
    // A Today mark set today asks nothing either.
    setPriorityToday(db, view.priorities[0]!.id, true, START_OF_TODAY + 1);
    expect((await ipc.listPriorities()).dayPrompt).toBe(false);
  });

  it('asks for a Today mark from yesterday, and not once the prompt is answered today', async () => {
    const { ipc } = harness();
    const marked = addPriority(db, 1, 'Ship the release', 1);
    setPriorityToday(db, marked.id, true, YESTERDAY);
    expect((await ipc.listPriorities()).dayPrompt).toBe(true);
    await ipc.answerPriorityDayPrompt(e, { choice: 'keep' });
    const view = await ipc.listPriorities();
    expect(view.dayPrompt).toBe(false);
    // Keep changes nothing: the mark stays.
    expect(view.priorities[0]?.todayMarkedAt).toBe(YESTERDAY);
    // The next local day asks again.
    clock = new Date(2026, 11, 2, 8).getTime();
    expect((await ipc.listPriorities()).dayPrompt).toBe(true);
  });

  it('asks for a counted Done from yesterday, and not for one chosen today', async () => {
    const { ipc } = harness();
    alwaysChatDone('today-chat', START_OF_TODAY + 60_000);
    expect((await ipc.listPriorities()).dayPrompt).toBe(false);
    alwaysChatDone('yesterday-chat', YESTERDAY);
    expect((await ipc.listPriorities()).dayPrompt).toBe(true);
    // Answered today: the prompt stays hidden for the day.
    answerPriorityDayPrompt(db, 'keep', '2026-12-01', TODAY);
    expect((await ipc.listPriorities()).dayPrompt).toBe(false);
  });
});

describe('the matching status and the matcher announce', () => {
  // Value: protects=the Priorities page reads the matcher's status and hears each change on the typed event, and the
  // matcher's own announce reaches the windows as the Inbox change `priorities` (D3, D9); fails_when=the status read
  // is not the runtime's, a status is not sent, or a listener is added per request; why_new=task 4.5;
  // seam=createPrioritiesIpc with a fake runtime
  it('reads the runtime status, sends each reported status and announces each matcher announce', () => {
    const { ipc, runtime, send, announce } = harness();
    expect(runtime.onStatus).toHaveBeenCalledTimes(1);
    expect(runtime.onAnnounce).toHaveBeenCalledTimes(1);
    runtime.current = { state: 'matching', done: 3, total: 10 };
    expect(ipc.getPriorityMatchingStatus()).toEqual({ state: 'matching', done: 3, total: 10 });
    runtime.reportStatus({ state: 'key-refused', provider: 'llmapi' });
    expect(send.mock.calls).toEqual([['onPriorityMatchingStatus', { state: 'key-refused', provider: 'llmapi' }]]);
    runtime.reportAnnounce();
    expect(announce.mock.calls).toEqual([['priorities']]);
  });

  // Value: protects=a status sent while a window closes never throws into the matcher; fails_when=a destroyed or
  // failing window throws out of the status listener; why_new=task 4.5; seam=the real event sender
  it('sends the status to every live window, and a window that is gone does not throw', () => {
    const channels: string[] = [];
    const windows = [
      { isDestroyed: () => true, webContents: { send: () => channels.push('destroyed') } },
      {
        isDestroyed: () => false,
        webContents: {
          send: () => {
            throw new Error('Object has been destroyed');
          },
        },
      },
      { isDestroyed: () => false, webContents: { send: (channel: string) => channels.push(channel) } },
    ];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { runtime } = harness({ send: createEventSender(() => windows) });
    expect(() => runtime.reportStatus({ state: 'paused' })).not.toThrow();
    warn.mockRestore();
    expect(channels).toEqual(['brief:priority-matching-status']);
  });
});
