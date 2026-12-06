import type { Db } from '../../db/index.js';
import { contactMentionId, contactMentionIdentity } from '../../db/ask/contactMentionEvidence.js';

const UNAVAILABLE = 'The selected Contact is unavailable. Remove it or choose another Contact.';

export function requireMentionContact(db: Db, requested: string): string {
  const contactId = contactMentionId(db, requested);
  if (!contactId) throw new Error(UNAVAILABLE);
  return contactId;
}

export function contactMentionText(db: Db, requested: string, resolved: string): string {
  const identity = contactMentionIdentity(db, requested);
  if (!identity) throw new Error(UNAVAILABLE);
  if (identity.contactId !== resolved) throw new Error('The selected Contact changed. Send the question again.');
  return `<contact_mention>\n${JSON.stringify(identity).replace(/</g, '\\u003c')}\n</contact_mention>`;
}
