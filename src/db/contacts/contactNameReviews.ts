/** Guarded local decisions about unapproved names; no source text enters a receipt. */
import { randomUUID } from 'node:crypto';
import type { NameLinkPreview, NameReviewInput, NameReviewResult } from '../../shared/web/contactRecognition';
import type { ContactIdentityKey } from '../../shared/web/contactComposition';
import { ATTENTION_LEVELS, type AttentionLevel } from '../../shared/web/attention';
import type { Db } from '../index';
import { stmt } from '../statements';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { resolveContactId } from './contactClustering';
import { contactRecognitionOf, officialContactDisplayName } from './contactRecognition';
import { foldTokens } from './contactIdentityNames';
import { contactNameSuggestions } from './contactNameSuggestions';
import { contactAttentionOf, knownInheritanceOf } from './contactGroups';
import { moveIdentityForNameReview, type PlaceableIdentity } from './contactShares';
import { digest, heldIdentity, holderFingerprint, localProfileRevision } from './contactRevisions';
import {
  localIdsOfContact,
  profileOfContact,
  setContactAttention,
  updateContactProfile,
  validName,
} from './contactProfiles';

export class ContactNameReviewError extends Error {
  constructor(
    readonly code:
      | 'stale-review'
      | 'shared-identity'
      | 'suggestion-not-found'
      | 'invalid-attention'
      | 'invalid-identity'
      | 'policy-conflict',
  ) {
    super(code);
    this.name = 'ContactNameReviewError';
  }
}

/** The preview token changes on a local/policy edit, holder change or current card arrival/removal. */
export function contactNameReviewRevision(db: Db, requestedId: string, identity: ContactIdentityKey): string {
  const contactId = resolveContactId(db, requestedId);
  const cardRows = stmt(
    db,
    `SELECT s.record_id,s.source_revision,s.projected_name,r.revision,r.state,c.phase
     FROM contact_source_cards s JOIN source_records r ON r.id=s.record_id
     JOIN source_connections c ON c.account_id=r.account_id
     WHERE s.contact_id=? ORDER BY s.record_id`,
  ).all(contactId);
  return digest([
    contactId,
    identity,
    holderFingerprint(db, identity),
    localProfileRevision(db, contactId),
    contactAttentionOf(db, [contactId]).get(contactId),
    knownInheritanceOf(db, contactId),
    cardRows,
  ]);
}

function requireUniqueHolder(db: Db, contactId: string, identity: ContactIdentityKey): void {
  const holders = heldIdentity(db, identity);
  if (holders.length !== 1 || holders[0]?.contact_id !== contactId)
    throw new ContactNameReviewError(holders.length > 1 ? 'shared-identity' : 'stale-review');
}

interface ReceiptRow {
  id: string;
  contact_id: string;
  identity_kind: ContactIdentityKey['kind'];
  identity_value: string;
  local_id: string;
  prior_name: string | null;
  prior_attention: AttentionLevel | null;
  prior_known_by_user: number;
  saved_revision: string;
  holder_fingerprint: string;
  undone_at: number | null;
}

