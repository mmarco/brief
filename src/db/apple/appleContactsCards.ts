/** Read-only source-card views, independent of canonical Contacts. */
import type { Db } from '../index';
export function completeAppleContactsCutover(db: Db, accountId: string, at: number): void {
  db.prepare(
    `INSERT INTO apple_contacts_account_state(account_id,last_authoritative_at,cutover_phase)
      VALUES(? ,?,'complete') ON CONFLICT(account_id) DO UPDATE SET
      last_authoritative_at=excluded.last_authoritative_at,cutover_phase='complete',cleanup_error=NULL`,
  ).run(accountId, at);
}
import { validatePayload, type SourcePayloads } from '../../source/contract';
import { pageOf } from '../source/inspectionHelpers';
import { accountInMode } from '../accountMode';
import type {
  AppleSourceCardSummary,
  AppleSourceCardPage,
  AppleSourceCardDetail,
} from '../../shared/web/appleSourceCards';

const visible = `c.phase='idle' AND COALESCE(s.cleanup_phase,'idle')='idle'`;

export function listAppleSourceCards(
  db: Db,
  cursor: string | null,
  limit: number,
  accountId?: string,
): AppleSourceCardPage {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid-card-limit');
  if (cursor !== null && (typeof cursor !== 'string' || cursor.length > 256)) throw new Error('invalid-card-cursor');
  if (accountId !== undefined && (!accountId || !accountInMode(db, accountId))) return { items: [], nextCursor: null };
  const rows = db
    .prepare(
      `SELECT r.id,a.id accountId,k.display_name displayName,r.native_key nativeKey
    FROM apple_contacts_cards k JOIN source_records r ON r.id=k.record_id
    JOIN source_accounts a ON a.id=r.account_id JOIN source_connections c ON c.account_id=a.id
    LEFT JOIN apple_contacts_account_state s ON s.account_id=a.id
    WHERE r.state='live' AND ${visible} AND r.id>? ${accountId ? 'AND a.id=?' : ''}
    ORDER BY r.id LIMIT ?`,
    )
    .all(...(accountId ? [cursor ?? '', accountId, limit + 1] : [cursor ?? '', limit + 1])) as AppleSourceCardSummary[];
  return pageOf(rows, limit, (r) => r.id);
}

export function getAppleSourceCard(db: Db, id: string, accountId?: string): AppleSourceCardDetail | null {
  if (typeof id !== 'string' || id.length > 256) return null;
  if (accountId !== undefined && (!accountId || !accountInMode(db, accountId))) return null;
  const row = db
    .prepare(
      `SELECT r.id,a.id accountId,k.display_name displayName,r.native_key nativeKey,k.payload_json payloadJson
    FROM apple_contacts_cards k JOIN source_records r ON r.id=k.record_id
    JOIN source_accounts a ON a.id=r.account_id JOIN source_connections c ON c.account_id=a.id
    LEFT JOIN apple_contacts_account_state s ON s.account_id=a.id
    WHERE r.state='live' AND ${visible} AND r.id=? ${accountId ? 'AND a.id=?' : ''}`,
    )
    .get(...(accountId ? [id, accountId] : [id])) as (AppleSourceCardSummary & { payloadJson: string }) | undefined;
  if (!row) return null;
  const payload: unknown = JSON.parse(row.payloadJson);
  validatePayload(payload, 'apple-contacts');
  if (payload.source !== 'apple-contacts') throw new Error('contacts-payload-mismatch');
  return appleSourceCardDetail(row, payload);
}

/** One projection for live and retained source-owned card details. */
export function appleSourceCardDetail(
  row: AppleSourceCardSummary,
  payload: SourcePayloads['apple-contacts'],
): AppleSourceCardDetail {
  return {
    id: row.id,
    accountId: row.accountId,
    displayName: row.displayName,
    nativeKey: row.nativeKey,
    card: payload,
  };
}
