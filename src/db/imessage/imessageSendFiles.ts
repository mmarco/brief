/** Durable verified descriptors keep accepted private bytes after draft removal. */
import type { Db } from '../index';
import { draftFileRow } from '../chat/chatDraftFiles';
import type { ImessageFrozenFile } from '../../shared/web/imessageSend';

export interface ImessageFileLease {
  part_id: string;
  file_id: string;
  account_id: string;
  relative_path: string;
  filename: string;
  bytes: number;
  digest: string;
  expected_device: number;
  expected_inode: number;
}

export function imessageFileLease(db: Db, partId: string, fileId: string): ImessageFileLease | null {
  return (
    (db.prepare('SELECT * FROM imessage_send_file_leases WHERE part_id=? AND file_id=?').get(partId, fileId) as
      ImessageFileLease | undefined) ?? null
  );
}

export function leasedImessageFileAtPath(db: Db, relativePath: string): boolean {
  return !!db.prepare('SELECT 1 FROM imessage_send_file_leases WHERE relative_path=? LIMIT 1').get(relativePath);
}

export function leaseImessageFiles(db: Db, batchId: string, files: readonly ImessageFrozenFile[]): void {
  if (files.length > 20) throw new Error('imessage-file-limit');
  db.transaction(() => {
    const batch = db
      .prepare('SELECT account_id,draft_id,snapshot_json FROM imessage_send_batches WHERE id=?')
      .get(batchId) as { account_id: string; draft_id: string; snapshot_json: string } | undefined;
    if (!batch) throw new Error('imessage-batch-missing');
    const snapshot = JSON.parse(batch.snapshot_json) as { files: ImessageFrozenFile[] };
    if (JSON.stringify(snapshot.files) !== JSON.stringify(files)) throw new Error('imessage-file-snapshot-changed');
    const parts = db
      .prepare(
        "SELECT id,part_json FROM imessage_send_parts WHERE batch_id=? AND kind='file' AND predecessor_id IS NULL ORDER BY part_index",
      )
      .all(batchId) as Array<{ id: string; part_json: string }>;
    if (parts.length !== files.length) throw new Error('imessage-file-part-mismatch');
    parts.forEach((part, index) => {
      const frozen = files[index]!;
      const payload = JSON.parse(part.part_json) as { file: ImessageFrozenFile };
      if (JSON.stringify(payload.file) !== JSON.stringify(frozen) || frozen.bytes > 100 * 1024 * 1024)
        throw new Error('imessage-file-part-mismatch');
      const row = draftFileRow(db, frozen.id);
      if (
        !row ||
        row.account_id !== batch.account_id ||
        row.draft_id !== batch.draft_id ||
        row.state !== 'ready' ||
        row.bytes !== frozen.bytes ||
        row.digest !== frozen.sha256 ||
        row.filename !== frozen.filename ||
        row.expected_device === null ||
        row.expected_inode === null
      )
        throw new Error('imessage-file-not-ready');
      db.prepare(
        `INSERT OR IGNORE INTO imessage_send_file_leases
        (part_id,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode)
        VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        part.id,
        frozen.id,
        row.account_id,
        row.relative_path,
        row.filename,
        row.bytes,
        row.digest,
        row.expected_device,
        row.expected_inode,
      );
    });
  }).immediate();
}
