import { afterEach, describe, expect, it } from 'vitest';
import { open, applyMigrations, MIGRATIONS, type Db } from '../index';
import { openAt } from '../testing/openAt';
import {
  beginAddedKnowledgeFile,
  finishAddedKnowledgeFile,
  getAddedKnowledgeFile,
  listAddedKnowledgeFiles,
  markAddedKnowledgeFileRemoving,
  removeAddedKnowledgeFileRow,
  setKnowledgeStar,
  isKnowledgeStarred,
  knowledgeRevision,
} from './knowledgeStorage';

const databases: Db[] = [];
const fresh = (): Db => {
  const db = open(':memory:');
  databases.push(db);
  return db;
};
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe('Knowledge storage', () => {
  it('moves the local revision when a file becomes visible, a star changes, or a file is hidden', () => {
    const db = fresh();
    const initial = knowledgeRevision(db);
    beginAddedKnowledgeFile(db, { id: 'a', name: 'report.pdf' }, 1);
    expect(knowledgeRevision(db)).toBe(initial);
    finishAddedKnowledgeFile(db, 'a', { bytes: 1, digest: 'a'.repeat(64), device: '1', inode: '2' }, 2);
    expect(knowledgeRevision(db)).toBe(initial + 1);
    setKnowledgeStar(db, { kind: 'added', id: 'a' }, true, 3);
    expect(knowledgeRevision(db)).toBe(initial + 2);
    markAddedKnowledgeFileRemoving(db, 'a', 4);
    expect(knowledgeRevision(db)).toBe(initial + 3);
  });
  it('upgrades schema 99 and stamps migration 100', () => {
    const db = openAt(':memory:', 99);
    databases.push(db);
    // Only migration 100 is the subject here, so a later migration does not change what this upgrade applies.
    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 100),
      ),
    ).toEqual([100]);
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=100').get()).toEqual({ version: 100 });
  });

  it('keeps same-name files distinct and hides incomplete and removing copies', () => {
    const db = fresh();
    beginAddedKnowledgeFile(db, { id: 'a', name: 'report.pdf', mime: 'application/pdf' }, 10);
    beginAddedKnowledgeFile(db, { id: 'b', name: 'report.pdf', mime: 'application/pdf' }, 11);
    expect(listAddedKnowledgeFiles(db)).toEqual([]);
    finishAddedKnowledgeFile(db, 'a', { bytes: 4, digest: 'a'.repeat(64), device: '1', inode: '2' }, 12);
    finishAddedKnowledgeFile(db, 'b', { bytes: 5, digest: 'b'.repeat(64), device: '3', inode: '4' }, 13);
    expect(listAddedKnowledgeFiles(db).map(({ id }) => id)).toEqual(['b', 'a']);
    expect(getAddedKnowledgeFile(db, 'a')?.name).toBe('report.pdf');
    markAddedKnowledgeFileRemoving(db, 'a', 14);
    expect(getAddedKnowledgeFile(db, 'a')).toBeNull();
    expect(listAddedKnowledgeFiles(db).map(({ id }) => id)).toEqual(['b']);
    removeAddedKnowledgeFileRow(db, 'a');
    expect(listAddedKnowledgeFiles(db).map(({ id }) => id)).toEqual(['b']);
  });

  it('stars one exact file and clears the star on removal', () => {
    const db = fresh();
    beginAddedKnowledgeFile(db, { id: 'a', name: 'same.txt', mime: 'text/plain' }, 10);
    beginAddedKnowledgeFile(db, { id: 'b', name: 'same.txt', mime: 'text/plain' }, 11);
    finishAddedKnowledgeFile(db, 'a', { bytes: 1, digest: 'a'.repeat(64), device: '1', inode: '2' }, 12);
    finishAddedKnowledgeFile(db, 'b', { bytes: 1, digest: 'b'.repeat(64), device: '3', inode: '4' }, 13);
    setKnowledgeStar(db, { kind: 'added', id: 'a' }, true, 14);
    expect(isKnowledgeStarred(db, { kind: 'added', id: 'a' })).toBe(true);
    expect(isKnowledgeStarred(db, { kind: 'added', id: 'b' })).toBe(false);
    markAddedKnowledgeFileRemoving(db, 'a', 15);
    removeAddedKnowledgeFileRow(db, 'a');
    expect(isKnowledgeStarred(db, { kind: 'added', id: 'a' })).toBe(false);
  });

  it('separates equal attachment names by exact record and file IDs and clears a purged record', () => {
    const db = fresh();
    db.prepare(
      "INSERT INTO source_accounts(id,source,account_key) VALUES('account','gmail','user@example.test')",
    ).run();
    for (const id of ['one', 'two'])
      db.prepare(
        `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
        VALUES(?,'account',?,'mail',1,'hash',1,'hash','live')`,
      ).run(id, id);
    const first = { kind: 'attachment' as const, recordId: 'one', attachmentId: 'file-a' };
    const second = { kind: 'attachment' as const, recordId: 'one', attachmentId: 'file-b' };
    const otherRecord = { kind: 'attachment' as const, recordId: 'two', attachmentId: 'file-a' };
    setKnowledgeStar(db, first, true, 1);
    expect(isKnowledgeStarred(db, first)).toBe(true);
    expect(isKnowledgeStarred(db, second)).toBe(false);
    expect(isKnowledgeStarred(db, otherRecord)).toBe(false);
    db.prepare("DELETE FROM source_records WHERE id='one'").run();
    expect(isKnowledgeStarred(db, first)).toBe(false);
  });
});
