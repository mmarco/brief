/**
 * add-personal-test-profiles task 3.1: the copy step (design D3) on a generated source profile in the temporary
 * folder. No case reads a real profile.
 */
import Database from 'better-sqlite3';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COPIED_FILES,
  COPIED_FOLDERS,
  CopyRefusal,
  copyProfileData,
  type CopyOptions,
} from '../../scripts/personal-profiles/copy';

const made: string[] = [];
const open: Database.Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) if (db.open) db.close();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function base(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-copy-')));
  made.push(dir);
  return dir;
}

function put(path: string, content: string | Buffer = 'x'): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

/**
 * A source profile: a WAL database whose newest rows are only in the log (the writer stays open, as in a running
 * app), the data folders, and every entry that the copy must leave out.
 */
function sourceProfile(options: { keepWriterOpen?: boolean } = {}): { dir: string; writer: Database.Database } {
  const dir = join(base(), 'source');
  mkdirSync(dir);
  const writer = new Database(join(dir, 'brief.db'));
  open.push(writer);
  writer.pragma('journal_mode = WAL');
  writer.pragma('wal_autocheckpoint = 0');
  writer.exec('CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
  writer.pragma('wal_checkpoint(TRUNCATE)');
  for (let i = 0; i < 20; i++) writer.prepare('INSERT INTO notes(body) VALUES(?)').run(`row ${i}`);
  if (!options.keepWriterOpen) writer.close();

  put(join(dir, 'preferences.json'), '{"version":1}');
  put(join(dir, 'storage-maintenance.json'), '{}');
  put(join(dir, 'connector-state', 'gmail-config.json'), '{}');
  put(join(dir, 'connector-state', 'ask-keys.bin'), 'encrypted');
  put(join(dir, 'source-files', 'gmail', 'account-1', 'report.pdf'), Buffer.alloc(2048, 1));
  put(join(dir, 'slack-emoji', 'account-1', 'emoji.png'), 'png');
  put(join(dir, 'email-images', 'ab', 'image.png'), 'png');
  put(join(dir, 'media-previews', 'gmail', 'preview.jpg'), 'jpg');
  put(join(dir, 'chat-draft-files', 'account-1', 'draft.txt'), 'draft');
  put(join(dir, 'email-compose-files', 'account-1', 'file.txt'), 'file');

  put(join(dir, 'browser-profile', 'Default', 'Cookies'), 'cookie');
  put(join(dir, 'slack', 'stores', 'store.json'), '{}');
  put(join(dir, 'whatsapp', 'stores', 'store.db'), 'db');
  put(join(dir, 'Cache', 'Cache_Data', 'index'), 'c');
  put(join(dir, 'Code Cache', 'js', 'index'), 'c');
  put(join(dir, 'GPUCache', 'index'), 'c');
  put(join(dir, 'models', 'ollama', 'blob'), 'model');
  put(join(dir, 'logs', 'main.log'), 'log');
  symlinkSync('host-1234', join(dir, 'SingletonLock'));
  return { dir, writer };
}

/** Every entry under `dir` with its kind, size and modification time; the copy must change none. */
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (path: string): void => {
    for (const name of readdirSync(path).sort()) {
      const child = join(path, name);
      const info = lstatSync(child);
      const kind = info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'dir' : 'file';
      out.push(`${relative(dir, child)} ${kind} ${info.isDirectory() ? '-' : info.size} ${info.mtimeMs}`);
      if (kind === 'dir') walk(child);
    }
  };
  walk(dir);
  return out;
}

function rows(dbPath: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (db.prepare('SELECT count(*) AS n FROM notes').get() as { n: number }).n;
  } finally {
    db.close();
  }
}

function copy(source: string, target: string, options: Partial<CopyOptions> = {}) {
  const lines: string[] = [];
  const result = copyProfileData({ source, target, say: (line) => lines.push(line), ...options });
  return { result, lines };
}

