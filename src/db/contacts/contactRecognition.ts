/** Current, qualifying evidence for whether a Contact and its official name are known. */
import type { ContactRecognition } from '../../shared/web/contactRecognition';
import type { Db } from '../index';
import { stmt } from '../statements';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { projectionStatus } from '../source/sourceProjection';
import { fallbackTitle, isPlaceholderName } from './contactIdentityNames';
import { CONTACT_RECIPE, CONTACT_TARGET, contactProjectionStatus } from './contactProjection';

interface EvidenceRow {
  contact_id: string;
  kind: 'card' | 'user';
  name: string | null;
  record_id?: string;
}

const nameSqlRegistered = new WeakSet<Db>();

/** Keep SQL card-name checks on the same country-aware placeholder rule as naming and recognition. */
export function contactNameIdentifierSql(db: Db, nameExpr: string, identifierExpr: string): string {
  if (!nameSqlRegistered.has(db)) {
    db.function('contact_name_is_identifier', { deterministic: true }, (name: unknown, identifier: unknown) =>
      typeof name === 'string' && typeof identifier === 'string' && isPlaceholderName(name, [identifier]) ? 1 : 0,
    );
    nameSqlRegistered.add(db);
  }
  return `contact_name_is_identifier(${nameExpr},${identifierExpr})=1`;
}

function CONTACT_USER_KNOWN_SQL(contactAlias: string): string {
  return `EXISTS (
      SELECT 1 FROM contact_identity_holders h
      JOIN contact_profiles p ON p.local_id=h.identity_value
      WHERE h.contact_id=${contactAlias}.id AND h.identity_kind='local'
        AND (p.known_by_user=1 OR p.origin='created' OR p.name IS NOT NULL)
    )`;
}

/** SQL predicate for current qualifying card or explicit user evidence, before readiness gating. */
export function CONTACT_KNOWN_SQL(db: Db | undefined, contactAlias = 'c'): string {
  return `(
    EXISTS (
      SELECT 1 FROM contact_source_cards s
      JOIN source_records r ON r.id=s.record_id
      JOIN source_connections sc ON sc.account_id=r.account_id
      WHERE s.contact_id=${contactAlias}.id AND s.source_revision=r.revision
        AND ${sourceEligibleSql('r', 'sc', 'active', db)}
    ) OR ${CONTACT_USER_KNOWN_SQL(contactAlias)}
  )`;
}

/** Old recipe, replay or refusal can attach an identity to the wrong Contact. */
export function contactRecognitionVerificationBlocked(db: Db): boolean {
  const recipe = stmt(db, 'SELECT recipe FROM source_projection_targets WHERE id=?').get(CONTACT_TARGET) as
    { recipe: string } | undefined;
  const cluster = stmt(db, 'SELECT dirty,refused FROM contact_cluster_state WHERE id=1').get() as
    { dirty: number; refused: number } | undefined;
  const hasWitness = !!stmt(
    db,
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_recognition_state'",
  ).get();
  if (hasWitness) {
    const witness = stmt(db, 'SELECT recipe,complete FROM contact_recognition_state WHERE id=1').get() as
      { recipe: string; complete: number } | undefined;
    // A completed recipe remains trustworthy while unrelated new records or
    // accounts are pending. Invalidation clears this durable witness first.
    return (
      recipe?.recipe !== CONTACT_RECIPE ||
      witness?.recipe !== CONTACT_RECIPE ||
      witness.complete !== 1 ||
      cluster?.refused !== 0
    );
  }
  // A newly opened profile may have local Contacts before this projection
  // target is first installed; there is no older recipe to repair then.
  if (!recipe) return cluster?.refused === 1;
  if (recipe.recipe !== CONTACT_RECIPE) return true;
  const progress = contactProjectionStatus(db);
  return projectionStatus(db, CONTACT_TARGET) !== 'current' || progress.pending > 0 || cluster?.refused !== 0;
}

/** SQL status filter with the same one-time readiness decision as contactRecognitionOf. */
export function CONTACT_STATUS_KNOWN_SQL(db: Db, contactAlias = 'c'): string {
  return contactRecognitionVerificationBlocked(db)
    ? CONTACT_USER_KNOWN_SQL(contactAlias)
    : CONTACT_KNOWN_SQL(db, contactAlias);
}

