import type { Db } from '../index';

export interface WhatsappActionLocation {
  accountId: string;
  batchId: string;
  revision: number;
}

/** Small main-owned authorization lookup; display details stay on reader lanes. */
export function whatsappBatchLocation(db: Db, batchId: string): WhatsappActionLocation | null {
  const row = db
    .prepare('SELECT account_id accountId,id batchId,draft_revision revision FROM whatsapp_send_batches WHERE id=?')
    .get(batchId) as WhatsappActionLocation | undefined;
  return row ?? null;
}

export function whatsappOperationLocation(db: Db, operationId: string): WhatsappActionLocation | null {
  const row = db
    .prepare(
      `SELECT b.account_id accountId,b.id batchId,b.draft_revision revision
       FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE o.id=?`,
    )
    .get(operationId) as WhatsappActionLocation | undefined;
  return row ?? null;
}

export function whatsappPreparedAuthorization(db: Db, operationId: string): string | null {
  const row = db
    .prepare(
      `SELECT a.id FROM whatsapp_send_authorizations a
       JOIN whatsapp_send_operations o ON o.id=a.operation_id
       WHERE a.operation_id=? AND a.state='prepared' AND o.state='prepared'
       ORDER BY a.ordinal DESC LIMIT 1`,
    )
    .get(operationId) as { id: string } | undefined;
  return row?.id ?? null;
}

export function whatsappAcceptedBatchId(
  db: Db,
  accountId: string,
  draftId: string,
  revision: number,
  action: 'send' | 'create-group',
): string | null {
  const row = db
    .prepare('SELECT id FROM whatsapp_send_batches WHERE account_id=? AND draft_id=? AND draft_revision=? AND action=?')
    .get(accountId, draftId, revision, action) as { id: string } | undefined;
  return row?.id ?? null;
}
