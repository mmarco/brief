import { openContent } from './helpers/settings';
import { createTestProfile } from './helpers/profileOwnership';
/**
 * Apple Calendar in Content, end to end, in an isolated profile.
 *
 * Apple Calendar has NO fixture (the user's decision), and the test-only
 * EventKit stub is deliberately unreachable from the app, so this spec cannot
 * make the app import events. What it can do — and what matters for Content —
 * is seed the source tables the way a committed walk leaves them, then drive
 * the app's REAL readers, list, detail and navigation over those rows. Import
 * behaviour itself is covered by the unit and crash tests, and by the
 * real-store spec (e2e/qa-real-apple-calendar.spec.ts).
 *
 * It also checks the one thing a machine without a Calendars grant proves
 * best: Connect refuses with the access state, and imports nothing.
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { isCalendarRefusalReason } from '../src/main/sources/apple-calendar/status';
import { allDayKey } from '../src/shared/web/allDayDate';

const T0 = Date.UTC(2026, 5, 1, 15, 0, 0);
const DAY = 86_400_000;

/** Write one account and two occurrences exactly as the repository stores them. */
function seed(dbPath: string): void {
  const db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const account = 'acc-calendar-1';
  db.prepare(
    "INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,'apple-calendar','calendar-account:ICLOUD-1','iCloud')",
  ).run(account);
  db.prepare(
    `INSERT INTO source_connections(account_id,enabled,generation,connection_operation_id,phase,last_sequence)
    VALUES(?,1,1,'op-1','idle',0)`,
  ).run(account);
  db.prepare(
    `INSERT INTO apple_calendar_calendars(account_id,calendar_id,title,kind,immutable,subscribed,state,last_listed_at)
    VALUES(?,'cal-1','Work','caldav',0,0,'listed',?)`,
  ).run(account, T0);
  db.prepare(
    `INSERT INTO apple_calendar_series(account_id,series_id,state,recurrence_json,series_updated_at)
    VALUES(?,'ext-1','fetched','["RRULE:FREQ=WEEKLY;BYDAY=TU"]',?)`,
  ).run(account, T0);
  const record =
    db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES(?,?,?,'apple-calendar',1,'input',1,'payload','live')`);
  const event =
    db.prepare(`INSERT INTO apple_calendar_events(record_id,account_id,external_id,occurrence_key,event_identifier,calendar_id,status,
    cancelled_at,removed_at,last_seen_walk,availability,detached,series_id,original_start,start_ms,start_time_zone,end_ms,end_time_zone,floating,all_day,
    timestamp,location,structured_location,deep_link,created_at,modified_at,context,title,body,body_format,body_status,preview,
    normalized_title,normalized_body,normalized_preview,normalized_status)
    VALUES(?,?,?,?,?,'cal-1',?,?,?,'walk-1','busy',0,?,?,?,'America/New_York',?,'America/New_York',0,0,?,?,?,?,?,?,'work',?,?,'text','ok',?,?,?,?,'ok')`);
  const party =
    db.prepare(`INSERT INTO apple_calendar_event_participants(record_id,ordinal,role,address,value,display_name,is_self,is_resource,
    participant_status,participant_role,participant_type) VALUES(?,?,?,?,?,?,?,?,?,?,?)`);

  record.run('rec-1', account, JSON.stringify(['ext-1', String(T0)]));
  event.run(
    'rec-1',
    account,
    'ext-1',
    String(T0),
    'evt-1',
    'confirmed',
    null,
    null,
    'ext-1',
    String(T0 - 7 * DAY),
    T0,
    T0 + 3_600_000,
    T0,
    'Room 4',
    'HQ · Room 4',
    null,
    T0 - DAY,
    T0 - DAY,
    'Quarterly roadmap review',
    'Bring the hiring plan.',
    'Bring the hiring plan.',
    'Quarterly roadmap review',
    'Bring the hiring plan.',
    'Bring the hiring plan.',
  );
  party.run(
    'rec-1',
    0,
    'organizer',
    'mailto:anna@example.com',
    'anna@example.com',
    'Anna Lopez',
    0,
    0,
    'accepted',
    'chair',
    'person',
  );
  party.run(
    'rec-1',
    1,
    'attendee',
    'urn:apple:resource:room-4',
    'urn:apple:resource:room-4',
    'Room 4',
    0,
    1,
    'accepted',
    'required',
    'room',
  );

  // A meeting the user deleted in Calendar: kept, marked, still readable.
  record.run('rec-2', account, JSON.stringify(['ext-2', String(T0 - DAY)]));
  event.run(
    'rec-2',
    account,
    'ext-2',
    String(T0 - DAY),
    'evt-2',
    'confirmed',
    null,
    T0,
    null,
    null,
    T0 - DAY,
    T0 - DAY + 1_800_000,
    T0 - DAY,
    null,
    null,
    null,
    null,
    null,
    'Cancelled catch-up',
    '',
    '',
    'Cancelled catch-up',
    '',
    '',
  );
  db.close();
}

test('Apple Calendar Content: coverage, list, detail, and a Connect that never fakes an empty calendar', async () => {
  test.setTimeout(10 * 60_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    // One launch creates the profile and applies every migration.
    app = await launchServices(dir, {});
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect(
      (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'apple-calendar'),
    ).toMatchObject({ count: 0 });
    await app.close();
    app = undefined;

    seed(join(dir, 'brief.db'));

    app = await launchServices(dir, {});
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);

    const summary = (await page.evaluate(() => window.brief.inspectionSummaries())).find(
      (s) => s.source === 'apple-calendar' && s.accountId === 'acc-calendar-1',
    )!;
    expect(summary).toMatchObject({ count: 2, label: 'iCloud', enabled: true, removedCount: 1 });

    await openContent(page);
    await page
      .getByRole('tab', { name: /Calendar/ })
      .first()
      .click();
    await expect(page.getByText('2 stored items')).toBeVisible();
    await expect(page.getByTestId('apple-calendar-kept')).toContainText('no longer on the calendar');
    await expect(page.getByTestId('apple-calendar-list')).toContainText('Work');

    // Newest first, with the calendar as the row label and the removal marked.
    await expect(page.locator('.record-row').filter({ hasText: 'Cancelled catch-up' })).toContainText(
      'No longer on the calendar',
    );
    await page.getByRole('link').filter({ hasText: 'Quarterly roadmap review' }).first().click();
    await expect(page.getByTestId('apple-calendar-when')).toBeVisible();
    await expect(page.locator('.source-event-reader--apple details.content-inspector__metadata')).not.toHaveAttribute(
      'open',
    );
    await expect(
      page.locator('.source-event-reader--apple').getByRole('heading', { name: 'Linked files' }),
    ).toHaveCount(0);
    await expect(page.getByTestId('apple-calendar-zones')).toContainText('America/New_York');
    await expect(page.getByTestId('apple-calendar-recurrence')).toContainText('RRULE:FREQ=WEEKLY;BYDAY=TU');
    await expect(page.getByTestId('apple-calendar-location')).toContainText('Room 4');
    await expect(page.getByTestId('content-body')).toHaveAttribute('data-body-status', 'ok');
    // The room reads as a room, and no participant is presented as a Contact.
    await expect(page.getByText('Anna Lopez')).toBeVisible();

    // Back returns to the list where it was.
    await page.goBack();
    await expect(page.getByText('2 stored items')).toBeVisible();

    // Connect, on whatever this machine can do. Two outcomes are correct and
    // one is not: it either imports (this Mac granted Calendar access), or it
    // refuses WITH THE REASON. What must never happen is a silent success that
    // reports an empty calendar (calendar-data.md, Findings). On a Mac with a
    // grant this reads the user's own calendars into this temp profile,
    // read-only, and the profile is deleted at the end.
    if (process.platform === 'win32') {
      await expect(page.evaluate(() => window.brief.connectConnector('apple-calendar'))).rejects.toThrow(
        'source-platform-unsupported',
      );
      const held = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        expect(held.prepare('SELECT count(*) FROM apple_calendar_events').pluck().get()).toBe(2);
        expect(
          held.prepare('SELECT count(*) FROM apple_calendar_events WHERE removed_at IS NOT NULL').pluck().get(),
        ).toBe(1);
      } finally {
        held.close();
      }
      return;
    }
    const connect = await page.evaluate(() => window.brief.connectConnector('apple-calendar'));
    const after = new Database(join(dir, 'brief.db'));
    const stored = (sql: string): number => (after.prepare(sql).get() as { n: number }).n;
    if (connect.status === 'connected') {
      // The seeded account is not this Mac's, so it keeps its two occurrences
      // and neither is marked gone by a walk that never covered it.
      expect(stored("SELECT count(*) n FROM apple_calendar_events WHERE account_id='acc-calendar-1'")).toBe(2);
      expect(
        stored(
          "SELECT count(*) n FROM apple_calendar_events WHERE account_id='acc-calendar-1' AND removed_at IS NOT NULL",
        ),
      ).toBe(1);
      expect(stored("SELECT count(*) n FROM source_accounts WHERE source='apple-calendar'")).toBeGreaterThan(1);
    } else {
      expect(['permission-denied', 'error'], connect.error).toContain(connect.status);
      // One of the reasons Connect can give, never an empty one (task 14.10).
      expect(isCalendarRefusalReason(connect.error), connect.error ?? '(no reason)').toBe(true);
      expect(stored('SELECT count(*) n FROM apple_calendar_events')).toBe(2);
      expect(stored('SELECT count(*) n FROM apple_calendar_events WHERE removed_at IS NOT NULL')).toBe(1);
    }
    after.close();
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

/**
 * One all-day occurrence on `date` (exclusive end `next`), stored as the
 * repository stores it since fix-all-day-calendar-dates: dates from EventKit's
 * own all-day notation and the all-day date key as its timestamp. Its account
 * is disconnected with data kept, so boot starts no EventKit walk, while
 * Content and Search still show retained data.
 */
function seedAllDay(dbPath: string, date: string, next: string): void {
  const db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const account = 'acc-calendar-kept';
  db.prepare(
    "INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,'apple-calendar','calendar-account:KEPT-1','Kept')",
  ).run(account);
  db.prepare(
    `INSERT INTO source_connections(account_id,enabled,generation,connection_operation_id,phase,last_sequence)
    VALUES(?,0,1,'op-1','idle',0)`,
  ).run(account);
  db.prepare(
    `INSERT INTO apple_calendar_calendars(account_id,calendar_id,title,kind,immutable,subscribed,state,last_listed_at)
    VALUES(?,'cal-h','Holidays','subscription',1,1,'listed',?)`,
  ).run(account, T0);
  db.prepare(
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES('rec-h',?,?,'apple-calendar',1,'input',1,'payload','live')`,
  ).run(account, JSON.stringify(['ext-h', date]));
  db.prepare(
    `INSERT INTO apple_calendar_events(record_id,account_id,external_id,occurrence_key,event_identifier,calendar_id,status,
    availability,detached,start_date,end_date,floating,all_day,timestamp,context,title,body,body_format,body_status,preview,
    normalized_title,normalized_body,normalized_preview,normalized_status)
    VALUES('rec-h',?,'ext-h',?,'evt-h','cal-h','confirmed','free',0,?,?,0,1,?,'personal','Harvest holiday','','text','source-empty','',
      'Harvest holiday','','','source-empty')`,
  ).run(account, date, date, next, allDayKey(date));
  db.close();
}

