import type { Db } from '../index.js';

export interface WhatsappReleaseStoreRow {
  store_id: string;
  store_epoch: string;
  account_id: string | null;
}

export interface WhatsappReleaseProofRow {
  store_epoch: string;
  account_id: string | null;
  account_generation: number | null;
  retention: string;
}

export function whatsappReleaseStoreRow(db: Db, storeId: string): WhatsappReleaseStoreRow | undefined {
  return db.prepare('SELECT store_id,store_epoch,account_id FROM whatsapp_stores WHERE store_id=?').get(storeId) as
    WhatsappReleaseStoreRow | undefined;
}

export function whatsappAcceptedStoreOwner(
  db: Db,
  storeEpoch: string,
): { accountId: string; generation: number } | undefined {
  return db
    .prepare(
      `SELECT account_id accountId,account_generation generation
       FROM whatsapp_send_batches WHERE store_binding=? LIMIT 1`,
    )
    .get(storeEpoch) as { accountId: string; generation: number } | undefined;
}

export function whatsappReleaseProof(db: Db, storeId: string): WhatsappReleaseProofRow | undefined {
  return db
    .prepare(
      'SELECT store_epoch,account_id,account_generation,retention FROM whatsapp_store_release_proofs WHERE store_id=?',
    )
    .get(storeId) as WhatsappReleaseProofRow | undefined;
}

export function recordWhatsappReleaseProof(
  db: Db,
  input: {
    storeId: string;
    storeEpoch: string;
    accountId: string | null;
    accountGeneration: number | null;
    retention: 'keep' | 'delete';
    mirroredAt: number;
  },
): void {
  db.prepare(
    `INSERT INTO whatsapp_store_release_proofs
     (store_id,store_epoch,account_id,account_generation,retention,mirrored_at)
     VALUES(?,?,?,?,?,?)`,
  ).run(input.storeId, input.storeEpoch, input.accountId, input.accountGeneration, input.retention, input.mirroredAt);
}
