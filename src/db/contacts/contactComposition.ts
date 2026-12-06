/**
 * What a Contact is made of, and why (canonical-contact-dedup).
 *
 * This is the read behind the Contact page's Identities panel: every identity
 * the Contact gathers, the rule that attached it and to what, where it came
 * from, and the decisions the user has made about it. Nothing is recomputed
 * here — the clustering pass already recorded the reason, so the page and a
 * later rebuild always tell the same story.
 */
import type { Db } from '../index';
import type { ContactKind } from '../../shared/web/types';
import type {
  AttachRule,
  ContactComposition,
  ContactIdentityView,
  EntityReason,
  IdentitySighting,
} from '../../shared/web/contactComposition';
import { resolveContactId } from './contactClustering';
import { fallbackTitle, type IdentityKey } from './contactIdentityNames';
import { listContactDecisions } from './contactDecisions';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { contactKindSql } from './contactEntityKind';
import { contactCardViews } from './contactCardFields';
import { sharedIdentity } from './contactRelations';
import { hasContactManagement } from './contactIdentities';
import type { IdentityOrigin } from '../../shared/web/contactManagement';
import type { SharedIdentity } from '../../shared/web/types';

export type { ContactComposition, ContactIdentityView };

/**
 * How an identity came to the Contact, in the user's terms: shared with
 * others, attached by the user (contact_shares), on one of its cards, or
 * matched by Brief's rules.
 */
function placementOf(
  db: Db,
  contactId: string,
  row: Row,
): { origin: IdentityOrigin; placedByUser: boolean; shared: SharedIdentity | null } {
  if (row.identity_kind === 'card') return { origin: 'card', placedByUser: false, shared: null };
  // As Reset reads it (RULES_PLACED): a placement this Contact holds, not any placement of the identity.
  const placedByUser =
    hasContactManagement(db) &&
    !!db
      .prepare(
        `SELECT 1 FROM contact_shares s JOIN contact_identities h ON h.identity_kind=s.holder_kind AND h.identity_value=s.holder_value
  WHERE s.identity_kind=? AND s.identity_value=? AND h.contact_id=?`,
      )
      .get(row.identity_kind, row.identity_value, contactId);
  const shared = sharedIdentity(db, { kind: row.identity_kind, value: row.identity_value });
  if (shared)
    return {
      origin: 'shared',
      placedByUser,
      shared: { label: shared.label, holders: shared.holders.filter((h) => h.id !== contactId) },
    };
  if (
    hasContactManagement(db) &&
    db
      .prepare('SELECT 1 FROM contact_shares WHERE identity_kind=? AND identity_value=?')
      .get(row.identity_kind, row.identity_value)
  )
    return { origin: 'attached', placedByUser, shared: null };
  return { origin: row.attached_rule === 'same-card' ? 'card' : 'matched', placedByUser, shared: null };
}

interface Row {
  identity_kind: IdentityKey['kind'];
  identity_value: string;
  display_name: string | null;
  entity_kind: ContactKind;
  entity_reason: EntityReason;
  attached_rule: AttachRule;
  attached_to_kind: IdentityKey['kind'] | null;
  attached_to_value: string | null;
  sources: string | null;
  records: number;
}

/**
 * Where each identity of the Contact appears, per source account: the records
 * it takes part in there, and the cards of this Contact that list it or are it.
 * A card another Contact holds is left out, so a shared number never brings
 * someone else's card onto this page. Two grouped reads for the whole Contact.
 */
function identitySightings(db: Db, contactId: string): Map<string, IdentitySighting[]> {
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const held =
    "(SELECT 1 FROM contact_identity_holders hc WHERE hc.identity_kind='card' AND hc.identity_value=a.record_id AND hc.contact_id=?)";
  type SightRow = {
    k: string;
    v: string;
    source: string;
    account_id: string;
    account: string;
    n: number;
    card: string | null;
  };
  const records = db
    .prepare<[string], SightRow>(
      `SELECT p.identity_kind k,p.identity_value v,r.kind source,r.account_id,
   COALESCE(sa.label,sa.account_key) account,count(DISTINCT p.record_id) n,NULL card
  FROM contact_identity_holders h
  JOIN source_participant_identifiers p ON p.identity_kind=h.identity_kind AND p.identity_value=h.identity_value AND p.self=0 AND p.resource=0
  JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
  JOIN source_connections c ON c.account_id=r.account_id
  JOIN source_accounts sa ON sa.id=r.account_id
  WHERE h.contact_id=? AND h.identity_kind<>'local' AND ${eligible}
  GROUP BY p.identity_kind,p.identity_value,r.account_id`,
    )
    .all(contactId);
  const cards = db
    .prepare<[string, string, string, string], SightRow>(
      `SELECT ci.kind k,ci.normalized_value v,a.source,r.account_id,
   COALESCE(sa.label,sa.account_key) account,0 n,a.record_id card
  FROM contact_identity_holders h
  JOIN contact_card_identifiers ci ON ci.kind=h.identity_kind AND ci.normalized_value=h.identity_value
  JOIN contact_source_cards a ON a.record_id=ci.card_record_id
  JOIN source_records r ON r.id=a.record_id AND r.revision=ci.source_revision
  JOIN source_connections c ON c.account_id=r.account_id
  JOIN source_accounts sa ON sa.id=r.account_id
  WHERE h.contact_id=? AND EXISTS ${held} AND ${eligible}
  UNION ALL
  SELECT 'card',a.record_id,a.source,r.account_id,COALESCE(sa.label,sa.account_key),0,a.record_id
  FROM contact_identity_holders h
  JOIN contact_source_cards a ON h.identity_kind='card' AND a.record_id=h.identity_value
  JOIN source_records r ON r.id=a.record_id AND r.revision=a.source_revision
  JOIN source_connections c ON c.account_id=r.account_id
  JOIN source_accounts sa ON sa.id=r.account_id
  WHERE h.contact_id=? AND EXISTS ${held} AND ${eligible}`,
    )
    .all(contactId, contactId, contactId, contactId);
  const out = new Map<string, IdentitySighting[]>();
  for (const row of [...records, ...cards]) {
    const k = `${row.k}\u0000${row.v}`;
    const list = out.get(k) ?? [];
    if (!list.some((s) => s.accountId === row.account_id && s.cardRecordId === row.card))
      list.push({
        source: row.source,
        accountId: row.account_id,
        account: row.account,
        records: row.n,
        cardRecordId: row.card,
      });
    out.set(k, list);
  }
  return out;
}

