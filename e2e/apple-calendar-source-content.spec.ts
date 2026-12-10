import { openContent } from './helpers/settings';
import { createTestProfile } from './helpers/profileOwnership';
/**
 * Apple Calendar in Content, end to end, in an isolated profile (add-browser-session-sources task 17.9).
 *
 * Apple Calendar has NO fixture (the user's decision, D10), so this spec cannot make the app import events. What it
 * can do, and what matters for Content, is seed the source tables the way an iCloud walk leaves them, then drive the
 * app's REAL readers, list, detail and navigation over those rows. The account is keyed by the Apple Account, as the
 * iCloud session keys it. The first launch of an empty profile completes the Apple upgrade (D9 step 5), so the seeded
 * account is not earlier local data. Import behaviour itself is covered by the Vitest tests of the iCloud Calendar
 * client (`src/connectors/apple-calendar/browser`).
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { allDayKey } from '../src/shared/web/allDayDate';

const T0 = Date.UTC(2026, 5, 1, 15, 0, 0);
const DAY = 86_400_000;
/** The Apple Account of the seeded calendar account. */
const APPLE_ACCOUNT = 'fixture-user@icloud.com';

/** Brief on the isolated profile `dir`, on stock Electron: the Apple sources need no macOS grant. */
async function launch(dir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: ['.', `--user-data-dir=${dir}`], timeout: 30_000 });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}

/** Write one account and two occurrences exactly as the repository stores them. */
function seed(dbPath: string): void {
  const db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const account = 'acc-calendar-1';
  db.prepare("INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,'apple-calendar',?,'iCloud')").run(
    account,
    APPLE_ACCOUNT,
  );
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

test('Apple Calendar Content: coverage, list and detail', async () => {
  test.setTimeout(10 * 60_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    // One launch creates the profile, applies every migration and completes the Apple upgrade of an empty profile.
    let page: Page;
    ({ app, page } = await launch(dir));
    expect(
      (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'apple-calendar'),
    ).toMatchObject({ count: 0 });
    await app.close();
    app = undefined;

    seed(join(dir, 'brief.db'));

    ({ app, page } = await launch(dir));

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
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

/**
 * One all-day occurrence on `date` (exclusive end `next`), stored as the
 * repository stores it since fix-all-day-calendar-dates: the all-day dates and
 * the all-day date key as its timestamp. Its account is disconnected with data
 * kept, so boot starts no walk, while Content and Search still show retained
 * data.
 */
function seedAllDay(dbPath: string, date: string, next: string): void {
  const db = new Database(dbPath);
  db.pragma('foreign_keys=ON');
  const account = 'acc-calendar-kept';
  db.prepare("INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,'apple-calendar',?,'Kept')").run(
    account,
    APPLE_ACCOUNT,
  );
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
  // The app cannot be given another clock (no product switch exists for one),
  // so the event is dated TODAY in the zone this Mac and the app share. On a Mac west of UTC
  // (this project's is America/New_York) a date read as an instant shows the
  // evening before; this pins that it does not.
  test.setTimeout(10 * 60_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(dir));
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

    ({ app, page } = await launch(dir));
    // The app's clock cannot be pinned: if local midnight passed between the
    // launches, move the seeded event to the new today and launch once more.
    const now = await appDays();
    if (now.today !== days.today) {
      await app.close();
      app = undefined;
      redateAllDay(join(dir, 'brief.db'), now.today, now.tomorrow);
      days = now;
      ({ app, page } = await launch(dir));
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
