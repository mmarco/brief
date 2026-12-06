/**
 * Shared worker/in-process Apple Calendar source driver, the counterpart to
 * googleCalendarSourceDriver.ts. One run per account at a time; each envelope
 * is accepted (committed with its checkpoint) before the connector reads the
 * next slice. No legacy Content, Markdown or QMD writes, and no Contacts.
 *
 * The driver owns the keep-and-mark completion pass: EventKit cannot report a
 * deleted event, so an occurrence a VERIFIED, COMPLETE, NON-EMPTY walk no
 * longer returned is marked `removed_at` and kept. It is never deleted, and an
 * empty, partial, failed, refused or fenced walk marks nothing.
 */
import { ownAppleMailAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses';
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { allDayKeyBounds } from '../shared/node/time';
import {
  appleCalendarRepository,
  listedAppleCalendarIds,
  markMissingAppleCalendarEvents,
  markAppleCalendar,
  recordListedAppleCalendars,
  storedAppleCalendarOccurrence,
} from '../db/apple/appleCalendar';
import {
  appleCalendarAccountState,
  updateAppleCalendarAccountState,
  type AppleCalendarSourceAccount,
} from '../db/apple/appleCalendarAccounts';
import {
  APPLE_CALENDAR_STREAM,
  AppleCalendarSourceConnector,
  parseAppleCalendarCheckpoint,
} from '../connectors/apple-calendar/source-connector';
import { AppleCalendarSourceError } from '../connectors/apple-calendar/errors';
import type { NativeCalendar } from '../connectors/apple-calendar/native/index';
import { requireSource, type SourceEnvelope } from '../source/contract';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';

export interface AppleCalendarDriverOptions {
  maxCommittedPages?: number;
  native: NativeCalendar;
  workDomains: readonly string[];
  selfEmail?: string | null;
  signal: AbortSignal;
  now?: () => number;
  newWalkId?: () => string;
  log?: (line: string) => void;
  /** The Mac's IANA zone, whose local midnights EventKit's walk window uses for all-day events; tests inject it. */
  zone?: string;
  /** Injectable barriers for crash testing; production never passes these. */
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
}

export function runAppleCalendarSource(
  db: Db,
  account: AppleCalendarSourceAccount,
  opts: AppleCalendarDriverOptions,
): Promise<RunBackfillResult> {
  return runExclusive(db, account.id, 'apple-calendar-import-already-running', () =>
    importAppleCalendar(db, account, opts),
  );
}

async function importAppleCalendar(
  db: Db,
  account: AppleCalendarSourceAccount,
  opts: AppleCalendarDriverOptions,
): Promise<RunBackfillResult> {
  const start = Date.now();
  const now = opts.now ?? ((): number => Date.now());
  // The user's own addresses, once per run: a later change reaches the next run.
  const ownAddresses = ownWorkAddresses(db),
    personalAddresses = ownAppleMailAddresses(db);
  let walk;
  try {
    walk = await runSourceStream({
      db,
      account,
      stream: APPLE_CALENDAR_STREAM,
      repositories: { 'apple-calendar': appleCalendarRepository },
      limits: { records: 2000, bytes: 32 * 1024 * 1024 },
      staleCode: 'stale-apple-calendar-request',
      connector: (operationId) =>
        new AppleCalendarSourceConnector({
          native: opts.native,
          accountId: account.id,
          accountKey: account.key,
          generation: account.generation,
          operationId,
          signal: opts.signal,
          workDomains: opts.workDomains,
          selfEmail: opts.selfEmail ?? null,
          ownAddresses,
          personalAddresses,
          ...(opts.now ? { now: opts.now } : {}),
          ...(opts.newWalkId ? { newWalkId: opts.newWalkId } : {}),
          ...(opts.log ? { log: opts.log } : {}),
          ports: {
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, APPLE_CALENDAR_STREAM),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
            storedOccurrence: (externalId, occurrenceKey) =>
              storedAppleCalendarOccurrence(db, account.id, externalId, occurrenceKey),
            recordCalendars: (listed, at) => recordListedAppleCalendars(db, account.id, account.generation, listed, at),
            beginWalk: (walkId, lower, upper) =>
              updateAppleCalendarAccountState(db, account.id, account.generation, {
                walk_id: walkId,
                window_start: lower,
                window_end: upper,
                last_error: null,
              }),
          },
        }),
      signal: opts.signal,
      ...budgetAndBarriers(opts),
      // EventKit reads can take seconds: re-check the fence before every page, not only at accept.
      beforeAccept: async (envelope) => {
        requireSource(
          getSourceConnection(db, account.id).generation === account.generation,
          'stale-apple-calendar-generation',
        );
        await opts.beforeAccept?.(envelope);
      },
    });
  } catch (err) {
    recordFailure(db, account, err);
    throw err;
  }
  if (walk.yielded)
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: walk.seen,
      contactsSeen: 0,
      durationMs: Date.now() - start,
      yielded: true,
    };
  opts.signal.throwIfAborted();

  // The walk finished. Only now, and only if it was verified, complete and
  // non-empty, does anything get marked as gone.
  const marked = settleAppleCalendarWalk(db, account, now(), opts.zone);
  for (const calendar of listedCalendarIds(db, account.id))
    markAppleCalendar(db, account.id, account.generation, calendar, 'listed', null);
  opts.log?.(`[calendar] settle account=${account.key} marked=${marked}`);
  return {
    batchesProcessed: walk.batchesProcessed,
    contentSeen: walk.seen,
    contactsSeen: 0,
    durationMs: Date.now() - start,
  };
}

