/**
 * Typed Google Calendar acquisition (design decision 5). SQLite and
 * acknowledgment ownership live in the injected driver; this class reads the
 * Calendar API and yields envelopes whose checkpoints commit with the records
 * they cover.
 *
 * Each run: list the calendars, commit the merged calendar state, then per
 * calendar (ascending id) either continue its first walk, or catch up: the
 * changes since its sync point (`updatedMin`, with an overlap), then the
 * horizon slice the future edge moved into. A `410` re-walks the calendar; a
 * rejected page token restarts its phase. Nothing is ever deleted: the
 * connector emits no `delete` mutation, and a cancellation keeps the stored
 * occurrence, marked (the user's policy).
 */
import { noteRunActivity } from '../../shared/node/runActivity';
import { canonical } from '../../source/fingerprint';
import {
  GOOGLE_CALENDAR_STREAM,
  parseGoogleCalendarCheckpoint,
  type CalendarPhase,
  type CalendarProgress,
  type GoogleCalendarCheckpoint,
} from '../../source/checkpoints';
export {
  GOOGLE_CALENDAR_STREAM,
  parseGoogleCalendarCheckpoint,
  type CalendarPhase,
  type CalendarProgress,
  type GoogleCalendarCheckpoint,
};
import type { Connector, BackfillOptions, ConnectorInitOptions } from '../types';
import {
  requireSource,
  type GoogleCalendarSeries,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
} from '../../source/contract';
import { googleAccountKey } from '../../source/accountKeys';
import type { GoogleCalendarClient } from './api-client';
import { GoogleCalendarError } from './errors';
import {
  calendarSnapshot,
  cancelledPayload,
  mapGoogleCalendarEvent,
  type GcalCalendarEntry,
  type GcalEvent,
  type GoogleCalendarPayload,
} from './source-mapper';

const DAY = 86_400_000;
/** The first walk reaches this far back; the past edge never moves afterwards. */
export const PAST_WINDOW_MS = 730 * DAY;
/** The future edge is always this far ahead of the run. */
export const FUTURE_WINDOW_MS = 365 * DAY;
/** Changes are asked for from a little before the last sync point: clock skew and in-flight edits. */
export const CATCHUP_OVERLAP_MS = 5 * 60_000;
/** A horizon slice shorter than this waits for the next run. */
export const HORIZON_STEP_MS = DAY;
/** Keeps the checkpoint small; more fails visibly rather than truncating. */
export const MAX_CALENDARS = 100;
/** Restarts of one calendar's phase per run (rejected page token or expired change query). */
export const MAX_RESTARTS = 2;
const SERIES_CONCURRENCY = 4;

export interface ListedCalendar {
  calendarId: string;
  summary: string;
  timeZone: string | null;
  accessRole: string;
  primary: boolean;
}
export interface GoogleCalendarSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** The stored payload of an imported occurrence, for the cancellation policy. */
  storedOccurrence(calendarId: string, eventId: string): GoogleCalendarPayload | undefined;
  /** Coverage: the calendars this run listed (others become unlisted). */
  recordCalendars(listed: readonly ListedCalendar[], now: number): void;
  markCalendar(calendarId: string, state: 'listed' | 'unavailable', code: string | null): void;
}
export interface GoogleCalendarSourceOptions {
  client: Pick<GoogleCalendarClient, 'primaryCalendar' | 'listCalendars' | 'listEvents' | 'getSeries'>;
  accountId: string;
  accountKey: string;
  generation: number;
  operationId: string;
  ports: GoogleCalendarSourcePorts;
  workDomains?: readonly string[];
  /** Every Google account address Brief holds, read once per run (src/db/contacts/ownAddresses.ts). */
  ownAddresses?: readonly string[];
  /** Apple Mail accounts' own addresses (src/db/contacts/ownAddresses.ts): never counterparts, never a work domain. */
  personalAddresses?: readonly string[];
  signal?: AbortSignal;
  now?: () => number;
  log?: (line: string) => void;
}

