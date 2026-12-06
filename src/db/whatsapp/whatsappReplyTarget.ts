import type { Db } from '../index';
import { stmt } from '../statements';
import type { WhatsappQuoteRef } from '../../shared/web/whatsappSend';
import type { ReactionReason } from '../../shared/web/messageReactions';

/** The helper's target of a reaction: the chat, the message and, in a group chat, its sender. */
export interface WhatsappReactionTarget {
  accountId: string;
  chatJid: string;
  messageId: string;
  /** The bare sender JID in a group chat (the linked JID for the user's own message); null in a direct chat. */
  senderJid: string | null;
}

const REACTION_TARGET_SQL = `SELECT r.account_id accountId,m.chat_jid chatJid,m.message_id messageId,p.jid senderJid,
    p.is_self senderSelf,c.enabled enabled,c.phase phase,s.link_state linkState,s.own_jid ownJid
  FROM source_records r JOIN whatsapp_messages m ON m.record_id=r.id
  JOIN source_connections c ON c.account_id=r.account_id
  LEFT JOIN whatsapp_message_participants p ON p.record_id=m.record_id AND p.role='sender'
  LEFT JOIN whatsapp_stores s ON s.account_id=r.account_id
  WHERE r.id=? AND r.kind='whatsapp' AND r.state='live' AND m.deleted_at IS NULL
  LIMIT 2`;

/**
 * The target of a reaction (add-emoji-reactions-and-picker D4), from source evidence only, as a quote's is: a live
 * record with its message row, not deleted at the source, of an enabled, idle, linked account. A missing or deleted
 * message gives `target-unavailable`; an account that cannot send gives `account-unavailable`. Two indexed reads.
 */
export function prepareWhatsappReaction(
  db: Db,
  recordId: string,
): WhatsappReactionTarget | { refused: ReactionReason } {
  // Main reads this for every live message of a reader page, so the statement is prepared once per connection.
  const row = stmt(db, REACTION_TARGET_SQL).all(recordId) as Array<{
    accountId: string;
    chatJid: string;
    messageId: string;
    senderJid: string | null;
    senderSelf: number | null;
    enabled: number;
    phase: string;
    linkState: string | null;
    ownJid: string | null;
  }>;
  const held = row.length === 1 ? row[0] : undefined;
  if (!held) return { refused: 'target-unavailable' };
  if (held.enabled !== 1 || held.phase !== 'idle' || held.linkState !== 'linked' || !held.ownJid)
    return { refused: 'account-unavailable' };
  const group = held.chatJid.endsWith('@g.us');
  const senderJid = !group ? null : held.senderSelf === 1 ? held.ownJid : held.senderJid;
  if (group && !senderJid) return { refused: 'target-unavailable' };
  return { accountId: held.accountId, chatJid: held.chatJid, messageId: held.messageId, senderJid };
}

/** A quote is source evidence, never a preview or a renderer-supplied native ID. */
export function prepareWhatsappQuote(db: Db, recordId: string): WhatsappQuoteRef {
  const row = db
    .prepare(
      `
    SELECT r.account_id accountId,r.revision recordRevision,m.chat_jid chatJid,
      m.message_id messageId,p.jid senderJid
    FROM source_records r JOIN whatsapp_messages m ON m.record_id=r.id
    JOIN whatsapp_message_participants p ON p.record_id=m.record_id AND p.role='sender'
    JOIN source_connections c ON c.account_id=r.account_id
    WHERE r.id=? AND r.kind='whatsapp' AND r.state='live' AND m.deleted_at IS NULL
      AND c.phase NOT IN ('deleting','cleanup-pending')
    LIMIT 2
  `,
    )
    .all(recordId) as Array<{
    accountId: string;
    recordRevision: number;
    chatJid: string;
    messageId: string;
    senderJid: string;
  }>;
  if (row.length !== 1 || !row[0]?.senderJid) throw new Error('whatsapp-quote-unavailable');
  return { ...row[0], recordId };
}

export function validateWhatsappQuote(
  db: Db,
  quote: WhatsappQuoteRef,
  accountId: string,
  chatJid: string,
): WhatsappQuoteRef {
  if (quote.accountId !== accountId || quote.chatJid !== chatJid) throw new Error('whatsapp-quote-changed');
  const held = prepareWhatsappQuote(db, quote.recordId);
  if (
    held.accountId !== quote.accountId ||
    held.chatJid !== quote.chatJid ||
    held.messageId !== quote.messageId ||
    held.senderJid !== quote.senderJid ||
    held.recordRevision !== quote.recordRevision
  )
    throw new Error('whatsapp-quote-changed');
  return held;
}