function listedCalendarIds(db: Db, accountId: string): string[] {
  return listedAppleCalendarIds(db, accountId);
}

function recordFailure(db: Db, account: AppleCalendarSourceAccount, err: unknown): void {
  const code =
    err instanceof AppleCalendarSourceError ? err.code : ((err as Error)?.name ?? 'apple-calendar-read-failed');
  try {
    updateAppleCalendarAccountState(db, account.id, account.generation, { last_error: code, last_run_at: Date.now() });
  } catch {
    // A disconnected or superseded run cannot write its own failure. That is
    // the fence doing its job, not a second failure to report.
  }
}

/**
 * The keep-and-mark pass. Runs once, after a walk has committed every slice of
 * its window, and marks the account's in-window occurrences this walk did not
 * see. Gates, all required:
 *
 *   - the checkpoint says this walk covered its whole window;
 *   - the walk saw at least one occurrence (EventKit answers a process without
 *     access, and a store still loading, with an empty list);
 *   - the account is still enabled at this run's generation.
 *
 * Nothing is deleted: a marked occurrence stays readable, and the next walk
 * that sees it again clears the mark (`sighted` in the repository).
 * Returns how many rows were marked.
 */
export function settleAppleCalendarWalk(
  db: Db,
  account: AppleCalendarSourceAccount,
  at: number,
  zone: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): number {
  const checkpoint = parseAppleCalendarCheckpoint(sourceCheckpoint(db, account.id, APPLE_CALENDAR_STREAM));
  if (!checkpoint || checkpoint.sliceStart < checkpoint.upper) return 0;
  const state = appleCalendarAccountState(db, account.id);
  if (state.walk_id !== checkpoint.walkId) return 0;
  if (!checkpoint.sawEvents) {
    // An empty read is not evidence of an empty calendar.
    updateAppleCalendarAccountState(db, account.id, account.generation, {
      last_run_at: at,
      last_error: 'apple-calendar-empty-read',
    });
    return 0;
  }
  // The walk's window is instants; EventKit includes an all-day occurrence
  // when its local midnight falls inside, which is the date-key range the
  // paired bounds select (recordBounds.ts), never its UTC date key compared
  // with an instant (fix-all-day-calendar-dates).
  const window = { from: checkpoint.lower, to: checkpoint.upper };
  const keys = allDayKeyBounds(window, zone);
  let marked = 0;
  db.transaction(() => {
    const connection = getSourceConnection(db, account.id);
    requireSource(connection.enabled && connection.generation === account.generation, 'stale-generation');
    marked = markMissingAppleCalendarEvents(db, account.id, at, checkpoint.walkId, {
      ...window,
      allDayFrom: keys.from,
      allDayTo: keys.to,
    });
    updateAppleCalendarAccountState(db, account.id, account.generation, {
      slices_done: checkpoint.slicesDone,
      first_walk_complete: 1,
      last_run_at: at,
      last_error: null,
      cutover_phase: 'complete',
    });
  }).immediate();
  return marked;
}
