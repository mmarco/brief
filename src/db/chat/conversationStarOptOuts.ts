/**
 * The read side of the conversation star opt-out (unify-inbox-stars D3, migration 097). It lives apart from
 * chatLocalState.ts so the Inbox star reads (inbox/inboxStarEvidence.ts, inbox/attentionSourceFacts.ts) can use it
 * without importing the Chat adapters. chatLocalState.ts owns the write (`setConversationStarOptOut`).
 */
import type { InboxSource } from '../../shared/web/sourceInspection';

/**
 * The SQL test for an active conversation star opt-out, keyed by account (two accounts can hold one Slack id).
 * `accountExpr` and `conversationExpr` are trusted SQL expressions (columns or `?`). A source without conversation-level
 * source stars has no opt-out: `'0'`.
 */
export function conversationStarOptOutSql(source: InboxSource, accountExpr: string, conversationExpr: string): string {
  if (source !== 'slack') return '0';
  return `EXISTS(SELECT 1 FROM conversation_star_opt_outs cso WHERE cso.account_id=${accountExpr}
    AND cso.source='slack' AND cso.conversation_id=${conversationExpr})`;
}
