import type { Db } from '../index';
import { contactName, type InboxSource, type InspectionItem } from '../../shared/web/sourceInspection';
import { mailSenders } from '../contacts/recordContacts';
import { cleanTextOrNull } from '../source/inspectionHelpers';

const PARTICIPANTS = {
  gmail: 'gmail_message_participants',
  'apple-mail': 'apple_mail_message_participants',
  'outlook-mail': 'outlook_mail_message_participants',
} as const;

/** Inbox-only labels: a stored From name is presentation, never Contact approval. */
export function withInboxEmailSenderNames(
  db: Db,
  source: InboxSource,
  rows: readonly InspectionItem[],
): InspectionItem[] {
  if (source !== 'gmail' && source !== 'apple-mail' && source !== 'outlook-mail') return [...rows];
  const senders = mailSenders(
    db,
    PARTICIPANTS[source],
    rows.map((row) => row.id),
  );
  return rows.map((row) => {
    const who = row.who;
    if (!who || who.kind !== 'person' || who.to || who.shared || contactName(who.contact)) return row;
    const sender = senders.get(row.id);
    if (!sender || sender.address.trim().toLowerCase() !== who.identity?.trim().toLowerCase()) return row;
    const name = cleanTextOrNull(sender.name)?.trim();
    return name ? { ...row, who: { ...who, name } } : row;
  });
}
