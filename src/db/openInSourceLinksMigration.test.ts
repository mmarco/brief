/**
 * Migration 088 (open-in-source links) on an owned temporary profile. Gmail
 * links stored with the account's address in Gmail's /mail/u/N/ slot (a 404:
 * that slot takes an account index only) name the account by `authuser`
 * instead; Calendar links, which open in the browser's default Google account,
 * gain `authuser` with their account's address. Slack permalinks, which stop on
 * Slack's desktop-app page, open the message's thread pane in the web client
 * instead. An index link, a link already naming its account, a missing link and
 * every other column stay as they were, and the version is stamped once.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, type Db } from './index';
import { openAt } from './testing/openAt';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from './source/sourceAccounts';
import { SourceIngestion } from '../index/sourceIngestion';
import { fixturePayload } from '../index/testing/sourceFixture';
import type { SourceKind, SourcePayload } from '../source/contract';
import type { SourceRepository } from './source/sourceRepository';
import { gmailRepository } from './gmail/gmail';
import { googleCalendarRepository } from './google/googleCalendar';
import { party, SECOND, slackHarness, slackMessage, slackTs, TEAM } from './testing/slack';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-google-088-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Imports one record per key into a new account, with that key's stored link (undefined: none). */
function importLinks(
  db: Db,
  source: SourceKind,
  repository: SourceRepository,
  streamId: string,
  accountKey: string,
  links: Record<string, string | undefined>,
): void {
  const account = ensureSourceAccount(db, source, accountKey);
  setSourceEnabled(db, account.id, true);
  const op = beginSourceOperation(db, account.id, streamId);
  const mutations = Object.entries(links).map(([key, deepLink]) => {
    const payload = fixturePayload(key, source) as SourcePayload & { deepLink?: string };
    if (deepLink === undefined) delete payload.deepLink;
    else payload.deepLink = deepLink;
    return { type: 'upsert' as const, payload };
  });
  new SourceIngestion(db, { [source]: repository }, { limits: { records: 100, bytes: 1000000 } }).accept(
    {
      contractVersion: 1,
      source,
      accountId: account.id,
      streamId,
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: '0',
      sequence: 0,
      checkpoint: 0,
      type: 'batch',
      terminal: false,
      mutations,
    },
    'available',
  );
}

it('names the account by authuser in stored Gmail and Calendar links and changes nothing else', () => {
  const db = openAt(path, 87);
  try {
    const mail = {
      address: 'https://mail.google.com/mail/u/me%40example.test/#all/18c1a2b3',
      index: 'https://mail.google.com/mail/u/1/#all/18c1a2b4',
      none: undefined,
    };
    const calendar = {
      a: 'https://www.google.com/calendar/event?eid=YWJj',
      b: 'https://www.google.com/calendar/event?eid=ZGVm&authuser=me%2Bcal%40example.test',
      c: undefined,
    };
    importLinks(db, 'gmail', gmailRepository, 'mail', 'me@example.test', mail);
    importLinks(db, 'google-calendar', googleCalendarRepository, 'google-calendar-v1', 'me+cal@example.test', calendar);
    const gmailRows = () =>
      db.prepare('SELECT * FROM gmail_messages ORDER BY message_id').all() as Array<{ deep_link: string | null }>;
    const calendarRows = () =>
      db.prepare('SELECT * FROM google_calendar_events ORDER BY record_id').all() as Array<{
        deep_link: string | null;
      }>;
    const gmailBefore = gmailRows();
    const calendarBefore = calendarRows();
    expect(gmailBefore.map((r) => r.deep_link)).toEqual([mail.address, mail.index, null]);
    expect(calendarBefore.map((r) => r.deep_link).sort()).toEqual([calendar.a, calendar.b, null].sort());
    const migration = MIGRATIONS.find((m) => m.version === 88);
    expect(migration).toMatchObject({ name: '088_open_in_source_links' });
    expect(migration).not.toHaveProperty('precheck');
    expect(migration).not.toHaveProperty('foreignKeysOff');

    applyMigrations(db, MIGRATIONS);

    expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=88').get()).toEqual({ n: 1 });
    expect(gmailRows()).toEqual([
      { ...gmailBefore[0], deep_link: 'https://mail.google.com/mail/?authuser=me%40example.test#all/18c1a2b3' },
      gmailBefore[1],
      gmailBefore[2],
    ]);
    expect(calendarRows()).toEqual(
      calendarBefore.map((row) =>
        row.deep_link === calendar.a ? { ...row, deep_link: `${calendar.a}&authuser=me%2Bcal%40example.test` } : row,
      ),
    );
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
  } finally {
    db.close();
  }
});

it('opens stored Slack links in the web client thread pane, per account, and changes nothing else', () => {
  const db = openAt(path, 87);
  try {
    const top = slackTs(1700000100),
      root = slackTs(1700000200),
      reply = slackTs(1700000300),
      dm = slackTs(1700000400),
      fresh = slackTs(1700000500);
    const permalink = (c: string, ts: string, thread?: string) =>
      `https://fixture.slack.com/archives/${c}/p${ts.replace('.', '')}${thread ? `?thread_ts=${thread}&cid=${c}` : ''}`;
    const message = (c: string, ts: string, threadTs: string | null, deepLink: string | undefined, team = TEAM) => {
      const payload = slackMessage({
        conversation: c,
        ts,
        threadTs,
        from: party('U1ANA', 'Ana', team),
        identity: { team, self: 'U0ME' },
      });
      return deepLink === undefined ? payload : { ...payload, deepLink };
    };
    const first = slackHarness([], db);
    first.send([
      message('C1', top, null, permalink('C1', top)),
      message('C1', root, root, permalink('C1', root)),
      message('C1', reply, root, permalink('C1', reply, root)),
      message('C1', fresh, null, `https://app.slack.com/client/${TEAM}/C1/thread/C1-${fresh}`),
      message('C1', slackTs(1700000600), null, undefined),
    ]);
    slackHarness([], db, SECOND).send([message('D9', dm, null, permalink('D9', dm), SECOND.team)]);
    const rows = () =>
      db.prepare('SELECT * FROM slack_messages ORDER BY account_id, ts').all() as Array<{
        ts: string;
        deep_link: string | null;
      }>;
    const before = rows();
    expect(before.map((r) => r.deep_link?.startsWith('https://fixture.slack.com/archives/') ?? null)).toEqual(
      expect.arrayContaining([true, false, null]),
    );

    applyMigrations(db, MIGRATIONS);

    const want: Record<string, string> = {
      [top]: `https://app.slack.com/client/${TEAM}/C1/thread/C1-${top}`,
      [root]: `https://app.slack.com/client/${TEAM}/C1/thread/C1-${root}`,
      [reply]: `https://app.slack.com/client/${TEAM}/C1/thread/C1-${root}`,
      [dm]: `https://app.slack.com/client/${SECOND.team}/D9/thread/D9-${dm}`,
    };
    expect(rows()).toEqual(before.map((row) => (want[row.ts] ? { ...row, deep_link: want[row.ts] } : row)));
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
  } finally {
    db.close();
  }
});
