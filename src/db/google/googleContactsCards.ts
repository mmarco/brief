/** Local source cards, never canonical Contacts; disconnected retained rows remain visible. */
import type { Db } from '../index';
import { validatePayload, type SourcePayloads } from '../../source/contract';
import type {
  GoogleCardAccount,
  GoogleSourceCardDetail,
  GoogleSourceCardPage,
  GoogleSourceCardSummary,
} from '../../shared/web/googleSourceCards';
import { toMarkdown } from '../../shared/node/markdown';
import { pageOf } from '../source/inspectionHelpers';
import { HIDDEN_PHASES_SQL } from '../source/sourceAccounts';

export function googleCardAccounts(db: Db): GoogleCardAccount[] {
  return db
    .prepare(
      `SELECT a.id accountId,a.account_key accountLabel,
    (SELECT count(*) FROM google_contacts_cards k JOIN source_records r ON r.id=k.record_id
      WHERE k.account_id=a.id AND r.state='live') count,
    c.enabled,CASE WHEN s.last_error IS NOT NULL THEN 'abandoned' ELSE c.ingestion_status END importStatus,
    s.last_success_at lastSuccessAt, COALESCE(s.removal_coverage,'unverified') removalCoverage,
    s.last_error lastError
    FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    LEFT JOIN google_contacts_account_state s ON s.account_id=a.id
    WHERE a.source='google-contacts' AND c.phase NOT IN ${HIDDEN_PHASES_SQL} ORDER BY a.account_key`,
    )
    .all() as GoogleCardAccount[];
}
function accountAllowed(db: Db, accountId: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.id=? AND a.source='google-contacts' AND c.phase NOT IN ${HIDDEN_PHASES_SQL}`,
    )
    .get(accountId);
}
export function listGoogleSourceCards(
  db: Db,
  accountId: string,
  cursor: string | null,
  limit: number,
): GoogleSourceCardPage {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid-card-limit');
  if (cursor !== null && (typeof cursor !== 'string' || cursor.length > 256)) throw new Error('invalid-card-cursor');
  if (typeof accountId !== 'string' || accountId.length > 256 || !accountAllowed(db, accountId))
    return { items: [], nextCursor: null };
  const rows = db
    .prepare(
      `SELECT r.id,k.account_id accountId,k.display_name displayName,r.native_key nativeKey,k.modified_at modifiedAt
    FROM google_contacts_cards k JOIN source_records r ON r.id=k.record_id
    WHERE k.account_id=? AND r.state='live' AND r.kind='google-contacts' AND r.id>?
    ORDER BY r.id LIMIT ?`,
    )
    .all(accountId, cursor ?? '', limit + 1) as GoogleSourceCardSummary[];
  return pageOf(rows, limit, (r) => r.id);
}
export function getGoogleSourceCard(db: Db, accountId: string, id: string): GoogleSourceCardDetail | null {
  if (typeof id !== 'string' || id.length > 256 || typeof accountId !== 'string' || !accountAllowed(db, accountId))
    return null;
  const row = db
    .prepare(
      `SELECT r.id,k.account_id accountId,k.display_name displayName,r.native_key nativeKey,
    k.modified_at modifiedAt,k.payload_json payloadJson
    FROM google_contacts_cards k JOIN source_records r ON r.id=k.record_id
    WHERE k.account_id=? AND r.id=? AND r.state='live' AND r.kind='google-contacts'`,
    )
    .get(accountId, id) as (GoogleSourceCardSummary & { payloadJson: string }) | undefined;
  if (!row) return null;
  const payload: unknown = JSON.parse(row.payloadJson);
  validatePayload(payload, 'google-contacts');
  if (payload.source !== 'google-contacts') throw new Error('google-card-source-mismatch');
  if (payload.nativeKey !== row.nativeKey) throw new Error('google-card-identity-mismatch');
  return googleSourceCardDetail(row, payload);
}

/** One field normalization for live and retained source-owned card details. */
export function googleSourceCardDetail(
  row: GoogleSourceCardSummary,
  payload: SourcePayloads['google-contacts'],
): GoogleSourceCardDetail {
  const fields = structuredClone(payload.fields);
  if (fields.biographies)
    fields.biographies = fields.biographies.map((b) => ({
      ...b,
      ...(typeof b.value === 'string'
        ? { value: toMarkdown(b.value, { format: b.contentType === 'TEXT_HTML' ? 'html' : 'text' }) }
        : {}),
    }));
  return {
    id: row.id,
    accountId: row.accountId,
    displayName: row.displayName,
    nativeKey: row.nativeKey,
    modifiedAt: row.modifiedAt,
    card: { source: 'google-contacts', identifiers: payload.identifiers, fields, metadata: payload.metadata },
  };
}
