/**
 * Test-only: build a wacli.db with the captured pinned schema
 * (seeds/wacli-fixture/schema.sql) and insert rows the way wacli stores them.
 * Production code never imports this (guard test in no-fixture.test.ts).
 */
import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SCHEMA = resolve(__dirname, '../../../../seeds/wacli-fixture/schema.sql');

export interface MessageInput {
  chat: string;
  id: string;
  ts: number;
  fromMe?: boolean;
  sender?: string | null;
  senderName?: string | null;
  text?: string | null;
  quoted?: string | null;
  forwarded?: boolean;
  reactionTo?: string | null;
  emoji?: string | null;
  mediaType?: string | null;
  caption?: string | null;
  filename?: string | null;
  mime?: string | null;
  directPath?: string | null;
  mediaKey?: Buffer | null;
  fileLength?: number | null;
  mediaUnavailableAt?: number | null;
  revoked?: boolean;
  deletedForMe?: boolean;
  deletedAt?: number | null;
  deletionReason?: string | null;
  edited?: boolean;
  editedTs?: number;
  chatName?: string | null;
}

export function createWacliDb(storeDir: string): Database.Database {
  mkdirSync(storeDir, { recursive: true });
  const db = new Database(join(storeDir, 'wacli.db'));
  db.pragma('journal_mode = WAL');
  db.exec(readFileSync(SCHEMA, 'utf8'));
  return db;
}

export function addChat(db: Database.Database, jid: string, kind: string, name: string | null): void {
  db.prepare(
    'INSERT INTO chats(jid,kind,name) VALUES(?,?,?) ON CONFLICT(jid) DO UPDATE SET kind=excluded.kind,name=excluded.name',
  ).run(jid, kind, name);
}

/** `chatName` is wacli's `chats.name`, which for a group chat can hold a member's name or the JID; `groups.name` holds the subject. */
export function addGroup(
  db: Database.Database,
  jid: string,
  name: string | null,
  members: readonly string[],
  chatName: string | null = name,
): void {
  addChat(db, jid, 'group', chatName);
  db.prepare('INSERT OR REPLACE INTO groups(jid,name,updated_at) VALUES(?,?,0)').run(jid, name);
  for (const m of members)
    db.prepare('INSERT OR REPLACE INTO group_participants(group_jid,user_jid,updated_at) VALUES(?,?,0)').run(jid, m);
}

export function addContact(
  db: Database.Database,
  jid: string,
  names: { full?: string; first?: string; business?: string; push?: string },
): void {
  db.prepare(
    `INSERT OR REPLACE INTO contacts(jid,phone,push_name,full_name,first_name,business_name,updated_at) VALUES(?,?,?,?,?,?,0)`,
  ).run(
    jid,
    jid.split('@')[0] ?? null,
    names.push ?? null,
    names.full ?? null,
    names.first ?? null,
    names.business ?? null,
  );
}

export function addMessage(db: Database.Database, m: MessageInput): number {
  const r = db
    .prepare(
      `INSERT INTO messages(chat_jid,chat_name,msg_id,sender_jid,sender_name,ts,from_me,text,display_text,quoted_msg_id,is_forwarded,
    reaction_to_id,reaction_emoji,media_type,media_caption,filename,mime_type,direct_path,media_key,file_length,media_unavailable_at,
    revoked,deleted_for_me,deleted_at,deletion_reason,edited,edited_ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      m.chat,
      m.chatName ?? null,
      m.id,
      m.sender ?? null,
      m.senderName ?? null,
      m.ts,
      m.fromMe ? 1 : 0,
      m.text ?? null,
      m.text ?? null,
      m.quoted ?? null,
      m.forwarded ? 1 : 0,
      m.reactionTo ?? null,
      m.emoji ?? null,
      m.mediaType ?? null,
      m.caption ?? null,
      m.filename ?? null,
      m.mime ?? null,
      m.directPath ?? null,
      m.mediaKey ?? null,
      m.fileLength ?? null,
      m.mediaUnavailableAt ?? null,
      m.revoked ? 1 : 0,
      m.deletedForMe ? 1 : 0,
      m.deletedAt ?? null,
      m.deletionReason ?? null,
      m.edited ? 1 : 0,
      m.editedTs ?? 0,
    );
  return Number(r.lastInsertRowid);
}