/** Readiness also includes an ordinary dirty clustering pass, without hiding an explicit user name. */
export function contactRecognitionIncomplete(db: Db): boolean {
  const cluster = stmt(db, 'SELECT dirty FROM contact_cluster_state WHERE id=1').get() as { dirty: number } | undefined;
  const hasTarget = !!stmt(db, 'SELECT 1 FROM source_projection_targets WHERE id=?').get(CONTACT_TARGET);
  const projectionPending =
    !hasTarget || projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0;
  return cluster?.dirty === 1 || projectionPending || contactRecognitionVerificationBlocked(db);
}

export function contactRecognitionOf(db: Db, ids: readonly string[]): Map<string, ContactRecognition> {
  const result = new Map<string, ContactRecognition>();
  if (ids.length === 0) return result;
  const unique = [...new Set(ids)];
  const incomplete = contactRecognitionIncomplete(db);
  const verificationBlocked = contactRecognitionVerificationBlocked(db);
  for (const id of unique)
    result.set(id, { status: 'unknown', nameKnown: false, officialNameSource: 'identifier', incomplete });

  const scope = 'SELECT value FROM json_each(?)';
  const cards = stmt(
    db,
    `SELECT s.contact_id,'card' kind,s.projected_name name,s.record_id
       FROM contact_source_cards s JOIN source_records r ON r.id=s.record_id
       JOIN source_connections c ON c.account_id=r.account_id
      WHERE s.contact_id IN (${scope}) AND s.source_revision=r.revision
        AND ${sourceEligibleSql('r', 'c', 'active', db)}`,
  ).all(JSON.stringify(unique)) as EvidenceRow[];
  const identifiers = stmt(
    db,
    `SELECT ci.card_record_id,ci.normalized_value FROM contact_card_identifiers ci
      JOIN contact_source_cards s ON s.record_id=ci.card_record_id
     WHERE s.contact_id IN (${scope}) AND ci.source_revision=s.source_revision`,
  ).all(JSON.stringify(unique)) as Array<{ card_record_id: string; normalized_value: string }>;
  const byCard = new Map<string, string[]>();
  for (const row of identifiers) {
    const values = byCard.get(row.card_record_id) ?? [];
    values.push(row.normalized_value);
    byCard.set(row.card_record_id, values);
  }
  const user = stmt(
    db,
    `SELECT h.contact_id,'user' kind,p.name name
       FROM contact_identity_holders h JOIN contact_profiles p ON p.local_id=h.identity_value
      WHERE h.identity_kind='local' AND h.contact_id IN (${scope})
        AND (p.known_by_user=1 OR p.origin='created' OR p.name IS NOT NULL)`,
  ).all(JSON.stringify(unique)) as EvidenceRow[];
  for (const row of [...cards, ...user]) {
    const current = result.get(row.contact_id);
    if (!current) continue;
    if (verificationBlocked && row.kind === 'card') continue;
    const hasName =
      !!row.name?.trim() && !isPlaceholderName(row.name, row.record_id ? (byCard.get(row.record_id) ?? []) : []);
    result.set(row.contact_id, {
      status: 'known',
      nameKnown: current.nameKnown || hasName,
      officialNameSource:
        row.kind === 'user' && hasName
          ? 'user'
          : current.officialNameSource === 'user'
            ? 'user'
            : row.kind === 'card' && hasName
              ? 'profile'
              : current.officialNameSource,
      incomplete,
    });
  }
  return result;
}

/** An unverified stored label never becomes the public official name during repair. */
export function officialContactDisplayName(
  db: Db,
  id: string,
  stored: string,
  recognition: ContactRecognition | undefined,
): string {
  if (recognition?.nameKnown) return stored;
  const identifier = stmt(
    db,
    `SELECT identity_kind,identity_value FROM contact_identity_holders WHERE contact_id=?
     AND identity_kind IN ('email','phone','handle')
     ORDER BY CASE identity_kind WHEN 'email' THEN 0 WHEN 'phone' THEN 1 ELSE 2 END,identity_value LIMIT 1`,
  ).get(id) as { identity_kind: 'email' | 'phone' | 'handle'; identity_value: string } | undefined;
  if (!identifier) return id;
  return fallbackTitle({ kind: identifier.identity_kind, value: identifier.identity_value });
}
