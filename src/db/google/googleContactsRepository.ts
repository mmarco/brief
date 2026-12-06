/** Source-owned Google People cards; no canonical person writes. */
import type { Db } from '../index';
import { stmt } from '../statements';
import {
  normalizedColumns,
  readNormalized,
  upsertColumns,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';
import { type SourceRecord } from '../source/sourceRecords';
import { canonical } from '../../source/fingerprint';
import { requireSource, validatePayload, type SnapshotScope } from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';

interface CardRow extends NormalizedColumns {
  payload_json: string;
}

export const googleContactsRepository: SourceRepository = {
  source: 'google-contacts',
  publicationPolicy: 'per-page',
  validateScope(_scope: SnapshotScope): void {
    // People pagination is not a stable deletion-authoritative snapshot.
    requireSource(false, 'unsupported-google-contacts-snapshot');
  },
  write(db: Db, record: SourceRecord, stored: StoredSource): void {
    requireSource(db.inTransaction, 'google-contacts-transaction-required');
    requireSource(record.kind === 'google-contacts' && stored.payload.source === 'google-contacts', 'source-mismatch');
    const p = stored.payload;
    requireSource(record.native_key === p.nativeKey, 'google-contacts-native-key-mismatch');
    const account = stmt(db, 'SELECT source FROM source_accounts WHERE id=?').get(record.account_id) as
      { source: string } | undefined;
    requireSource(account?.source === 'google-contacts', 'google-contacts-account-mismatch');
    upsertColumns(
      db,
      'google_contacts_cards',
      {
        record_id: record.id,
        account_id: record.account_id,
        native_key: record.native_key,
        context: p.context,
        display_name: p.displayName,
        payload_json: canonical(p),
        etag: p.etag,
        modified_at: p.modifiedAt,
        ...normalizedColumns(stored.normalized),
      },
      ['account_id', 'native_key'],
    );
    stmt(db, 'DELETE FROM google_contacts_card_identifiers WHERE record_id=?').run(record.id);
    const insert = stmt(
      db,
      `INSERT INTO google_contacts_card_identifiers(record_id,ordinal,kind,label,raw_value,normalized_value)
      VALUES(?,?,?,?,?,?)`,
    );
    p.identifiers.forEach((identifier, ordinal) => {
      insert.run(record.id, ordinal, identifier.kind, identifier.label, identifier.value, identifier.normalizedValue);
    });
  },
  readStored(db: Db, record: SourceRecord): StoredSource | undefined {
    const row = stmt(
      db,
      `SELECT payload_json,normalized_title,normalized_body,normalized_preview,normalized_status
      FROM google_contacts_cards WHERE record_id=? AND account_id=?`,
    ).get(record.id, record.account_id) as CardRow | undefined;
    if (!row) return;
    const payload: unknown = JSON.parse(row.payload_json);
    validatePayload(payload, 'google-contacts');
    return { payload, normalized: readNormalized(row) };
  },
  remove(db: Db, record: SourceRecord): void {
    requireSource(db.inTransaction, 'google-contacts-transaction-required');
    stmt(db, 'DELETE FROM google_contacts_cards WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope(db: Db, accountId: string, scope: SnapshotScope, afterId: string, limit: number): SourceRecord[] {
    // Account-scoped local deletion only. Ingestion rejects snapshot authority
    // through validateScope; this enumeration never reconciles People absence.
    requireSource(scope.kind === 'account', 'unsupported-google-contacts-snapshot');
    return stmt(
      db,
      `SELECT r.* FROM source_records r JOIN google_contacts_cards c ON c.record_id=r.id
      WHERE r.account_id=? AND r.kind='google-contacts' AND r.state='live' AND r.id>? ORDER BY r.id LIMIT ?`,
    ).all(accountId, afterId, limit) as SourceRecord[];
  },
};
