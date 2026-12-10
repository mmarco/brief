/**
 * The set-aside reads of Slack (make-source-imports-resilient D8, task 9.3). Slack keeps the conversations and threads
 * that it refused, or that failed in a walk, in their own columns (`failed_at`, `failure_code`, `failure_count`, with
 * the backoff of `slackRefusalBackoffMs`), and not in the shared table. This adapter reads those columns, so that
 * Settings counts and lists them with the others. The messages that Slack sets aside are in the shared table, and the
 * shared reads add them (`sourceSetAsideReads.ts`).
 *
 * Only a chosen conversation that Slack still shows counts: Brief does not import the others. A refused thread counts
 * as a `thread`. Slack keeps the time of the last failure only, so that time is the list's first failure. A Slack code
 * of a refusal is not a code of Brief: its reason is `slack-forbidden`.
 */
import type { SetAsideEntry, SetAsideKind } from '../../shared/web/setAsideKinds';
import { failureScope, isFailureCode } from '../../shared/web/sourceFailureCodes';
import type { Db } from '../index';
import { stmt } from '../statements';
import { slackRefusalBackoffMs } from './slackConversations';

interface FailedRow {
  failed_at: number;
  failure_code: string | null;
  failure_count: number | null;
}

const CONVERSATIONS_SQL = `SELECT failed_at,failure_code,failure_count FROM slack_conversations
  WHERE account_id=? AND selected=1 AND unavailable_at IS NULL AND failed_at IS NOT NULL
  ORDER BY failed_at,conversation_id`;

// A thread whose refusals the user reset keeps `failed_at` with no count (`resetSlackRefusals`): it is due, not aside.
const THREADS_SQL = `SELECT t.failed_at,t.failure_code,t.failure_count FROM slack_threads t
  JOIN slack_conversations c ON c.account_id=t.account_id AND c.conversation_id=t.conversation_id
  WHERE t.account_id=? AND t.failed_at IS NOT NULL AND t.failure_count IS NOT NULL
    AND c.selected=1 AND c.unavailable_at IS NULL
  ORDER BY t.failed_at,t.conversation_id,t.thread_ts`;

/** The reason of a row: Brief's item code, or `slack-forbidden` for a Slack code. */
function reasonOf(code: string | null): string {
  return code !== null && isFailureCode(code) && failureScope(code) === 'item' ? code : 'slack-forbidden';
}

function entry(kind: SetAsideKind, row: FailedRow): SetAsideEntry {
  return {
    kind,
    reasonCode: reasonOf(row.failure_code),
    firstFailedAt: row.failed_at,
    nextTryAt: row.failed_at + slackRefusalBackoffMs(row.failure_count ?? 1),
  };
}

function rows(db: Db, accountId: string): { conversations: FailedRow[]; threads: FailedRow[] } {
  return {
    conversations: stmt(db, CONVERSATIONS_SQL).all(accountId) as FailedRow[],
    threads: stmt(db, THREADS_SQL).all(accountId) as FailedRow[],
  };
}

export const slackSetAside = {
  counts(db: Db, accountId: string): Partial<Record<SetAsideKind, number>> {
    const { conversations, threads } = rows(db, accountId);
    return {
      ...(conversations.length ? { conversation: conversations.length } : {}),
      ...(threads.length ? { thread: threads.length } : {}),
    };
  },
  list(db: Db, accountId: string): SetAsideEntry[] {
    const { conversations, threads } = rows(db, accountId);
    return [
      ...conversations.map((row) => entry('conversation', row)),
      ...threads.map((row) => entry('thread', row)),
    ].sort((a, b) => a.firstFailedAt - b.firstFailedAt);
  },
};
