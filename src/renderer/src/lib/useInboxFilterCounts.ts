/**
 * Inbox's filter counts (consolidate-inbox-filters D4): one reader read, `inboxFilterCounts()`, returns one
 * row per account Inbox shows (main leaves out an account being deleted or disconnected), and the window sums
 * the rows for the Inbox source choice, per sidebar filter and per source-menu option. Nothing else reads a
 * count, and no source summary is read, so Settings stays free of summary reads (e2e/settings-load.spec.ts).
 *
 * The rows live in a module store, so a compact sheet that remounts the sidebar shows them at once; one owner
 * (AppShell) keeps them current. One read is in flight at a time and the newest hint waits behind it.
 * - At once: a read choice made in Brief (`READ_STATE_CHANGED`), window focus, a Brief star, a Chat favorite,
 *   draft, follow or read, a read job's end, and the end of a Disconnect pause.
 * - After `QUIET_MS` of quiet, and no later than `MAX_WAIT_MS` after a burst's first trigger: source commits,
 *   connector changes and a read job's progress. An import commits in bursts and the read takes about 90 ms on
 *   the one reader worker the open page also uses, so a read per commit would queue behind itself.
 * Pending and unavailable counts are null (never 0); a failed re-read keeps the last rows and sets `error`. A
 * Disconnect pauses the store: every row goes at once, nothing is read until it ends, and a reply that started
 * before it is discarded.
 *
 * A read choice made in Brief moves the Unread count at once (inbox-membership "drops at once"): useReadState pends
 * each choice's change for its account (`pend`), and every sum adds it until a count read that started after the
 * choice was saved carries it; a failed save takes it back. So the sidebar and the list head show one number.
 * A chat conversation's change is tied to its Mark read job (`job`) and settled here from the job events the owner
 * hears, whether or not the Inbox page is still open; while the job runs, each reply carries the part it has done
 * (`processed`), so the change never moves the count further than the job's remaining part.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { brief } from './brief.js';
import { createSingleFlight } from './singleFlight';
import {
  inboxChoiceSources,
  type InboxFilterAccountCount,
  type InboxSourceChoice,
} from '../../../shared/web/inboxConversations';
import type { ChatReadJob } from '../../../shared/web/chat';

/** Dispatched on window when Brief saves a read choice (lib/useReadState.ts). */
export const READ_STATE_CHANGED = 'brief:read-state-changed';
/** How long source, connector and read-job progress changes must pause before the counts re-read. */
export const QUIET_MS = 1000;
/** A burst that never pauses (an import) still re-reads this long after its first change. */
export const MAX_WAIT_MS = 3000;
/** Dispatched on window when the last Disconnect pause ends. */
const COUNTS_RESUMED = 'brief:inbox-counts-resumed';
const QUERY = 'inbox-filter-counts';

export type InboxCountKey = 'all' | 'unread' | 'threadsWithNewReplies' | 'starred' | 'drafts' | 'sent';

/** A read choice's change to one account's Unread count: -1 per message read, +1 per message marked unread. */
export interface PendingUnread {
  /** An Inbox source, as the count rows name it. */
  source: string;
  accountId: string;
  by: number;
}
/** A pending change as the sums apply it: a job's change less what the rows already carry of the job. */
export interface AppliedUnread extends PendingUnread {
  reflected?: number;
}
interface Pending extends AppliedUnread {
  id: number;
  /** The reads started when the choice was saved (null until then): a read started later carries it. */
  savedAfter: number | null;
  /** The Mark read job that saves it, once known. */
  job: string | null;
  /** How much of that job the rows carry: the job's `processed` when the latest reply landed. */
  reflected: number;
}
export interface PendingHandle {
  saved(): void;
  failed(): void;
  /** Ties the change to its Mark read job: the job's events settle it, the Inbox page open or not. */
  job(id: string): void;
}

/**
 * The `key` count of the accounts `choice` covers, or null while the rows are pending or unavailable. Pending read
 * choices move `unread`, each account's figure never below zero.
 */
export function sumInboxCounts(
  rows: readonly InboxFilterAccountCount[] | null,
  choice: InboxSourceChoice,
  key: InboxCountKey,
  pending: readonly AppliedUnread[] = [],
): number | null {
  if (!rows) return null;
  const sources = new Set<string>(inboxChoiceSources(choice));
  const accountId = choice.kind === 'source' ? choice.accountId : null;
  const covers = (row: { source: string; accountId: string }): boolean =>
    sources.has(row.source) && (accountId === null || row.accountId === accountId);
  let sum = 0;
  for (const row of rows) {
    if (!covers(row)) continue;
    let value = row[key];
    if (key === 'unread')
      for (const change of pending)
        if (change.source === row.source && change.accountId === row.accountId)
          value += change.reflected ? Math.min(0, change.by + change.reflected) : change.by;
    sum += Math.max(0, value);
  }
  return sum;
}

