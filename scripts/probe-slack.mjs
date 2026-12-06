#!/usr/bin/env node
/**
 * Read-only aggregate probe of ONE Brief-owned slacrawl store (add-slack-source).
 *
 *   npm run probe:slack -- --store "<userData>/slack/stores/<storeId>"
 *
 * Opens <store>/slacrawl.db read-only and prints counts only: no message text,
 * names, user or conversation ids, emails or file names. Use it to size a real
 * workspace's import before changing the reader, and after a fork upgrade.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const Database = createRequire(import.meta.url)('better-sqlite3');
const i = process.argv.indexOf('--store');
const store = i > 0 ? process.argv[i + 1] : undefined;
if (!store || !existsSync(join(store, 'slacrawl.db'))) {
  console.error('usage: npm run probe:slack -- --store <Brief-owned slacrawl store directory>');
  process.exit(2);
}
const db = new Database(join(store, 'slacrawl.db'), { readonly: true, fileMustExist: true });
const one = (sql) => db.prepare(sql).get();
const all = (sql) => db.prepare(sql).all();
const month = (ts) => (ts ? new Date(Number(String(ts).split('.')[0]) * 1000).toISOString().slice(0, 7) : null);
const span = one('SELECT MIN(ts) lo, MAX(ts) hi FROM messages');
const counts = (sql) => Object.fromEntries(all(sql).map((r) => [r.k, r.n]));
const out = {
  schemaVersion: db.pragma('user_version', { simple: true }),
  extVersion: one('SELECT version v FROM brief_ext WHERE id=1')?.v ?? null,
  catalogByKind: counts('SELECT kind k, COUNT(*) n FROM brief_catalog GROUP BY kind'),
  starred: one('SELECT COUNT(*) n FROM brief_catalog WHERE starred=1').n,
  muted: one('SELECT COUNT(*) n FROM brief_catalog WHERE muted=1').n,
  sections: one('SELECT COUNT(*) n FROM brief_sections').n,
  vipUsers: (() => {
    try {
      return JSON.parse(one("SELECT value v FROM brief_prefs WHERE key='vip_users'")?.v ?? '[]').length;
    } catch {
      return null;
    }
  })(),
  countsByKind: counts('SELECT kind k, COUNT(*) n FROM brief_counts GROUP BY kind'),
  unreadConversations: one('SELECT COUNT(*) n FROM brief_counts WHERE has_unreads=1').n,
  suggestions: one('SELECT COUNT(*) n FROM brief_suggestions').n,
  conversationsWalked: counts('SELECT kind k, COUNT(*) n FROM channels GROUP BY kind'),
  messages: one('SELECT COUNT(*) n FROM messages').n,
  oldest: month(span.lo),
  newest: month(span.hi),
  byMonth: Object.fromEntries(
    all(
      "SELECT strftime('%Y-%m', CAST(substr(ts,1,instr(ts,'.')-1) AS INTEGER), 'unixepoch') m, COUNT(*) n FROM messages GROUP BY m ORDER BY m",
    ).map((r) => [r.m, r.n]),
  ),
  threadReplies: one("SELECT COUNT(*) n FROM messages WHERE COALESCE(thread_ts,'')<>'' AND thread_ts<>ts").n,
  threadParents: one('SELECT COUNT(*) n FROM messages WHERE reply_count>0').n,
  subscribedThreads: one(
    "SELECT COUNT(*) n FROM messages WHERE json_valid(raw_json) AND json_extract(raw_json,'$.subscribed')=1",
  ).n,
  edited: one("SELECT COUNT(*) n FROM messages WHERE COALESCE(edited_ts,'')<>''").n,
  deleted: one("SELECT COUNT(*) n FROM messages WHERE COALESCE(deleted_ts,'')<>''").n,
  subtypes: counts("SELECT COALESCE(NULLIF(subtype,''),'(none)') k, COUNT(*) n FROM messages GROUP BY k"),
  userMentions: one("SELECT COUNT(*) n FROM message_mentions WHERE mention_type='user'").n,
  files: one('SELECT COUNT(*) n FROM message_files').n,
  filesByMode: counts("SELECT COALESCE(NULLIF(mode,''),'(none)') k, COUNT(*) n FROM message_files GROUP BY k"),
  fileBytes: one('SELECT COALESCE(SUM(size),0) n FROM message_files').n,
  users: one('SELECT COUNT(*) n FROM users').n,
  usersWithEmail: one(
    "SELECT COUNT(*) n FROM users WHERE json_valid(raw_json) AND COALESCE(json_extract(raw_json,'$.profile.email'),'')<>''",
  ).n,
  usersWithPhone: one(
    "SELECT COUNT(*) n FROM users WHERE json_valid(raw_json) AND COALESCE(json_extract(raw_json,'$.profile.phone'),'')<>''",
  ).n,
  bots: one('SELECT COUNT(*) n FROM users WHERE is_bot=1').n,
  deactivated: one('SELECT COUNT(*) n FROM users WHERE is_deleted=1').n,
};
db.close();
console.log(JSON.stringify(out, null, 2));
