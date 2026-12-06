import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, LATEST_SCHEMA_VERSION, open, ProfileTooNewError } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources, seedRecord } from './rag/testing';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-outlook-072-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const tables = (db: ReturnType<typeof open>): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: string }>).map(
    (r) => r.name,
  );

describe('072_outlook_mail_source', () => {
  it('applies after 071, stamps 72 once, and needs no precheck or foreign keys off', () => {
    const db = openAt(path, 72);
    expect(MIGRATIONS.find((m) => m.version === 72)).toMatchObject({ version: 72, name: '072_outlook_mail_source' });
    expect(MIGRATIONS.find((m) => m.version === 72)).not.toHaveProperty('foreignKeysOff');
    expect(MIGRATIONS.find((m) => m.version === 72)).not.toHaveProperty('precheck');
    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 72),
      ),
    ).toEqual([]);
    expect((db.prepare("SELECT 1 x FROM source_kinds WHERE source='outlook-mail'").get() as { x: number }).x).toBe(1);
    expect(tables(db)).toEqual(
      expect.arrayContaining([
        'microsoft_accounts',
        'microsoft_account_addresses',
        'microsoft_source_consent',
        'outlook_mail_account_state',
        'outlook_mail_folders',
        'outlook_mail_messages',
        'outlook_mail_message_headers',
        'outlook_mail_message_participants',
        'outlook_mail_attachments',
        'outlook_mail_attachment_downloads',
        'outlook_mail_file_cleanup',
      ]),
    );
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
  });
  it('upgrades a 071 profile without touching its rows and enables nothing', () => {
    const old = openAt(path, 71);
    seedAllSources(old);
    const before = old
      .prepare(
        'SELECT id, enabled, generation FROM source_connections c JOIN source_accounts a ON a.id=c.account_id ORDER BY id',
      )
      .all();
    old.close();
    const db = openAt(path, 72);
    expect(
      db
        .prepare(
          'SELECT id, enabled, generation FROM source_connections c JOIN source_accounts a ON a.id=c.account_id ORDER BY id',
        )
        .all(),
    ).toEqual(before);
    expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE source='outlook-mail'").get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });
  // Value: protects=072 rebuilds inbox_mail_stars so a Brief star on Outlook mail is accepted, keeping every 070 star and
  // its generation triggers; fails_when=the rebuild drops rows, loses a trigger or still refuses 'outlook-mail';
  // why_new=add-microsoft-outlook-mail 7.2 (072 is unreleased, so it carries the rebuild); seam=none
  it('rebuilds inbox_mail_stars to accept Outlook Mail, keeping 070 stars and their generation triggers', () => {
    const old = openAt(path, 71);
    const gmail = seedRecord(old, 'gmail', 'g');
    const apple = seedRecord(old, 'apple-mail', 'a');
    old
      .prepare(
        "INSERT INTO inbox_mail_stars(account_id,source,identity_kind,identity_id,created_at) VALUES(?,'gmail','native','t-g',5),(?,'apple-mail','record',?,6)",
      )
      .run(gmail.account_id, apple.account_id, apple.id);
    const before = old.prepare('SELECT * FROM inbox_mail_stars ORDER BY account_id').all();
    const triggers = (db: ReturnType<typeof open>): unknown[] =>
      db
        .prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='inbox_mail_stars' ORDER BY name",
        )
        .all();
    const triggersBefore = triggers(old);
    expect(triggersBefore).toHaveLength(3);
    old.close();
    const db = openAt(path, 72);
    expect(db.prepare('SELECT * FROM inbox_mail_stars ORDER BY account_id').all()).toEqual(before);
    expect(triggers(db)).toEqual(triggersBefore);
    // Not a parent table: nothing references it, so the rebuild needs foreign keys on and leaves no violation.
    expect(MIGRATIONS.find((m) => m.version === 72)).not.toHaveProperty('foreignKeysOff');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    const outlook = seedRecord(db, 'outlook-mail', 'o');
    const revision = (): number =>
      (
        db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').get(outlook.account_id) as
          { revision: number } | undefined
      )?.revision ?? 0;
    const was = revision();
    db.prepare(
      "INSERT INTO inbox_mail_stars(account_id,source,identity_kind,identity_id,created_at) VALUES(?,'outlook-mail','record',?,7)",
    ).run(outlook.account_id, outlook.id);
    expect(revision()).toBe(was + 1);
    expect(() =>
      db
        .prepare(
          "INSERT INTO inbox_mail_stars(account_id,source,identity_kind,identity_id,created_at) VALUES(?,'slack','record','x',8)",
        )
        .run(outlook.account_id),
    ).toThrow(/CHECK/);
    // The conversation history index holds `held`, so the held test is answered from it.
    expect(
      (
        db.prepare("SELECT name FROM pragma_index_info('outlook_mail_thread_history') ORDER BY seqno").all() as Array<{
          name: string | null;
        }>
      ).map((r) => r.name),
    ).toEqual(['account_id', 'thread_id', 'held', null, 'record_id']);
    db.close();
  });
  // Value: protects=072 rebuilds inbox_message_attention so Outlook Mail takes per-source attention rules like Gmail,
  // keeping every existing global and per-source choice and 067's three policy-revision triggers; fails_when=the rebuild
  // drops or changes a row, loses a trigger, still refuses an Outlook rule, or admits Outlook mentions;
  // why_new=final review 2 I2 (072 is unreleased, so it carries the rebuild); seam=none
  it('rebuilds inbox_message_attention to admit Outlook Mail, keeping existing rules and their triggers', () => {
    const old = openAt(path, 71);
    old.prepare("UPDATE inbox_message_attention SET level='always' WHERE type='cc' AND source='all'").run();
    old
      .prepare(
        "INSERT INTO inbox_message_attention(type,source,level) VALUES('direct','gmail','never'),('cc','apple-mail','always'),('mentions','slack','never'),('broadcasts','slack','always'),('group','whatsapp','never')",
      )
      .run();
    const rows = (db: ReturnType<typeof open>): unknown[] =>
      db.prepare('SELECT type,source,level FROM inbox_message_attention ORDER BY type,source').all();
    const triggers = (db: ReturnType<typeof open>): unknown[] =>
      db
        .prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='inbox_message_attention' ORDER BY name",
        )
        .all();
    const before = rows(old),
      triggersBefore = triggers(old);
    expect(before).toHaveLength(11);
    expect(triggersBefore).toHaveLength(3);
    const policy = (db: ReturnType<typeof open>): number =>
      db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').pluck().get() as number;
    const revisionBefore = policy(old);
    old.close();
    const db = openAt(path, 72);
    expect(rows(db)).toEqual(before);
    expect(triggers(db)).toEqual(triggersBefore);
    // The rebuild itself is not a policy change.
    expect(policy(db)).toBe(revisionBefore);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    for (const type of ['direct', 'group', 'replies', 'cc', 'broadcasts'])
      db.prepare("INSERT INTO inbox_message_attention(type,source,level) VALUES(?,'outlook-mail','never')").run(type);
    expect(policy(db)).toBe(revisionBefore + 5);
    expect(() =>
      db
        .prepare("INSERT INTO inbox_message_attention(type,source,level) VALUES('mentions','outlook-mail','never')")
        .run(),
    ).toThrow(/CHECK/);
    expect(() =>
      db.prepare("INSERT INTO inbox_message_attention(type,source,level) VALUES('direct','obsidian','never')").run(),
    ).toThrow(/CHECK/);
    db.close();
  });
  // Value: protects=072 rebuilds 071's attention_conversation_overrides so a conversation rule on an Outlook Mail thread
  // is accepted, keeping every 071 choice and 071's three account-generation triggers; fails_when=the rebuild drops or
  // changes a row, loses or alters a trigger, moves a generation by itself, or still refuses 'outlook-mail';
  // why_new=merge of improve-attention-rules (main's 071) under this unreleased change; seam=none
  it('rebuilds attention_conversation_overrides to admit Outlook Mail, keeping 071 choices and their triggers', () => {
    const old = openAt(path, 71);
    const gmail = seedRecord(old, 'gmail', 'g');
    const slack = seedRecord(old, 'slack', 's');
    const key = (id: string): string =>
      old.prepare('SELECT account_key FROM source_accounts WHERE id=?').pluck().get(id) as string;
    old
      .prepare(
        `INSERT INTO attention_conversation_overrides
        (source,account_key,identity_kind,native_conversation_id,attention,updated_at)
        VALUES('gmail',?,'native','t-g','always',5),('slack',?,'native','C1','never',6),('gmail',?,'record','r-1','priorities',7)`,
      )
      .run(key(gmail.account_id), key(slack.account_id), key(gmail.account_id));
    const rows = (db: ReturnType<typeof open>): unknown[] =>
      db
        .prepare('SELECT * FROM attention_conversation_overrides ORDER BY source,account_key,native_conversation_id')
        .all();
    const triggers = (db: ReturnType<typeof open>): unknown[] =>
      db
        .prepare(
          "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='attention_conversation_overrides' ORDER BY name",
        )
        .all();
    const generations = (db: ReturnType<typeof open>): unknown[] =>
      db.prepare('SELECT account_id,revision FROM inbox_attention_accounts ORDER BY account_id').all();
    const before = rows(old),
      triggersBefore = triggers(old),
      generationsBefore = generations(old);
    expect(before).toHaveLength(3);
    expect(triggersBefore).toHaveLength(3);
    old.close();
    const db = openAt(path, 72);
    expect(rows(db)).toEqual(before);
    expect(triggers(db)).toEqual(triggersBefore);
    // The copy runs before the triggers exist, so the rebuild moves no account generation.
    expect(generations(db)).toEqual(generationsBefore);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    const outlook = seedRecord(db, 'outlook-mail', 'o');
    const revision = (): number =>
      (
        db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').get(outlook.account_id) as
          { revision: number } | undefined
      )?.revision ?? 0;
    const was = revision();
    const outlookKey = db.prepare('SELECT account_key FROM source_accounts WHERE id=?').pluck().get(outlook.account_id);
    db.prepare(
      `INSERT INTO attention_conversation_overrides
      (source,account_key,identity_kind,native_conversation_id,attention,updated_at) VALUES('outlook-mail',?,'native','conv-1','never',8)`,
    ).run(outlookKey);
    expect(revision()).toBe(was + 1);
    expect(() =>
      db
        .prepare(
          `INSERT INTO attention_conversation_overrides
          (source,account_key,identity_kind,native_conversation_id,attention,updated_at) VALUES('obsidian','k','native','n','never',9)`,
        )
        .run(),
    ).toThrow(/CHECK/);
    db.close();
  });
  it('is supported by the current version, and a newer profile is refused before any write', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(72);
    const db = open(path);
    db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,0)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
  });
});
