import type { FileNodeId } from '../../shared/node/fileNodeId';
/** Operation-owned descriptors keep accepted private bytes independent of draft rows. */
import type { Db } from '../index';
import { draftFileRow } from '../chat/chatDraftFiles';

export interface WhatsappFileLease {
  operation_id: string;
  file_id: string;
  account_id: string;
  relative_path: string;
  filename: string;
  bytes: number;
  digest: string;
  expected_device: FileNodeId;
  expected_inode: FileNodeId;
}

export function whatsappFileLease(db: Db, operationId: string, fileId: string): WhatsappFileLease | null {
  return (
    (db
      .prepare('SELECT * FROM whatsapp_send_file_leases WHERE operation_id=? AND file_id=?')
      .get(operationId, fileId) as WhatsappFileLease | undefined) ?? null
  );
}

export function leasedWhatsappFileAtPath(db: Db, relativePath: string): boolean {
  return !!db.prepare('SELECT 1 FROM whatsapp_send_file_leases WHERE relative_path=? LIMIT 1').get(relativePath);
}

export function acquireWhatsappFileLeases(db: Db, operationId: string, fileIds: string[]): void {
  const operation = db
    .prepare(
      `SELECT b.account_id,b.draft_id,o.kind,o.part_json FROM whatsapp_send_operations o
    JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE o.id=?`,
    )
    .get(operationId) as { account_id: string; draft_id: string; kind: string; part_json: string } | undefined;
  if (!operation || operation.kind !== 'file' || fileIds.length !== 1)
    throw new Error('whatsapp-file-operation-mismatch');
  const part = JSON.parse(operation.part_json) as {
    file?: { id: string; sha256: string; bytes: number; filename: string };
  };
  if (!part.file || part.file.id !== fileIds[0]) throw new Error('whatsapp-file-operation-mismatch');
  db.transaction(() => {
    for (const fileId of fileIds) {
      const row = draftFileRow(db, fileId);
      if (
        !row ||
        row.account_id !== operation.account_id ||
        row.draft_id !== operation.draft_id ||
        row.state !== 'ready' ||
        row.bytes !== part.file!.bytes ||
        row.digest !== part.file!.sha256 ||
        row.filename !== part.file!.filename ||
        row.expected_device === null ||
        row.expected_inode === null
      )
        throw new Error('whatsapp-file-not-ready');
      db.prepare(
        `INSERT OR IGNORE INTO whatsapp_send_file_leases
        (operation_id,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode)
        VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        operationId,
        fileId,
        row.account_id,
        row.relative_path,
        row.filename,
        row.bytes,
        row.digest,
        row.expected_device,
        row.expected_inode,
      );
    }
  }).immediate();
}

export function releaseWhatsappFileLeases(db: Db, operationId: string): void {
  const operation = db
    .prepare('SELECT state,synchronization_pending FROM whatsapp_send_operations WHERE id=?')
    .get(operationId) as { state: string; synchronization_pending: number } | undefined;
  if (!operation || !['cancelled', 'sent'].includes(operation.state) || operation.synchronization_pending)
    throw new Error('whatsapp-file-lease-needed');
  db.prepare('DELETE FROM whatsapp_send_file_leases WHERE operation_id=?').run(operationId);
}
