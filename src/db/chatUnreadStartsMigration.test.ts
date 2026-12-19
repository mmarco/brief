import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
import { setSourceEnabled } from './source/sourceAccounts';
import { setRecordRead, readStateParams, UNREAD_SQL } from './inbox/recordReadState';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TABLE = { imessage: 'imessage_messages', whatsapp: 'whatsapp_messages' } as const;

/** The chat messages UNREAD_SQL reads unread now, per account. */
const unreadNow = (db: Db, source: 'imessage' | 'whatsapp', accountId: string): string[] =>
  db
    .prepare(
      `SELECT m.record_id FROM ${TABLE[source]} m WHERE m.account_id=@account AND ${UNREAD_SQL[source]}=1 ORDER BY m.record_id`,
    )
    .pluck()
    .all(readStateParams(accountId)) as string[];
/** The rule an earlier build applied at `at`: the user's choice, else an incoming message of the last 7 days. */
const unreadByOldWindow = (db: Db, source: 'imessage' | 'whatsapp', accountId: string, at: number): string[] =>
  db
    .prepare(
      `SELECT m.record_id FROM ${TABLE[source]} m LEFT JOIN record_read_state rs ON rs.record_id=m.record_id
       WHERE m.account_id=? AND CASE rs.read WHEN 1 THEN 0 WHEN 0 THEN 1
         ELSE (m.direction='incoming' AND m.timestamp>=?) END ORDER BY m.record_id`,
    )
    .pluck()
    .all(accountId, at - 7 * DAY) as string[];

// Value: protects=D4's upgrade freezes today's view: every existing iMessage and WhatsApp account, a disconnected
// retained one included, gets an 'upgrade' start at upgrade − 7 days, no mail account gets one, and the unread set
// equals the window's at the upgrade; fails_when=081 is missing, skips a retained account, seeds Gmail, or picks
// another instant; why_new=durable unread; seam=raw accounts and records at 080
it('gives every existing chat account an upgrade start that freezes the unread set, and nothing else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-chat-starts-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  const old = openAt(path, 80);
  // SQLite's own clock stamps the upgrade, so the test brackets it with the real clock (seconds, as strftime gives).
  const base = Date.now();
  const chat = (source: 'imessage' | 'whatsapp', key: string, age: number, direction = 'incoming') =>
    seedRecord(old, source, key, {
      edit: (p) => {
        if (p.source === source) {
          p.timestamp = base - age;
          p.direction = direction as 'incoming' | 'outgoing';
        }
      },
    });
  const im = chat('imessage', 'recent', 6 * DAY + 23 * HOUR);
  chat('imessage', 'old', 7 * DAY + HOUR);
  chat('imessage', 'sent', HOUR, 'outgoing');
  const opened = chat('imessage', 'opened', HOUR);
  const marked = chat('imessage', 'marked', 30 * DAY);
  setRecordRead(old, opened.id, true, base);
  setRecordRead(old, marked.id, false, base);
  const wa = chat('whatsapp', 'recent', 2 * DAY);
  chat('whatsapp', 'old', 9 * DAY);
  // A WhatsApp account disconnected with Keep: its records are retained and it is no longer enabled.
  setSourceEnabled(old, wa.account_id, false);
  const gmail = seedRecord(old, 'gmail', 'g1');
  const choicesBefore = old.prepare('SELECT * FROM record_read_state ORDER BY record_id').all();

  const before = Math.floor(Date.now() / 1000) * 1000;
  expect(applyMigrations(old, MIGRATIONS)).toEqual([
    81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107,
    108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130,
    131, 132,
  ]);
  const after = Math.floor(Date.now() / 1000) * 1000;
  const rows = old
    .prepare('SELECT account_id,starts_at,origin,recorded_at FROM chat_unread_starts ORDER BY account_id')
    .all() as Array<{ account_id: string; starts_at: number; origin: string; recorded_at: number }>;
  expect(rows.map((r) => r.account_id)).toEqual([im.account_id, wa.account_id].sort());
  const upgrade = rows[0]!.recorded_at;
  expect(upgrade).toBeGreaterThanOrEqual(before);
  expect(upgrade).toBeLessThanOrEqual(after);
  for (const row of rows)
    expect(row).toMatchObject({ origin: 'upgrade', recorded_at: upgrade, starts_at: upgrade - 604800000 });
  expect(old.prepare('SELECT count(*) FROM chat_unread_starts WHERE account_id=?').pluck().get(gmail.account_id)).toBe(
    0,
  );

  // Nothing changes visibly at that launch: the unread set is the window's at the upgrade.
  expect(unreadNow(old, 'imessage', im.account_id)).toEqual(unreadByOldWindow(old, 'imessage', im.account_id, upgrade));
  expect(unreadNow(old, 'imessage', im.account_id)).toEqual(['imessage:marked', 'imessage:recent']);
  expect(unreadNow(old, 'whatsapp', wa.account_id)).toEqual(unreadByOldWindow(old, 'whatsapp', wa.account_id, upgrade));
  expect(unreadNow(old, 'whatsapp', wa.account_id)).toEqual(['whatsapp:recent']);
  // No Brief choice was written or revised.
  expect(old.prepare('SELECT * FROM record_read_state ORDER BY record_id').all()).toEqual(choicesBefore);
  expect(old.pragma('foreign_key_check')).toEqual([]);
  old.close();

  const reopened = open(path);
  try {
    expect(applyMigrations(reopened, MIGRATIONS)).toEqual([]);
    expect(reopened.prepare('SELECT * FROM chat_unread_starts ORDER BY account_id').all()).toEqual(rows);
  } finally {
    reopened.close();
  }
});

it('081 is a new table and a backfill only, with foreign keys on', () => {
  const migration = MIGRATIONS.find((m) => m.version === 81);
  expect(migration).toMatchObject({ version: 81, name: '081_chat_unread_starts' });
  expect(migration).not.toHaveProperty('foreignKeysOff');
  expect(migration).not.toHaveProperty('precheck');
  expect(migration!.sql).toContain('INSERT INTO schema_migrations(version,applied_at) VALUES(81,');
});