/**
 * The participant lookups repeat the association rule's `self=0 AND
 * resource=0` (contactRelations.ts): a self or resource party belongs to no
 * one, and without those terms SQLite cannot use the partial
 * `idx_source_participant_identity` and scans every participant once per
 * identity (35 s for a 448-identity Contact, past the reader's deadline).
 */
export function getContactComposition(db: Db, requestedId: string): ContactComposition | null {
  const contactId = resolveContactId(db, requestedId);
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const rows = db
    .prepare<[string], Row>(
      `SELECT i.identity_kind,i.identity_value,i.display_name,i.entity_kind,i.entity_reason,
      i.attached_rule,i.attached_to_kind,i.attached_to_value,
      (SELECT group_concat(DISTINCT kind) FROM (
         SELECT r.kind FROM source_participant_identifiers p
           JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
           JOIN source_connections c ON c.account_id=r.account_id
          WHERE p.identity_kind=i.identity_kind AND p.identity_value=i.identity_value AND p.self=0 AND p.resource=0 AND ${eligible}
         UNION
         SELECT a.source FROM contact_card_identifiers ci
           JOIN contact_source_cards a ON a.record_id=ci.card_record_id
           JOIN source_records r ON r.id=a.record_id AND r.revision=ci.source_revision
           JOIN source_connections c ON c.account_id=r.account_id
          WHERE ci.kind=i.identity_kind AND ci.normalized_value=i.identity_value AND ${eligible}
         UNION
         SELECT a.source FROM contact_source_cards a
           JOIN source_records r ON r.id=a.record_id AND r.revision=a.source_revision
           JOIN source_connections c ON c.account_id=r.account_id
          WHERE i.identity_kind='card' AND a.record_id=i.identity_value AND ${eligible}
      )) AS sources,
      (SELECT count(DISTINCT p.record_id) FROM source_participant_identifiers p
         JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
         JOIN source_connections c ON c.account_id=r.account_id
        WHERE p.identity_kind=i.identity_kind AND p.identity_value=i.identity_value AND p.self=0 AND p.resource=0 AND ${eligible}) AS records
    FROM contact_identity_holders h JOIN contact_identities i ON i.identity_kind=h.identity_kind AND i.identity_value=h.identity_value
    WHERE h.contact_id=? AND i.identity_kind<>'local'
    ORDER BY CASE i.attached_rule WHEN 'root' THEN 0 ELSE 1 END,i.identity_kind,i.identity_value`,
    )
    .all(contactId);
  // A Contact the user created may hold no source identity yet (only its local one); one that holds nothing at all,
  // or does not exist, reads as null.
  if (
    rows.length === 0 &&
    !(
      hasContactManagement(db) &&
      db.prepare('SELECT 1 FROM contact_identity_holders WHERE contact_id=? LIMIT 1').get(contactId)
    )
  )
    return null;
  const seenIn = identitySightings(db, contactId);
  const kind =
    db
      .prepare<[string], { kind: ContactKind }>(
        `SELECT ${contactKindSql('c', db)} AS kind FROM contacts c WHERE c.id=?`,
      )
      .get(contactId)?.kind ?? 'person';
  return {
    contactId,
    kind,
    created:
      hasContactManagement(db) &&
      !!db
        .prepare(
          `SELECT 1 FROM contact_identity_holders h JOIN contact_profiles p ON p.local_id=h.identity_value
     WHERE h.contact_id=? AND h.identity_kind='local' AND p.origin='created'`,
        )
        .get(contactId),
    identities: rows.map((row) => ({
      kind: row.identity_kind as ContactIdentityView['kind'],
      value: row.identity_value,
      label: row.display_name ?? fallbackTitle({ kind: row.identity_kind, value: row.identity_value }),
      displayName: row.display_name,
      entityKind: row.entity_kind,
      entityReason: row.entity_reason,
      attachedRule: row.attached_rule,
      // An identity attached to a Contact the user created hangs off its Brief-local identity, which is never shown.
      attachedTo:
        row.attached_to_kind && row.attached_to_kind !== 'local' && row.attached_to_value !== null
          ? { kind: row.attached_to_kind, value: row.attached_to_value }
          : null,
      sources: row.sources ? row.sources.split(',') : [],
      records: row.records,
      seenIn: seenIn.get(`${row.identity_kind}\u0000${row.identity_value}`) ?? [],
      ...placementOf(db, contactId, row),
    })),
    cards: contactCardViews(db, contactId),
    decisions: listContactDecisions(db, contactId),
  };
}
