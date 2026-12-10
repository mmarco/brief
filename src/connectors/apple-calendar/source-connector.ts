/**
 * Typed Apple Calendar acquisition. SQLite and acknowledgment ownership live
 * in the injected driver (src/main/appleCalendarSourceDriver.ts); this class
 * reads the iCloud Calendar web app through the seam (source-client.ts) and
 * yields envelopes whose checkpoints commit with the records they cover.
 *
 * Each run walks ONE account's calendars over a fixed window — the past 730
 * days and the next 365 — in 30-day slices, oldest first, one scoped read per
 * slice. The web app expands recurrence, so each slice returns whole occurrences.
 *
 * Nothing is ever deleted: the connector emits no `delete` mutation. The web
 * app does not report a deleted event, so an occurrence a complete walk no
 * longer returns is marked by the driver's completion pass and kept (the
 * user's policy). A cancelled occurrence is reported by the web app and stored
 * as cancelled with the time Brief learned it.
 *
 * An account without calendars throws BEFORE any read: "no events" must never
 * be mistaken for an empty calendar.
 *
 * 1 occurrence that iCloud cannot give is set aside, and its slice commits
 * (make-source-imports-resilient 13.2). The run's tally counts the
 * occurrences of all slices. Each run first reads again up to 20 due
 * occurrences, each by a read of its day (D6): a pass stores it and takes it
 * off the list, and an occurrence that its day no longer gives leaves the
 * list with no change, so the completion pass alone decides about it.
 */
import { noteRunActivity } from '../../shared/node/runActivity';
import { canonical } from '../../source/fingerprint';
import { SourceOutageError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import { ItemFaultTally } from '../shared/itemGuard';
import type { Connector, ConnectorInitOptions } from '../types';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../source/contract';
import type { RawCalendar, RawEvent } from './rawEvent.js';
import { parseAppleEventAsideKey, type IcloudCalendarRange, type IcloudCalendarReads } from './source-client';
import { AppleCalendarSourceError } from './errors';
import {
  APPLE_CALENDAR_STREAM,
  parseAppleCalendarCheckpoint,
  type AppleCalendarCheckpoint,
} from '../../source/checkpoints';
export { APPLE_CALENDAR_STREAM, parseAppleCalendarCheckpoint, type AppleCalendarCheckpoint };
import { calendarKind, mapRawSourceEvent, type AppleCalendarPayload } from './source-mapper';

const DAY = 86_400_000;
/** The first walk reaches this far back; every later walk uses the same span. */
export const PAST_WINDOW_MS = 730 * DAY;
/** The window's future edge, recomputed from the run's clock. */
export const FUTURE_WINDOW_MS = 365 * DAY;
/** One fetch covers this much time: a bounded unit of work with its own checkpoint. */
export const SLICE_MS = 30 * DAY;
/** Payloads per envelope. */
export const BATCH_SIZE = 200;
/** The most set-aside occurrences that 1 run reads again before new work (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;

/** The set-aside items of an envelope and the items that left the list (make-source-imports-resilient D4). */
interface PageItems {
  setAside?: readonly SetAsideItem[];
  restored?: ReadonlyArray<{ kind: SetAsideKind; key: string }>;
}

export interface ListedAppleCalendarEntry {
  calendarId: string;
  title: string;
  kind: ReturnType<typeof calendarKind>;
  immutable: boolean;
  subscribed: boolean;
}
export interface AppleCalendarSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** The stored payload of an imported occurrence, for the cancellation policy. */
  storedOccurrence(externalId: string, occurrenceKey: string): AppleCalendarPayload | undefined;
  /** Coverage: the calendars this run listed for this account (others become unlisted). */
  recordCalendars(listed: readonly ListedAppleCalendarEntry[], now: number): void;
  /** The walk this run stamps sightings with, committed before the first slice. */
  beginWalk(walkId: string, lower: number, upper: number): void;
  /** The set-aside items whose next try is due, oldest first (`setAsidePorts`, make-source-imports-resilient D6). */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
}
export interface AppleCalendarSourceOptions {
  /** The Apple Account's calendars, which the driver reads once before the walk. */
  calendars: readonly RawCalendar[];
  /** The occurrences of a range of the calendars (the seam's `eventsInRange`). */
  eventsInRange: IcloudCalendarReads['eventsInRange'];
  accountId: string;
  /** The Apple Account's address (D12); the run reads only this account's calendars. */
  accountKey: string;
  generation: number;
  operationId: string;
  ports: AppleCalendarSourcePorts;
  workDomains?: readonly string[];
  selfEmail?: string | null;
  /** Every Google account address Brief holds, read once per run (src/db/contacts/ownAddresses.ts). */
  ownAddresses?: readonly string[];
  /** Apple Mail accounts' own addresses (src/db/contacts/ownAddresses.ts): never counterparts, never a work domain. */
  personalAddresses?: readonly string[];
  signal?: AbortSignal;
  now?: () => number;
  newWalkId?: () => string;
  log?: (line: string) => void;
}

