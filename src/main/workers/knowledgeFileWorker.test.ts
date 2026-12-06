import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db/index';
import {
  beginAddedKnowledgeFile,
  getAddedKnowledgeFile,
  listAddedKnowledgeFiles,
} from '../../db/knowledge/knowledgeStorage';
import {
  copyKnowledgeFiles,
  recoverKnowledgeFiles,
  recoverKnowledgeFilesOnce,
  removeKnowledgeFile,
  verifiedKnowledgeFile,
} from './knowledgeFileWorker';

const dirs: string[] = [];
const databases: Db[] = [];
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'brief-knowledge-test-'));
  dirs.push(dir);
  const db = open(':memory:');
  databases.push(db);
  return { dir, db, root: join(dir, 'owned') };
}
afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('Knowledge file worker', () => {
  it('copies same-name originals to separate verified owned files', async () => {
    const { dir, db, root } = await fixture();
    const first = join(dir, 'first.txt');
    const secondDir = join(dir, 'second');
    await mkdir(secondDir);
    const second = join(secondDir, 'first.txt');
    await writeFile(first, 'alpha');
    await writeFile(second, 'beta');
    const results = await copyKnowledgeFiles(db, root, [
      { path: first, name: 'first.txt', mime: 'text/plain' },
      { path: second, name: 'first.txt', mime: 'text/plain' },
    ]);
    expect(results).toHaveLength(2);
    expect(results.every((result) => result.state === 'ready')).toBe(true);
    const rows = listAddedKnowledgeFiles(db);
    expect(rows.map((row) => row.name)).toEqual(['first.txt', 'first.txt']);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
    const owned = await Promise.all(rows.map((row) => verifiedKnowledgeFile(db, root, row.id)));
    expect(owned.every(Boolean)).toBe(true);
    expect((await Promise.all(owned.map((path) => readFile(path!, 'utf8')))).sort()).toEqual(['alpha', 'beta']);
    expect(await readFile(first, 'utf8')).toBe('alpha');
    await rm(first);
    await rm(second);
    expect(await Promise.all(rows.map((row) => verifiedKnowledgeFile(db, root, row.id)))).toEqual(owned);
  });

  it('rejects a symlink without publishing a row', async () => {
    const { dir, db, root } = await fixture();
    const original = join(dir, 'original.txt');
    const selected = join(dir, 'link.txt');
    await writeFile(original, 'keep');
    try {
      await symlink(original, selected);
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }
    const [result] = await copyKnowledgeFiles(db, root, [{ path: selected, name: 'link.txt' }]);
    expect(result?.state).toBe('failed');
    expect(listAddedKnowledgeFiles(db)).toEqual([]);
    expect(await readFile(original, 'utf8')).toBe('keep');
  });

  it('leaves no visible row after a failed or cancelled selection', async () => {
    const { dir, db, root } = await fixture();
    const original = join(dir, 'original.txt');
    await writeFile(original, 'keep');
    const abort = new AbortController();
    abort.abort();
    const cancelled = await copyKnowledgeFiles(db, root, [{ path: original, name: 'original.txt' }], {
      signal: abort.signal,
    });
    const failed = await copyKnowledgeFiles(db, root, [{ path: join(dir, 'missing.txt'), name: 'missing.txt' }]);
    expect(cancelled[0]?.state).toBe('cancelled');
    expect(failed[0]?.state).toBe('failed');
    expect(listAddedKnowledgeFiles(db)).toEqual([]);
    expect(await readFile(original, 'utf8')).toBe('keep');
  });

  it('keeps a completed file when another selection fails', async () => {
    const { dir, db, root } = await fixture();
    const original = join(dir, 'good.txt');
    await writeFile(original, 'good');
    const results = await copyKnowledgeFiles(db, root, [
      { path: original, name: 'good.txt' },
      { path: join(dir, 'missing.txt'), name: 'missing.txt' },
    ]);
    expect(results.map((result) => result.state)).toEqual(['ready', 'failed']);
    expect(listAddedKnowledgeFiles(db).map((row) => row.name)).toEqual(['good.txt']);
    expect(await readFile(original, 'utf8')).toBe('good');
  });

  it('clears a journaled partial copy after restart', async () => {
    const { db, root } = await fixture();
    const id = '11111111-1111-4111-8111-111111111111';
    await mkdir(root);
    beginAddedKnowledgeFile(db, { id, name: 'half.txt' }, 1);
    await writeFile(join(root, `${id}.part`), 'half');
    expect(listAddedKnowledgeFiles(db)).toEqual([]);
    await recoverKnowledgeFiles(db, root);
    expect(await readdir(root)).toEqual([]);
    expect(listAddedKnowledgeFiles(db)).toEqual([]);
  });

  it('shares startup recovery and never sweeps file work started after it', async () => {
    const { db, root } = await fixture();
    const first = recoverKnowledgeFilesOnce(db, root);
    expect(recoverKnowledgeFilesOnce(db, root)).toBe(first);
    await first;
    const activeCopy = '11111111-1111-4111-8111-111111111111';
    beginAddedKnowledgeFile(db, { id: activeCopy, name: 'active.txt' }, 1);
    const stage = join(root, `${activeCopy}.part`);
    await writeFile(stage, 'active bytes');

    await recoverKnowledgeFilesOnce(db, root);

    expect(await readFile(stage, 'utf8')).toBe('active bytes');
  });

  it('recovers other rows even when one owned path is obstructed', async () => {
    const { db, root } = await fixture();
    const blocked = '11111111-1111-4111-8111-111111111111';
    const clean = '22222222-2222-4222-8222-222222222222';
    await mkdir(root);
    beginAddedKnowledgeFile(db, { id: blocked, name: 'blocked.txt' }, 1);
    beginAddedKnowledgeFile(db, { id: clean, name: 'clean.txt' }, 2);
    await mkdir(join(root, `${blocked}.bin`));
    await writeFile(join(root, `${clean}.part`), 'partial');
    await expect(recoverKnowledgeFiles(db, root)).rejects.toThrow('knowledge-file-obstructed');
    expect(await readdir(root)).toEqual([`${blocked}.bin`]);
    expect(listAddedKnowledgeFiles(db)).toEqual([]);
  });

  it('recovers interrupted staging and confirmed removal without touching the original', async () => {
    const { dir, db, root } = await fixture();
    const original = join(dir, 'original.txt');
    await writeFile(original, 'keep');
    const [result] = await copyKnowledgeFiles(db, root, [{ path: original, name: 'original.txt' }]);
    expect(result?.state).toBe('ready');
    if (result?.state !== 'ready') throw new Error('copy failed');
    expect(getAddedKnowledgeFile(db, result.id)).not.toBeNull();
    await removeKnowledgeFile(db, root, result.id);
    expect(getAddedKnowledgeFile(db, result.id)).toBeNull();
    await recoverKnowledgeFiles(db, root);
    expect(await readdir(root)).toEqual([]);
    expect(await readFile(original, 'utf8')).toBe('keep');
  });
});
