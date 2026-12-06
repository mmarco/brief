/**
 * Migration 085 (complete-uat-ws05-search-drive D4) on owned temporary profiles: the lifecycle table gains the
 * `access-lost` state with every existing row kept, and Drive files gain their ownership and read-revision columns.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from './index';
import { openAt } from './testing/openAt';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-access-lost-085-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ROWS = [
  ['r-current', 'current', 0, null, 'none'],
  ['r-deleted', 'deleted-at-source', 3, 'drive-deleted', 'none'],
  ['r-purged', 'deleted-from-brief', 5, null, 'pending'],
] as const;

it('rows survive the rebuild, accepts access-lost, and stamps once', () => {
  const before = openAt(path, 84);
  const insert = before.prepare(
    `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,current_version_id,deletion_reason,
      source_deleted_at,observed_at,purge_state,updated_at) VALUES(?,'google-drive','acct',?,?,NULL,?,7,8,?,9)`,
  );
  for (const [id, state, epoch, reason, purge] of ROWS) insert.run(id, state, epoch, reason, purge);
  expect(() => insert.run('r-lost', 'access-lost', 1, 'drive-access-lost', 'none')).toThrow(/CHECK constraint failed/);
  const rowsBefore = before.prepare('SELECT * FROM source_record_lifecycle ORDER BY record_id').all();
  before.close();

  const db = open(path);
  try {
    expect(db.prepare('SELECT * FROM source_record_lifecycle ORDER BY record_id').all()).toEqual(rowsBefore);
    db.prepare(
      `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,deletion_reason,observed_at,purge_state,
        updated_at) VALUES('r-lost','google-drive','acct','access-lost',1,'drive-access-lost',8,'none',9)`,
    ).run();
    expect(db.prepare("SELECT state FROM source_record_lifecycle WHERE record_id='r-lost'").pluck().get()).toBe(
      'access-lost',
    );
    // The existing invariants still hold.
    expect(() =>
      db
        .prepare(
          `INSERT INTO source_record_lifecycle(record_id,source,state,deletion_reason,purge_state,updated_at)
           VALUES('bad','google-drive','current','x','none',1)`,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/);
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='source_record_lifecycle' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .pluck()
        .all(),
    ).toEqual(['source_record_lifecycle_state', 'source_record_lifecycle_version']);
    const columns = db.prepare('PRAGMA table_info(google_drive_files)').all() as { name: string }[];
    expect(columns.map((c) => c.name)).toEqual(
      expect.arrayContaining(['owned_by_me', 'read_provider_revision', 'read_body', 'read_body_status', 'read_at']),
    );
    expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=85').pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});

it('no table references source_record_lifecycle', () => {
  const db = open(path);
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .pluck()
      .all() as string[];
    const referencing = tables.filter((table) =>
      (db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as { table: string }[]).some(
        (fk) => fk.table === 'source_record_lifecycle',
      ),
    );
    expect(referencing).toEqual([]);
  } finally {
    db.close();
  }
});

it('keeps every Drive file row through the google_drive_files rebuild, with no read text', () => {
  const before = openAt(path, 84);
  before
    .prepare(
      "INSERT INTO source_accounts(id,source,account_key,label) VALUES('acct','google-drive','me@example.test','Me')",
    )
    .run();
  before
    .prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
       VALUES('rec','acct','file','google-drive',1,'i',1,'p','live')`,
    )
    .run();
  before
    .prepare(
      `INSERT INTO google_drive_files(record_id,account_id,native_key,file_id,title,mime_type,owner_names_json,
        owner_emails_json,parent_ids_json,parent_names_json,provider_revision,context,normalized_body,normalized_preview,
        normalized_status) VALUES('rec','acct','file','file','Plan','text/plain','[]','["me@example.test"]','[]','[]','7',
        'ambiguous','','','not-downloaded')`,
    )
    .run();
  before.close();
  const db = open(path);
  try {
    expect(db.prepare('SELECT title,provider_revision,owned_by_me,read_body FROM google_drive_files').all()).toEqual([
      { title: 'Plan', provider_revision: '7', owned_by_me: null, read_body: null },
    ]);
    // A body without a read is still refused by the table itself.
    expect(() => db.prepare("UPDATE google_drive_files SET normalized_body='x'").run()).toThrow(
      /CHECK constraint failed/,
    );
  } finally {
    db.close();
  }
});
