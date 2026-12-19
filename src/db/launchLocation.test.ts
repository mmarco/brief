/**
 * The launch location (complete-uat-ws10-navigation-recovery D3): one saved route, and whether every object it names
 * still exists when the window opens. Owned temporary profiles only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
import {
  clearLaunchLocationNaming,
  HOME_HREF,
  LAUNCH_LOCATION_MAX_LENGTH,
  launchReads,
  resolveLaunchLocation,
  setLaunchLocation,
} from './launchLocation';

let dir: string, db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-launch-location-'));
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const saved = (): string | undefined =>
  (db.prepare('SELECT href FROM app_launch_location WHERE singleton=1').get() as { href: string } | undefined)?.href;
const resolve = (href: string) => {
  setLaunchLocation(db, href, 1);
  return resolveLaunchLocation(db).href;
};
const chat = (id: string) =>
  db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES(?, 'Q', 1, 1)").run(id);
const contact = (id: string) =>
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?, 'Ada', 1, 1)").run(id);
const groupOf = (record: { id: string; account_id: string }, source: string) =>
  encodeURIComponent(
    JSON.stringify({ source, accountId: record.account_id, identity: { kind: 'record', id: record.id } }),
  );

describe('migration: app_launch_location', () => {
  it('is additive: no precheck, foreign keys on, stamped once, and an upgraded profile has no row', () => {
    const migration = MIGRATIONS.find((m) => m.name.endsWith('_app_launch_location'));
    expect(migration).toBeDefined();
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=?').get(migration!.version)).toEqual({
      n: 1,
    });
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    const older = join(dir, 'older.db');
    const before = openAt(older, migration!.version - 1);
    before.close();
    const upgraded = open(older);
    try {
      expect(upgraded.prepare('SELECT count(*) n FROM app_launch_location').get()).toEqual({ n: 0 });
      expect(resolveLaunchLocation(upgraded)).toEqual({ href: null, reason: 'none' });
    } finally {
      upgraded.close();
    }
  });

  it('resets a Chat mode an older build saved, so the first launch after the upgrade selects Brief', () => {
    const older = join(dir, 'older-mode.db');
    const before = openAt(older, MIGRATIONS.find((m) => m.name.endsWith('_app_launch_location'))!.version - 1);
    before
      .prepare(
        "INSERT INTO chat_navigation_state(singleton,mode,sources_json,accounts_json) VALUES(1,'chat','[\"slack\"]','[]')",
      )
      .run();
    before.close();
    const upgraded = open(older);
    try {
      expect(upgraded.prepare('SELECT mode,sources_json FROM chat_navigation_state').get()).toEqual({
        mode: 'brief',
        sources_json: '["slack"]',
      });
    } finally {
      upgraded.close();
    }
  });

  it('refuses a second row and an empty or over-long href', () => {
    setLaunchLocation(db, '/contacts', 1);
    expect(() =>
      db.prepare("INSERT INTO app_launch_location(singleton,href,saved_at) VALUES(2,'/',1)").run(),
    ).toThrow();
    expect(() => db.prepare("UPDATE app_launch_location SET href=''").run()).toThrow();
    expect(() => db.prepare('UPDATE app_launch_location SET href=?').run('/'.repeat(2049))).toThrow();
  });
});

describe('setLaunchLocation', () => {
  it('replaces the one saved location', () => {
    setLaunchLocation(db, '/contacts', 1);
    setLaunchLocation(db, '/settings/google', 2);
    expect(saved()).toBe('/settings/google');
    expect(db.prepare('SELECT count(*) n FROM app_launch_location').get()).toEqual({ n: 1 });
  });

  it('over 2048 characters is refused by setLaunchLocation, which saves the home route instead', () => {
    setLaunchLocation(db, '/contacts', 1);
    setLaunchLocation(db, `/search?q=${'a'.repeat(LAUNCH_LOCATION_MAX_LENGTH)}`, 2);
    expect(saved()).toBe(HOME_HREF);
  });
});

describe('resolveLaunchLocation', () => {
  it.each([
    '/contacts?view=review&item=name-match%3Ac1',
    '/contacts?view=attention&rules=messages',
    '/attention-rules',
  ])('opens All contacts on relaunch from %s', (href) => {
    setLaunchLocation(db, href, 1);
    expect(resolveLaunchLocation(db)).toEqual({ href: '/contacts' });
  });

  it('no row resolves to null', () => {
    expect(resolveLaunchLocation(db)).toEqual({ href: null, reason: 'none' });
  });

  // Value: protects=a location saved before add-inbox-priorities (the home route "/") still opens, now as Priorities
  // (app-navigation-history "A location saved before this change"); fails_when=the home constant changes route or
  // a saved "/" resolves unavailable; why_new=add-inbox-priorities 5.1
  it('a saved home route resolves to itself', () => {
    expect(HOME_HREF).toBe('/');
    setLaunchLocation(db, '/', 1);
    expect(resolveLaunchLocation(db)).toEqual({ href: HOME_HREF });
  });

  it('resolves each route family', () => {
    const mail = seedRecord(db, 'gmail', 'kept');
    const purged = seedRecord(db, 'gmail', 'purged');
    db.prepare(
      "INSERT INTO source_record_lifecycle(record_id,source,account_id,state,purge_state,deletion_reason,updated_at) VALUES(?, 'gmail', ?, 'deleted-from-brief', 'complete', 'user', 1)",
    ).run(purged.id, purged.account_id);
    const retained = seedRecord(db, 'gmail', 'retained');
    db.prepare(
      "INSERT INTO source_record_lifecycle(record_id,source,account_id,state,deletion_reason,updated_at) VALUES(?, 'gmail', ?, 'deleted-at-source', 'source', 1)",
    ).run(retained.id, retained.account_id);
    const message = seedRecord(db, 'imessage', 'family');
    const guid = (
      db.prepare('SELECT chat_guid FROM imessage_chats WHERE account_id=?').get(message.account_id) as {
        chat_guid: string;
      }
    ).chat_guid;
    chat('chat-1');
    contact('contact-1');
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('survivor','S',1,1)").run();
    db.prepare(
      "INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES('merged','survivor',1)",
    ).run();
    const cases: [string, boolean][] = [
      ['/', true],
      ['/inbox/starred', true],
      ['/inbox', true],
      [`/inbox?record=${encodeURIComponent(mail.id)}&group=${groupOf(mail, 'gmail')}`, true],
      [
        `/inbox?record=gmail%3Agone&group=${groupOf({ id: 'gmail:gone', account_id: mail.account_id }, 'gmail')}`,
        false,
      ],
      [`/inbox?account=${encodeURIComponent(mail.account_id)}`, true],
      ['/inbox?account=no-such-account', false],
      ['/inbox/compose?draft=no-such-draft', false],
      [`/chat/conversation/${encodeURIComponent(message.account_id)}/${encodeURIComponent(guid)}`, true],
      [`/chat/conversation/${encodeURIComponent(message.account_id)}/no-such-chat`, false],
      ['/chat/draft/no-such-draft', false],
      ['/chat/new', true],
      ['/ask', true],
      ['/ask/chat-1', true],
      ['/ask/chat-gone', false],
      ['/ask/chat-1/sources/item-gone', false],
      ['/contact/contact-1', true],
      ['/contact/merged', true],
      ['/contact/contact-gone', false],
      [`/content/${encodeURIComponent(mail.id)}`, true],
      [`/content/${encodeURIComponent(retained.id)}`, true],
      [`/content/${encodeURIComponent(purged.id)}`, false],
      ['/content/gmail%3Anever', false],
      ['/content', true],
      ['/contacts/groups', true],
      ['/settings/google', true],
      ['/search?q=budget%20review&in=drive', true],
      ['/no-such-family', false],
      ['/__debug', false],
      ['/updating', false],
    ];
    for (const [href, available] of cases) expect([href, resolve(href)]).toEqual([href, available ? href : null]);
  });

  it('an account in a pending Delete is unavailable', () => {
    const mail = seedRecord(db, 'gmail', 'kept');
    db.prepare(
      "INSERT INTO source_retention_operations(operation_id,source,mode,account_ids,all_accounts,stage) VALUES('op','gmail','delete',?,0,'delete')",
    ).run(JSON.stringify([mail.account_id]));
    expect(resolve(`/content/${encodeURIComponent(mail.id)}`)).toBeNull();
    expect(resolve(`/inbox?account=${encodeURIComponent(mail.account_id)}`)).toBeNull();
    db.prepare("UPDATE source_retention_operations SET stage='complete'").run();
    expect(resolve(`/content/${encodeURIComponent(mail.id)}`)).not.toBeNull();
  });

  it('checks an Ask thread pane record and refuses a prototype key as an Inbox source', () => {
    const mail = seedRecord(db, 'gmail', 'kept');
    chat('chat-1');
    expect(resolve(`/ask/chat-1?thread=i1&threadRecord=${encodeURIComponent(mail.id)}`)).not.toBeNull();
    expect(resolve('/ask/chat-1?thread=i1&threadRecord=gmail%3Agone')).toBeNull();
    const proto = encodeURIComponent(
      JSON.stringify({ source: 'toString', accountId: mail.account_id, identity: { kind: 'record', id: mail.id } }),
    );
    setLaunchLocation(db, `/inbox?group=${proto}`, 1);
    expect(resolveLaunchLocation(db)).toEqual({ href: null, reason: 'unavailable' });
  });

  it('reports an unavailable target with a reason that names nothing', () => {
    setLaunchLocation(db, '/ask/chat-gone', 1);
    expect(resolveLaunchLocation(db)).toEqual({ href: null, reason: 'unavailable' });
    setLaunchLocation(db, '/no-such-family', 1);
    expect(resolveLaunchLocation(db)).toEqual({ href: null, reason: 'unavailable' });
  });

  it('is a page read in the reader catalog', () => {
    expect(launchReads.launchLocation.priority).toBe('page');
  });
});

describe('clearLaunchLocationNaming', () => {
  it('clears only matching account, record or chat', () => {
    const mail = seedRecord(db, 'gmail', 'kept');
    const other = seedRecord(db, 'gmail', 'other', { accountKey: 'second' });
    const message = seedRecord(db, 'imessage', 'family');
    const guid = (
      db.prepare('SELECT chat_guid FROM imessage_chats WHERE account_id=?').get(message.account_id) as {
        chat_guid: string;
      }
    ).chat_guid;
    const conversation = `/chat/conversation/${encodeURIComponent(message.account_id)}/${encodeURIComponent(guid)}`;

    setLaunchLocation(db, conversation, 1);
    clearLaunchLocationNaming(db, { accountId: mail.account_id });
    expect(saved()).toBe(conversation);
    clearLaunchLocationNaming(db, { accountId: message.account_id });
    expect(saved()).toBe(HOME_HREF);

    const reader = `/inbox?record=${encodeURIComponent(mail.id)}&group=${groupOf(mail, 'gmail')}`;
    setLaunchLocation(db, reader, 1);
    clearLaunchLocationNaming(db, { accountId: other.account_id });
    expect(saved()).toBe(reader);
    clearLaunchLocationNaming(db, { accountId: mail.account_id });
    expect(saved()).toBe(HOME_HREF);

    setLaunchLocation(db, `/content/${encodeURIComponent(mail.id)}`, 1);
    clearLaunchLocationNaming(db, { recordId: other.id });
    expect(saved()).toBe(`/content/${encodeURIComponent(mail.id)}`);
    clearLaunchLocationNaming(db, { recordId: mail.id });
    expect(saved()).toBe(HOME_HREF);

    setLaunchLocation(db, `/ask/chat-1?thread=i1&threadRecord=${encodeURIComponent(mail.id)}`, 1);
    clearLaunchLocationNaming(db, { recordId: mail.id });
    expect(saved()).toBe(HOME_HREF);
    setLaunchLocation(db, `/ask/chat-1?thread=i1&threadRecord=${encodeURIComponent(mail.id)}`, 1);
    clearLaunchLocationNaming(db, { accountId: mail.account_id });
    expect(saved()).toBe(HOME_HREF);

    setLaunchLocation(db, '/ask/chat-1?thread=x', 1);
    clearLaunchLocationNaming(db, { chatId: 'chat-10' });
    expect(saved()).toBe('/ask/chat-1?thread=x');
    clearLaunchLocationNaming(db, { chatId: 'chat-1' });
    expect(saved()).toBe(HOME_HREF);
  });

  it('does nothing without a saved location', () => {
    clearLaunchLocationNaming(db, { chatId: 'chat-1' });
    expect(saved()).toBeUndefined();
  });
});
