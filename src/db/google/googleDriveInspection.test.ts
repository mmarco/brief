import { it, expect } from 'vitest';
import { open } from '../index';
import { activateGoogleDrive } from './googleDriveAccounts';
import { googleDriveSummaries, inspectGoogleDrive } from './googleDriveInspection';
import { setSourceEnabled } from '../source/sourceAccounts';
import { getSourceRecord } from '../source/sourceRecords';
import { googleDriveRepository } from './googleDriveRepository';

it('reports Drive import, interruption, retained and cleanup states without inventing coverage', () => {
  const db = open(':memory:');
  try {
    expect(googleDriveSummaries(db)[0]).toMatchObject({ phase: 'not-imported', count: 0, enabled: false });
    const account = activateGoogleDrive(db, 'a@example.com');
    expect(googleDriveSummaries(db)[0]).toMatchObject({ phase: 'importing', count: 0, enabled: true });
    db.prepare(
      "INSERT INTO google_drive_account_state(account_id,next_corpus_index,last_success_at,last_error) VALUES(?,0,NULL,'rate-limited')",
    ).run(account.id);
    expect(googleDriveSummaries(db)[0]).toMatchObject({ phase: 'interrupted', count: 0, enabled: true });
    db.prepare('UPDATE google_drive_account_state SET last_success_at=?,last_error=NULL WHERE account_id=?').run(
      Date.now(),
      account.id,
    );
    expect(googleDriveSummaries(db)[0]).toMatchObject({ phase: 'complete', count: 0, enabled: true });
    setSourceEnabled(db, account.id, false);
    expect(googleDriveSummaries(db)[0]).toMatchObject({ phase: 'retained', count: 0, enabled: false });
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
    expect(googleDriveSummaries(db)[0]).toMatchObject({ phase: 'cleanup-pending', count: 0 });
  } finally {
    db.close();
  }
});

// Value: protects=folder names are resolved from current metadata even when a child arrived first or the folder was renamed later; fails_when=the stored child keeps an empty or stale parent-name snapshot; why_new=existing inspection tests cover state only; seam=none
it('resolves a child folder from the current account after out-of-order import and rename', () => {
  const db = open(':memory:');
  try {
    const account = activateGoogleDrive(db, 'folders@example.com');
    const record =
      db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
   VALUES(?,?,?,'google-drive',1,'input',1,'payload','live')`);
    const file =
      db.prepare(`INSERT INTO google_drive_files(record_id,account_id,native_key,file_id,title,mime_type,description,
   owner_names_json,owner_emails_json,parent_ids_json,parent_names_json,created_at,modified_at,size,web_view_link,
   provider_revision,context,timestamp,normalized_title,normalized_body,normalized_preview,normalized_status)
   VALUES(?,?,?,?,?,?,NULL,'[]','[]',?,'[]',NULL,NULL,NULL,NULL,NULL,'ambiguous',NULL,?,'','','not-downloaded')`);
    record.run('child', account.id, 'child');
    file.run(
      'child',
      account.id,
      'child',
      'child',
      'Plan',
      'application/vnd.google-apps.document',
      '["folder"]',
      'Plan',
    );
    expect(inspectGoogleDrive(db, 'child')?.parentNames).toEqual([]);
    expect(inspectGoogleDrive(db, 'child')?.bodyFormat).toBe('text');
    record.run('folder', account.id, 'folder');
    file.run(
      'folder',
      account.id,
      'folder',
      'folder',
      'First name',
      'application/vnd.google-apps.folder',
      '[]',
      'First name',
    );
    expect(inspectGoogleDrive(db, 'child')?.parentNames).toEqual(['First name']);
    expect(googleDriveRepository.readStored(db, getSourceRecord(db, 'child')!)?.payload).toMatchObject({
      parentNames: ['First name'],
    });
    db.prepare("UPDATE google_drive_files SET title='Renamed folder' WHERE file_id='folder'").run();
    expect(inspectGoogleDrive(db, 'child')?.parentNames).toEqual(['Renamed folder']);
    expect(googleDriveRepository.readStored(db, getSourceRecord(db, 'child')!)?.payload).toMatchObject({
      parentNames: ['Renamed folder'],
    });
    db.prepare("UPDATE source_records SET state='deleted' WHERE id='folder'").run();
    expect(inspectGoogleDrive(db, 'child')?.parentNames).toEqual([]);
  } finally {
    db.close();
  }
});