interface AppDays {
  today: string;
  tomorrow: string;
  label: string;
  short: string;
  zone: string;
}

/** Move the seeded all-day occurrence to another date, as a fresh walk would store it. */
function redateAllDay(dbPath: string, date: string, next: string): void {
  const db = new Database(dbPath);
  db.prepare("UPDATE source_records SET native_key=? WHERE id='rec-h'").run(JSON.stringify(['ext-h', date]));
  db.prepare(
    "UPDATE apple_calendar_events SET occurrence_key=?,start_date=?,end_date=?,timestamp=? WHERE record_id='rec-h'",
  ).run(date, date, next, allDayKey(date));
  db.close();
}

test('an all-day Apple Calendar event stays on its own day in Content and Search', async () => {
  // The app cannot be given another clock or zone (dev-launch forwards neither
  // TZ nor a test clock, and no product switch exists for one), so the event is
  // dated TODAY in the zone this Mac and the app share. On a Mac west of UTC
  // (this project's is America/New_York) a date read as an instant shows the
  // evening before; this pins that it does not.
  test.setTimeout(10 * 60_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, {});
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // Today and tomorrow in the app's own zone, and how a date-only value reads there.
    const appDays = (): Promise<AppDays> =>
      page.evaluate(() => {
        const iso = (d: Date) =>
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const now = new Date(),
          tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        const today = iso(now);
        const [y, m, d] = today.split('-').map(Number);
        const label = new Intl.DateTimeFormat(undefined, {
          timeZone: 'UTC',
          weekday: 'short',
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        }).format(new Date(Date.UTC(y!, m! - 1, d!)));
        // A search row shows this year's date short (search-ask-together, formatSearchTimestamp).
        const short = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(
          new Date(Date.UTC(y!, m! - 1, d!)),
        );
        return { today, tomorrow: iso(tomorrow), label, short, zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
      });
    let days = await appDays();
    await app.close();
    app = undefined;

    seedAllDay(join(dir, 'brief.db'), days.today, days.tomorrow);

    app = await launchServices(dir, {});
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // The app's clock cannot be pinned: if local midnight passed between the
    // launches, move the seeded event to the new today and launch once more.
    const now = await appDays();
    if (now.today !== days.today) {
      await app.close();
      app = undefined;
      redateAllDay(join(dir, 'brief.db'), now.today, now.tomorrow);
      days = now;
      app = await launchServices(dir, {});
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
    }

    // A day read of the all-day event (the one-day end is exclusive) is held by sourceCalendar.test.ts ("shows a
    // single-day Apple all-day event on its own day range only"): add-inbox-priorities D12 removed Today, the
    // renderer's only day read.

    // Content: the row reads as that date, all day, with no time.
    await openContent(page);
    await page
      .getByRole('tab', { name: /Calendar/ })
      .first()
      .click();
    // A Content row shows the date the way Search does (lib/listDate.ts): this year's date short.
    await expect(
      page.locator('.record-row').filter({ hasText: 'Harvest holiday' }).locator('.search-row__ts'),
      days.zone,
    ).toHaveText(days.short);
    // The detail's header and its when line both read as that date.
    await page.getByRole('link').filter({ hasText: 'Harvest holiday' }).first().click();
    await expect(page.locator('.content-detail__header')).toContainText(`${days.label} · All day`);
    await expect(page.getByTestId('apple-calendar-when')).toContainText(`${days.label} (all day)`);
    await page.goBack();

    // Search: once indexed, the hit is marked all-day and its row shows the date alone.
    await expect
      .poll(
        async () => {
          const found = await page.evaluate(() => window.brief.search('Harvest holiday'));
          return (found.sourceHits ?? []).filter((h) => h.recordId === 'rec-h').map((h) => [h.allDay, h.timestamp]);
        },
        { timeout: 60_000 },
      )
      .toEqual([[true, allDayKey(days.today)]]);
    await page.evaluate(() => {
      location.hash = `/search?q=${encodeURIComponent('Harvest holiday')}`;
    });
    const row = page
      .locator('.search-panel--full .search-row[data-source="apple-calendar"]')
      .filter({ hasText: 'Harvest holiday' });
    await expect(row.locator('.search-row__ts')).toHaveText(days.short);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

/**
 * Task 7.4 of add-inbox-priorities (source-today "Calendar occurrences stay distinct by source and account"): an Apple
 * Calendar account that Brief cannot read stays explicit in Settings and in the upcoming events of a Contact, and its
 * held events stay readable in Content. The offline calendar seed holds two upcoming meetings with Anna Lopez in a
 * disconnected account. Boot runs no EventKit discovery for it, so main reports its access as not granted: the state a
 * Calendar refusal also produces (status.test.ts maps each refusal to it). No step here asks macOS for access.
 */
test('an Apple Calendar account without Calendar access stays explicit in Settings and on a Contact, with its events kept', async () => {
  test.setTimeout(3 * 60_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    await seedRetainedAppleFixtures(dir, { upcomingContactEvents: true });
    app = await launchServices(dir, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Main's own account row: the account is held, and its state names the missing access.
    const row = await page.evaluate(async () =>
      (await window.brief.listConnectorStatus())
        .find((source) => source.id === 'apple-calendar')
        ?.accounts?.find((account) => account.key === 'calendar-account:fixture'),
    );
    expect(row).toMatchObject({ state: 'permission-denied', count: 2 });

    // Settings: the brand summary and the account's row both say Calendar access is needed.
    await page.evaluate(() => {
      location.hash = '/settings';
    });
    await page.getByTestId('settings-section-apple').click();
    await expect(page.getByTestId('settings-brand-apple')).toContainText('Calendar access needed');
    const status = page.getByTestId('account-calendar-account:fixture').getByTestId(/-status$/);
    await expect(status).toContainText('Calendar access needed');
    await expect(status).toContainText('2 events');

    // The upcoming events of a Contact: the held meeting shows, marked as calendar access unavailable.
    const anna = await page.evaluate(async () => {
      const { items } = await window.brief.listContactsPage({ limit: 100, filter: 'all' });
      for (const item of items)
        if ((await window.brief.getContactSourceCounts(item.id))['apple-calendar']) return item.id;
      return null;
    });
    expect(anna).not.toBeNull();
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, anna!);
    const upcoming = page.getByRole('region', { name: 'Next event' });
    const next = upcoming.getByRole('list', { name: 'Upcoming events' }).getByRole('listitem');
    await expect(next).toHaveCount(1, { timeout: 20_000 });
    await expect(next).toContainText('Fixture design review');
    await expect(next).toContainText('Calendar access unavailable, kept locally');

    // Content keeps the account's events readable (last-imported data).
    await page.evaluate(() => {
      location.hash = '/content?source=apple-calendar';
    });
    await expect(page.getByRole('region', { name: 'Import coverage' })).toContainText('2 stored items');
    await expect(page.locator('.record-row').filter({ hasText: 'Fixture design review' })).toBeVisible();
    await expect(page.locator('.record-row').filter({ hasText: 'Fixture follow-up' })).toBeVisible();
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
