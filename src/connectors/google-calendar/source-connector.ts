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
 *
 * 1 item that Google cannot give does not stop the run (make-source-imports-resilient D1, D7): an event of another
 * form or that the mapper refuses, a series master that does not answer, and a calendar that Google refuses are set
 * aside, and the walk goes on. A set-aside calendar counts as visited for the completion of the walk. The occurrences
 * of a set-aside series get no mutation in that run, so held occurrences stay as they are. Each run first reads
 * again the due items (D6): a series by id, an event by a read of its day, a calendar by its next page.
 */
import { createHash } from 'node:crypto';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { noteRunActivity } from '../../shared/node/runActivity';
import { noteAuthenticatedRead } from '../../shared/node/authenticatedRead.js';
import { canonical } from '../../source/fingerprint';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import { ItemFaultTally, readEach } from '../shared/itemGuard';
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
import type { GoogleCalendarEventsQuery, GoogleCalendarSourceClient, Page } from './source-client';
import { GoogleCalendarError } from './errors';
import {
  calendarSnapshot,
  cancelledPayload,
  eventDigest,
  eventStartDay,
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
/** The most set-aside items that 1 run reads again before new work (D6). */
const SET_ASIDE_RETRIES = 20;
/** The most mutations of 1 envelope of the retry phase. */
const RETRY_CHUNK = 500;
/**
 * The item guard's own wait before it reads an item again. Each read of the browser client already waits for the
 * account's pacer, so the retry stays inside the account's pace with no wait of its own.
 */
const GUARD_PACER: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

/** The codes of 1 item (make-source-imports-resilient 5.2). */
const EVENT_UNREADABLE = 'google-calendar-event-unreadable';
const EVENT_UNAVAILABLE = 'google-calendar-event-unavailable';
const SERIES_UNREADABLE = 'google-calendar-series-unreadable';
const SERIES_UNAVAILABLE = 'google-calendar-series-unavailable';
const CALENDAR_REFUSED = 'google-calendar-calendar-refused';
const CALENDAR_UNREADABLE = 'google-calendar-calendar-unreadable';
const CALENDAR_UNAVAILABLE = 'google-calendar-calendar-unavailable';

/** The set-aside key of 1 series: its calendar and its id. */
export function seriesAsideKey(calendarId: string, seriesId: string): string {
  return JSON.stringify([calendarId, seriesId]);
}
/** The set-aside key of 1 event: its calendar, its id and the UTC day of its start, which its retry reads (D6). */
export function eventAsideKey(calendarId: string, eventId: string, day: string): string {
  return JSON.stringify([calendarId, eventId, day]);
}
/** The parts of a set-aside key, or null for a key of another form. */
function keyParts(key: string, length: number): string[] | null {
  try {
    const parts: unknown = JSON.parse(key);
    return Array.isArray(parts) && parts.length === length && parts.every((p) => typeof p === 'string' && p.length > 0)
      ? (parts as string[])
      : null;
  } catch {
    return null;
  }
}
/** The start of a UTC day `YYYY-MM-DD`, or null. */
function dayStart(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
/** A digest of the checkpoint before a page of 1 calendar: the `page:` key of an item with no id names its page. */
function pageKeyOf(cp: GoogleCalendarCheckpoint, calendarId: string): string {
  return createHash('sha256')
    .update(`${canonical(cp)}\u0000${calendarId}`)
    .digest('hex')
    .slice(0, 16);
}
/** The cache key of 1 series of 1 calendar. */
const seriesCacheKey = (calendarId: string, seriesId: string): string => `${calendarId}\u0000${seriesId}`;

/**
 * The set-aside entry of a calendar whose read Google answered for that calendar alone: refused (403 or 404), a 400
 * with no page token, or no answer after the retries. Null for any other error, which ends the run.
 */
function calendarAside(error: unknown, calendarId: string): SetAsideItem | null {
  if (!(error instanceof GoogleCalendarError)) return null;
  const code =
    error.code === 'google-calendar-calendar-refused'
      ? CALENDAR_REFUSED
      : error.code === 'google-calendar-calendar-unreadable'
        ? CALENDAR_UNREADABLE
        : error.code === 'google-calendar-unavailable'
          ? CALENDAR_UNAVAILABLE
          : null;
  return code === null ? null : { kind: 'calendar', key: calendarId, code };
}

/** The set-aside items of an envelope and the items that left the list (make-source-imports-resilient D4). */
interface PageItems {
  setAside?: readonly SetAsideItem[];
  restored?: ReadonlyArray<{ kind: SetAsideKind; key: string }>;
}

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
  /**
   * Takes the set-aside items of `kinds` whose next try is due, oldest first, and moves their next try
   * (`setAsidePorts`, make-source-imports-resilient D6). The run takes the due series and events just before it reads
   * them (review S6).
   */
  dueSetAside?(limit: number, kinds?: readonly SetAsideKind[]): ReadonlyArray<SetAsideItem & { tries: number }>;
  /**
   * The keys of the due set-aside items of 1 kind, oldest first, up to `limit`. It only looks: the next tries do not
   * move. A due calendar is looked at only, because its retry is its pass in the walk, and that pass writes its entry
   * (review S6). A pass that the page budget cuts writes nothing, so the calendar stays due and its pass goes on at the
   * next run.
   */
  dueSetAsideKeys?(kind: SetAsideKind, limit: number): ReadonlySet<string>;
  /** The keys of the account's set-aside items of 1 kind, due or not (`setAsideKeys`). */
  setAsideKeys?(kind: SetAsideKind): ReadonlySet<string>;
  /**
   * The reason code of each set-aside item of 1 kind, due or not, by key (`setAsideReasons`). A calendar that waits
   * after no answer does not count as visited for the completion of the walk (review S1).
   */
  setAsideReasons?(kind: SetAsideKind): ReadonlyMap<string, string>;
}

export interface GoogleCalendarSourceOptions {
  client: GoogleCalendarSourceClient;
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
  /** The series that this run set aside: their occurrences get no mutation in this run (D7). */
  private readonly seriesAside = new Set<string>();
  /** 1 tally for the run: many bad items of all pages together mean a changed page or an outage (D2). */
  private readonly tally = new ItemFaultTally();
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
    noteAuthenticatedRead();
  }

  private emit(
    cp: GoogleCalendarCheckpoint,
    mutations: SourceMutation[],
    terminal = false,
    items: PageItems = {},
  ): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    const setAside = items.setAside ?? [];
    const restored = items.restored ?? [];
    return {
      ...(setAside.length > 0 ? { setAside: [...setAside] } : {}),
      ...(restored.length > 0 ? { restored: [...restored] } : {}),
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

  /**
   * The rules of 1 series master. A definite not-found or forbidden marks the rules unavailable. A master that does not
   * answer, answers 400 or has another form is a fault of that 1 series (D1): the item guard reads it once more, then
   * sets it aside.
   */
  private async readSeries(calendarId: string, seriesId: string): Promise<GoogleCalendarSeries> {
    try {
      const master = await this.options.client.getSeries(calendarId, seriesId);
      return { state: 'fetched', recurrence: master.recurrence, updatedAt: master.updatedAt };
    } catch (error) {
      if (error instanceof GoogleCalendarError) {
        if (error.code === 'google-calendar-calendar-refused') return { state: 'unavailable' };
        const code =
          error.code === 'google-calendar-unavailable'
            ? SERIES_UNAVAILABLE
            : error.code === 'google-calendar-series-unreadable' || error.code === 'google-calendar-invalid-response'
              ? SERIES_UNREADABLE
              : null;
        if (code !== null) throw new SourceItemError(code, 'series', seriesAsideKey(calendarId, seriesId), calendarId);
      }
      throw error;
    }
  }

  /**
   * The recurrence of each distinct series on a page, fetched once per run, a few at a time, through the item guard.
   * A series that fails twice is set aside, and its occurrences get no mutation in this run (D7), so a held occurrence
   * keeps its stored series and never flips between runs. Gives the set-aside series.
   */
  private async seriesFor(calendarId: string, events: readonly GcalEvent[], pageKey: string): Promise<SetAsideItem[]> {
    const wanted = [
      ...new Set(
        events.filter((e) => e.recurringEventId && e.status !== 'cancelled').map((e) => e.recurringEventId as string),
      ),
    ].filter(
      (id) => !this.series.has(seriesCacheKey(calendarId, id)) && !this.seriesAside.has(seriesCacheKey(calendarId, id)),
    );
    if (wanted.length === 0) return [];
    this.tally.read('series', wanted.length);
    const { results, setAside } = await readEach(wanted, (id) => this.readSeries(calendarId, id), {
      tally: this.tally,
      pacer: GUARD_PACER,
      ...(this.options.signal ? { signal: this.options.signal } : {}),
      parallel: SERIES_CONCURRENCY,
      pageKey,
    });
    for (const { item, value } of results) this.series.set(seriesCacheKey(calendarId, item), value);
    for (const id of wanted)
      if (!this.series.has(seriesCacheKey(calendarId, id))) this.seriesAside.add(seriesCacheKey(calendarId, id));
    return setAside;
  }

  /**
   * The set-aside entry of 1 event: by its key, or by a `page:` key when it gives no id or no start day (D2). That key
   * is its calendar and the digest of its stable fields (`eventDigest`), the same at each read of it (review S5).
   */
  private eventAside(calendarId: string, id: string | null, day: string | null, digest: string): SetAsideItem {
    return {
      kind: 'event',
      key:
        id !== null && day !== null
          ? eventAsideKey(calendarId, id, day)
          : `page:google-calendar:${calendarId}:${digest}`,
      containerKey: calendarId,
      code: EVENT_UNREADABLE,
    };
  }

  /**
   * One page's mutations. A known occurrence updates (or is marked cancelled)
   * wherever it moved in the requested range; a new one is imported only if it
   * starts inside [lower, upper). A cancelled entry for an occurrence Brief never
   * imported is skipped. An event that the mapper refuses is set aside, and so is a
   * series whose master fails; the occurrences of that series get no mutation.
   */
  private async mutations(
    calendarId: string,
    entry: GcalCalendarEntry,
    events: readonly GcalEvent[],
    lower: number,
    upper: number,
    pageKey: string,
  ): Promise<{ mutations: SourceMutation[]; setAside: SetAsideItem[] }> {
    const setAside = await this.seriesFor(calendarId, events, pageKey);
    const calendar = calendarSnapshot(entry);
    const learnedAt = this.now();
    const out: SourceMutation[] = [];
    for (const event of events) {
      const stored = this.options.ports.storedOccurrence(calendarId, event.id);
      if (event.status === 'cancelled') {
        if (stored) out.push({ type: 'upsert', payload: cancelledPayload(stored, event, learnedAt) });
        continue;
      }
      if (event.recurringEventId && this.seriesAside.has(seriesCacheKey(calendarId, event.recurringEventId))) continue;
      let payload: GoogleCalendarPayload | null;
      try {
        payload = mapGoogleCalendarEvent(event, {
          calendarId,
          calendar,
          accountKey: this.options.accountKey,
          workDomains: this.options.workDomains ?? [],
          ownAddresses: this.options.ownAddresses ?? [],
          personalAddresses: this.options.personalAddresses ?? [],
          series: event.recurringEventId
            ? (this.series.get(seriesCacheKey(calendarId, event.recurringEventId)) ?? null)
            : null,
        });
      } catch (error) {
        // The mapper refuses this 1 event (an impossible date, an end of another kind): a fault of that event (D1).
        if (!(error instanceof GoogleCalendarError && error.code === 'google-calendar-invalid-response')) throw error;
        const aside = this.eventAside(calendarId, event.id, eventStartDay(event), eventDigest(event));
        setAside.push(aside);
        this.tally.failed('event', EVENT_UNREADABLE, aside.key);
        continue;
      }
      if (!payload) continue;
      if (!stored && (payload.timestamp === null || payload.timestamp < lower || payload.timestamp >= upper)) continue;
      out.push({ type: 'upsert', payload });
    }
    this.tally.check();
    return { mutations: out, setAside };
  }

  /**
   * The mutations and set-aside items of 1 events page of a calendar's phase. The events of another form are set aside
   * and counted in the run's tally, so many of them stop the account as a changed page (D2).
   */
  private async pageItems(
    calendarId: string,
    entry: GcalCalendarEntry,
    page: Page<GcalEvent>,
    lower: number,
    upper: number,
    pageKey: string,
  ): Promise<{ mutations: SourceMutation[]; setAside: SetAsideItem[] }> {
    const bad = page.bad ?? [];
    this.tally.read('event', page.items.length + bad.length);
    this.tally.passed();
    const listed = bad.map((b) => {
      const aside = this.eventAside(calendarId, b.id, b.day, b.digest);
      this.tally.failed('event', EVENT_UNREADABLE, aside.key);
      return aside;
    });
    this.tally.check();
    const { mutations, setAside } = await this.mutations(calendarId, entry, page.items, lower, upper, pageKey);
    return { mutations, setAside: [...listed, ...setAside] };
  }

  /** The upper edge of the occurrences that a calendar's walk or catch-up has covered. */
  private upperOf(cp: GoogleCalendarCheckpoint, calendarId: string): number {
    const c = cp.calendars.find((x) => x.id === calendarId);
    return c?.coveredUpper ?? c?.walkUpper ?? this.now() + FUTURE_WINDOW_MS;
  }

  /**
   * The events of 1 range of 1 calendar that `wanted` keeps, every page, for the retry of 1 item. An answer for the
   * calendar alone is a fault of that item: no answer gives `unavailable`, and a refusal gives `calendar-refused`, so
   * the item stays set aside. Any other error ends the run.
   */
  private async readRange(
    calendarId: string,
    q: Omit<GoogleCalendarEventsQuery, 'pageToken'>,
    wanted: (id: string, event: GcalEvent | null) => boolean,
    item: { kind: 'event' | 'series'; key: string },
  ): Promise<{ items: GcalEvent[]; bad: Array<{ id: string; day: string | null; digest: string }> }> {
    const items: GcalEvent[] = [];
    const bad: Array<{ id: string; day: string | null; digest: string }> = [];
    const seen = new Set<string>();
    let token: string | undefined;
    for (;;) {
      this.options.signal?.throwIfAborted();
      let page: Page<GcalEvent>;
      try {
        page = await this.options.client.listEvents(calendarId, { ...q, ...(token ? { pageToken: token } : {}) });
      } catch (error) {
        const aside = calendarAside(error, calendarId);
        if (aside === null) throw error;
        const code =
          aside.code === CALENDAR_UNAVAILABLE
            ? item.kind === 'series'
              ? SERIES_UNAVAILABLE
              : EVENT_UNAVAILABLE
            : CALENDAR_REFUSED;
        throw new SourceItemError(code, item.kind, item.key, calendarId);
      }
      items.push(...page.items.filter((event) => wanted(event.id, event)));
      for (const b of page.bad ?? [])
        if (b.id !== null && wanted(b.id, null)) bad.push({ id: b.id, day: b.day, digest: b.digest });
      if (!page.nextPageToken) return { items, bad };
      if (page.nextPageToken === token || seen.has(page.nextPageToken))
        throw new GoogleCalendarError('google-calendar-page-stalled');
      seen.add(page.nextPageToken);
      token = page.nextPageToken;
    }
  }

  /** The envelopes of the retry phase: the mutations in parts, with the items on the last part. */
  private *retryEnvelopes(
    cp: GoogleCalendarCheckpoint,
    mutations: SourceMutation[],
    items: PageItems,
  ): Generator<SourceEnvelope> {
    for (let i = 0; i === 0 || i < mutations.length; i += RETRY_CHUNK)
      yield this.emit(cp, mutations.slice(i, i + RETRY_CHUNK), false, i + RETRY_CHUNK >= mutations.length ? items : {});
  }

  /**
   * Before new work, reads again the events and series that earlier runs set aside and that are due (D6). A series is
   * read by id, and then its occurrences by a read of its calendar's window. An event is read by a read of its day. A
   * pass stores the item and takes it off the list. A failure sets it aside again, which moves its next try. An event
   * that its day no longer holds leaves the list: Calendar deletes nothing. An item of a calendar that is no longer
   * listed leaves the list, and an item of a set-aside calendar waits for its calendar.
   */
  private async *retry(
    cp: GoogleCalendarCheckpoint,
    entryById: ReadonlyMap<string, GcalCalendarEntry>,
    due: ReadonlyArray<SetAsideItem>,
    asideCalendars: ReadonlySet<string>,
    dueCalendars: ReadonlySet<string>,
  ): AsyncGenerator<SourceEnvelope> {
    // A due calendar that the list no longer gives leaves the list.
    const restored: Array<{ kind: SetAsideKind; key: string }> = [...dueCalendars]
      .filter((id) => !entryById.has(id))
      .map((key) => ({ kind: 'calendar' as const, key }));
    const series: Array<{ key: string; calendarId: string; seriesId: string; entry: GcalCalendarEntry }> = [];
    const events: Array<{ key: string; calendarId: string; eventId: string; from: number; entry: GcalCalendarEntry }> =
      [];
    for (const item of due) {
      if (item.kind !== 'event' && item.kind !== 'series') continue;
      const parts = keyParts(item.key, item.kind === 'series' ? 2 : 3);
      const entry = parts ? entryById.get(parts[0]!) : undefined;
      const from = parts && item.kind === 'event' ? dayStart(parts[2]!) : null;
      if (!parts || !entry || (item.kind === 'event' && from === null)) {
        restored.push({ kind: item.kind, key: item.key });
        continue;
      }
      if (asideCalendars.has(parts[0]!)) continue;
      if (item.kind === 'series') series.push({ key: item.key, calendarId: parts[0]!, seriesId: parts[1]!, entry });
      else events.push({ key: item.key, calendarId: parts[0]!, eventId: parts[1]!, from: from!, entry });
    }
    const mutations: SourceMutation[] = [];
    const setAside: SetAsideItem[] = [];
    const guard = {
      tally: this.tally,
      pacer: GUARD_PACER,
      ...(this.options.signal ? { signal: this.options.signal } : {}),
      pageKey: pageKeyOf(cp, ''),
    };
    if (series.length > 0) {
      this.tally.read('series', series.length);
      const read = await readEach(
        series,
        async (s) => {
          const snapshot = await this.readSeries(s.calendarId, s.seriesId);
          // The occurrences that the run which set the series aside did not store: the calendar's window, this series
          // only. An occurrence of another form gives no series id, but its own id starts with the series id.
          const found = await this.readRange(
            s.calendarId,
            { timeMin: cp.lower, timeMax: this.upperOf(cp, s.calendarId) },
            (id, event) => (event ? event.recurringEventId === s.seriesId : id.startsWith(`${s.seriesId}_`)),
            { kind: 'series', key: s.key },
          );
          this.series.set(seriesCacheKey(s.calendarId, s.seriesId), snapshot);
          return found;
        },
        guard,
      );
      setAside.push(...read.setAside);
      // A series that fails its retry is not read again by the walk of this run (review S8).
      for (const aside of read.setAside) {
        const parts = keyParts(aside.key, 2);
        if (parts) this.seriesAside.add(seriesCacheKey(parts[0]!, parts[1]!));
      }
      for (const { item, value } of read.results) {
        // The occurrences of the range count as reads, and each of another form is set aside as 1 event (review S9).
        this.tally.read('event', value.items.length + value.bad.length);
        for (const b of value.bad) {
          const aside = this.eventAside(item.calendarId, b.id, b.day, b.digest);
          setAside.push(aside);
          this.tally.failed('event', EVENT_UNREADABLE, aside.key);
        }
        this.tally.check();
        const out = await this.mutations(
          item.calendarId,
          item.entry,
          value.items,
          cp.lower,
          this.upperOf(cp, item.calendarId),
          guard.pageKey,
        );
        mutations.push(...out.mutations);
        setAside.push(...out.setAside);
        restored.push({ kind: 'series', key: item.key });
      }
    }
    if (events.length > 0) {
      this.tally.read('event', events.length);
      const read = await readEach(
        events,
        async (e) => {
          const found = await this.readRange(
            e.calendarId,
            { timeMin: e.from - DAY, timeMax: e.from + 2 * DAY },
            (id) => id === e.eventId,
            { kind: 'event', key: e.key },
          );
          if (found.bad.length > 0) throw new SourceItemError(EVENT_UNREADABLE, 'event', e.key, e.calendarId);
          return found.items[0] ?? null;
        },
        guard,
      );
      setAside.push(...read.setAside);
      for (const { item, value } of read.results) {
        if (value !== null) {
          const out = await this.mutations(
            item.calendarId,
            item.entry,
            [value],
            cp.lower,
            this.upperOf(cp, item.calendarId),
            guard.pageKey,
          );
          mutations.push(...out.mutations);
          setAside.push(...out.setAside);
          // The mapper refused it again: it stays set aside.
          if (out.setAside.some((a) => a.kind === 'event' && a.key === item.key)) continue;
        }
        restored.push({ kind: 'event', key: item.key });
      }
    }
    if (mutations.length > 0 || setAside.length > 0 || restored.length > 0)
      yield* this.retryEnvelopes(cp, mutations, { setAside, restored });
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
    // Before new work, the due items of earlier runs (D6). A set-aside calendar waits for its next try, and its next
    // try is its next page in the walk below. The due calendars are only looked at: the walk's pass of each writes its
    // entry, and a calendar that the run does not reach stays due (review S6). The due series and events are taken
    // here, because the retry below reads them at once.
    const dueCalendars = this.options.ports.dueSetAsideKeys?.('calendar', SET_ASIDE_RETRIES) ?? new Set<string>();
    const due = this.options.ports.dueSetAside?.(SET_ASIDE_RETRIES, ['series', 'event']) ?? [];
    const asideReasons: ReadonlyMap<string, string> =
      this.options.ports.setAsideReasons?.('calendar') ??
      new Map([...(this.options.ports.setAsideKeys?.('calendar') ?? [])].map((key) => [key, '']));
    const asideCalendars = new Set(asideReasons.keys());
    // A series that waits is not read by the walk before its next try: its occurrences get no mutation in this run, as
    // in the run that set it aside (D7, review S8).
    const dueSeries = new Set(due.filter((item) => item.kind === 'series').map((item) => item.key));
    for (const key of this.options.ports.setAsideKeys?.('series') ?? []) {
      const parts = dueSeries.has(key) ? null : keyParts(key, 2);
      if (parts) this.seriesAside.add(seriesCacheKey(parts[0]!, parts[1]!));
    }
    yield* this.retry(cp, entryById, due, asideCalendars, dueCalendars);
    // The committed list is a real total: calendars done of it.
    const total = entries.length;
    const finished = new Set(cp.calendars.filter((c) => entryById.has(c.id) && c.phase === 'synced').map((c) => c.id));
    noteRunActivity({ accountId, listed: { noun: 'calendars', total }, of: { done: finished.size, total } });
    const calendarDone = (id: string): void => {
      finished.add(id);
      noteRunActivity({ accountId, of: { done: finished.size, total } });
    };
    // The calendars that are set aside after this run: they count as visited for the completion of the walk (D7). A
    // calendar that gave no answer does not count (review S1): Google said nothing about it.
    const setAsideNow = new Set<string>();
    // The calendars that Google answered for in this run, and the count of those that gave no answer.
    const answered = new Set<string>();
    let unanswered = 0;

    for (let index = 0; index < cp.calendars.length; index++) {
      const entry = entryById.get(cp.calendars[index]!.id);
      if (!entry) continue; // Unlisted: its occurrences stay, and it is no longer refreshed.
      const id = cp.calendars[index]!.id;
      if (asideCalendars.has(id) && !dueCalendars.has(id)) {
        if (asideReasons.get(id) !== CALENDAR_UNAVAILABLE) setAsideNow.add(id);
        calendarDone(id);
        continue;
      }
      let restore = dueCalendars.has(id);
      this.tally.read('calendar');
      let restarts = 0;
      this.tokens.clear();
      for (;;) {
        this.options.signal?.throwIfAborted();
        this.assertCommitted(cp);
        const c = cp.calendars[index]!;
        try {
          const step = await this.step(cp, c, entry, serverTime, pageKeyOf(cp, c.id));
          answered.add(c.id);
          cp = { ...cp, calendars: cp.calendars.map((x, i) => (i === index ? step.progress : x)) };
          // A due calendar leaves the list only when its pass of this run ended with no failure (review S8): a later
          // page that fails in the same run then keeps its tries, and its wait grows.
          const passed = step.progress.phase === 'synced';
          yield this.emit(cp, step.mutations, false, {
            setAside: step.setAside,
            ...(restore && passed ? { restored: [{ kind: 'calendar' as const, key: c.id }] } : {}),
          });
          if (step.progress.phase !== c.phase) this.tokens.clear();
          if (passed) {
            this.options.ports.markCalendar(c.id, 'listed', null);
            calendarDone(c.id);
            break;
          }
        } catch (err) {
          // Google answered for this calendar alone: it is set aside, and the walk goes to the next one (D7).
          const aside = calendarAside(err, c.id);
          if (aside !== null) {
            this.log(`[google-calendar] calendar ${index} set aside (${aside.code}); its records stay`);
            this.tally.failed('calendar', aside.code, aside.key);
            this.tally.check();
            yield this.emit(cp, [], false, { setAside: [aside] });
            this.options.ports.markCalendar(c.id, 'unavailable', aside.code);
            if (aside.code === CALENDAR_UNAVAILABLE) unanswered += 1;
            else {
              setAsideNow.add(c.id);
              answered.add(c.id);
            }
            calendarDone(c.id);
            break; // Its progress is unchanged; its next try goes on from there.
          }
          if (!(err instanceof GoogleCalendarError)) throw err;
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
    // No calendar of the list answered, and at least 1 gave no answer: the run ends as an outage of Calendar (review S1).
    if (unanswered > 0 && answered.size === 0) throw new GoogleCalendarError('google-calendar-unavailable');
    // A success is recorded when every listed calendar has been walked and caught up, or is set aside (D7).
    const done = cp.calendars.every((c) => c.listing !== 'listed' || c.phase === 'synced' || setAsideNow.has(c.id));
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
    pageKey: string,
  ): Promise<{ progress: CalendarProgress; mutations: SourceMutation[]; setAside: SetAsideItem[] }> {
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
      const items = await this.pageItems(c.id, entry, page, cp.lower, walkUpper, pageKey);
      return {
        ...items,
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
      const items = await this.pageItems(run.id, entry, page, cp.lower, runUpper, pageKey);
      if (page.nextPageToken) return { ...items, progress: { ...run, page: page.nextPageToken } };
      if (runUpper - covered >= HORIZON_STEP_MS)
        return { ...items, progress: { ...run, phase: 'horizon', page: null } };
      return { ...items, progress: this.finishRun(run, covered) };
    }
    // Horizon: occurrences of unchanged series that the moving future edge now includes.
    const page = await client.listEvents(run.id, {
      timeMin: covered,
      timeMax: runUpper,
      ...(run.page ? { pageToken: run.page } : {}),
    });
    this.checkToken(run.page, page.nextPageToken);
    const items = await this.pageItems(run.id, entry, page, cp.lower, runUpper, pageKey);
    return {
      ...items,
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
