/**
 * Migration 020: Apple Calendar source storage. Additive — `apple-calendar` is
 * already a registered source kind (017), so nothing is rebuilt, foreign keys
 * stay on, and an upgraded profile keeps every row it had.
 */
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, MIGRATIONS } from './index';
import { ensureSourceAccount, getSourceConnection } from './source/sourceAccounts';
import { openAt } from './testing/openAt';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tempDb = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-calendar-020-'));
  dirs.push(dir);
  return join(dir, 'brief.db');
};

it('applies on a fresh profile with no foreign key violations and needs no rebuild', () => {
  // 019 (Google Contacts) landed from a parallel worktree while this change was
  // in flight; 020 was numbered around it and does not depend on it.
  expect(MIGRATIONS.some((m) => m.version === 19)).toBe(true);
  expect(MIGRATIONS.find((m) => m.version === 20)?.foreignKeysOff).toBeUndefined();
  const db = open(tempDb());
  try {
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    for (const table of [
      'apple_calendar_calendars',
      'apple_calendar_events',
      'apple_calendar_event_participants',
      'apple_calendar_series',
      'apple_calendar_account_state',
    ])
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM source_kinds WHERE source='apple-calendar'").get()).toEqual({ n: 1 });
  } finally {
    db.close();
  }
});

it('upgrades a populated profile without touching other sources or activating Calendar', () => {
  const path = tempDb();
  // A profile of the 020 era still had legacy Content, which 035 later drops,
  // so this upgrade stops at 034.
  const db = openAt(path, 34);
  const mail = ensureSourceAccount(db, 'gmail', 'person@example.test');
  const messages = ensureSourceAccount(db, 'imessage', 'messages-store:/chat.db');
  const google = ensureSourceAccount(db, 'google-calendar', 'person@example.test');
  db.prepare(
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES('mail-record',?,'m-1','gmail',1,'input',1,'payload','live')`,
  ).run(mail.id);
  db.prepare(
    `INSERT INTO gmail_messages(record_id,account_id,message_id,timestamp,context,title,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
    VALUES('mail-record',?,'m-1',1,'work','subject','body','text','ok','body','body','ok')`,
  ).run(mail.id);
  // Legacy Apple Calendar Content rows: they must survive the upgrade untouched.
  db.prepare(
    `INSERT INTO content(id,source,title,body,timestamp,context,created_at,updated_at)
    VALUES('apple-calendar:ext-1:1000','apple-calendar','Standup','When: today',1000,'ambiguous',1,1)`,
  ).run();
  db.prepare(`INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved conversation',1,1)`).run();
  const before = {
    accounts: db.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all(),
    connections: db.prepare('SELECT account_id,enabled,generation FROM source_connections ORDER BY account_id').all(),
  };
  db.exec(`DROP TABLE apple_calendar_account_state;
    DROP TABLE apple_calendar_series;
    DROP TABLE apple_calendar_event_participants;
    DROP TABLE apple_calendar_events;
    DROP TABLE apple_calendar_calendars;
    DELETE FROM schema_migrations WHERE version=20;`);
  db.close();

  const upgraded = openAt(path, 34, (versions) => expect(versions).toEqual([20]));
  try {
    expect(upgraded.prepare('SELECT body FROM gmail_messages WHERE record_id=?').get('mail-record')).toEqual({
      body: 'body',
    });
    expect(upgraded.prepare('SELECT title FROM content WHERE id=?').get('apple-calendar:ext-1:1000')).toEqual({
      title: 'Standup',
    });
    expect(upgraded.prepare('SELECT title FROM chats WHERE id=?').get('saved')).toEqual({
      title: 'Saved conversation',
    });
    expect(upgraded.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all()).toEqual(
      before.accounts,
    );
    expect(
      upgraded.prepare('SELECT account_id,enabled,generation FROM source_connections ORDER BY account_id').all(),
    ).toEqual(before.connections);
    expect(upgraded.prepare('SELECT count(*) AS n FROM apple_calendar_events').get()).toEqual({ n: 0 });
    expect(upgraded.prepare("SELECT count(*) AS n FROM source_accounts WHERE source='apple-calendar'").get()).toEqual({
      n: 0,
    });
    // Discovering the account does not enable it: activation is the user's.
    const calendar = ensureSourceAccount(upgraded, 'apple-calendar', 'calendar-account:ABC-123');
    expect(getSourceConnection(upgraded, calendar.id).enabled).toBe(0);
    expect(upgraded.pragma('foreign_key_check')).toEqual([]);
    expect(messages.id).not.toEqual(google.id);
  } finally {
    upgraded.close();
  }
});

it('enforces occurrence identity, time shape and cascade scoping', () => {
  const db = open(tempDb());
  try {
    const account = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:ABC-123');
    const insertRecord =
      db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES(?,?,?,'apple-calendar',1,'input',1,'payload','live')`);
    const insertEvent =
      db.prepare(`INSERT INTO apple_calendar_events(record_id,account_id,external_id,occurrence_key,calendar_id,status,availability,
      all_day,start_ms,timestamp,context,title,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
      VALUES(?,?,?,?,'cal-1','confirmed','busy',0,?,?,'ambiguous','Standup','','text','source-empty','','','source-empty')`);
    insertRecord.run('rec-1', account.id, 'key-1');
    insertEvent.run('rec-1', account.id, 'ext-1', '1000', 1000, 1000);

    // The same external id at another occurrence is another record.
    insertRecord.run('rec-2', account.id, 'key-2');
    insertEvent.run('rec-2', account.id, 'ext-1', '2000', 2000, 2000);
    // The same occurrence twice is refused.
    insertRecord.run('rec-3', account.id, 'key-3');
    expect(() => insertEvent.run('rec-3', account.id, 'ext-1', '1000', 1000, 1000)).toThrow();

    // An all-day occurrence needs a date; a timed one needs an instant.
    expect(() =>
      db
        .prepare(
          `INSERT INTO apple_calendar_events(record_id,account_id,external_id,occurrence_key,calendar_id,status,availability,
      all_day,timestamp,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
      VALUES('rec-3',?,'ext-2','2026-01-01',' cal-1','confirmed','busy',1,1,'ambiguous','','text','source-empty','','','source-empty')`,
        )
        .run(account.id),
    ).toThrow();

    // Participants and series hang off the occurrence; a record's deletion takes them.
    db.prepare(
      `INSERT INTO apple_calendar_event_participants(record_id,ordinal,role,address,value,display_name,is_self,is_resource,participant_status,participant_role,participant_type)
      VALUES('rec-1',0,'organizer','mailto:Anna@Example.com','anna@example.com','Anna',0,0,'accepted','chair','person')`,
    ).run();
    db.prepare(
      `INSERT INTO apple_calendar_series(account_id,series_id,state,recurrence_json) VALUES(?,'ext-1','fetched','["RRULE:FREQ=WEEKLY"]')`,
    ).run(account.id);
    db.prepare('DELETE FROM source_records WHERE id=?').run('rec-1');
    expect(db.prepare('SELECT count(*) AS n FROM apple_calendar_events').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM apple_calendar_event_participants').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
