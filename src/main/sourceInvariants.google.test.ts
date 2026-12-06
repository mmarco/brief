/**
 * Task 11.5: per-source invariants for the three Google drivers, pinned BEFORE
 * the driver refactor so it cannot silently change them.
 *
 *  (A) an empty walk over stored records deletes and marks nothing;
 *  (B) a partial walk (the provider fails after some pages) deletes and marks
 *      nothing, and the run rejects;
 *  (C) an abort after a committed page keeps that page and its checkpoint;
 *  (D) after Disconnect (generation++) no later page lands, and a request
 *      carrying a stale generation is refused before any write.
 *
 * Existing coverage already proves Google Calendar C and D
 * (source-connector.test.ts, googleCalendarCrash.test.ts) and Google Contacts D
 * (googleContactsCrash.test.ts), so they are not repeated here.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { setSourceEnabled } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import type { SourceEnvelope } from '../source/contract';
// Gmail
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GogGmailClient, type GogSpawnFn } from '../connectors/gmail/gog-client';
import {
  createGmailFixture,
  fixtureTokens,
  FIXTURE_SELF_EMAIL,
  type GmailFixture,
} from '../connectors/gmail/test-fixtures';
import { GMAIL_SOURCE_STREAM, type GmailCheckpoint } from '../connectors/gmail/source-connector';
import { runGmailSource } from './gmailSourceDriver';
// Google Calendar
import { activateGoogleCalendar } from '../db/google/googleCalendarAccounts';
import { GoogleCalendarClient } from '../connectors/google-calendar/api-client';
import { fakeCalendarApi } from '../connectors/google-calendar/testing/fakeCalendarApi';
import { GOOGLE_CALENDAR_STREAM, parseGoogleCalendarCheckpoint } from '../connectors/google-calendar/source-connector';
import type { GcalCalendarEntry, GcalEvent } from '../connectors/google-calendar/source-mapper';
import { runGoogleCalendarSource } from './googleCalendarSourceDriver';
// Google Contacts
import { activateGoogleContacts } from '../db/google/googleContactsAccounts';
import type { PeoplePage } from '../connectors/google-contacts/api-client';
import { GoogleContactsError } from '../connectors/google-contacts/errors';
import { GOOGLE_CONTACTS_STREAM, parseGoogleContactsCheckpoint } from '../connectors/google-contacts/source-connector';
import { runGoogleContactsSource } from './googleContactsSourceDriver';

/** Every source record of the account, grouped by state: a tombstone shows up as 'deleted'. */
const recordStates = (db: Db, accountId: string) =>
  db
    .prepare('SELECT state, count(*) n FROM source_records WHERE account_id=? GROUP BY state ORDER BY state')
    .all(accountId);
const maxRevision = (db: Db, accountId: string) =>
  (db.prepare('SELECT max(revision) r FROM source_records WHERE account_id=?').get(accountId) as { r: number | null })
    .r;
