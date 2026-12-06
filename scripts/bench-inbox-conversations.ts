/** TEST-ONLY synthetic corpus; never opens a user profile or acquires a provider. */
import { performance } from 'node:perf_hooks';
import { open } from '../src/db';
import { seedRecord } from '../src/db/rag/testing';
import { listInboxConversations, resolveInboxConversationTarget } from '../src/db/inbox/inboxConversations';
const db = open(':memory:');
try {
  db.transaction(() => {
    for (let i = 0; i < 10000; i++) {
      const source = i < 5000 ? 'gmail' : 'imessage';
      seedRecord(db, source, 'bench-' + i, {
        edit: (p) => {
          p.timestamp = 1700000000000 + i;
          if (p.source === 'gmail') p.threadId = 'thread-' + Math.floor(i / 25);
          if (p.source === 'imessage') p.chatKey = 'chat-' + Math.floor((i - 5000) / 25);
        },
      });
    }
  })();
  const results = [];
  for (const mode of ['standard', 'prioritized'] as const) {
    const start = performance.now(),
      page = listInboxConversations(db, { mode, limit: 50 }, 1700000100000);
    if (page.rows.length !== 50 || page.conversationCount !== 400 || page.messageCount !== 10000)
      throw Error('group-count-mismatch');
    const row = page.rows[0]!;
    resolveInboxConversationTarget(db, { scope: { mode }, recordId: row.targetId }, 1700000100000);
    results.push({
      mode,
      heldRecords: 10000,
      conversations: page.conversationCount,
      messages: page.messageCount,
      pageGroups: page.rows.length,
      elapsedMs: Math.round(performance.now() - start),
    });
  }
  const plans = db
    .prepare(
      'EXPLAIN QUERY PLAN SELECT record_id FROM gmail_messages WHERE account_id=? AND thread_id=? ORDER BY coalesce(timestamp,-8640000000000001) DESC,record_id DESC LIMIT 50',
    )
    .all('account', 'thread')
    .map((row) => (row as { detail: string }).detail);
  if (!plans.some((plan) => plan.includes('gmail_thread_history'))) throw Error('thread-index-missing');
  console.log(JSON.stringify({ results, mailThreadPlan: plans }));
} finally {
  db.close();
}
