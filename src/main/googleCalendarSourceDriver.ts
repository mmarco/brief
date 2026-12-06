/**
 * Shared worker/in-process Google Calendar source driver (design decision 5),
 * the counterpart to gmailSourceDriver.ts. One run per account at a time;
 * each envelope is accepted (committed with its checkpoint) before the
 * connector reads the next page. No legacy Content, Markdown or QMD writes.
 */
import { ownAppleMailAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses';
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import {
  googleCalendarRepository,
  markGoogleCalendar,
  recordListedCalendars,
  storedGoogleCalendarOccurrence,
} from '../db/google/googleCalendar';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import { GoogleCalendarSourceConnector, GOOGLE_CALENDAR_STREAM } from '../connectors/google-calendar/source-connector';
import type { SourceEnvelope } from '../source/contract';
import type { GoogleCalendarClient } from '../connectors/google-calendar/api-client';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import type { GoogleCalendarSourceAccount } from '../db/google/googleCalendarAccounts';

export interface GoogleCalendarDriverOptions {
  maxCommittedPages?: number;
  workDomains: readonly string[];
  signal: AbortSignal;
  now?: () => number;
  log?: (line: string) => void;
  /** Injectable barriers for crash testing; never populated by main's request protocol. */
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
}
type Client = Pick<GoogleCalendarClient, 'primaryCalendar' | 'listCalendars' | 'listEvents' | 'getSeries'>;

export function runGoogleCalendarSource(
  db: Db,
  client: Client,
  account: GoogleCalendarSourceAccount,
  opts: GoogleCalendarDriverOptions,
): Promise<RunBackfillResult> {
  return runExclusive(db, account.id, 'google-calendar-import-already-running', async () => {
    const start = Date.now();
    // The user's own addresses, once per run: a later change reaches the next run.
    const ownAddresses = ownWorkAddresses(db),
      personalAddresses = ownAppleMailAddresses(db);
    const walk = await runSourceStream({
      db,
      account,
      stream: GOOGLE_CALENDAR_STREAM,
      repositories: { 'google-calendar': googleCalendarRepository },
      limits: { records: 2000, bytes: 32 * 1024 * 1024 },
      staleCode: 'stale-google-calendar-request',
      connector: (operationId) =>
        new GoogleCalendarSourceConnector({
          client,
          accountId: account.id,
          accountKey: account.key,
          generation: account.generation,
          operationId,
          signal: opts.signal,
          workDomains: opts.workDomains,
          ownAddresses,
          personalAddresses,
          ...(opts.now ? { now: opts.now } : {}),
          ...(opts.log ? { log: opts.log } : {}),
          ports: {
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, GOOGLE_CALENDAR_STREAM),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
            storedOccurrence: (calendarId, eventId) =>
              storedGoogleCalendarOccurrence(db, account.id, calendarId, eventId),
            recordCalendars: (listed, now) => recordListedCalendars(db, account.id, account.generation, listed, now),
            markCalendar: (calendarId, state, code) =>
              markGoogleCalendar(db, account.id, account.generation, calendarId, state, code),
          },
        }),
      // Only a page that publishes occurrences consumes the budget. Every run
      // re-saves its calendar listing first and re-checks each synced calendar
      // from the first one, all with empty pages; counting those, a small budget
      // (or 25+ calendars) yielded before the terminal page on every run.
      consumesBudget: (envelope) => envelope.type === 'batch' && envelope.mutations.length > 0,
      signal: opts.signal,
      ...budgetAndBarriers(opts),
    });
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: walk.seen,
      contactsSeen: 0,
      durationMs: Date.now() - start,
      ...(walk.yielded ? { yielded: true } : {}),
    };
  });
}
