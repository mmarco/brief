/** Bounded private journal reads for the shared readonly reader lanes. */
import type { Db } from '../index';
import { encodeChatCursor, decodeChatCursor } from '../_cursor';
import type { WhatsappBatch, WhatsappOperation, WhatsappGroupCreationResult } from '../../shared/web/whatsappSend';

interface BatchRow {
  id: string;
  draft_id: string;
  draft_revision: number;
  account_id: string;
  target_jid: string | null;
  created_at: number;
}
interface OperationRow {
  id: string;
  batch_id: string;
  part_index: number;
  kind: WhatsappOperation['kind'];
  request_digest: string;
  state: WhatsappOperation['state'];
  native_message_id: string | null;
  error_code: string | null;
  synchronization_pending: number;
  part_json: string | null;
  result_json: string | null;
  root_operation_id: string | null;
  parent_operation_id: string | null;
  attempt_ordinal: number | null;
  selected_group_jid: string | null;
}
export interface WhatsappBatchQuery {
  accountId: string;
  draftId?: string;
  /** Only batches sent to this one chat: the conversation's sends (messaging-polish D4). */
  targetJid?: string;
  cursor?: string;
  limit?: number;
}
export interface WhatsappBatchPage {
  rows: WhatsappBatch[];
  nextCursor: string | null;
}

/** The text or file name a frozen part sends; nothing for a group creation or an unreadable part. */
function partContent(row: OperationRow): { text: string } | { filename: string } | Record<string, never> {
  if (!row.part_json || row.kind === 'create-group') return {};
  try {
    const part = JSON.parse(row.part_json) as { text?: unknown; file?: { filename?: unknown } };
    if (row.kind === 'text' && typeof part.text === 'string') return { text: part.text };
    if (row.kind === 'file' && typeof part.file?.filename === 'string') return { filename: part.file.filename };
  } catch {
    // A part the reader cannot parse shows without its content.
  }
  return {};
}
const operation = (row: OperationRow): WhatsappOperation => ({
  id: row.id,
  batchId: row.batch_id,
  partIndex: row.part_index,
  kind: row.kind,
  requestDigest: row.request_digest,
  state: row.state,
  nativeMessageId: row.native_message_id,
  errorCode: row.error_code,
  synchronizationPending: row.synchronization_pending === 1,
  ...partContent(row),
  ...(row.kind === 'create-group' ? { userSelectedGroupJid: row.selected_group_jid } : {}),
  ...(row.root_operation_id && row.parent_operation_id && row.attempt_ordinal
    ? {
        lineage: {
          rootOperationId: row.root_operation_id,
          parentOperationId: row.parent_operation_id,
          attemptOrdinal: row.attempt_ordinal,
        },
      }
    : {}),
  ...(row.kind === 'create-group'
    ? { groupResult: row.result_json ? (JSON.parse(row.result_json) as WhatsappGroupCreationResult) : null }
    : {}),
});
export function getWhatsappOperation(db: Db, accountId: string, id: string): WhatsappOperation | null {
  if (!accountId || accountId.length > 512) throw new Error('invalid-whatsapp-account');
  const row = db
    .prepare(
      `SELECT o.*,s.root_operation_id,s.parent_operation_id,s.attempt_ordinal,r.selected_group_jid
      FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
      LEFT JOIN whatsapp_send_successors s ON s.successor_operation_id=o.id
      LEFT JOIN whatsapp_send_group_resolutions r ON r.operation_id=o.id
      WHERE o.id=? AND b.account_id=?`,
    )
    .get(id, accountId) as OperationRow | undefined;
  return row ? operation(row) : null;
}
export function getWhatsappBatch(db: Db, accountId: string, id: string): WhatsappBatch | null {
  if (!accountId || accountId.length > 512) throw new Error('invalid-whatsapp-account');
  const row = db
    .prepare(
      `SELECT b.id,COALESCE(s.origin_draft_id,b.draft_id) AS draft_id,
        COALESCE(s.origin_draft_revision,b.draft_revision) AS draft_revision,
        b.account_id,b.target_jid,b.created_at FROM whatsapp_send_batches b
        LEFT JOIN whatsapp_send_successors s ON s.successor_batch_id=b.id
        WHERE b.id=? AND b.account_id=?`,
    )
    .get(id, accountId) as BatchRow | undefined;
  if (!row) return null;
  const operations = db
    .prepare(
      `SELECT o.*,s.root_operation_id,s.parent_operation_id,s.attempt_ordinal,r.selected_group_jid
      FROM whatsapp_send_operations o LEFT JOIN whatsapp_send_successors s ON s.successor_operation_id=o.id
      LEFT JOIN whatsapp_send_group_resolutions r ON r.operation_id=o.id
      WHERE o.batch_id=? ORDER BY o.part_index`,
    )
    .all(id) as OperationRow[];
  return {
    id: row.id,
    draftId: row.draft_id,
    revision: row.draft_revision,
    accountId: row.account_id,
    targetJid: row.target_jid,
    createdAt: row.created_at,
    operations: operations.map(operation),
  };
}

export function listWhatsappBatches(db: Db, input: WhatsappBatchQuery): WhatsappBatchPage {
  if (!input.accountId || input.accountId.length > 512) throw new Error('invalid-whatsapp-account');
  if (input.draftId !== undefined && (!input.draftId || input.draftId.length > 512))
    throw new Error('invalid-whatsapp-draft');
  if (input.targetJid !== undefined && (!input.targetJid || input.targetJid.length > 512))
    throw new Error('invalid-whatsapp-target');
  const limit = Math.min(50, Math.max(1, input.limit ?? 20));
  const scope = `whatsapp-batches:${input.accountId}:${input.draftId ?? ''}:${input.targetJid ?? ''}`;
  const cursor = input.cursor ? decodeChatCursor(input.cursor, scope) : null;
  const at = cursor ? Number(cursor.order) : null;
  if (at !== null && !Number.isSafeInteger(at)) throw new Error('invalid-whatsapp-cursor');
  const rows = db
    .prepare(
      `SELECT b.id,COALESCE(s.origin_draft_id,b.draft_id) AS draft_id,
      COALESCE(s.origin_draft_revision,b.draft_revision) AS draft_revision,
      b.account_id,b.target_jid,b.created_at FROM whatsapp_send_batches b
      LEFT JOIN whatsapp_send_successors s ON s.successor_batch_id=b.id
    WHERE b.account_id=? AND (? IS NULL OR COALESCE(s.origin_draft_id,b.draft_id)=?)
      AND (? IS NULL OR b.target_jid=?)
      AND (? IS NULL OR b.created_at<? OR (b.created_at=? AND b.id<?))
    ORDER BY b.created_at DESC,b.id DESC LIMIT ?`,
    )
    .all(
      input.accountId,
      input.draftId ?? null,
      input.draftId ?? null,
      input.targetJid ?? null,
      input.targetJid ?? null,
      at,
      at,
      at,
      cursor?.id ?? null,
      limit + 1,
    ) as BatchRow[];
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map((row) => getWhatsappBatch(db, input.accountId, row.id)!),
    nextCursor: rows.length > limit && last ? encodeChatCursor(scope, String(last.created_at), last.id) : null,
  };
}