const count = (db: Db, table: string) => (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
const tempDir = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

// ─── Gmail ──────────────────────────────────────────────────────────────────

function gmailClient(dir: string, spawnFn: GogSpawnFn, fixture: GmailFixture): GogGmailClient {
  return new GogGmailClient({
    binaryPath: '/unused',
    gogHome: join(dir, 'gog'),
    tokens: fixtureTokens(),
    credentials: { clientId: 'c', clientSecret: 's' },
    spawnFn,
    fetchImpl: fixture.fetchImpl,
  });
}
const gmailCheckpoint = (db: Db, accountId: string) =>
  sourceCheckpoint(db, accountId, GMAIL_SOURCE_STREAM) as unknown as GmailCheckpoint | null;

describe('Gmail source invariants', () => {
  it('(A) an empty catch-up and an empty re-listing walk delete and mark nothing', async () => {
    const dir = tempDir('brief-inv-gmail-a-'),
      db = open(join(dir, 'brief.db'));
    try {
      const fixture = createGmailFixture({ pageSize: 2 });
      const client = gmailClient(dir, fixture.spawnFn, fixture);
      const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
      await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 6 }]);

      fixture.messages.splice(0); // The mailbox now answers with zero items.
      const seen: SourceEnvelope[] = [];
      const afterAccept = async (e: SourceEnvelope) => {
        seen.push(e);
      };
      // History catch-up from the stored anchor, then a fresh listing walk (a changed window re-lists).
      await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal, afterAccept });
      await runGmailSource(db, client, account, {
        workDomains: [],
        signal: new AbortController().signal,
        days: 730,
        afterAccept,
      });

      expect(seen.some((e) => e.type === 'batch' && e.terminal)).toBe(true);
      expect(seen.flatMap((e) => (e.type === 'batch' ? e.mutations : []))).toEqual([]);
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 6 }]);
      expect(count(db, 'gmail_messages')).toBe(6);
      expect(maxRevision(db, account.id)).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('(B) a listing walk that fails after its first page deletes and marks nothing, and rejects', async () => {
    const dir = tempDir('brief-inv-gmail-b-'),
      db = open(join(dir, 'brief.db'));
    try {
      const fixture = createGmailFixture({ pageSize: 2 });
      let failing = false,
        failures = 0;
      const spawnFn: GogSpawnFn = async (args, env, signal) => {
        // Once armed, every listing page after the first fails as a helper crash.
        if (failing && args.includes('users.messages.list') && args.some((a) => a.includes('"pageToken"'))) {
          failures++;
          return { code: 1, stdout: '', stderr: 'helper crashed' };
        }
        return fixture.spawnFn(args, env, signal);
      };
      const client = gmailClient(dir, spawnFn, fixture);
      const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
      await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 6 }]);

      failing = true;
      let pages = 0;
      await expect(
        runGmailSource(db, client, account, {
          workDomains: [],
          signal: new AbortController().signal,
          days: 730,
          afterAccept: async (e, committed) => {
            if (committed && e.type === 'batch' && e.mutations.length > 0) pages++;
          },
        }),
      ).rejects.toThrow('gog source-read exited 1');
      expect(pages).toBe(1); // The walk really was partial: one listing page landed before the failure.
      expect(failures).toBeGreaterThan(0);
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 6 }]);
      expect(count(db, 'gmail_messages')).toBe(6);
      expect(maxRevision(db, account.id)).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('(C) an abort after a committed page keeps that page and its checkpoint', async () => {
    const dir = tempDir('brief-inv-gmail-c-'),
      db = open(join(dir, 'brief.db'));
    try {
      const fixture = createGmailFixture({ pageSize: 2 });
      const client = gmailClient(dir, fixture.spawnFn, fixture);
      const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
      const abort = new AbortController();
      let committedPage: SourceEnvelope | undefined;
      await expect(
        runGmailSource(db, client, account, {
          workDomains: [],
          signal: abort.signal,
          afterAccept: async (e, committed) => {
            if (committed && e.type === 'batch' && e.mutations.length > 0 && !committedPage) {
              committedPage = e;
              abort.abort();
            }
          },
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(committedPage).toBeDefined();
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 2 }]);
      expect(count(db, 'gmail_messages')).toBe(2);
      const checkpoint = gmailCheckpoint(db, account.id);
      expect(checkpoint).toEqual(committedPage!.checkpoint);
      expect(checkpoint).toMatchObject({ phase: 'list', page: '2' });

      // The kept checkpoint resumes the walk: no gap, no duplicate.
      await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 6 }]);
      expect(maxRevision(db, account.id)).toBe(1);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('(D) a Disconnect from another connection mid-run fences every later page', async () => {
    const dir = tempDir('brief-inv-gmail-d-'),
      path = join(dir, 'brief.db');
    const db = open(path),
      main = open(path);
    try {
      const fixture = createGmailFixture({ pageSize: 2 });
      const client = gmailClient(dir, fixture.spawnFn, fixture);
      const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
      let firstPage: SourceEnvelope | undefined;
      const offered: number[] = [];
      await expect(
        runGmailSource(db, client, account, {
          workDomains: [],
          signal: new AbortController().signal,
          beforeAccept: async (e) => {
            if (e.type !== 'batch' || e.mutations.length === 0) return;
            offered.push(e.sequence);
            // Main disables the account (generation++) while the worker holds the second page.
            if (firstPage) setSourceEnabled(main, account.id, false);
          },
          afterAccept: async (e, committed) => {
            if (committed && e.type === 'batch' && e.mutations.length > 0) firstPage ??= e;
          },
        }),
      ).rejects.toThrow('disabled-account');
      expect(offered).toHaveLength(2);
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 2 }]);
      expect(count(db, 'gmail_messages')).toBe(2);
      expect(gmailCheckpoint(db, account.id)).toEqual(firstPage!.checkpoint);
    } finally {
      main.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('(D) a request carrying a stale generation is refused before it reads or writes anything', async () => {
    const dir = tempDir('brief-inv-gmail-d2-'),
      db = open(join(dir, 'brief.db'));
    try {
      const fixture = createGmailFixture({ pageSize: 2 });
      const client = gmailClient(dir, fixture.spawnFn, fixture);
      const stale = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
      setSourceEnabled(db, stale.id, false); // Disconnect …
      const current = activateGmail(db, FIXTURE_SELF_EMAIL, 0); // … then Connect again.
      expect(current.generation).toBeGreaterThan(stale.generation);
      await expect(
        runGmailSource(db, client, stale, { workDomains: [], signal: new AbortController().signal }),
      ).rejects.toThrow('stale-gmail-request');
      expect(fixture.invocations).toHaveLength(0);
      expect(recordStates(db, stale.id)).toEqual([]);
      expect(gmailCheckpoint(db, stale.id)).toBeNull();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ─── Google Calendar ────────────────────────────────────────────────────────

const ME = 'me@example.com';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 8, 19, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const PRIMARY: GcalCalendarEntry = { id: ME, summary: ME, timeZone: 'UTC', accessRole: 'owner', primary: true };

function calendarHarness(intercept?: (url: URL) => { status: number; body?: unknown } | undefined) {
  let clock = T0;
  const db = open(':memory:');
  const account = activateGoogleCalendar(db, ME);
  const events = new Map<string, GcalEvent[]>([
    [
      ME,
      Array.from({ length: 6 }, (_, i): GcalEvent => ({
        id: `e${i}`,
        status: 'confirmed',
        etag: `"e${i}"`,
        updated: iso(T0 - DAY),
        summary: `Event ${i}`,
        start: { dateTime: iso(T0 + i * DAY) },
        end: { dateTime: iso(T0 + i * DAY + 3_600_000) },
        organizer: { email: ME, self: true },
      })),
    ],
  ]);
  const api = fakeCalendarApi({
    account: ME,
    calendars: [PRIMARY],
    events,
    masters: new Map(),
    now: () => clock,
    pageSize: 2,
    intercept: (url) => intercept?.(url),
  });
  const envelopes: SourceEnvelope[] = [];
  const run = () => {
    const abort = new AbortController();
    const client = new GoogleCalendarClient({
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens: { accessToken: 'a', refreshToken: 'r', expiresAtMs: 9e15, refreshTokenExpiresAtMs: null, scope: '' },
      fetchImpl: api.fetchImpl,
      now: () => clock,
      sleep: async () => undefined,
      signal: abort.signal,
    });
    return runGoogleCalendarSource(db, client, account, {
      workDomains: [],
      signal: abort.signal,
      now: () => clock,
      afterAccept: async (e) => {
        envelopes.push(e);
      },
    });
  };
  /** Every stored occurrence's cancellation mark, plus its record state. */
  const marks = () =>
    db
      .prepare(
        `SELECT e.event_id, e.status, e.cancelled_at, r.state FROM google_calendar_events e
    JOIN source_records r ON r.id = e.record_id ORDER BY e.event_id`,
      )
      .all();
  const checkpoint = () => parseGoogleCalendarCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_CALENDAR_STREAM));
  return {
    db,
    account,
    events,
    envelopes,
    run,
    marks,
    checkpoint,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}
const untouched = Array.from({ length: 6 }, (_, i) => ({
  event_id: `e${i}`,
  status: 'confirmed',
  cancelled_at: null,
  state: 'live',
}));

describe('Google Calendar source invariants', () => {
  it('(A) an empty catch-up and an empty re-walk delete and mark nothing', async () => {
    const h = calendarHarness();
    try {
      await h.run();
      expect(h.marks()).toEqual(untouched);

      h.events.set(ME, []); // Google now answers every events query with zero items.
      h.envelopes.length = 0;
      h.advance(3_600_000);
      await h.run(); // catch-up (updatedMin)
      h.advance(40 * DAY);
      await h.run(); // updatedMin too old: 410, and the calendar is walked again from scratch

      expect(h.envelopes.flatMap((e) => (e.type === 'batch' ? e.mutations : []))).toEqual([]);
      expect(h.checkpoint()!.calendars[0]).toMatchObject({ phase: 'synced' });
      expect(h.marks()).toEqual(untouched);
      expect(recordStates(h.db, h.account.id)).toEqual([{ state: 'live', n: 6 }]);
      expect(h.db.prepare('SELECT state FROM google_calendar_calendars').all()).toEqual([{ state: 'listed' }]);
    } finally {
      h.db.close();
    }
  });

  it('(B) a re-walk that fails after its first page deletes and marks nothing, and rejects', async () => {
    let failing = false,
      failures = 0;
    const h = calendarHarness((url) => {
      // Once armed, every walk page after the first answers 500 (and keeps answering it through the retries).
      if (
        failing &&
        /\/events$/.test(url.pathname) &&
        !url.searchParams.has('updatedMin') &&
        url.searchParams.has('pageToken')
      ) {
        failures++;
        return { status: 500, body: { error: { code: 500, status: 'INTERNAL' } } };
      }
      return undefined;
    });
    try {
      await h.run();
      expect(h.marks()).toEqual(untouched);
      const before = h.checkpoint()!;

      failing = true;
      h.envelopes.length = 0;
      h.advance(40 * DAY); // the change query is now too old: 410, then a full re-walk
      await expect(h.run()).rejects.toThrow('google-calendar-unavailable');
      expect(failures).toBeGreaterThan(0);
      // The walk really was partial: its first page (two occurrences) landed before the failure.
      expect(h.envelopes.filter((e) => e.type === 'batch' && e.mutations.length > 0)).toHaveLength(1);
      expect(h.marks()).toEqual(untouched);
      expect(recordStates(h.db, h.account.id)).toEqual([{ state: 'live', n: 6 }]);
      expect(maxRevision(h.db, h.account.id)).toBe(1);
      // No success is recorded for the failed run.
      expect(h.checkpoint()).toMatchObject({
        lastSuccessAt: before.lastSuccessAt,
        walkCompletedAt: before.walkCompletedAt,
      });
    } finally {
      h.db.close();
    }
  });
});

// ─── Google Contacts ────────────────────────────────────────────────────────

const card = (key: string) => ({
  resourceName: `people/${key}`,
  names: [{ displayName: `Card ${key}` }],
  metadata: { sources: [{ type: 'CONTACT' }] },
});
type ListRequest = { pageToken?: string; syncToken?: string };
/** Three cards over three pages; a sync-token (delta) request answers `delta`. */
function peopleClient(opts: { delta?: PeoplePage; fullPages?: Record<string, PeoplePage> } = {}) {
  const pages: Record<string, PeoplePage> = opts.fullPages ?? {
    '': { connections: [card('1')], nextPageToken: 'p2', nextSyncToken: null },
    p2: { connections: [card('2')], nextPageToken: 'p3', nextSyncToken: null },
    p3: { connections: [card('3')], nextPageToken: null, nextSyncToken: 'sync-1' },
  };
  const requests: ListRequest[] = [];
  const client = {
    readContactGroupsPage: async () => ({ contactGroups: [], nextPageToken: null }),
    listConnections: async (request: ListRequest): Promise<PeoplePage> => {
      requests.push(request);
      if (request.syncToken)
        return opts.delta ?? { connections: [], nextPageToken: null, nextSyncToken: request.syncToken };
      const page = pages[request.pageToken ?? ''];
      if (!page) throw new GoogleContactsError('google-contacts-unavailable', 503);
      return page;
    },
  };
  return { client, requests, pages };
}
const contactsCheckpoint = (db: Db, accountId: string) =>
  parseGoogleContactsCheckpoint(sourceCheckpoint(db, accountId, GOOGLE_CONTACTS_STREAM));

describe('Google Contacts source invariants', () => {
  it('(A) an empty delta and an empty full walk delete and mark nothing', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, ME);
      await runGoogleContactsSource(db, peopleClient().client, account, {
        signal: new AbortController().signal,
        phoneRegion: 'US',
      });
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 3 }]);

      const empty = peopleClient({
        delta: { connections: [], nextPageToken: null, nextSyncToken: 'sync-2' },
        fullPages: { '': { connections: [], nextPageToken: null, nextSyncToken: 'sync-3' } },
      });
      const seen: SourceEnvelope[] = [];
      const afterAccept = async (e: SourceEnvelope) => {
        seen.push(e);
      };
      await runGoogleContactsSource(db, empty.client, account, {
        signal: new AbortController().signal,
        phoneRegion: 'US',
        afterAccept,
      });
      await runGoogleContactsSource(db, empty.client, account, {
        signal: new AbortController().signal,
        phoneRegion: 'US',
        forceFull: true,
        afterAccept,
      });

      expect(empty.requests).toEqual([{ syncToken: 'sync-1' }, {}]); // one delta, one full walk
      expect(seen.flatMap((e) => (e.type === 'batch' ? e.mutations : []))).toEqual([]);
      expect(contactsCheckpoint(db, account.id)).toMatchObject({ complete: true, syncToken: 'sync-3' });
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 3 }]);
      expect(count(db, 'google_contacts_cards')).toBe(3);
    } finally {
      db.close();
    }
  });

  it('(B) a full walk that fails after its first page deletes and marks nothing, and rejects', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, ME);
      const people = peopleClient();
      await runGoogleContactsSource(db, people.client, account, {
        signal: new AbortController().signal,
        phoneRegion: 'US',
      });
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 3 }]);

      delete people.pages.p2; // The second page now fails (503) wherever the walk asks for it.
      people.requests.length = 0;
      await expect(
        runGoogleContactsSource(db, people.client, account, {
          signal: new AbortController().signal,
          phoneRegion: 'US',
          forceFull: true,
        }),
      ).rejects.toThrow('google-contacts-unavailable');
      expect(people.requests).toEqual([{}, { pageToken: 'p2' }]); // partial: page one landed, page two failed
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 3 }]);
      expect(count(db, 'google_contacts_cards')).toBe(3);
      expect(maxRevision(db, account.id)).toBe(1);
      expect(contactsCheckpoint(db, account.id)).toMatchObject({ mode: 'full', page: 'p2', complete: false });
    } finally {
      db.close();
    }
  });

  it('(C) an abort after a committed page keeps that page and its checkpoint', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, ME);
      const people = peopleClient();
      const abort = new AbortController();
      let committedPage: SourceEnvelope | undefined;
      await expect(
        runGoogleContactsSource(db, people.client, account, {
          signal: abort.signal,
          phoneRegion: 'US',
          afterAccept: async (e, committed) => {
            if (committed && !committedPage) {
              committedPage = e;
              abort.abort();
            }
          },
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(committedPage).toBeDefined();
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 1 }]);
      expect(count(db, 'google_contacts_cards')).toBe(1);
      expect(sourceCheckpoint(db, account.id, GOOGLE_CONTACTS_STREAM)).toEqual(committedPage!.checkpoint);
      expect(contactsCheckpoint(db, account.id)).toMatchObject({ mode: 'full', page: 'p2', complete: false });

      // The kept checkpoint resumes at page two: no gap, no duplicate, no re-read of page one.
      people.requests.length = 0;
      await runGoogleContactsSource(db, people.client, account, {
        signal: new AbortController().signal,
        phoneRegion: 'US',
      });
      expect(people.requests).toEqual([{ pageToken: 'p2' }, { pageToken: 'p3' }]);
      expect(recordStates(db, account.id)).toEqual([{ state: 'live', n: 3 }]);
      expect(maxRevision(db, account.id)).toBe(1);
    } finally {
      db.close();
    }
  });
});
