/**
 * Migration 070 (consolidate-inbox-filters) on owned temporary profiles: Gmail's STARRED/SENT/DRAFT copies on the
 * message row, the recreated 059 label triggers, the star tables and their generation triggers, and the saved
 * Inbox choice. Additive: foreign keys on, no precheck, stamped once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-inbox-filters-070-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const flags = (db: Db, id: string) =>
  db
    .prepare(
      'SELECT provider_unread unread,provider_inbox inbox,provider_starred starred,provider_sent sent,provider_draft draft FROM gmail_messages WHERE record_id=?',
    )
    .get(id);
const mail = (db: Db, key: string, labels: string[]) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') p.labels = labels;
    },
  });
const revision = (db: Db, account: string): number =>
  (
    db.prepare('SELECT coalesce(max(revision),0) n FROM inbox_attention_accounts WHERE account_id=?').get(account) as {
      n: number;
    }
  ).n;

describe('migration 070: inbox filters', () => {
  it('is additive: no precheck, foreign keys on, stamped once', () => {
    const migration = MIGRATIONS.find((m) => m.version === 70);
    expect(migration).toMatchObject({ version: 70, name: '070_inbox_filters' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(70);
    const db = open(path);
    try {
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=70').get()).toEqual({ n: 1 });
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('SELECT id,choice_json,filters_shown FROM inbox_navigation_state').all()).toEqual([
        { id: 1, choice_json: '{"kind":"all"}', filters_shown: 1 },
      ]);
      const partial = (table: string) =>
        (
          db.prepare(`SELECT name FROM pragma_index_list('${table}') WHERE partial=1 ORDER BY name`).all() as Array<{
            name: string;
          }>
        ).map((r) => r.name);
      expect(partial('gmail_messages')).toEqual(
        expect.arrayContaining([
          'gmail_messages_draft',
          'gmail_messages_inbox',
          'gmail_messages_sent',
          'gmail_messages_starred',
        ]),
      );
      // The filter counts' held check (8.4): only the records pending deletion.
      expect(partial('source_records')).toEqual(['source_records_deleted']);
      expect(partial('apple_mail_messages')).toContain('apple_mail_messages_flagged');
      for (const t of ['imessage', 'whatsapp', 'slack'])
        expect(partial(`${t}_messages`)).toContain(`${t}_messages_outgoing`);
      expect(
        db.prepare("SELECT 1 FROM sqlite_master WHERE name='apple_mail_messages_mailbox_time'").get(),
      ).toBeTruthy();
    } finally {
      db.close();
    }
  });

  it('backfills STARRED, SENT and DRAFT from a 069 profile’s stored labels without moving a record', () => {
    const old = openAt(path, 69);
    let before: unknown;
    try {
      mail(old, 'starred', ['INBOX', 'STARRED']);
      mail(old, 'sent', ['SENT']);
      mail(old, 'draft', ['INBOX', 'DRAFT']);
      mail(old, 'plain', ['INBOX', 'UNREAD']);
      before = old.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all();
    } finally {
      old.close();
    }
    const db = open(path);
    try {
      expect(flags(db, 'gmail:starred')).toEqual({ unread: 0, inbox: 1, starred: 1, sent: 0, draft: 0 });
      expect(flags(db, 'gmail:sent')).toEqual({ unread: 0, inbox: 0, starred: 0, sent: 1, draft: 0 });
      expect(flags(db, 'gmail:draft')).toEqual({ unread: 0, inbox: 0, starred: 0, sent: 0, draft: 1 });
      expect(flags(db, 'gmail:plain')).toEqual({ unread: 1, inbox: 1, starred: 0, sent: 0, draft: 0 });
      expect(db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all()).toEqual(before);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('keeps all five columns current on label insert, update and delete; UNREAD and INBOX behave as in 059', () => {
    const db = open(':memory:');
    try {
      const r = mail(db, 'm', ['INBOX']);
      const label = (sql: string, value: string) => db.prepare(sql).run(r.id, value);
      label('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)', 'STARRED');
      label('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)', 'UNREAD');
      expect(flags(db, r.id)).toEqual({ unread: 1, inbox: 1, starred: 1, sent: 0, draft: 0 });
      db.prepare("UPDATE gmail_message_labels SET label='SENT' WHERE record_id=? AND label='STARRED'").run(r.id);
      expect(flags(db, r.id)).toEqual({ unread: 1, inbox: 1, starred: 0, sent: 1, draft: 0 });
      label('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)', 'DRAFT');
      // 059's rule: INBOX with DRAFT is not Inbox membership.
      expect(flags(db, r.id)).toEqual({ unread: 1, inbox: 0, starred: 0, sent: 1, draft: 1 });
      label('DELETE FROM gmail_message_labels WHERE record_id=? AND label=?', 'DRAFT');
      label('DELETE FROM gmail_message_labels WHERE record_id=? AND label=?', 'UNREAD');
      label('DELETE FROM gmail_message_labels WHERE record_id=? AND label=?', 'SENT');
      expect(flags(db, r.id)).toEqual({ unread: 0, inbox: 1, starred: 0, sent: 0, draft: 0 });
      // An unrelated label does not fire the triggers.
      label('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)', 'IMPORTANT');
      expect(flags(db, r.id)).toEqual({ unread: 0, inbox: 1, starred: 0, sent: 0, draft: 0 });
    } finally {
      db.close();
    }
  });

  it('bumps the owning account’s Inbox revision on every star-table write, and only conversation favorites do', () => {
    const db = open(':memory:');
    try {
      const gmail = mail(db, 'g', ['INBOX']).account_id;
      const wa = seedRecord(db, 'whatsapp', 'w').account_id;
      const im = seedRecord(db, 'imessage', 'i').account_id;
      const policy = () =>
        (db.prepare('SELECT revision FROM inbox_attention_policy').get() as { revision: number }).revision;
      const step = (account: string, write: () => void) => {
        const before = revision(db, account);
        write();
        expect(revision(db, account)).toBe(before + 1);
      };
      step(gmail, () => db.prepare("INSERT INTO inbox_mail_stars VALUES(?,'gmail','native','t1',1)").run(gmail));
      step(gmail, () => db.prepare('UPDATE inbox_mail_stars SET created_at=2 WHERE account_id=?').run(gmail));
      step(gmail, () => db.prepare('DELETE FROM inbox_mail_stars WHERE account_id=?').run(gmail));
      step(wa, () => db.prepare("INSERT INTO whatsapp_starred_messages VALUES(?,'c','m',1)").run(wa));
      step(wa, () => db.prepare('UPDATE whatsapp_starred_messages SET starred_at=2 WHERE account_id=?').run(wa));
      step(wa, () => db.prepare('DELETE FROM whatsapp_starred_messages WHERE account_id=?').run(wa));
      step(wa, () => db.prepare('INSERT INTO whatsapp_starred_state VALUES(?,1)').run(wa));
      step(wa, () => db.prepare('UPDATE whatsapp_starred_state SET acquired_at=2 WHERE account_id=?').run(wa));
      step(wa, () => db.prepare('DELETE FROM whatsapp_starred_state WHERE account_id=?').run(wa));
      const p = policy();
      step(im, () =>
        db
          .prepare(
            "INSERT INTO chat_favorites(id,target_key,kind,account_id,source,conversation_id,created_at) VALUES('f','k','conversation',?,'imessage','chat',1)",
          )
          .run(im),
      );
      step(im, () => db.prepare("UPDATE chat_favorites SET created_at=2 WHERE id='f'").run());
      step(im, () => db.prepare("DELETE FROM chat_favorites WHERE id='f'").run());
      // 067's contact triggers still own the policy revision; a conversation favorite never moves it.
      expect(policy()).toBe(p);
      db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('c1','C',1,1)").run();
      const accountRevisions = () =>
        db.prepare('SELECT account_id,revision FROM inbox_attention_accounts ORDER BY account_id').all();
      const accounts = accountRevisions();
      db.prepare(
        "INSERT INTO chat_favorites(id,target_key,kind,contact_id,created_at) VALUES('c','ck','contact','c1',1)",
      ).run();
      expect(accountRevisions()).toEqual(accounts);
    } finally {
      db.close();
    }
  });

  it('enforces the new tables’ keys and checks, and cascades them with their account', () => {
    const db = open(':memory:');
    try {
      const gmail = mail(db, 'g', ['INBOX']).account_id;
      const wa = seedRecord(db, 'whatsapp', 'w').account_id;
      expect(() => db.prepare("INSERT INTO inbox_mail_stars VALUES(?,'slack','native','x',1)").run(gmail)).toThrow(
        /CHECK/,
      );
      expect(() => db.prepare("INSERT INTO inbox_mail_stars VALUES(?,'gmail','subject','x',1)").run(gmail)).toThrow(
        /CHECK/,
      );
      expect(() => db.prepare("INSERT INTO inbox_mail_stars VALUES('missing','gmail','native','x',1)").run()).toThrow(
        /FOREIGN KEY/,
      );
      expect(() =>
        db
          .prepare("INSERT INTO inbox_navigation_state(id,choice_json,filters_shown,updated_at) VALUES(2,'{}',1,1)")
          .run(),
      ).toThrow(/CHECK/);
      expect(() => db.prepare('UPDATE inbox_navigation_state SET filters_shown=2').run()).toThrow(/CHECK/);
      db.prepare("INSERT INTO inbox_mail_stars VALUES(?,'gmail','record','gmail:g',1)").run(gmail);
      db.prepare("INSERT INTO whatsapp_starred_messages VALUES(?,'c','m',1)").run(wa);
      db.prepare('INSERT INTO whatsapp_starred_state VALUES(?,1)').run(wa);
      // Since 067 a Gmail account row cannot be deleted while it holds messages (the cascaded gmail_messages delete
      // re-inserts its inbox_attention_accounts row), so its records go first; the account delete is what cascades here.
      db.prepare('DELETE FROM source_records WHERE account_id=?').run(gmail);
      db.prepare('DELETE FROM source_accounts WHERE id IN (?,?)').run(gmail, wa);
      for (const t of ['inbox_mail_stars', 'whatsapp_starred_messages', 'whatsapp_starred_state'])
        expect(db.prepare(`SELECT count(*) n FROM ${t}`).get()).toEqual({ n: 0 });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
