/**
 * Brief's one definition of a sent record (prioritized-attention-by-turn D3): the rule the Sent tab of Drafts & Sent
 * lists by (inboxOutbox.ts) and the turn test answers by (inboxAttention.ts). A leaf: it reads the chat adapters' SQL
 * facts only, never the Chat reader modules, which import the attention reads.
 */
import type { InboxSource } from '../../shared/web/sourceInspection';
import { CHAT_ADAPTERS } from '../chat/adapters/inboxFacts';

/**
 * The Sent rule for record alias `alias`. Apple Mail binds `@attentionMailSent` to a JSON array of the account's Sent
 * mailbox keys (appleMailRoleMailboxKeys). A draft is never sent. The alias is spliced into SQL, so it must be a plain
 * lower-case identifier.
 */
export function sentWhereSql(source: InboxSource, alias: string): string {
  if (!/^[a-z_]\w*$/.test(alias)) throw new Error('invalid-sql-alias');
  if (source === 'gmail') return `${alias}.provider_sent=1`;
  if (source === 'outlook-mail') return `${alias}.provider_sent=1 AND ${alias}.held=1`;
  if (source === 'apple-mail') return `${alias}.mailbox_key IN (SELECT value FROM json_each(@attentionMailSent))`;
  return CHAT_ADAPTERS[source].outgoingWhere.replace(/\bm\./g, `${alias}.`);
}