describe('copyProfileData', () => {
  it('names the profile entries that it copies', () => {
    expect(COPIED_FILES).toEqual(['preferences.json', 'storage-maintenance.json']);
    expect(COPIED_FOLDERS).toEqual(
      expect.arrayContaining(['connector-state', 'source-files', 'slack-emoji', 'email-images', 'media-previews']),
    );
    for (const name of ['browser-profile', 'slack', 'whatsapp', 'models', 'logs', 'Cache'])
      expect(COPIED_FOLDERS).not.toContain(name);
  });

  for (const method of ['clone', 'plain'] as const) {
    describe(`with method ${method}`, () => {
      it('copies the database and the data folders, and no sign-in, store, cache, lock or credential', () => {
        const source = sourceProfile({ keepWriterOpen: method === 'clone' });
        const target = join(base(), 'target');
        const { result } = copy(source.dir, target, { method });

        expect(result.method).toBe(method === 'clone' ? 'clone' : 'vacuum');
        for (const name of [
          'preferences.json',
          'storage-maintenance.json',
          'connector-state/gmail-config.json',
          'source-files/gmail/account-1/report.pdf',
          'slack-emoji/account-1/emoji.png',
          'email-images/ab/image.png',
          'media-previews/gmail/preview.jpg',
          'chat-draft-files/account-1/draft.txt',
          'email-compose-files/account-1/file.txt',
        ])
          expect(existsSync(join(target, name)), name).toBe(true);
        expect(readFileSync(join(target, 'source-files/gmail/account-1/report.pdf'))).toEqual(Buffer.alloc(2048, 1));
        for (const name of [
          'browser-profile',
          'slack',
          'whatsapp',
          'Cache',
          'Code Cache',
          'GPUCache',
          'models',
          'logs',
          'SingletonLock',
          'brief.db-shm',
          'connector-state/ask-keys.bin',
          'staged-brief.db',
        ])
          expect(lstatSync(join(target, name), { throwIfNoEntry: false }), name).toBeUndefined();
        // The newest rows are only in the source's log until a checkpoint; the copy holds them too.
        expect(rows(join(target, 'brief.db'))).toBe(20);
      });

      it("leaves the source's file list, sizes and modification times as they were", () => {
        const source = sourceProfile({ keepWriterOpen: method === 'clone' });
        const before = snapshot(source.dir);
        copy(source.dir, join(base(), 'target'), { method });
        expect(snapshot(source.dir)).toEqual(before);
      });

      it("keeps the target's sign-ins and replaces its earlier data", () => {
        const source = sourceProfile();
        const target = join(base(), 'target');
        put(join(target, 'browser-profile', 'Default', 'Cookies'), 'own sign-in');
        put(join(target, 'source-files', 'gmail', 'account-1', 'stale.pdf'), 'stale');
        put(join(target, 'brief.db-shm'), 'stale');
        copy(source.dir, target, { method });

        expect(readFileSync(join(target, 'browser-profile', 'Default', 'Cookies'), 'utf8')).toBe('own sign-in');
        expect(existsSync(join(target, 'source-files', 'gmail', 'account-1', 'stale.pdf'))).toBe(false);
        expect(existsSync(join(target, 'brief.db-shm'))).toBe(false);
        expect(rows(join(target, 'brief.db'))).toBe(20);
      });
    });
  }

  it('copies the database pair again when the source changes during the copy', () => {
    const source = sourceProfile({ keepWriterOpen: true });
    const target = join(base(), 'target');
    const { result } = copy(source.dir, target, {
      method: 'clone',
      afterDatabaseCopy: (attempt) => {
        if (attempt > 1) return;
        // A checkpoint during the copy: the database file and the log header change.
        source.writer.prepare('INSERT INTO notes(body) VALUES(?)').run('late row');
        source.writer.pragma('wal_checkpoint(TRUNCATE)');
        source.writer.prepare('INSERT INTO notes(body) VALUES(?)').run('later row');
      },
    });
    expect(result.attempts).toBe(2);
    expect(rows(join(target, 'brief.db'))).toBe(22);
  });

  it('stops when the source changes during every attempt', () => {
    const source = sourceProfile();
    let tick = 0;
    expect(() =>
      copy(source.dir, join(base(), 'target'), {
        method: 'clone',
        maxAttempts: 3,
        afterDatabaseCopy: () => {
          tick += 1;
          utimesSync(join(source.dir, 'brief.db'), new Date(), new Date(Date.now() + tick * 1000));
        },
      }),
    ).toThrow(CopyRefusal);
    expect(tick).toBe(3);
  });

  it('says how much space a plain copy needs, and stops when the volume has less', () => {
    const source = sourceProfile();
    const target = join(base(), 'target');
    const { lines } = copy(source.dir, target, { method: 'plain' });
    expect(lines.some((line) => /needs about \d/.test(line))).toBe(true);

    expect(() => copy(source.dir, join(base(), 'small'), { method: 'plain', freeBytes: () => 1 })).toThrow(
      /needs about \d.*has \d/,
    );
  });

  it('refuses a source without a database, and a target inside the source', () => {
    const source = sourceProfile();
    const empty = join(base(), 'empty');
    mkdirSync(empty);
    expect(() => copy(empty, join(base(), 'target'))).toThrow(CopyRefusal);
    expect(() => copy(source.dir, join(source.dir, 'copy'))).toThrow(CopyRefusal);
    expect(() => copy(source.dir, source.dir)).toThrow(CopyRefusal);
  });
});
