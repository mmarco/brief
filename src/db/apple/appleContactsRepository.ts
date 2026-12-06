/** Authoritative Apple Contacts source storage. All writes join the caller's transaction. */
import type { Db } from '../index.js';
import { stmt } from '../statements.js';
import {
  normalizedColumns,
  readNormalized,
  upsertColumns,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers.js';
import { type SourceRecord } from '../source/sourceRecords.js';
import { canonical } from '../../source/fingerprint';
import { requireSource, validatePayload, type SnapshotScope } from '../../source/contract.js';
import type { SourceRepository, StoredSource } from '../source/sourceRepository.js';

function validateScope(scope: SnapshotScope): void {
  requireSource(scope.kind === 'account', 'unsupported-contacts-scope');
}

interface CardRow extends NormalizedColumns {
  payload_json: string;
}

export const appleContactsRepository: SourceRepository = {
  source: 'apple-contacts',
  publicationPolicy: 'on-complete',
  validateScope,
  write(db: Db, record: SourceRecord, stored: StoredSource): void {
    requireSource(db.inTransaction, 'contacts-transaction-required');
    requireSource(record.kind === 'apple-contacts' && stored.payload.source === 'apple-contacts', 'source-mismatch');
    const p = stored.payload;
    requireSource(record.native_key === p.nativeKey, 'contacts-native-key-mismatch');
    const account = stmt(db, 'SELECT source FROM source_accounts WHERE id=?').get(record.account_id) as
      { source: string } | undefined;
    requireSource(account?.source === 'apple-contacts', 'contacts-account-mismatch');
    upsertColumns(
      db,
      'apple_contacts_cards',
      {
        record_id: record.id,
        account_id: record.account_id,
        native_key: record.native_key,
        context: p.context,
        display_name: p.displayName,
        fields_json: canonical(p.fields),
        payload_json: canonical(p),
        modified_at: p.modifiedAt,
        ...normalizedColumns(stored.normalized),
      },
      ['account_id', 'native_key'],
    );
    stmt(db, 'DELETE FROM apple_contacts_card_identifiers WHERE record_id=?').run(record.id);
    const insert = stmt(
      db,
      `INSERT INTO apple_contacts_card_identifiers(record_id,ordinal,kind,label,raw_value,normalized_value)
      VALUES(?,?,?,?,?,?)`,
    );
    p.identifiers.forEach((identifier, ordinal) => {
      insert.run(record.id, ordinal, identifier.kind, identifier.label, identifier.value, identifier.normalizedValue);
    });
  },
  readStored(db: Db, record: SourceRecord): StoredSource | undefined {
    const row = stmt(
      db,
      'SELECT payload_json,normalized_title,normalized_body,normalized_preview,normalized_status FROM apple_contacts_cards WHERE record_id=? AND account_id=?',
    ).get(record.id, record.account_id) as CardRow | undefined;
    if (!row) return;
    const payload: unknown = JSON.parse(row.payload_json);
    validatePayload(payload, 'apple-contacts');
    return { payload, normalized: readNormalized(row) };
  },
  remove(db: Db, record: SourceRecord): void {
    requireSource(db.inTransaction, 'contacts-transaction-required');
    stmt(db, 'DELETE FROM apple_contacts_cards WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope(db: Db, accountId: string, scope: SnapshotScope, afterId: string, limit: number): SourceRecord[] {
    validateScope(scope);
    return stmt(
      db,
      `SELECT r.* FROM source_records r JOIN apple_contacts_cards c ON c.record_id=r.id
      WHERE r.account_id=? AND r.kind='apple-contacts' AND r.state='live' AND r.id>?
      ORDER BY r.id LIMIT ?`,
    ).all(accountId, afterId, limit) as SourceRecord[];
  },
};
