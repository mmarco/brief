/**
 * Saved Ask chats asked from a Contact's page (add-contact-ask-and-reply D146).
 *
 * `chat_contact_links` keeps the raw Contact id the chat was asked from. Every read follows
 * `contact_id_redirects`, the `contactFavoriteSql` pattern, so a merge needs no write (the merged-away id
 * redirects to the survivor) and a split needs none either (the original id stays with its remainder).
 * Deleting a chat cascades its link; Delete contact… deletes the Contact's links in its own transaction.
 * Nothing about the Contact is written into the chat's messages: the focus is read at run time (D147).
 */
import type { Db } from '../index.js';
import type { ChatSummary } from '../../shared/web/types.js';
import { stmt } from '../statements.js';
import { resolveContactId } from '../contacts/contactClustering.js';
import { CHAT_SUMMARY_SELECT, mapChatSummaryRow, type ChatSummaryDbRow } from './chats.js';
import { linkedContactHoldersSql } from './chatContactLinkStore.js';

export { deleteContactAskLinks, linkedContactHoldersSql } from './chatContactLinkStore.js';

/** Who a linked chat is about, as it is now: the current Contact, its name and its addresses, numbers and handles. */
export interface ContactFocus {
  contactId: string;
  name: string;
  identities: Array<{ kind: string; value: string }>;
}

/** Linked chats a Contact's Ask pane lists. */
const CONTACT_ASK_CHATS_LIMIT = 20;

/** The chats asked from this Contact or any Contact merged into it, newest activity first. */
export function contactAskChats(db: Db, contactId: string, limit = CONTACT_ASK_CHATS_LIMIT): ChatSummary[] {
  const rows = db
    .prepare<{ contactId: string; limit: number }, ChatSummaryDbRow>(
      `${linkedContactHoldersSql('@contactId')}
       ${CHAT_SUMMARY_SELECT}
        WHERE l.contact_id IN (SELECT id FROM holders)
        ORDER BY ch.last_active_at DESC, ch.id ASC
        LIMIT @limit`,
    )
    .all({ contactId: resolveContactId(db, contactId), limit });
  return rows.map((r) => mapChatSummaryRow(db, r));
}

/**
 * The Contact a chat is focused on, resolved now: null for an unlinked chat or a Contact that no longer exists.
 * Its identities are the email addresses, phone numbers and handles the Contact holds, shared ones included.
 */
export function contactFocusOf(db: Db, chatId: string): ContactFocus | null {
  const link = stmt(db, 'SELECT contact_id FROM chat_contact_links WHERE chat_id=?').get(chatId) as
    { contact_id: string } | undefined;
  if (!link) return null;
  const contactId = resolveContactId(db, link.contact_id);
  const contact = stmt(db, 'SELECT display_name FROM contacts WHERE id=?').get(contactId) as
    { display_name: string } | undefined;
  if (!contact) return null;
  const identities = stmt(
    db,
    `SELECT identity_kind AS kind, identity_value AS value FROM contact_identity_holders
  WHERE contact_id=? AND identity_kind IN ('email','phone','handle') ORDER BY identity_kind, identity_value`,
  ).all(contactId) as Array<{ kind: string; value: string }>;
  return { contactId, name: contact.display_name, identities };
}
