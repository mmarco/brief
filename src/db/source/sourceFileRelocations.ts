/** Local ready-file relocation journal; source adapters own their job rows. */
import type { Db } from '../index';
import { stmt } from '../statements';
export interface FileRelocation {
  id: string;
  source: string;
  account_id: string;
  attachment_id: string;
  fingerprint: string;
  revision: number;
  generation: number;
  connection_generation: number;
  old_path: string;
  new_path: string;
  digest: string;
  byte_count: number;
  phase: 'prepared' | 'committed';
}
export function fileRelocations(db: Db, source: string, account?: string): FileRelocation[] {
  return (
    account
      ? stmt(db, 'SELECT * FROM source_file_relocations WHERE source=? AND account_id=? ORDER BY id LIMIT 100').all(
          source,
          account,
        )
      : stmt(db, 'SELECT * FROM source_file_relocations WHERE source=? ORDER BY id LIMIT 100').all(source)
  ) as FileRelocation[];
}
export function fileRelocation(db: Db, source: string, attachment: string): FileRelocation | undefined {
  return stmt(db, 'SELECT * FROM source_file_relocations WHERE source=? AND attachment_id=?').get(
    source,
    attachment,
  ) as FileRelocation | undefined;
}
export function prepareFileRelocation(db: Db, r: FileRelocation): void {
  stmt(
    db,
    'INSERT INTO source_file_relocations(id,source,account_id,attachment_id,fingerprint,revision,generation,connection_generation,old_path,new_path,digest,byte_count,phase) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    r.id,
    r.source,
    r.account_id,
    r.attachment_id,
    r.fingerprint,
    r.revision,
    r.generation,
    r.connection_generation,
    r.old_path,
    r.new_path,
    r.digest,
    r.byte_count,
    r.phase,
  );
}
export function commitFileRelocation(db: Db, id: string): void {
  stmt(db, "UPDATE source_file_relocations SET phase='committed' WHERE id=?").run(id);
}
export function finishFileRelocation(db: Db, id: string): void {
  stmt(db, 'DELETE FROM source_file_relocations WHERE id=?').run(id);
}