/** One immediate transaction owns the profile, durable marker, attention choice and receipt. */
export function approveContactName(db: Db, input: NameReviewInput, now: number): NameReviewResult {
  const name = validName(input.name);
  if (input.attention !== undefined && !(ATTENTION_LEVELS as readonly string[]).includes(input.attention))
    throw new ContactNameReviewError('invalid-attention');
  return db
    .transaction(() => {
      const contactId = resolveContactId(db, input.contactId);
      if (contactNameReviewRevision(db, contactId, input.identity) !== input.expectedRevision)
        throw new ContactNameReviewError('stale-review');
      requireUniqueHolder(db, contactId, input.identity);
      const prior = profileOfContact(db, contactId);
      const priorLocalId = localIdsOfContact(db, contactId)[0];
      const priorLocal = priorLocalId
        ? (stmt(db, 'SELECT known_by_user FROM contact_profiles WHERE local_id=?').get(priorLocalId) as
            { known_by_user: number } | undefined)
        : undefined;
      updateContactProfile(db, contactId, { name }, now);
      // Only a deliberate choice is written: recognition releases the Unknown default by writing nothing (REV-02).
      if (input.attention !== undefined) setContactAttention(db, contactId, input.attention, now);
      const localId = localIdsOfContact(db, contactId)[0]!;
      const receiptId = randomUUID();
      stmt(
        db,
        `INSERT INTO contact_name_review_receipts
       (id,contact_id,identity_kind,identity_value,local_id,prior_name,prior_attention,
        prior_known_by_user,saved_revision,holder_fingerprint,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        receiptId,
        contactId,
        input.identity.kind,
        input.identity.value,
        localId,
        prior?.name ?? null,
        prior?.attention_override ?? null,
        priorLocal?.known_by_user ?? 0,
        localProfileRevision(db, contactId),
        holderFingerprint(db, input.identity),
        now,
      );
      return { contactId, receiptId };
    })
    .immediate();
}

/** A dismissal is keyed by normalized identity and folded name, never by one message. */
export function dismissContactNameSuggestion(
  db: Db,
  requestedId: string,
  suggestionId: string,
  expectedRevision: string,
  now: number,
): void {
  db.transaction(() => {
    const contactId = resolveContactId(db, requestedId);
    const suggestion = contactNameSuggestions(db, contactId).find((row) => row.id === suggestionId);
    if (!suggestion) throw new ContactNameReviewError('suggestion-not-found');
    if (contactNameReviewRevision(db, contactId, suggestion.identity) !== expectedRevision)
      throw new ContactNameReviewError('stale-review');
    stmt(
      db,
      `INSERT OR REPLACE INTO contact_name_dismissals(identity_kind,identity_value,name_key,dismissed_at)
       VALUES(?,?,?,?)`,
    ).run(suggestion.identity.kind, suggestion.identity.value, foldTokens(suggestion.name).join(' '), now);
  }).immediate();
}

/** Undo restores only approval-owned fields and refuses a later local edit or holder move. */
export function undoContactNameReview(db: Db, receiptId: string, now: number): void {
  db.transaction(() => {
    const receipt = stmt(db, 'SELECT * FROM contact_name_review_receipts WHERE id=?').get(receiptId) as
      ReceiptRow | undefined;
    if (!receipt || receipt.undone_at !== null) throw new ContactNameReviewError('stale-review');
    const contactId = resolveContactId(db, receipt.contact_id);
    const identity = { kind: receipt.identity_kind, value: receipt.identity_value };
    if (
      contactId !== receipt.contact_id ||
      localProfileRevision(db, contactId) !== receipt.saved_revision ||
      holderFingerprint(db, identity) !== receipt.holder_fingerprint
    )
      throw new ContactNameReviewError('stale-review');
    updateContactProfile(db, contactId, { name: receipt.prior_name }, now);
    setContactAttention(db, contactId, receipt.prior_attention, now);
    stmt(db, 'UPDATE contact_profiles SET known_by_user=?,updated_at=? WHERE local_id=?').run(
      receipt.prior_known_by_user,
      now,
      receipt.local_id,
    );
    stmt(db, 'UPDATE contact_name_review_receipts SET undone_at=? WHERE id=?').run(now, receiptId);
  }).immediate();
}

function placeableIdentity(identity: ContactIdentityKey): PlaceableIdentity {
  if (identity.kind !== 'email' && identity.kind !== 'phone' && identity.kind !== 'handle')
    throw new ContactNameReviewError('invalid-identity');
  return identity as PlaceableIdentity;
}

function linkRevision(db: Db, fromId: string, targetId: string, identity: ContactIdentityKey): string {
  const target = stmt(db, 'SELECT display_name FROM contacts WHERE id=?').get(targetId) as
    { display_name: string } | undefined;
  const shares = stmt(
    db,
    `SELECT identity_kind,identity_value,holder_kind,holder_value FROM contact_shares
     WHERE identity_kind=? AND identity_value=? ORDER BY holder_kind,holder_value`,
  ).all(identity.kind, identity.value);
  const targetHolders = stmt(
    db,
    `SELECT identity_kind,identity_value,shared FROM contact_identity_holders
     WHERE contact_id=? ORDER BY identity_kind,identity_value`,
  ).all(targetId);
  return digest([
    fromId,
    targetId,
    identity,
    contactNameReviewRevision(db, fromId, identity),
    contactNameReviewRevision(db, targetId, identity),
    target?.display_name,
    contactAttentionOf(db, [fromId, targetId]).get(targetId),
    profileOfContact(db, fromId)?.attention_override,
    shares,
    targetHolders,
  ]);
}

function selectedIdentityEvidence(
  db: Db,
  fromId: string,
  identity: ContactIdentityKey,
): Pick<NameLinkPreview, 'identityEvidence' | 'identityEvidenceTruncated'> {
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const rows = stmt(
    db,
    `WITH evidence AS (
       SELECT r.kind source,r.account_id,COUNT(DISTINCT p.record_id) records,0 cards
       FROM source_participant_identifiers p
       JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
       JOIN source_connections c ON c.account_id=r.account_id
       WHERE p.identity_kind=? AND p.identity_value=? AND p.self=0 AND p.resource=0 AND ${eligible}
       GROUP BY r.kind,r.account_id
       UNION ALL
       SELECT a.source,r.account_id,0 records,COUNT(DISTINCT a.record_id) cards
       FROM contact_card_identifiers ci
       JOIN contact_source_cards a ON a.record_id=ci.card_record_id
       JOIN source_records r ON r.id=a.record_id AND r.revision=ci.source_revision
       JOIN source_connections c ON c.account_id=r.account_id
       WHERE ci.kind=? AND ci.normalized_value=? AND ${eligible}
         AND EXISTS (SELECT 1 FROM contact_identity_holders h WHERE h.contact_id=?
           AND h.identity_kind='card' AND h.identity_value=a.record_id)
       GROUP BY a.source,r.account_id
     )
     SELECT e.source, e.account_id accountId, COALESCE(sa.label,sa.account_key) account,
       SUM(e.records) records,SUM(e.cards) cards
     FROM evidence e JOIN source_accounts sa ON sa.id=e.account_id
     GROUP BY e.source,e.account_id ORDER BY e.source,e.account_id LIMIT 21`,
  ).all(identity.kind, identity.value, identity.kind, identity.value, fromId) as NameLinkPreview['identityEvidence'];
  return { identityEvidence: rows.slice(0, 20), identityEvidenceTruncated: rows.length > 20 };
}

/** Preview the exact identity move, including the target's current name and policy. */
export function previewContactNameLink(
  db: Db,
  fromId: string,
  targetId: string,
  identity: ContactIdentityKey,
): NameLinkPreview {
  placeableIdentity(identity);
  const from = resolveContactId(db, fromId);
  const target = resolveContactId(db, targetId);
  if (from === target) throw new ContactNameReviewError('invalid-identity');
  requireUniqueHolder(db, from, identity);
  const fromRow = stmt(db, 'SELECT display_name FROM contacts WHERE id=?').get(from) as
    { display_name: string } | undefined;
  const targetRow = stmt(db, 'SELECT display_name FROM contacts WHERE id=?').get(target) as
    { display_name: string } | undefined;
  if (!fromRow || !targetRow) throw new ContactNameReviewError('stale-review');
  const attentions = contactAttentionOf(db, [from, target]);
  const fromAttention = attentions.get(from);
  const targetAttention = attentions.get(target);
  if (!fromAttention || !targetAttention) throw new ContactNameReviewError('stale-review');
  const recognition = contactRecognitionOf(db, [from, target]);
  return {
    fromId: from,
    targetId: target,
    identity,
    expectedRevision: linkRevision(db, from, target, identity),
    fromName: officialContactDisplayName(db, from, fromRow.display_name, recognition.get(from)),
    fromAttention,
    targetName: officialContactDisplayName(db, target, targetRow.display_name, recognition.get(target)),
    targetAttention,
    ...selectedIdentityEvidence(db, from, identity),
    explicitPolicyConflict: profileOfContact(db, from)?.attention_override != null,
  };
}

/** Apply only the selected holder choice; the bounded cluster worker finishes regrouping. */
export function confirmContactNameLink(
  db: Db,
  preview: NameLinkPreview,
  now: number,
  acceptTargetPolicy = false,
): { contactId: string; pending: true } {
  return db
    .transaction(() => {
      const current = previewContactNameLink(db, preview.fromId, preview.targetId, preview.identity);
      if (digest(current) !== digest(preview)) throw new ContactNameReviewError('stale-review');
      if (current.explicitPolicyConflict && !acceptTargetPolicy) throw new ContactNameReviewError('policy-conflict');
      moveIdentityForNameReview(db, placeableIdentity(current.identity), current.targetId, now);
      return { contactId: current.targetId, pending: true as const };
    })
    .immediate();
}