/** The window this run covers: fixed span, future edge from the run's clock. */
export function appleCalendarWindow(now: number): { lower: number; upper: number } {
  return { lower: now - PAST_WINDOW_MS, upper: now + FUTURE_WINDOW_MS };
}

export class AppleCalendarSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'apple-calendar';
  readonly source = 'apple-calendar' as const;
  readonly defaultContext = 'work' as const;

  private calendars: RawCalendar[] = [];
  /** 1 tally for the run: many bad occurrences of all slices together mean a changed page or an outage (D2). */
  private readonly tally = new ItemFaultTally();
  /** The keys that this run set aside, so that a slice does not set the same occurrence aside a second time. */
  private readonly asideThisRun = new Set<string>();
  /** The due keys of occurrences with no day (`appleEventAsideKey`), which the walk itself reads again. */
  private readonly dueWithNoDay: string[] = [];

  constructor(private readonly options: AppleCalendarSourceOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
  private log(line: string): void {
    (this.options.log ?? ((l) => console.log(l)))(line);
  }

  /** Refuse before reading: an account without calendars is not an empty calendar. */
  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
    this.calendars = [...this.options.calendars];
    if (this.calendars.length === 0) throw new AppleCalendarSourceError('apple-calendar-account-unavailable');
    this.options.ports.recordCalendars(
      this.calendars.map((c) => ({
        calendarId: c.identifier,
        title: c.title,
        kind: calendarKind(c.type),
        immutable: c.immutable,
        subscribed: c.subscribed,
      })),
      this.now(),
    );
  }

  private emit(
    cp: AppleCalendarCheckpoint,
    mutations: SourceMutation[],
    terminal: boolean,
    items: PageItems = {},
  ): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    const setAside = items.setAside ?? [];
    const restored = items.restored ?? [];
    return {
      ...(setAside.length > 0 ? { setAside: [...setAside] } : {}),
      ...(restored.length > 0 ? { restored: [...restored] } : {}),
      contractVersion: 1,
      source: 'apple-calendar',
      accountId: this.options.accountId,
      streamId: APPLE_CALENDAR_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `slice-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(cp) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
    };
  }
  /** The driver must accept each envelope before the next is produced. */
  private assertCommitted(cp: AppleCalendarCheckpoint): void {
    const saved = parseAppleCalendarCheckpoint(this.options.ports.progress().checkpoint);
    requireSource(saved && canonical(saved) === canonical(cp), 'apple-calendar-uncommitted-delivery');
  }

  /**
   * Resume this walk, or start a new one. A walk is resumed only while it is
   * incomplete: its window is kept, so the sightings already committed under
   * its id stay coherent with the completion pass. A finished walk starts a
   * new one, which is also how the future edge moves forward.
   */
  private planWalk(now: number): AppleCalendarCheckpoint {
    const stored = parseAppleCalendarCheckpoint(this.options.ports.progress().checkpoint);
    if (stored && stored.sliceStart < stored.upper) return stored;
    const { lower, upper } = appleCalendarWindow(now);
    return {
      version: 1,
      walkId: (this.options.newWalkId ?? defaultWalkId)(),
      lower,
      upper,
      sliceStart: lower,
      slicesDone: 0,
      sawEvents: false,
      firstWalkCompletedAt: stored?.firstWalkCompletedAt ?? null,
      lastSuccessAt: stored?.lastSuccessAt ?? null,
    };
  }

  /** The occurrences of 1 range, counted in the run's tally. A failed read of the store ends the run. */
  private async readRange(startMs: number, endMs: number, ids: readonly string[]): Promise<IcloudCalendarRange> {
    try {
      return await this.options.eventsInRange(startMs, endMs, ids, { tally: this.tally });
    } catch (err) {
      // A browser session's own states pass as they are (add-browser-session-sources D7): a lost session or a changed
      // web app is not a failed read of the store. So does an outage that the run's tally found (D2).
      if (err instanceof SourceOutageError) throw err;
      if (err instanceof Error && /^Browser(SignInNeeded|NeedsUpdate)Error$|^Icloud\w+Error$/.test(err.name)) throw err;
      throw new AppleCalendarSourceError('apple-calendar-read-failed', (err as Error).message);
    }
  }

  /** The upserts of the occurrences of a read. */
  private upserts(events: readonly RawEvent[]): SourceMutation[] {
    const learnedAt = this.now();
    const mutations: SourceMutation[] = [];
    for (const event of events) {
      const payload = mapRawSourceEvent(event, {
        accountKey: this.options.accountKey,
        workDomains: this.options.workDomains ?? [],
        selfEmail: this.options.selfEmail ?? null,
        ownAddresses: this.options.ownAddresses ?? [],
        personalAddresses: this.options.personalAddresses ?? [],
        learnedAt,
      });
      if (!payload) continue;
      // A cancellation Brief already learned keeps the time it first learned it.
      const stored =
        payload.status === 'canceled'
          ? this.options.ports.storedOccurrence(payload.externalId, payload.occurrenceKey)
          : undefined;
      mutations.push({
        type: 'upsert',
        payload: stored?.cancelledAt != null ? { ...payload, cancelledAt: stored.cancelledAt } : payload,
      });
    }
    return mutations;
  }

  /** The set-aside items that this run did not set aside before, which this run now holds as set aside. */
  private newAsides(items: readonly SetAsideItem[]): SetAsideItem[] {
    const fresh = items.filter((item) => !this.asideThisRun.has(item.key));
    for (const item of fresh) this.asideThisRun.add(item.key);
    return fresh;
  }

  /**
   * Reads again up to 20 due set-aside occurrences, each by a read of its day (D6). An occurrence that the day gives is
   * stored and leaves the list. One that the day gives as a failure again is set aside again, which moves its next
   * try. One that the day no longer gives leaves the list with no change: the completion pass of the walk alone
   * decides about it. A key with no day has no day to read: the walk reads it again (`dueWithNoDay`). A key of another
   * form cannot be read again and leaves the list. Null when nothing is due.
   */
  private async retryDue(
    ids: readonly string[],
  ): Promise<{ mutations: SourceMutation[]; items: Required<PageItems> } | null> {
    const due = (this.options.ports.dueSetAside?.(SET_ASIDE_RETRIES) ?? []).filter((item) => item.kind === 'event');
    if (due.length === 0) return null;
    const events: RawEvent[] = [];
    const setAside: SetAsideItem[] = [];
    const restored: Array<{ kind: SetAsideKind; key: string }> = [];
    for (const item of due) {
      this.options.signal?.throwIfAborted();
      const parts = parseAppleEventAsideKey(item.key);
      if (!parts) {
        restored.push({ kind: 'event', key: item.key });
        continue;
      }
      if (parts.dayStart === null) {
        this.dueWithNoDay.push(item.key);
        continue;
      }
      const range = await this.readRange(parts.dayStart, parts.dayStart + DAY, ids);
      const event = range.events.find((e) => e.eventIdentifier === parts.guid);
      const again = range.setAside.find((entry) => entry.key === item.key);
      if (event) {
        events.push(event);
        restored.push({ kind: 'event', key: item.key });
      } else if (again) setAside.push(...this.newAsides([again]));
      else restored.push({ kind: 'event', key: item.key });
    }
    return { mutations: this.upserts(events), items: { setAside, restored } };
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    this.options.signal?.throwIfAborted();
    const start = this.now();
    const cp = this.planWalk(start);
    // This run reads the whole walk: it can tell that an occurrence with no day is no longer of another form.
    const wholeWalk = cp.slicesDone === 0;
    const ids = this.calendars.map((c) => c.identifier);
    this.options.ports.beginWalk(cp.walkId, cp.lower, cp.upper);
    // The due set-aside occurrences go before new work (D6), on 1 page with the walk's checkpoint.
    const retry = await this.retryDue(ids);
    if (retry) {
      yield this.emit(cp, retry.mutations, false, retry.items);
      this.assertCommitted(cp);
    }

    let raw = 0,
      mapped = 0;
    while (cp.sliceStart < cp.upper) {
      this.options.signal?.throwIfAborted();
      const sliceEnd = Math.min(cp.sliceStart + SLICE_MS, cp.upper);
      const range = await this.readRange(cp.sliceStart, sliceEnd, ids);
      const events = range.events;
      this.options.signal?.throwIfAborted();
      raw += events.length;

      const mutations = this.upserts(events);
      mapped += mutations.length;
      const setAside = this.newAsides(range.setAside);
      // An occurrence with no usable key cannot be told from a removed one: the completion pass of this walk marks
      // nothing (review M5).
      if (setAside.some((item) => item.key.startsWith('page:'))) cp.unkeyedAside = true;

      // The slice's checkpoint rides on its LAST envelope: a crash after an
      // earlier page commits the PREVIOUS slice's checkpoint, so the resumed
      // walk re-reads this slice instead of skipping it. Re-reading is
      // idempotent — an unchanged occurrence produces no revision.
      const before: AppleCalendarCheckpoint = { ...cp };
      cp.sliceStart = sliceEnd;
      cp.slicesDone += 1;
      cp.sawEvents = cp.sawEvents || events.length > 0;
      const terminal = cp.sliceStart >= cp.upper;
      if (terminal) {
        cp.lastSuccessAt = this.now();
        cp.firstWalkCompletedAt ??= cp.lastSuccessAt;
      }
      // A due occurrence with no day that this whole walk did not set aside again leaves the list; the walk stored it
      // if iCloud now gives it in its form.
      const restored =
        terminal && wholeWalk
          ? this.dueWithNoDay
              .filter((key) => !this.asideThisRun.has(key))
              .map((key) => ({ kind: 'event' as const, key }))
          : [];
      const pages: SourceMutation[][] = [];
      for (let i = 0; i < mutations.length; i += BATCH_SIZE) pages.push(mutations.slice(i, i + BATCH_SIZE));
      if (pages.length === 0) pages.push([]);
      for (let i = 0; i < pages.length; i++) {
        const last = i === pages.length - 1;
        // The slice's set-aside occurrences ride on its last page, with the slice's checkpoint.
        yield this.emit(last ? cp : before, pages[i]!, last && terminal, last ? { setAside, restored } : {});
        this.assertCommitted(last ? cp : before);
      }
      // The walk is oldest first: every slice up to this one is committed, so Settings can say how far it reached,
      // never past today (show-import-progress D4).
      noteRunActivity({
        accountId: this.options.accountId,
        span: { oldest: cp.lower, newest: Math.min(cp.sliceStart, this.now()) },
      });
    }
    this.log(
      `[calendar] walk account=${this.options.accountKey} slices=${cp.slicesDone} raw=${raw} mapped=${mapped} sawEvents=${cp.sawEvents}`,
    );
  }

  /** The Connector contract's watch loop. Nothing drives it; increment 11 owns watching. */
  async *watch(): AsyncIterable<SourceEnvelope> {
    // Deliberately empty: changes arrive at launch, on Connect and on Reimport.
  }
}

const defaultWalkId = (): string => `walk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
