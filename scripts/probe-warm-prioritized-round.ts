/**
 * Times 1 round of the Inbox warm reads (warm-prioritized-inbox-open D5) on the REAL profile, read-only.
 *
 *   npx vite-node --script scripts/probe-warm-prioritized-round.ts
 *
 * The rules of probe-hot-reads.ts apply: the connection must refuse a write before the first read, nothing migrates
 * the profile, and the output holds read names and milliseconds only. Every round starts with an empty read memo.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { openReadOnly } from '../src/db/index';
import { listInboxConversations } from '../src/db/inbox/inboxConversations';
import { forgetReadMemos } from '../src/db/readMemo';
import type { InboxConversationRequest } from '../src/shared/web/inboxConversations';
import { liveProfileDir } from './lib/askBench';
import { assertReadOnly, standInDoneMarks, standInPriorityTables } from './probe-hot-reads';

const ROUNDS = 3;
const reads: Array<[string, InboxConversationRequest]> = [false, true].flatMap((unread) => {
  const list = unread ? 'unread' : 'all';
  return [
    [`${list}:attention`, { mode: 'prioritized', unread, bucket: 'attention', limit: 25 }],
    [`${list}:caught-up-count`, { mode: 'prioritized', unread, sort: 'newest', bucket: 'caught-up', limit: 1 }],
    [`${list}:muted-count`, { mode: 'prioritized', unread, sort: 'newest', bucket: 'muted', limit: 1 }],
    [`${list}:standard`, { mode: 'standard', unread, limit: 25 }],
  ] satisfies Array<[string, InboxConversationRequest]>;
});

const db = openReadOnly(join(liveProfileDir(homedir()), 'brief.db'), { allowOlder: true });
try {
  assertReadOnly(db);
  standInDoneMarks(db);
  // A profile older than schema 98 has no priority tables; the reads need them (as probe-hot-reads.ts does).
  standInPriorityTables(db);
  for (let round = 1; round <= ROUNDS; round += 1) {
    forgetReadMemos(db);
    const timings: Record<string, number> = {};
    const started = performance.now();
    for (const [name, request] of reads) {
      const start = performance.now();
      listInboxConversations(db, request);
      timings[name] = Math.round(performance.now() - start);
    }
    console.log(JSON.stringify({ round, totalMs: Math.round(performance.now() - started), timings }));
  }
} finally {
  db.close();
}
