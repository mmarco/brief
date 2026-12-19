/** Readonly reader catalog queries for private Messages work and exact acquired identity. */
import type { Db } from '../index';
import { decodeChatCursor, encodeChatCursor } from '../_cursor';
import { getImessageBatch } from './imessageSendAttempts';
import type { ImessageBatchPage, ImessageBatchQuery, ImessageSendSnapshot } from '../../shared/web/imessageSend';

export function listImessageBatches(db: Db, query: ImessageBatchQuery): ImessageBatchPage {
  const { accountId, draftId, conversationGuid } = query;
  const limit = query.limit ?? 20;
  if (!accountId || !Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    throw new Error('invalid-imessage-batch-query');
  const scope = JSON.stringify({ accountId, draftId: draftId ?? null, conversationGuid: conversationGuid ?? null });
  const after = query.cursor ? decodeChatCursor(query.cursor, scope) : null;
  const timestamp = after ? Number(after.order) : null;
  if (after && (!Number.isSafeInteger(timestamp) || timestamp! < 0)) throw new Error('invalid-chat-cursor');
  const rows = db
    .prepare(
      `SELECT id,created_at FROM imessage_send_batches
    WHERE account_id=?
      AND (? IS NULL OR draft_id=?)
      AND (? IS NULL OR json_extract(snapshot_json,'$.target.guid')=? OR (
        -- A send to a new direct recipient belongs to the direct conversation whose one other handle is its exact
        -- normalized address, on the same account and service (messaging-polish D4).
        json_extract(snapshot_json,'$.target.kind')='direct' AND EXISTS (
          SELECT 1 FROM imessage_chats c
          WHERE c.account_id=imessage_send_batches.account_id AND c.chat_guid=? AND c.is_group=0
            AND LOWER(c.service)=json_extract(snapshot_json,'$.service')
            AND (SELECT COUNT(*) FROM imessage_chat_members m
              WHERE m.account_id=c.account_id AND m.chat_guid=c.chat_guid)=1
            AND EXISTS (SELECT 1 FROM imessage_chat_members m
              WHERE m.account_id=c.account_id AND m.chat_guid=c.chat_guid
                AND m.value=json_extract(snapshot_json,'$.target.address')))))
      AND (? IS NULL OR created_at<? OR (created_at=? AND id<?))
    ORDER BY created_at DESC,id DESC LIMIT ?`,
    )
    .all(
      accountId,
      draftId ?? null,
      draftId ?? null,
      conversationGuid ?? null,
      conversationGuid ?? null,
      conversationGuid ?? null,
      timestamp,
      timestamp,
      timestamp,
      after?.id ?? null,
      limit + 1,
    ) as Array<{ id: string; created_at: number }>;
  const page = rows.slice(0, limit);
  return {
    items: page.map((row) => getImessageBatch(db, accountId, row.id)!),
    nextCursor:
      rows.length > limit && page.length > 0
        ? encodeChatCursor(scope, String(page[page.length - 1]!.created_at), page[page.length - 1]!.id)
        : null,
  };
}

/** Keyset-bounded launch work; exact checks are separately capped by the worker. */
export function listImessageRecoverableParts(
  db: Db,
  query: { accountId: string; cutoff: number; highWater: number; cursor?: string; limit: 50 },
): { parts: Array<{ id: string; batchId: string; nativeGuid: string; state: 'accepted' }>; nextCursor: string | null } {
  if (
    !query.accountId ||
    !Number.isSafeInteger(query.cutoff) ||
    !Number.isSafeInteger(query.highWater) ||
    query.cutoff < 0 ||
    query.highWater < query.cutoff ||
    query.limit !== 50
  )
    throw new Error('invalid-imessage-recovery-query');
  const scope = JSON.stringify({ accountId: query.accountId, cutoff: query.cutoff, highWater: query.highWater });
  const after = query.cursor ? decodeChatCursor(query.cursor, scope) : null;
  const createdAt = after ? Number(after.order) : null;
  if (after && (!Number.isSafeInteger(createdAt) || createdAt! < 0)) throw new Error('invalid-chat-cursor');
  const rows = db
    .prepare(
      `SELECT p.id,p.batch_id batchId,p.native_guid nativeGuid,p.created_at createdAt
    FROM imessage_send_parts p JOIN imessage_send_batches b ON b.id=p.batch_id
    WHERE b.account_id=? AND p.state='accepted' AND p.native_guid IS NOT NULL
      AND p.created_at>=? AND p.created_at<=?
      AND (? IS NULL OR p.created_at>? OR (p.created_at=? AND p.id>?))
    ORDER BY p.created_at,p.id LIMIT 51`,
    )
    .all(query.accountId, query.cutoff, query.highWater, createdAt, createdAt, createdAt, after?.id ?? null) as Array<{
    id: string;
    batchId: string;
    nativeGuid: string;
    createdAt: number;
  }>;
  const page = rows.slice(0, 50);
  return {
    parts: page.map(({ id, batchId, nativeGuid }) => ({ id, batchId, nativeGuid, state: 'accepted' })),
    nextCursor:
      rows.length > 50 && page.length > 0
        ? encodeChatCursor(scope, String(page[page.length - 1]!.createdAt), page[page.length - 1]!.id)
        : null,
  };
}

/** A provider receipt is only linked when the exact native row is already held and consistent. */
export function imessageNativeCheckReceipt(
  db: Db,
  partId: string,
): {
  nativeGuid: string;
  nativeRowId: number | null;
  claimedAt: number;
} | null {
  const row = db
    .prepare(
      `SELECT p.native_guid nativeGuid,p.native_row_id nativeRowId,a.claimed_at claimedAt
    FROM imessage_send_parts p JOIN imessage_send_authorizations a ON a.part_id=p.id AND a.state='settled'
    WHERE p.id=? AND p.state='accepted' AND p.native_guid IS NOT NULL
    ORDER BY a.claimed_at DESC LIMIT 1`,
    )
    .get(partId) as { nativeGuid: string; nativeRowId: number | null; claimedAt: number | null } | undefined;
  return row?.claimedAt === null || !row
    ? null
    : { nativeGuid: row.nativeGuid, nativeRowId: row.nativeRowId, claimedAt: row.claimedAt };
}

/** Do not overwrite a pre-existing, conflicting ordinary record during Check. */
export function imessageNativeGuidAlreadyHeld(db: Db, accountId: string, guid: string): boolean {
  return !!db.prepare('SELECT 1 FROM imessage_messages WHERE account_id=? AND guid=? LIMIT 1').get(accountId, guid);
}

export function findObservedImessagePartIdentity(db: Db, partId: string): { recordId: string; guid: string } | null {
  const row = db
    .prepare(
      `SELECT p.kind,p.part_json,p.native_guid,p.native_row_id,p.state,
      b.account_id,b.snapshot_json,a.claimed_at
    FROM imessage_send_parts p
    JOIN imessage_send_batches b ON b.id=p.batch_id
    LEFT JOIN imessage_send_authorizations a ON a.part_id=p.id AND a.state='settled'
    WHERE p.id=? ORDER BY a.claimed_at DESC LIMIT 1`,
    )
    .get(partId) as
    | {
        kind: 'text' | 'file';
        part_json: string;
        native_guid: string | null;
        native_row_id: number | null;
        state: string;
        account_id: string;
        snapshot_json: string;
        claimed_at: number | null;
      }
    | undefined;
  if (!row || !['accepted', 'observed'].includes(row.state) || !row.native_guid || row.claimed_at === null) return null;
  const snapshot = JSON.parse(row.snapshot_json) as ImessageSendSnapshot;
  const part = JSON.parse(row.part_json) as { text: string | null; file: { filename: string; bytes: number } | null };
  const candidate = db
    .prepare(
      `SELECT m.record_id recordId,m.guid,m.row_id rowId,m.chat_guid chatGuid,
      m.timestamp,m.direction,m.service,m.body,c.is_group isGroup
    FROM imessage_messages m JOIN source_records r ON r.id=m.record_id
    JOIN imessage_chats c ON c.account_id=m.account_id AND c.chat_guid=m.chat_guid
    WHERE m.account_id=? AND m.guid=? AND r.state='live' LIMIT 2`,
    )
    .all(row.account_id, row.native_guid) as Array<{
    recordId: string;
    guid: string;
    rowId: number;
    chatGuid: string;
    timestamp: number;
    direction: string;
    service: string;
    body: string;
    isGroup: number;
  }>;
  if (candidate.length !== 1) return null;
  const message = candidate[0]!;
  if (
    message.direction !== 'outgoing' ||
    message.service.toLowerCase() !== snapshot.service ||
    message.timestamp < row.claimed_at ||
    (row.native_row_id !== null && message.rowId !== row.native_row_id)
  )
    return null;
  if (snapshot.target.kind === 'conversation') {
    if (message.chatGuid !== snapshot.target.guid) return null;
  } else {
    if (message.isGroup) return null;
    const member = db
      .prepare(`SELECT 1 FROM imessage_chat_members WHERE account_id=? AND chat_guid=? AND value=? LIMIT 1`)
      .get(row.account_id, message.chatGuid, snapshot.target.address);
    if (!member) return null;
  }
  if (row.kind === 'text' && message.body !== part.text) return null;
  if (row.kind === 'file') {
    const attachment = db
      .prepare(`SELECT 1 FROM imessage_attachments WHERE record_id=? AND transfer_name=? AND declared_size=? LIMIT 1`)
      .get(message.recordId, part.file?.filename ?? '', part.file?.bytes ?? -1);
    if (!attachment) return null;
  }
  const ambiguous =
    row.kind === 'text'
      ? db
          .prepare(
            `SELECT m.record_id FROM imessage_messages m JOIN source_records r ON r.id=m.record_id
        WHERE m.account_id=? AND m.chat_guid=? AND LOWER(m.service)=? AND m.direction='outgoing'
          AND m.timestamp>=? AND m.body=? AND r.state='live' LIMIT 2`,
          )
          .all(row.account_id, message.chatGuid, snapshot.service, row.claimed_at, part.text)
      : db
          .prepare(
            `SELECT m.record_id FROM imessage_messages m JOIN source_records r ON r.id=m.record_id
        JOIN imessage_attachments a ON a.record_id=m.record_id
        WHERE m.account_id=? AND m.chat_guid=? AND LOWER(m.service)=? AND m.direction='outgoing'
          AND m.timestamp>=? AND a.transfer_name=? AND a.declared_size=? AND r.state='live' LIMIT 2`,
          )
          .all(
            row.account_id,
            message.chatGuid,
            snapshot.service,
            row.claimed_at,
            part.file?.filename ?? '',
            part.file?.bytes ?? -1,
          );
  if (ambiguous.length !== 1) return null;
  return { recordId: message.recordId, guid: message.guid };
}
