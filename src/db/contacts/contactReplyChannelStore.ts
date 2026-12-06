/**
 * The writes of `contact_reply_channels` (add-contact-ask-and-reply D148): the channel the user chose for a Contact
 * and the draft the reply box reopens there. They live apart from `contactReplyChannels.ts`, which reads the chat
 * sources, so Delete contact… can call them without an import cycle. `contactReplyChannels.ts` re-exports them.
 */
import type { Db } from '../index';
import type { ContactReplySource } from '../../shared/web/types/contacts';
import { resolveContactId } from './contactClustering';
import { linkedContactHoldersSql } from '../ask/chatContactLinkStore';

/** Choose a channel for a Contact: one row per Contact, source and account, keyed on the surviving Contact. */
export function setContactReplyChannel(
  db: Db,
  args: { contactId: string; source: ContactReplySource; accountId: string; address: string; draftRef: string | null },
  nowMs: number,
): void {
  db.prepare(
    `INSERT INTO contact_reply_channels(contact_id,source,account_id,address,draft_ref,chosen_at) VALUES(?,?,?,?,?,?)
  ON CONFLICT(contact_id,source,account_id) DO UPDATE SET address=excluded.address,draft_ref=excluded.draft_ref,chosen_at=excluded.chosen_at`,
  ).run(resolveContactId(db, args.contactId), args.source, args.accountId, args.address, args.draftRef, nowMs);
}

/**
 * Forget a channel's kept draft that is gone (sent or discarded), only while it is still the kept one. `chosen_at`
 * stays: noticing a gone draft on a page view is not choosing the channel, so the channels keep their order.
 */
export function clearContactReplyDraft(
  db: Db,
  args: { contactId: string; source: ContactReplySource; accountId: string; draftRef: string },
): void {
  db.prepare(
    'UPDATE contact_reply_channels SET draft_ref=NULL WHERE contact_id=? AND source=? AND account_id=? AND draft_ref=?',
  ).run(resolveContactId(db, args.contactId), args.source, args.accountId, args.draftRef);
}

/** Delete contact…: the choices of this Contact and of every Contact merged into it. */
export function deleteContactReplyChannels(db: Db, contactId: string): void {
  db.prepare(
    `${linkedContactHoldersSql('?')} DELETE FROM contact_reply_channels WHERE contact_id IN (SELECT id FROM holders)`,
  ).run(contactId);
}

/** An account's Delete: every Contact's choice of that account. */
export function deleteAccountReplyChannels(db: Db, accountId: string): void {
  db.prepare('DELETE FROM contact_reply_channels WHERE account_id=?').run(accountId);
}
