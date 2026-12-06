/** Disposable, source-attributed names observed for an identity. Never an official Contact name. */
import { createHash } from 'node:crypto';
import type { NameSuggestion, NameSuggestionEvidence } from '../../shared/web/contactRecognition';
import type { ContactIdentityKey } from '../../shared/web/contactComposition';
import type { SourceRecord } from '../source/sourceRecords';
import type { Db } from '../index';
import { stmt } from '../statements';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { CONTACT_NAME_MAX } from '../../shared/web/contactManagement';
import { foldTokens, isPlaceholderName } from './contactIdentityNames';
import { resolveContactId } from './contactClustering';

interface SuggestionKey {
  identity_kind: ContactIdentityKey['kind'];
  identity_value: string;
  name_key: string;
}

interface ParticipantName {
  identity_kind: ContactIdentityKey['kind'] | null;
  identity_value: string | null;
  display_name: string | null;
  source_timestamp: number | null;
  self: number;
  resource: number;
}

function suggestionId(key: SuggestionKey): string {
  return createHash('sha256')
    .update(JSON.stringify([key.identity_kind, key.identity_value, key.name_key]))
    .digest('hex');
}

function pruneSuggestionKey(db: Db, key: SuggestionKey): void {
  stmt(
    db,
    `DELETE FROM contact_name_suggestions WHERE identity_kind=? AND identity_value=? AND name_key=?
     AND NOT EXISTS(SELECT 1 FROM contact_name_suggestion_evidence e WHERE e.identity_kind=?
       AND e.identity_value=? AND e.name_key=?)`,
  ).run(key.identity_kind, key.identity_value, key.name_key, key.identity_kind, key.identity_value, key.name_key);
}

function nameKey(name: string, identityValue: string): string | null {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean || clean.length > CONTACT_NAME_MAX || isPlaceholderName(clean, [identityValue])) return null;
  return foldTokens(clean).join(' ') || null;
}

/** Called inside the source projection's record transaction; stale revisions and removed records lose their evidence. */
export function projectContactNameSuggestions(db: Db, record: SourceRecord): void {
  const old = stmt(
    db,
    'SELECT DISTINCT identity_kind,identity_value,name_key FROM contact_name_suggestion_evidence WHERE record_id=?',
  ).all(record.id) as SuggestionKey[];
  stmt(db, 'DELETE FROM contact_name_suggestion_evidence WHERE record_id=?').run(record.id);
  const touched = new Map<string, SuggestionKey>(old.map((key) => [suggestionId(key), key]));
  if (record.state === 'live' && record.kind !== 'apple-notes' && record.kind !== 'obsidian') {
    const rows = stmt(
      db,
      `SELECT identity_kind,identity_value,display_name,source_timestamp,self,resource
       FROM source_participant_identifiers WHERE record_id=? AND source_revision=? ORDER BY ordinal`,
    ).all(record.id, record.revision) as ParticipantName[];
    for (const row of rows) {
      if (!row.identity_kind || !row.identity_value || !row.display_name || row.self || row.resource) continue;
      const keyText = nameKey(row.display_name, row.identity_value);
      if (!keyText) continue;
      const name = row.display_name.trim().replace(/\s+/g, ' ');
      const key: SuggestionKey = {
        identity_kind: row.identity_kind,
        identity_value: row.identity_value,
        name_key: keyText,
      };
      touched.set(suggestionId(key), key);
      const observedAt = row.source_timestamp ?? 0;
      stmt(
        db,
        `INSERT INTO contact_name_suggestions(identity_kind,identity_value,name_key,name,revision,observed_at)
         VALUES(?,?,?,?,?,?) ON CONFLICT(identity_kind,identity_value,name_key) DO UPDATE SET
           name=CASE WHEN excluded.observed_at>=observed_at THEN excluded.name ELSE name END,
           revision=CASE WHEN excluded.observed_at>=observed_at THEN excluded.revision ELSE revision END,
           observed_at=max(observed_at,excluded.observed_at)`,
      ).run(key.identity_kind, key.identity_value, key.name_key, name, `${record.id}:${record.revision}`, observedAt);
      stmt(
        db,
        `INSERT OR REPLACE INTO contact_name_suggestion_evidence
         (identity_kind,identity_value,name_key,source,account_id,record_id,revision,observed_at)
         VALUES(?,?,?,?,?,?,?,?)`,
      ).run(
        key.identity_kind,
        key.identity_value,
        key.name_key,
        record.kind,
        record.account_id,
        record.id,
        record.revision,
        observedAt,
      );
    }
  }
  for (const key of touched.values()) pruneSuggestionKey(db, key);
}

