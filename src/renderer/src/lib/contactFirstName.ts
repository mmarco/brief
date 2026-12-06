import type { ContactDetail } from '../../../shared/web/types.js';

/**
 * The name a Contact's page addresses (the rail's Ask pane and its label, the reply box): the first word of a known
 * name, else the whole title (an address).
 */
export function contactFirstName(contact: Pick<ContactDetail, 'displayName' | 'nameKnown'>): string {
  const name = contact.displayName.trim();
  return contact.nameKnown === false ? name : (name.split(/\s+/)[0] ?? name);
}

/** The rail's Ask heading and label: "Ask about Jonas", or "Ask about this contact" without an approved name. */
export function contactAskHeading(contact: Pick<ContactDetail, 'displayName' | 'nameKnown'>): string {
  return contact.nameKnown === false ? 'Ask about this contact' : `Ask about ${contactFirstName(contact)}`;
}
