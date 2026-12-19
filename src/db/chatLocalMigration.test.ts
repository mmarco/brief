import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  open,
  ProfileTooNewError,
  readProfileVersion,
} from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
import { createChatWithFirstTurn, getChat } from './ask/chats';
import { getChatNavigation } from './chat/chatLocalState';

const dirs: string[] = [];
/**
 * A saved Ask chat as stored. The old profile is compared by its rows, not by `getChat`: current reads assume the
 * current schema (a source's eligibility guard can name a table a 061 profile does not have yet, as 072's does).
 */
const askRows = (db: ReturnType<typeof open>) =>
  Object.fromEntries(
    ['chats', 'chat_messages', 'chat_context_items', 'chat_tool_calls'].map((t) => [
      t,
      db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all(),
    ]),
  );
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
it('upgrades a previous owned profile without changing source, Ask, enabled accounts or read choices; reopens idempotently', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-chat-migration-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  const old = openAt(path, 61);
  const record = seedRecord(old, 'imessage', 'm');
  const ask = createChatWithFirstTurn(old, { question: 'Across all sources?' }, 10);
  old.prepare('INSERT INTO record_read_state(record_id,read,updated_at) VALUES(?,0,11)').run(record.id);
  const sourceBefore = old.prepare('SELECT * FROM imessage_messages').all();
  const connections = old.prepare('SELECT * FROM source_connections').all();
  const askBefore = askRows(old);
  expect(applyMigrations(old, MIGRATIONS)).toEqual([
    62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90,
    91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115,
    116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
  ]);
  expect(old.prepare('SELECT * FROM imessage_messages').all()).toEqual(sourceBefore);
  // Migration 107 adds last_committed_at, null for a connection that has committed no page since.
  expect(old.prepare('SELECT * FROM source_connections').all()).toEqual(
    connections.map((row) => ({ ...(row as object), last_committed_at: null })),
  );
  expect(askRows(old)).toEqual({
    ...askBefore,
    chat_messages: askBefore.chat_messages?.map((row) => ({ ...(row as object), contact_mention: null })),
  });
  expect(getChat(old, ask.chatId)?.chat.id).toBe(ask.chatId);
  expect(old.prepare('SELECT read,updated_at,choice_revision FROM record_read_state').get()).toEqual({
    read: 0,
    updated_at: 11,
    choice_revision: 0,
  });
  expect(getChatNavigation(old)).toEqual({
    mode: 'brief',
    sources: ['slack', 'teams', 'whatsapp', 'imessage'],
    accountIds: [],
    hiddenAccountIds: [],
  });
  expect(old.prepare('SELECT count(*) FROM chat_drafts').pluck().get()).toBe(0);
  expect(old.pragma('foreign_key_check')).toEqual([]);
  old.close();
  expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION); // An older build's immutable version guard sees this as newer than 61.
  const reopened = open(path);
  expect(applyMigrations(reopened, MIGRATIONS)).toEqual([]);
  reopened.close();
  const future = open(path);
  future.prepare('INSERT INTO schema_migrations VALUES(?,0)').run(LATEST_SCHEMA_VERSION + 1);
  future.close();
  expect(() => open(path)).toThrow(ProfileTooNewError);
});
it('creates empty local tables on fresh profiles and keeps cleanup after account cascades', () => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, 'imessage', 'm');
    const account = record.account_id;
    db.prepare("INSERT INTO chat_drafts VALUES('d',?,'imessage',NULL,NULL,'body',1,0,1,1)").run(account);
    db.prepare("INSERT INTO chat_draft_recipients VALUES('d',0,'+15555550100','phone','Person',NULL)").run();
    const file = 'a'.repeat(64);
    db.prepare(
      "INSERT INTO chat_draft_files VALUES(?,'d',?,'report.txt',3,'digest','drafts/report.txt',0,'ready',NULL,1,2)",
    ).run(file, account);
    db.prepare("INSERT INTO chat_draft_file_jobs VALUES(?,'writing','drafts/temp',NULL,NULL,1,3)").run(file);
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(account);
    expect(db.prepare('SELECT count(*) FROM chat_drafts').pluck().get()).toBe(0);
    expect(db.prepare('SELECT count(*) FROM chat_draft_recipients').pluck().get()).toBe(0);
    expect(db.prepare('SELECT count(*) FROM chat_draft_file_jobs').pluck().get()).toBe(0);
    expect(
      db.prepare('SELECT relative_path,expected_inode FROM chat_draft_file_cleanup ORDER BY relative_path').all(),
    ).toEqual([
      { relative_path: 'drafts/report.txt', expected_inode: 2 },
      { relative_path: 'drafts/temp', expected_inode: 3 },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
