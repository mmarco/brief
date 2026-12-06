#!/usr/bin/env node
/**
 * Read-only aggregate probe of ONE Brief-owned wacli store (add-whatsapp-source).
 *
 *   npm run probe:whatsapp -- --store "<userData>/whatsapp/stores/<storeId>"
 *
 * Opens <store>/wacli.db read-only (never session.db) and prints counts only:
 * no message text, names, phone numbers or JIDs. Use it to size a real
 * account's history, placeholder rows and media before changing the reader,
 * and after a wacli upgrade. Point it only at a store Brief owns, never at
 * someone's live ~/.wacli.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const Database = createRequire(import.meta.url)('better-sqlite3');
const i = process.argv.indexOf('--store');
const store = i > 0 ? process.argv[i + 1] : undefined;
if (!store || !existsSync(join(store, 'wacli.db'))) {
  console.error('usage: npm run probe:whatsapp -- --store <Brief-owned wacli store directory>');
  process.exit(2);
}
const db = new Database(join(store, 'wacli.db'), { readonly: true, fileMustExist: true });
const one = (sql) => db.prepare(sql).get();
const all = (sql) => db.prepare(sql).all();
const year = (s) => (s ? new Date(s * 1000).toISOString().slice(0, 7) : null);
const span = one('SELECT MIN(ts) lo, MAX(ts) hi FROM messages');
const out = {
  schemaVersion: one('SELECT MAX(version) v FROM schema_migrations').v,
  chatsByKind: Object.fromEntries(all('SELECT kind, COUNT(*) n FROM chats GROUP BY kind').map((r) => [r.kind, r.n])),
  lidChats: one("SELECT COUNT(*) n FROM chats WHERE jid LIKE '%@lid'").n,
  messages: one('SELECT COUNT(*) n FROM messages').n,
  fromMe: one('SELECT COUNT(*) n FROM messages WHERE from_me=1').n,
  oldest: year(span.lo),
  newest: year(span.hi),
  byMonth: Object.fromEntries(
    all("SELECT strftime('%Y-%m', ts, 'unixepoch') m, COUNT(*) n FROM messages GROUP BY m ORDER BY m").map((r) => [
      r.m,
      r.n,
    ]),
  ),
  reactions: one("SELECT COUNT(*) n FROM messages WHERE reaction_to_id IS NOT NULL AND reaction_to_id<>''").n,
  mediaByType: Object.fromEntries(
    all("SELECT media_type t, COUNT(*) n FROM messages WHERE media_type IS NOT NULL AND media_type<>'' GROUP BY t").map(
      (r) => [r.t, r.n],
    ),
  ),
  mediaDownloadable: one(
    "SELECT COUNT(*) n FROM messages WHERE direct_path IS NOT NULL AND direct_path<>'' AND media_key IS NOT NULL",
  ).n,
  mediaOver100MiB: one('SELECT COUNT(*) n FROM messages WHERE file_length > 104857600').n,
  mediaUnavailable: one('SELECT COUNT(*) n FROM messages WHERE media_unavailable_at IS NOT NULL').n,
  placeholders: one(
    "SELECT COUNT(*) n FROM messages WHERE COALESCE(text,'')='' AND COALESCE(media_type,'')='' AND COALESCE(reaction_to_id,'')='' AND deleted_at IS NULL",
  ).n,
  deletedByReason: Object.fromEntries(
    all('SELECT deletion_reason r, COUNT(*) n FROM messages WHERE deleted_at IS NOT NULL GROUP BY r').map((r) => [
      r.r,
      r.n,
    ]),
  ),
  payloadPurges: one('SELECT COUNT(*) n FROM message_payload_purges').n,
  edited: one('SELECT COUNT(*) n FROM messages WHERE edited=1').n,
  polls: one('SELECT COUNT(*) n FROM polls').n,
  pollVotes: one('SELECT COUNT(*) n FROM poll_votes').n,
  groupParticipants: one('SELECT COUNT(*) n FROM group_participants').n,
  contacts: one('SELECT COUNT(*) n FROM contacts').n,
  statusMessages: one('SELECT COUNT(*) n FROM status_messages').n,
  callEvents: one('SELECT COUNT(*) n FROM call_events').n,
};
db.close();
console.log(JSON.stringify(out, null, 2));
