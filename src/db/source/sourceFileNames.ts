import type { FileNodeId } from '../../shared/node/fileNodeId';
/** Durable filename ownership shared by publication and local relocation. */
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource } from '../../source/contract';
import { sourceFileCandidates, sourceFileCollisionKey, sourceFileMinute } from '../../shared/node/sourceFileName';
export interface FileNameReservation {
  source: string;
  account_id: string;
  attachment_id: string;
  fingerprint: string;
  basename: string;
  name_key: string;
  minute: string;
  token: string;
  device: FileNodeId;
  inode: FileNodeId;
}
export function fileNameReservation(
  db: Db,
  source: string,
  account: string,
  basename: string,
): FileNameReservation | undefined {
  return stmt(db, 'SELECT * FROM source_file_names WHERE source=? AND account_id=? AND name_key=?').get(
    source,
    account,
    sourceFileCollisionKey(basename),
  ) as FileNameReservation | undefined;
}
export function reserveFileName(
  db: Db,
  source: string,
  account: string,
  attachment: string,
  fingerprint: string,
  leaf: string,
  timestamp: number | null | undefined,
  token: string,
  device: FileNodeId,
  inode: FileNodeId,
  blocked: (relative: string) => boolean,
  now = Date.now(),
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): FileNameReservation {
  return db
    .transaction(() => {
      const prior = stmt(
        db,
        'SELECT * FROM source_file_names WHERE source=? AND attachment_id=? AND fingerprint=? AND token<>? ORDER BY rowid DESC LIMIT 1',
      ).get(source, attachment, fingerprint, '') as FileNameReservation | undefined;
      const frozen = stmt(
        db,
        'SELECT minute FROM source_file_names WHERE source=? AND attachment_id=? AND fingerprint=? ORDER BY rowid LIMIT 1',
      ).get(source, attachment, fingerprint) as { minute: string } | undefined;
      const minute = frozen?.minute ?? sourceFileMinute(timestamp, now, timezone);
      if (prior) {
        const relocating = stmt(
          db,
          'SELECT 1 FROM source_file_relocations WHERE source=? AND account_id=? AND new_path=? AND id<>? LIMIT 1',
        ).get(source, account, account + '/' + prior.basename, token);
        requireSource(
          prior.token === token || (!relocating && !blocked(account + '/' + prior.basename)),
          'file-name-busy',
        );
        stmt(
          db,
          'UPDATE source_file_names SET token=?,device=?,inode=? WHERE source=? AND account_id=? AND name_key=?',
        ).run(token, device, inode, source, account, prior.name_key);
        return { ...prior, token, device, inode };
      }
      for (const basename of sourceFileCandidates(leaf, minute, attachment)) {
        const name_key = sourceFileCollisionKey(basename);
        if (fileNameReservation(db, source, account, basename) || blocked(account + '/' + basename)) continue;
        stmt(
          db,
          'INSERT INTO source_file_names(source,account_id,attachment_id,fingerprint,basename,name_key,minute,token,device,inode) VALUES(?,?,?,?,?,?,?,?,?,?)',
        ).run(source, account, attachment, fingerprint, basename, name_key, minute, token, device, inode);
        return {
          source,
          account_id: account,
          attachment_id: attachment,
          fingerprint,
          basename,
          name_key,
          minute,
          token,
          device,
          inode,
        };
      }
      return requireSource(false, 'file-name-conflict') as never;
    })
    .immediate();
}
/** An external occupant is never ours to clean. Keep its collision key reserved. */
export function retireFileName(db: Db, r: FileNameReservation): void {
  stmt(db, "UPDATE source_file_names SET token='' WHERE source=? AND account_id=? AND name_key=? AND token=?").run(
    r.source,
    r.account_id,
    r.name_key,
    r.token,
  );
}
/** Retention cleanup releases the account namespace only after its files settle. */
export function deleteAccountFileNames(db: Db, source: string, account: string): void {
  stmt(db, 'DELETE FROM source_file_names WHERE source=? AND account_id=?').run(source, account);
}
