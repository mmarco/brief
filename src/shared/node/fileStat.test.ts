import { expect, it } from 'vitest';
import { mkdtemp, writeFile, lstat, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { lstatFile, statFile } from './fileStat';
import { exactNodeId, fileNodeId } from './fileNodeId';
it('captures exact native IDs with ordinary metadata and descriptor ownership', async () => {
  const root = await mkdtemp(join(tmpdir(), 'brief-exact-stat-'));
  try {
    const path = join(root, 'owned');
    await writeFile(path, 'owned');
    const exact = await lstat(path, { bigint: true }),
      ordinary = await lstat(path),
      stat = await lstatFile(path);
    expect(exactNodeId(stat.ino)).toBe(exact.ino);
    expect(exactNodeId(stat.dev)).toBe(exact.dev);
    expect(stat.size).toBe(5);
    expect(stat.mtimeMs).toBe(ordinary.mtimeMs);
    expect(stat.isFile()).toBe(true);
    const file = await open(path, 'r');
    try {
      expect((await statFile(file)).ino).toBe(stat.ino);
    } finally {
      await file.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('keeps precise tagged uint64 IDs as SQLite TEXT under the existing INTEGER affinity', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE owned(expected_device INTEGER,expected_inode INTEGER)');
    const device = fileNodeId(18446744073709551615n, 'win32'),
      inode = fileNodeId(9007199254740993n, 'win32');
    db.prepare('INSERT INTO owned VALUES(?,?)').run(device, inode);
    expect(db.prepare('SELECT *,typeof(expected_inode) AS storage FROM owned').get()).toEqual({
      expected_device: device,
      expected_inode: inode,
      storage: 'text',
    });
  } finally {
    db.close();
  }
});
