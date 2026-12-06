/**
 * The Contact header's one meta line (align-contact-page-with-mocks): "Relationship · Organization · Last <time>" for
 * a named Contact, and "No name yet · N name suggestions · Last <time>" for one without an approved or given name.
 * Every identifier stays under Contact details' Identities; the item count is on the conversation's All tab.
 */
import type { ContactDetail } from '../../../shared/web/types.js';
import { formatListDate } from '../lib/listDate.js';

export type MetaPart = { key: 'relationship' | 'organization' | 'unnamed' | 'suggestions' | 'last'; text: string };

export function contactMetaParts(
  contact: Partial<
    Pick<ContactDetail, 'relationship' | 'organization' | 'nameKnown' | 'lastInteractionAt' | 'lastInteractionAllDay'>
  >,
  suggestions: number | null,
  now: number,
): MetaPart[] {
  const parts: MetaPart[] = [];
  const add = (key: MetaPart['key'], text: string | null | undefined): void => {
    if (text?.trim()) parts.push({ key, text: text.trim() });
  };
  if (contact.nameKnown === false) {
    add('unnamed', 'No name yet');
    if (suggestions) add('suggestions', `${suggestions} name suggestion${suggestions === 1 ? '' : 's'}`);
  } else {
    add('relationship', contact.relationship);
    add('organization', contact.organization);
  }
  if (contact.lastInteractionAt != null)
    add('last', `Last ${formatListDate(contact.lastInteractionAt, contact.lastInteractionAllDay === true, now)}`);
  return parts;
}
