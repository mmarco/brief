import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readonlySqlText } from '../e2e/helpers/readonlySql';
it('reads scalar aggregate and text evidence and releases the profile handle after each query', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-qa-sql-Ω & '));
  try {
    const file = join(root, 'brief.db');
    const db = new Database(file);
    db.exec("CREATE TABLE held (value TEXT); INSERT INTO held VALUES ('held text')");
    db.close();
    expect(readonlySqlText(file, 'SELECT count(*) FROM held')).toBe('1');
    expect(readonlySqlText(file, 'SELECT value FROM held')).toBe('held text');
    expect(readonlySqlText(file, 'SELECT NULL')).toBe('');
    expect(readonlySqlText(file, 'SELECT value FROM held WHERE 0')).toBe('');
    const before = readFileSync(file);
    expect(() => readonlySqlText(file, 'DELETE FROM held RETURNING value')).toThrow();
    expect(readFileSync(file)).toEqual(before);
    const moved = join(root, 'closed.db');
    renameSync(file, moved);
    expect(existsSync(moved)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
it('missing evidence database is never created by a read assertion', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-qa-sql-missing-'));
  try {
    const file = join(root, 'absent.db');
    expect(() => readonlySqlText(file, 'SELECT 1')).toThrow();
    expect(existsSync(file)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
