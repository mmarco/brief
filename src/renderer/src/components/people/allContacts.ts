/** The text of People › All contacts rows (restructure-people-three-tabs). Levels are shown here, never changed. */
import { ATTENTION_LABELS, type ContactAttention } from '../../../../shared/web/attention';
import type { LevelSource } from '../../../../shared/web/contactManagement';
import type { ContactSummary } from '../../../../shared/web/types';
import { peopleHref, type PeopleFocus } from '../../pages/peopleLocation.js';

/** The set a level comes from, in the user's words. */
export function attentionSourceName(source: LevelSource): string {
  switch (source.kind) {
    case 'group':
      return source.name;
    case 'favorites':
      return 'Favorites';
    case 'everyone':
      return 'Everyone else';
    case 'services':
      return 'Services';
    case 'unknown':
      return 'Unknown senders';
    case 'personal':
      return 'a personal choice';
  }
}

/** The first word of a name; an address, number or handle stays whole. */
export function firstNameOf(displayName: string): string {
  const name = displayName.trim();
  if (!name) return 'this person';
  if (/[@+\d]/.test(name)) return name;
  return name.split(/\s+/)[0]!;
}

/** "Always · from Favorites", or "Never · set for Tom" for a personal choice. */
export function attentionCellText(
  attention: ContactAttention,
  displayName: string,
): { text: string; explicit: boolean } {
  const level = ATTENTION_LABELS[attention.level];
  return attention.explicit
    ? { text: `${level} · set for ${firstNameOf(displayName)}`, explicit: true }
    : { text: `${level} · from ${attentionSourceName(attention.source)}`, explicit: false };
}

/** The facts line under a name: relationship, identities, items and Groups. */
export function personFacts(person: ContactSummary): string {
  const count = (n: number, one: string, many: string): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  return [
    person.status === 'unknown' ? 'Unknown sender' : person.kind === 'service' ? 'Service' : null,
    person.relationship || null,
    person.identityCount === undefined ? null : count(person.identityCount, 'identity', 'identities'),
    count(person.contentCount, 'item', 'items'),
    person.groups?.length ? person.groups.map((group) => group.name).join(', ') : 'No group',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function manageAttentionHref(focus: PeopleFocus): string {
  return peopleHref({ tab: 'attention', focus });
}