interface Snapshot {
  rows: InboxFilterAccountCount[] | null;
  error: boolean;
  pending: readonly Pending[];
}
let state: Snapshot = { rows: null, error: false, pending: [] },
  // Moves on every pause and resume: a reply is kept only if it is unchanged since its read started.
  epoch = 0,
  // Disconnects in progress; while any runs the store holds nothing and the owner reads nothing.
  pauses = 0,
  // Count reads started, so a pending choice knows which replies already carry it.
  started = 0,
  nextPending = 0;
// The latest state of each Mark read job the owner has heard of, so a change tied to a job that already ended settles.
const jobs = new Map<string, ChatReadJob>();
const JOBS_KEPT = 100;
const listeners = new Set<() => void>();
const emit = (next: Snapshot): void => {
  state = next;
  for (const listener of listeners) listener();
};
const change = (id: number, patch: (value: Pending) => Pending | null): void => {
  const found = state.pending.find((value) => value.id === id);
  if (!found) return;
  const next = patch(found);
  emit({
    ...state,
    pending: next
      ? state.pending.map((value) => (value.id === id ? next : value))
      : state.pending.filter((v) => v !== found),
  });
};
// Saved once: a later call (the job's event and the page both settle it) keeps the first read number.
const markSaved = (id: number): void =>
  change(id, (value) => (value.savedAfter === null ? { ...value, savedAfter: started } : value));
const drop = (id: number): void => change(id, () => null);
/**
 * A job that ended settles its change: saved when complete, taken back when it stopped. Nothing resumes a paused job
 * (a worker crash), so paused is an end like failed: the rows carry what it committed, and the re-read shows the rest.
 */
const settleByJob = (id: number, job: ChatReadJob): void => {
  if (job.state === 'complete') markSaved(id);
  else if (job.state === 'failed' || job.state === 'cancelled' || job.state === 'paused') drop(id);
};

export const inboxFilterCounts = {
  snapshot: (): Snapshot => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** The owner calls this as each count read starts; its number goes back with the reply to `accept`. */
  beginRead: (): number => ++started,
  /**
   * The owner's reads land here; tests seed it. A reply drops the pending choices saved before its read started
   * (it carries them); a seed with no read number carries every saved one.
   */
  accept: (rows: InboxFilterAccountCount[], read = Infinity): void =>
    emit({
      rows,
      error: false,
      pending: state.pending
        .filter((value) => value.savedAfter === null || read <= value.savedAfter)
        .map((value) => {
          const processed = value.job ? (jobs.get(value.job)?.processed ?? 0) : 0;
          return processed > value.reflected ? { ...value, reflected: processed } : value;
        }),
    }),
  /** A failed read keeps the last rows and says so. */
  fail: (): void => emit({ ...state, error: true }),
  /** A read choice's change, shown at once: `saved` once Brief saved it, `failed` if it could not. */
  pend(unread: PendingUnread): PendingHandle {
    const id = ++nextPending;
    emit({ ...state, pending: [...state.pending, { ...unread, id, savedAfter: null, job: null, reflected: 0 }] });
    return {
      saved: () => markSaved(id),
      failed: () => drop(id),
      job: (jobId) => {
        change(id, (value) => ({ ...value, job: jobId }));
        const known = jobs.get(jobId);
        if (known) settleByJob(id, known);
      },
    };
  },
  /** A Mark read job's progress or end, as the owner hears it: settles the changes tied to it. */
  jobUpdate(job: ChatReadJob): void {
    jobs.delete(job.id);
    jobs.set(job.id, job);
    if (jobs.size > JOBS_KEPT) jobs.delete(jobs.keys().next().value!);
    for (const value of state.pending) if (value.job === job.id) settleByJob(value.id, job);
  },
  stamp: (): number => epoch,
  isPaused: (): boolean => pauses > 0,
  /**
   * A Disconnect or Delete accepted in Settings: main hides the account only once it hears of it, so every
   * row goes now and nothing is read until the returned resume runs. Pauses nest; each resume counts once.
   */
  pause(): () => void {
    pauses += 1;
    epoch += 1;
    emit({ rows: null, error: false, pending: state.pending });
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      pauses -= 1;
      epoch += 1;
      if (pauses === 0) window.dispatchEvent(new Event(COUNTS_RESUMED));
    };
  },
  /** Empties the store and ends every pause (tests; there is no product caller). Subscribers re-render. */
  clear(): void {
    epoch = 0;
    pauses = 0;
    jobs.clear();
    emit({ rows: null, error: false, pending: [] });
  },
};

