/**
 * The statements of `chat_contact_links` that need nothing of a chat (add-contact-ask-and-reply D146): the
 * redirect walk every read uses, and the delete Delete contact… runs. They live apart from `chatContactLinks.ts`,
 * which reads chat rows through `chats.ts`, so the Contacts modules can call them without an import cycle.
 * `chatContactLinks.ts` re-exports both.
 */
import type { Db } from '../index.js';

/**
 * `holders(id)`: the Contact `contactIdSql` names and every id that redirects to it, through any number of
 * merges (the `contactFavoriteSql` pattern). Prefix a statement that reads `holders`.
 */
export function linkedContactHoldersSql(contactIdSql: string): string {
  return `WITH RECURSIVE holders(id) AS (SELECT ${contactIdSql} UNION SELECT r.old_contact_id FROM contact_id_redirects r JOIN holders h ON r.contact_id=h.id)`;
}

/** Delete contact…: the links of this Contact and of every Contact merged into it. The chats stay. */
export function deleteContactAskLinks(db: Db, contactId: string): void {
  db.prepare(
    `${linkedContactHoldersSql('?')} DELETE FROM chat_contact_links WHERE contact_id IN (SELECT id FROM holders)`,
  ).run(contactId);
}
