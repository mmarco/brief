/**
 * Which source records supplied a Contact-facing value Ask sends (retain-deleted-source-records, design Decision 4):
 * a Contact's official name or address is owned by the source cards that supply it, a name suggestion by the
 * records it was observed in. A name the user gave, and an address no card supplies, stay the Contact's own. Ask's
 * evidence capture binds a sent value to these owners, so Delete from Brief of any owner removes it from saved
 * results (src/db/ask/sourceEvidence.ts).
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import type { ContactRecognition, NameSuggestion } from '../../shared/web/contactRecognition';
import { foldTokens } from './contactIdentityNames';
import { importedGroupParts } from './contactImportedGroups';

/** The Contact's current source cards. */
function cardsOf(db: Db, contactId: string): Array<{ record_id: string; projected_name: string }> {
  return stmt(
    db,
    'SELECT record_id,projected_name FROM contact_source_cards WHERE contact_id=? ORDER BY record_id',
  ).all(contactId) as Array<{ record_id: string; projected_name: string }>;
}

/** The Contact's cards that list this address (kind and normalized value); none: it is not a card's fact. */
export function cardOwnersOfIdentity(db: Db, contactId: string, kind: string, value: string): string[] {
  return (
    stmt(
      db,
      `SELECT DISTINCT i.card_record_id id FROM contact_card_identifiers i
       JOIN contact_source_cards c ON c.record_id=i.card_record_id
       WHERE i.kind=? AND i.normalized_value=? AND c.contact_id=? ORDER BY i.card_record_id`,
    ).all(kind, value, contactId) as Array<{ id: string }>
  ).map((r) => r.id);
}

/**
 * The cards behind the Contact's official name (`officialContactDisplayName`): for a card-profile name, the cards
 * projecting that name (every card when none does exactly); for a name taken from an address, the cards that list
 * that address. A name the user gave has no source owner.
 */
export function contactNameOwners(
  db: Db,
  contactId: string,
  displayName: string,
  recognition: ContactRecognition | undefined,
): string[] {
  if (recognition?.nameKnown) {
    if (recognition.officialNameSource !== 'profile') return [];
    const cards = cardsOf(db, contactId);
    const naming = cards.filter((c) => c.projected_name === displayName);
    return (naming.length ? naming : cards).map((c) => c.record_id);
  }
  // The address officialContactDisplayName titles an unnamed Contact with.
  const identifier = stmt(
    db,
    `SELECT identity_kind,identity_value FROM contact_identity_holders WHERE contact_id=?
     AND identity_kind IN ('email','phone','handle')
     ORDER BY CASE identity_kind WHEN 'email' THEN 0 WHEN 'phone' THEN 1 ELSE 2 END,identity_value LIMIT 1`,
  ).get(contactId) as { identity_kind: string; identity_value: string } | undefined;
  return identifier ? cardOwnersOfIdentity(db, contactId, identifier.identity_kind, identifier.identity_value) : [];
}

/** Every record a name suggestion was observed in (its whole evidence, not only the three it shows). */
export function nameSuggestionOwners(db: Db, suggestion: NameSuggestion): string[] {
  const ids = (
    stmt(
      db,
      `SELECT DISTINCT record_id FROM contact_name_suggestion_evidence
       WHERE identity_kind=? AND identity_value=? AND name_key=? ORDER BY record_id`,
    ).all(suggestion.identity.kind, suggestion.identity.value, foldTokens(suggestion.name).join(' ')) as Array<{
      record_id: string;
    }>
  ).map((r) => r.record_id);
  return [...new Set([...suggestion.evidence.map((e) => e.recordId), ...ids])];
}

/**
 * The source cards behind an imported (Apple or Google) Group's name as it reaches this Contact: the Contact's member
 * cards in that Group. A Brief Group the user made is the user's own: no source owner.
 */
export function importedGroupCardOwners(db: Db, contactId: string, groupId: string): string[] {
  const parts = importedGroupParts(groupId);
  if (!parts) return [];
  return (
    stmt(
      db,
      `SELECT DISTINCT card.record_id id FROM contact_imported_groups g
       JOIN contact_imported_group_members m ON m.account_id=g.account_id AND m.native_group_id=g.native_group_id
       JOIN source_records r ON r.account_id=m.account_id AND r.native_key=m.native_contact_key
       JOIN contact_source_cards card ON card.record_id=r.id
       JOIN contact_identity_holders h ON h.identity_kind='card' AND h.identity_value=card.record_id
       WHERE g.source=? AND g.account_key=? AND g.native_group_id=? AND h.contact_id=? ORDER BY card.record_id`,
    ).all(parts.source, parts.accountKey, parts.nativeGroupId, contactId) as Array<{ id: string }>
  ).map((r) => r.id);
}

/** The records an unapproved name a query matched was observed in (the Contact's suggestions with that name). */
export function matchedNameOwners(db: Db, suggestions: readonly NameSuggestion[], name: string): string[] {
  const key = foldTokens(name).join(' ');
  return [
    ...new Set(
      suggestions.filter((s) => foldTokens(s.name).join(' ') === key).flatMap((s) => nameSuggestionOwners(db, s)),
    ),
  ];
}
