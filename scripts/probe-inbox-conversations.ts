/** Aggregates only, on the owned snapshot prepared for this change. Never the normal profile. */
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, basename, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { open } from '../src/db';
import { listInboxConversations, resolveInboxConversationTarget } from '../src/db/inbox/inboxConversations';
import { readInboxEmailHistory } from '../src/db/inbox/inboxEmailThreads';
import { readInboxChatHistory } from '../src/db/inbox/inboxChatHistory';
import { INBOX_FEED_SOURCES } from '../src/shared/web/sourceInspection';
const profile = process.env.BRIEF_INBOX_OWNED_PROFILE;
if (
  !profile ||
  !realpathSync(profile).startsWith(realpathSync(tmpdir()) + sep) ||
  !basename(profile).startsWith('brief-inbox-conversations-')
)
  throw new Error('owned-snapshot-required');
const summary = JSON.parse(readFileSync(join(profile, 'snapshot-summary.json'), 'utf8')) as {
  quick_check: string;
  foreign_key_violations: number;
};
if (summary.quick_check !== 'ok' || summary.foreign_key_violations !== 0)
  throw new Error('snapshot-consistency-required');
const db = open(join(profile, 'brief.db'));
try {
  const results = [];
  for (const mode of ['standard', 'prioritized'] as const)
    for (const source of INBOX_FEED_SOURCES) {
      const started = performance.now(),
        page = listInboxConversations(db, { source, mode, limit: 50 });
      if (page.rows.length > 50) throw new Error('unbounded-group-page');
      const row = page.rows[0];
      let historyMessages: number | null = null;
      if (row) {
        const target = resolveInboxConversationTarget(db, { scope: { source, mode }, recordId: row.targetId });
        if (!target) throw new Error('target-unavailable');
        const request = { scope: { source, mode }, recordId: target.recordId, limit: 50 };
        historyMessages =
          source === 'gmail' || source === 'apple-mail'
            ? readInboxEmailHistory(db, request).rows.length
            : readInboxChatHistory(db, request).history.messages.length;
        if (historyMessages > 50) throw new Error('unbounded-history');
      }
      results.push({
        source,
        mode,
        groups: page.conversationCount,
        messages: page.messageCount,
        pageGroups: page.rows.length,
        historyMessages,
        elapsedMs: Math.round(performance.now() - started),
      });
    }
  writeFileSync(join(profile, 'inbox-query-evidence.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
} finally {
  db.close();
}