export class GoogleCalendarSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'google-calendar';
  readonly source = 'google-calendar' as const;
  /** Unused on the typed path: every occurrence carries its own classified context. */
  readonly defaultContext = 'work' as const;
  private readonly series = new Map<string, GoogleCalendarSeries>();
  constructor(private readonly options: GoogleCalendarSourceOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
  private log(line: string): void {
    this.options.log?.(line);
  }

  /** The credential must still belong to this account: the primary calendar id is the account address. */
  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
    const primary = await this.options.client.primaryCalendar();
    requireSource(googleAccountKey(primary.id) === this.options.accountKey, 'google-calendar-account-mismatch');
  }

  private emit(cp: GoogleCalendarCheckpoint, mutations: SourceMutation[], terminal = false): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    return {
      contractVersion: 1,
      source: 'google-calendar',
      accountId: this.options.accountId,
      streamId: GOOGLE_CALENDAR_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `page-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(cp) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
    };
  }
  /** The driver must accept each envelope before the next is produced. */
  private assertCommitted(cp: GoogleCalendarCheckpoint): void {
    const saved = parseGoogleCalendarCheckpoint(this.options.ports.progress().checkpoint);
    requireSource(saved && canonical(saved) === canonical(cp), 'google-calendar-uncommitted-delivery');
  }

  private async listCalendars(): Promise<{ entries: GcalCalendarEntry[]; serverTime: number }> {
    const entries: GcalCalendarEntry[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    let serverTime: number | null = null;
    for (;;) {
      this.options.signal?.throwIfAborted();
      const page = await this.options.client.listCalendars(token);
      serverTime ??= page.serverTime;
      entries.push(...page.items.filter((c) => c.deleted !== true && c.hidden !== true));
      if (!page.nextPageToken) break;
      if (seen.has(page.nextPageToken) || page.nextPageToken === token)
        throw new GoogleCalendarError('google-calendar-page-stalled');
      seen.add(page.nextPageToken);
      token = page.nextPageToken;
    }
    if (entries.length > MAX_CALENDARS) throw new GoogleCalendarError('google-calendar-too-many-calendars');
    return { entries, serverTime: serverTime ?? this.now() };
  }

  /** The recurrence of each distinct series on a page, fetched once per run, a few at a time. */
  private async seriesFor(calendarId: string, events: readonly GcalEvent[]): Promise<void> {
    const wanted = [
      ...new Set(
        events.filter((e) => e.recurringEventId && e.status !== 'cancelled').map((e) => e.recurringEventId as string),
      ),
    ].filter((id) => !this.series.has(`${calendarId}\u0000${id}`));
    for (let i = 0; i < wanted.length; i += SERIES_CONCURRENCY) {
      this.options.signal?.throwIfAborted();
      await Promise.all(
        wanted.slice(i, i + SERIES_CONCURRENCY).map(async (id) => {
          let snapshot: GoogleCalendarSeries;
          try {
            const master = await this.options.client.getSeries(calendarId, id);
            snapshot = { state: 'fetched', recurrence: master.recurrence, updatedAt: master.updatedAt };
          } catch (err) {
            // Only a definite not-found or forbidden marks the rules unavailable; anything
            // transient fails the page, so snapshots do not flip between runs.
            if (!(err instanceof GoogleCalendarError && err.code === 'google-calendar-calendar-unavailable')) throw err;
            snapshot = { state: 'unavailable' };
          }
          this.series.set(`${calendarId}\u0000${id}`, snapshot);
        }),
      );
    }
  }

  /**
   * One page's mutations. A known occurrence updates (or is marked cancelled)
   * wherever it moved in the requested range; a new one is imported only if it
   * starts inside [lower, upper). A cancelled entry for an occurrence Brief never
   * imported is skipped.
   */
  private async mutations(
    calendarId: string,
    entry: GcalCalendarEntry,
    events: readonly GcalEvent[],
    lower: number,
    upper: number,
  ): Promise<SourceMutation[]> {
    await this.seriesFor(calendarId, events);
    const calendar = calendarSnapshot(entry);
    const learnedAt = this.now();
    const out: SourceMutation[] = [];
    for (const event of events) {
      const stored = this.options.ports.storedOccurrence(calendarId, event.id);
      if (event.status === 'cancelled') {
        if (stored) out.push({ type: 'upsert', payload: cancelledPayload(stored, event, learnedAt) });
        continue;
      }
      const payload = mapGoogleCalendarEvent(event, {
        calendarId,
        calendar,
        accountKey: this.options.accountKey,
        workDomains: this.options.workDomains ?? [],
        ownAddresses: this.options.ownAddresses ?? [],
        personalAddresses: this.options.personalAddresses ?? [],
        series: event.recurringEventId
          ? (this.series.get(`${calendarId}\u0000${event.recurringEventId}`) ?? null)
          : null,
      });
      if (!payload) continue;
      if (!stored && (payload.timestamp === null || payload.timestamp < lower || payload.timestamp >= upper)) continue;
      out.push({ type: 'upsert', payload });
    }
    return out;
  }

  /** Merge this run's listing into the checkpoint: new calendars walk, missing ones become unlisted. */
  private merge(cp: GoogleCalendarCheckpoint, entries: readonly GcalCalendarEntry[]): GoogleCalendarCheckpoint {
    const listed = new Set(entries.map((e) => e.id));
    const byId = new Map(cp.calendars.map((c) => [c.id, c]));
    for (const e of entries)
      if (!byId.has(e.id))
        byId.set(e.id, {
          id: e.id,
          listing: 'listed',
          phase: 'walk',
          page: null,
          walkUpper: null,
          coveredUpper: null,
          syncPoint: null,
          runUpper: null,
          runStart: null,
        });
    const calendars = [...byId.values()].map((c): CalendarProgress =>
      listed.has(c.id) ? { ...c, listing: 'listed' } : { ...c, listing: 'unlisted' },
    );
    calendars.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { ...cp, calendars };
  }

  async *backfill(_opts?: BackfillOptions): AsyncIterable<SourceEnvelope> {
    let cp = parseGoogleCalendarCheckpoint(this.options.ports.progress().checkpoint) ?? {
      version: 1,
      lower: this.now() - PAST_WINDOW_MS,
      calendars: [],
      walkCompletedAt: null,
      lastSuccessAt: null,
    };
    // Settings shows the listing step until the calendar list commits (show-import-progress D5).
    const accountId = this.options.accountId;
    noteRunActivity({ accountId, step: 'listing', read: { noun: 'events', count: 0 } });
    const { entries, serverTime } = await this.listCalendars();
    const entryById = new Map(entries.map((e) => [e.id, e]));
    this.options.ports.recordCalendars(
      entries.map((e) => {
        const snap = calendarSnapshot(e);
        return {
          calendarId: e.id,
          summary: snap.summary,
          timeZone: snap.timeZone,
          accessRole: snap.accessRole,
          primary: snap.primary,
        };
      }),
      this.now(),
    );
    cp = this.merge(cp, entries);
    // Commit the listing (and the calendars new to this run) before reading any events.
    yield this.emit(cp, []);
    // The committed list is a real total: calendars done of it.
    const total = entries.length;
    const finished = new Set(cp.calendars.filter((c) => entryById.has(c.id) && c.phase === 'synced').map((c) => c.id));
    noteRunActivity({ accountId, listed: { noun: 'calendars', total }, of: { done: finished.size, total } });
    const calendarDone = (id: string): void => {
      finished.add(id);
      noteRunActivity({ accountId, of: { done: finished.size, total } });
    };

    for (let index = 0; index < cp.calendars.length; index++) {
      const entry = entryById.get(cp.calendars[index]!.id);
      if (!entry) continue; // Unlisted: its occurrences stay, and it is no longer refreshed.
      let restarts = 0;
      this.tokens.clear();
      for (;;) {
        this.options.signal?.throwIfAborted();
        this.assertCommitted(cp);
        const c = cp.calendars[index]!;
        try {
          const step = await this.step(cp, c, entry, serverTime);
          cp = { ...cp, calendars: cp.calendars.map((x, i) => (i === index ? step.progress : x)) };
          yield this.emit(cp, step.mutations);
          if (step.progress.phase !== c.phase) this.tokens.clear();
          if (step.progress.phase === 'synced') {
            this.options.ports.markCalendar(c.id, 'listed', null);
            calendarDone(c.id);
            break;
          }
        } catch (err) {
          if (!(err instanceof GoogleCalendarError)) throw err;
          if (err.code === 'google-calendar-calendar-unavailable') {
            this.log(`[google-calendar] calendar ${index} unavailable (HTTP ${err.status ?? '?'}); its records stay`);
            this.options.ports.markCalendar(c.id, 'unavailable', err.code);
            calendarDone(c.id);
            break; // Its progress is unchanged; the next run tries again.
          }
          const recoverable =
            err.code === 'google-calendar-sync-expired' || err.code === 'google-calendar-bad-page-token';
          if (!recoverable || restarts >= MAX_RESTARTS) throw err;
          restarts++;
          // Expired changes re-walk the window; a rejected token restarts the phase. Nothing is deleted.
          const reset: CalendarProgress =
            err.code === 'google-calendar-sync-expired'
              ? { ...c, phase: 'walk', page: null, walkUpper: null, syncPoint: null, runUpper: null, runStart: null }
              : { ...c, page: null };
          this.log(`[google-calendar] calendar ${index}: ${err.code}; restarting its ${reset.phase}`);
          cp = { ...cp, calendars: cp.calendars.map((x, i) => (i === index ? reset : x)) };
          this.tokens.clear();
          yield this.emit(cp, []);
        }
      }
    }
    this.assertCommitted(cp);
    // A success is recorded only when every listed calendar has been walked and caught up.
    const done = cp.calendars.every((c) => c.listing !== 'listed' || c.phase === 'synced');
    const now = this.now();
    if (done) cp = { ...cp, walkCompletedAt: cp.walkCompletedAt ?? now, lastSuccessAt: now };
    yield this.emit(cp, [], true);
  }

  /** One page of one calendar's current phase, and the progress after it. */
  private async step(
    cp: GoogleCalendarCheckpoint,
    c: CalendarProgress,
    entry: GcalCalendarEntry,
    serverTime: number,
  ): Promise<{ progress: CalendarProgress; mutations: SourceMutation[] }> {
    const client = this.options.client;
    if (c.phase === 'walk') {
      // The sync point is captured before the walk reads anything, so changes made
      // while it pages are picked up by the next catch-up.
      const walkUpper = c.walkUpper ?? this.now() + FUTURE_WINDOW_MS;
      const syncPoint = c.syncPoint ?? serverTime;
      const page = await client.listEvents(c.id, {
        timeMin: cp.lower,
        timeMax: walkUpper,
        ...(c.page ? { pageToken: c.page } : {}),
      });
      this.checkToken(c.page, page.nextPageToken);
      const mutations = await this.mutations(c.id, entry, page.items, cp.lower, walkUpper);
      return {
        mutations,
        progress: page.nextPageToken
          ? { ...c, walkUpper, syncPoint, page: page.nextPageToken }
          : { ...c, walkUpper, syncPoint, page: null, phase: 'synced', coveredUpper: walkUpper },
      };
    }
    // Catch-up: start a run's phases from 'synced', resume them from the checkpoint.
    const run =
      c.phase === 'synced'
        ? { ...c, phase: 'changes' as const, page: null, runUpper: this.now() + FUTURE_WINDOW_MS, runStart: serverTime }
        : c;
    const runUpper = run.runUpper as number,
      covered = run.coveredUpper as number;
    if (run.phase === 'changes') {
      // gstack-shortcut(dec-3b565590-8c53-41f5-8061-bcf67ae6939b): 8/10; the change query stays
      // inside [lower, now + 365 d), because an unbounded expanded query over an endless series
      // has no end. An occurrence moved beyond it keeps its old time, and the horizon step later
      // imports the new time as a second copy. Fix: fetch a series master by id when an
      // occurrence stops appearing in its range.
      // gstack-shortcut(dec-d67a268e-7722-464a-bccb-c747c4f32dd7): 7/10; a "this and following"
      // split may leave the old series' future occurrences stored as scheduled (the 2026-09-19 probe
      // did not observe a split). Reconciling against a complete events.instances listing would treat
      // absence as evidence, which the cancellation policy forbids. Fix: TODOS.md P2.
      const page = await client.listEvents(run.id, {
        timeMin: cp.lower,
        timeMax: runUpper,
        updatedMin: (run.syncPoint as number) - CATCHUP_OVERLAP_MS,
        ...(run.page ? { pageToken: run.page } : {}),
      });
      this.checkToken(run.page, page.nextPageToken);
      const mutations = await this.mutations(run.id, entry, page.items, cp.lower, runUpper);
      if (page.nextPageToken) return { mutations, progress: { ...run, page: page.nextPageToken } };
      if (runUpper - covered >= HORIZON_STEP_MS)
        return { mutations, progress: { ...run, phase: 'horizon', page: null } };
      return { mutations, progress: this.finishRun(run, covered) };
    }
    // Horizon: occurrences of unchanged series that the moving future edge now includes.
    const page = await client.listEvents(run.id, {
      timeMin: covered,
      timeMax: runUpper,
      ...(run.page ? { pageToken: run.page } : {}),
    });
    this.checkToken(run.page, page.nextPageToken);
    const mutations = await this.mutations(run.id, entry, page.items, cp.lower, runUpper);
    return {
      mutations,
      progress: page.nextPageToken ? { ...run, page: page.nextPageToken } : this.finishRun(run, runUpper),
    };
  }

  private finishRun(run: CalendarProgress, coveredUpper: number): CalendarProgress {
    return {
      ...run,
      phase: 'synced',
      page: null,
      coveredUpper,
      syncPoint: run.runStart,
      runUpper: null,
      runStart: null,
    };
  }

  private readonly tokens = new Set<string>();
  private checkToken(current: string | null, next: string | null): void {
    if (next === null) return;
    if (next === current || this.tokens.has(next)) throw new GoogleCalendarError('google-calendar-page-stalled');
    this.tokens.add(next);
  }

  /** Deliberately explicit one-shot catch-up; scheduling belongs to increment 11. */
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}