const jobRunning = (job: ChatReadJob | undefined): boolean => job?.state === 'preparing' || job?.state === 'running';

/** Keeps the counts current. Mount once, in AppShell. */
export function useInboxFilterCountsOwner(): void {
  useEffect(() => {
    let live = true;
    // A hint can wait behind the read in flight and start after pause(): while paused it reads nothing (null
    // rows), and a reply is stored only when nothing paused or resumed since its read started.
    const flight = createSingleFlight<{ rows: InboxFilterAccountCount[] | null; stamp: number; read: number }>(
      async () => {
        const stamp = inboxFilterCounts.stamp();
        if (inboxFilterCounts.isPaused()) return { rows: null, stamp, read: 0 };
        const read = inboxFilterCounts.beginRead();
        const reader = inboxFilterCounts.snapshot().rows === null ? brief() : brief('background');
        return { rows: await reader.inboxFilterCounts(), stamp, read };
      },
      (_query, { rows, stamp, read }) => {
        if (live && rows && !inboxFilterCounts.isPaused() && stamp === inboxFilterCounts.stamp())
          inboxFilterCounts.accept(rows, read);
      },
      () => {
        if (live && !inboxFilterCounts.isPaused()) inboxFilterCounts.fail();
      },
    );
    let quiet: number | undefined, burstStart: number | undefined;
    const refresh = (): void => {
      window.clearTimeout(quiet);
      quiet = burstStart = undefined;
      if (!inboxFilterCounts.isPaused()) flight.refresh(QUERY);
    };
    const later = (): void => {
      const now = Date.now();
      burstStart ??= now;
      window.clearTimeout(quiet);
      quiet = window.setTimeout(refresh, Math.max(0, Math.min(QUIET_MS, burstStart + MAX_WAIT_MS - now)));
    };
    const settled = (job: ChatReadJob | undefined): void => (jobRunning(job) ? later() : refresh());
    if (!inboxFilterCounts.isPaused()) flight.request(QUERY);
    const offData = brief().onSourceDataChanged(later),
      offStatus = brief().onConnectorStatusChanged(later),
      // The source choice changes no row: the window re-sums what it holds.
      offInbox = brief().onInboxLocalChanged((change) => {
        if (change.readJob) inboxFilterCounts.jobUpdate(change.readJob);
        if (change.kind !== 'inbox-navigation') settled(change.readJob);
      }),
      // Favorites move Starred, drafts move Drafts, follows and reads move Threads and Unread.
      offChat = brief().onChatLocalChanged((change) => {
        if (change.readJob) inboxFilterCounts.jobUpdate(change.readJob);
        if (change.kind !== 'navigation' && change.kind !== 'files') settled(change.readJob);
      }),
      offCompose = brief().onComposeStatus?.(() => refresh());
    const events = [READ_STATE_CHANGED, 'focus', COUNTS_RESUMED];
    for (const name of events) window.addEventListener(name, refresh);
    return () => {
      live = false;
      window.clearTimeout(quiet);
      flight.cancel();
      offData();
      offStatus();
      offInbox();
      offChat();
      offCompose?.();
      for (const name of events) window.removeEventListener(name, refresh);
    };
  }, []);
}

/** The counts' rows and their sum for any choice and filter (null while pending or unavailable). */
export function useInboxFilterCounts(): {
  rows: InboxFilterAccountCount[] | null;
  sum(choice: InboxSourceChoice, key: InboxCountKey): number | null;
  error: boolean;
} {
  const snapshot = useSyncExternalStore(inboxFilterCounts.subscribe, inboxFilterCounts.snapshot);
  const sum = useCallback(
    (choice: InboxSourceChoice, key: InboxCountKey) => sumInboxCounts(snapshot.rows, choice, key, snapshot.pending),
    [snapshot.rows, snapshot.pending],
  );
  return useMemo(() => ({ rows: snapshot.rows, error: snapshot.error, sum }), [snapshot, sum]);
}