/** Retention owns a bounded record page and removes its source labels before the page commits. */
export function removeContactNameSuggestionEvidenceForRecords(db: Db, recordIds: readonly string[]): void {
  const keys = new Map<string, SuggestionKey>();
  for (const recordId of recordIds) {
    const rows = stmt(
      db,
      'SELECT DISTINCT identity_kind,identity_value,name_key FROM contact_name_suggestion_evidence WHERE record_id=?',
    ).all(recordId) as SuggestionKey[];
    for (const key of rows) keys.set(suggestionId(key), key);
    stmt(db, 'DELETE FROM contact_name_suggestion_evidence WHERE record_id=?').run(recordId);
  }
  for (const key of keys.values()) pruneSuggestionKey(db, key);
}

function evidenceOf(db: Db, key: SuggestionKey, limit: number): NameSuggestionEvidence[] {
  return stmt(
    db,
    `SELECT e.source,e.account_id accountId,
       COALESCE(NULLIF(trim(a.label),''),a.account_key) accountLabel,
       e.record_id recordId,e.revision,e.observed_at observedAt
     FROM contact_name_suggestion_evidence e
     JOIN source_records r ON r.id=e.record_id AND r.revision=e.revision
     JOIN source_connections c ON c.account_id=e.account_id
     JOIN source_accounts a ON a.id=e.account_id
     WHERE e.identity_kind=? AND e.identity_value=? AND e.name_key=?
       AND ${sourceEligibleSql('r', 'c', 'active', db)}
     ORDER BY e.observed_at DESC,e.record_id DESC LIMIT ?`,
  ).all(key.identity_kind, key.identity_value, key.name_key, limit) as NameSuggestionEvidence[];
}

function currentNameOf(db: Db, key: SuggestionKey, evidence: NameSuggestionEvidence): string | null {
  const rows = stmt(
    db,
    `SELECT display_name FROM source_participant_identifiers
     WHERE record_id=? AND source_revision=? AND identity_kind=? AND identity_value=?
     ORDER BY ordinal`,
  ).all(evidence.recordId, evidence.revision, key.identity_kind, key.identity_value) as Array<{
    display_name: string | null;
  }>;
  for (const row of rows) {
    const clean = row.display_name?.trim().replace(/\s+/g, ' ');
    if (clean && nameKey(clean, key.identity_value) === key.name_key) return clean;
  }
  return null;
}

/** At most five alternatives; each preview includes at most three current provenance refs. */
export function contactNameSuggestions(db: Db, requestedId: string): NameSuggestion[] {
  const contactId = resolveContactId(db, requestedId);
  const rows = stmt(
    db,
    `SELECT s.identity_kind,s.identity_value,s.name_key,s.name
     FROM contact_name_suggestions s JOIN contact_identity_holders h
       ON h.identity_kind=s.identity_kind AND h.identity_value=s.identity_value
     WHERE h.contact_id=?
       AND (SELECT count(*) FROM contact_identity_holders hh
         WHERE hh.identity_kind=s.identity_kind AND hh.identity_value=s.identity_value)=1
       AND NOT EXISTS(SELECT 1 FROM contact_name_dismissals d WHERE d.identity_kind=s.identity_kind
         AND d.identity_value=s.identity_value AND d.name_key=s.name_key)
       AND EXISTS(SELECT 1 FROM contact_name_suggestion_evidence e
         JOIN source_records r ON r.id=e.record_id AND r.revision=e.revision
         JOIN source_connections c ON c.account_id=e.account_id
         WHERE e.identity_kind=s.identity_kind AND e.identity_value=s.identity_value AND e.name_key=s.name_key
           AND ${sourceEligibleSql('r', 'c', 'active', db)})
     ORDER BY s.observed_at DESC,s.name_key,s.identity_kind,s.identity_value LIMIT 5`,
  ).all(contactId) as Array<SuggestionKey & { name: string }>;
  const out: NameSuggestion[] = [];
  for (const row of rows) {
    const evidence = evidenceOf(db, row, 3);
    if (!evidence.length) continue;
    const currentName = currentNameOf(db, row, evidence[0]!);
    if (!currentName) continue;
    out.push({
      id: suggestionId(row),
      name: currentName,
      identity: { kind: row.identity_kind, value: row.identity_value },
      evidence,
    });
    if (out.length === 5) break;
  }
  return out;
}

/** The expanded evidence view never returns more than twenty current references. */
export function contactNameSuggestionEvidence(
  db: Db,
  requestedId: string,
  id: string,
  limit = 20,
): NameSuggestionEvidence[] {
  const contactId = resolveContactId(db, requestedId);
  const suggestion = contactNameSuggestions(db, contactId).find((row) => row.id === id);
  if (!suggestion) return [];
  const key = {
    identity_kind: suggestion.identity.kind,
    identity_value: suggestion.identity.value,
    name_key: foldTokens(suggestion.name).join(' '),
  };
  return evidenceOf(db, key, Math.min(20, Math.max(1, limit)));
}
