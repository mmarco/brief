import { denyOwnedFileRead } from '../../tests/fixtures/file-read-denial';
/** Gmail compose's picked-file size (add-gmail-compose task 5.4): read now, and only for a readable regular file. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readableFileSize } from './gmailComposeRuntime';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-compose-runtime-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readableFileSize', () => {
  it("reads a regular file's size now", () => {
    const path = join(dir, 'notes.txt');
    writeFileSync(path, 'hello');
    expect(readableFileSize(path)).toBe(5);
    writeFileSync(path, 'hello again');
    expect(readableFileSize(path)).toBe(11);
  });

  it('throws for a missing file, a directory and an unreadable file', () => {
    expect(() => readableFileSize(join(dir, 'gone.txt'))).toThrow();
    mkdirSync(join(dir, 'folder'));
    expect(() => readableFileSize(join(dir, 'folder'))).toThrow();
    const locked = join(dir, 'locked.txt');
    writeFileSync(locked, 'secret');
    const restore = denyOwnedFileRead(locked);
    try {
      expect(() => readableFileSize(locked)).toThrow();
    } finally {
      restore();
    }
  });
});
