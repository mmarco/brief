import { afterEach, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeLegacyDerivedFiles } from './legacyFiles';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function profile(): string {
  const root = mkdtempSync(join(tmpdir(), 'brief-legacy-files-'));
  dirs.push(root);
  const put = (relative: string, text = 'x'): void => {
    mkdirSync(join(root, relative, '..'), { recursive: true });
    writeFileSync(join(root, relative), text);
  };
  put('content-md/gmail/a-0123.md', '# Private mail');
  put('content-md/gmail/a-0123.md.meta');
  put('contact-md/anna.md', '# Anna');
  put('qmd/index.db', 'index');
  put('connector-state/gmail-backfill.json', '{"complete":true}');
  put('connector-state/imessage-backfill.json', '{"chatTips":{}}');
  put('connector-state/imessage-config.json', '{"backfillDays":365}');
  put('connector-state/gmail-config.json', '{"backfillDays":365}');
  put('connector-state/gmail-paused', '{"pausedAt":1}');
  put('brief-legacy-cleanup.json', '{"version":1}');
  put('memory/pg0/data/PG_VERSION', '17');
  put('memory/hindsight/prompts.log', 'extraction prompt');
  put('memory-runtime/assets/python.tar', 'runtime');
  put('source-files/gmail/acct/report.pdf', 'pdf');
  put('backups/brief-2026-09-20.db', 'backup');
  put('brief.db', 'db');
  return root;
}

it('removes only the legacy corpus, cursors, manifest, retired Gmail paused marker and parked memory store', () => {
  const root = profile();
  const result = removeLegacyDerivedFiles(root);
  expect(result.failed.map((path) => path.replaceAll('\\', '/'))).toEqual([]);
  expect(result.removed).toHaveLength(8);
  for (const gone of [
    'content-md',
    'contact-md',
    'qmd',
    'connector-state/gmail-backfill.json',
    'connector-state/imessage-backfill.json',
    'connector-state/gmail-paused',
    'brief-legacy-cleanup.json',
    'memory',
  ])
    expect(existsSync(join(root, gone)), gone).toBe(false);
  expect(readFileSync(join(root, 'connector-state/imessage-config.json'), 'utf8')).toBe('{"backfillDays":365}');
  expect(existsSync(join(root, 'connector-state/gmail-config.json'))).toBe(true);
  expect(readFileSync(join(root, 'source-files/gmail/acct/report.pdf'), 'utf8')).toBe('pdf');
  expect(readFileSync(join(root, 'backups/brief-2026-09-20.db'), 'utf8')).toBe('backup');
  expect(existsSync(join(root, 'brief.db'))).toBe(true);
  // The runtime download cache is not derived user data: kept (park-hindsight-memory P3).
  expect(readFileSync(join(root, 'memory-runtime/assets/python.tar'), 'utf8')).toBe('runtime');
  // Idempotent: nothing left to do on the next launch.
  expect(removeLegacyDerivedFiles(root)).toEqual({ removed: [], failed: [] });
});

it('retries a failed deletion on the next call without failing the boot', () => {
  const root = profile();
  let failOnce = true;
  const flaky = (path: string): void => {
    if (failOnce && path.endsWith('content-md')) {
      failOnce = false;
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
    rmSync(path, { recursive: true, force: true });
  };
  const first = removeLegacyDerivedFiles(root, flaky);
  expect(first.failed).toEqual(['content-md']);
  expect(existsSync(join(root, 'content-md'))).toBe(true);
  expect(existsSync(join(root, 'contact-md'))).toBe(false);
  const second = removeLegacyDerivedFiles(root, flaky);
  expect(second).toEqual({ removed: ['content-md'], failed: [] });
  expect(existsSync(join(root, 'content-md'))).toBe(false);
});

it('removes a symlinked legacy directory as a link, never its target', () => {
  const root = profile();
  const outside = mkdtempSync(join(tmpdir(), 'brief-legacy-target-'));
  dirs.push(outside);
  writeFileSync(join(outside, 'keep.txt'), 'keep');
  rmSync(join(root, 'contact-md'), { recursive: true, force: true });
  symlinkSync(outside, join(root, 'contact-md'), process.platform === 'win32' ? 'junction' : 'dir');
  removeLegacyDerivedFiles(root);
  expect(existsSync(join(root, 'contact-md'))).toBe(false);
  expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
});

it('never follows a symlinked connector-state out of the profile', () => {
  const root = profile();
  const outside = mkdtempSync(join(tmpdir(), 'brief-legacy-state-'));
  dirs.push(outside);
  writeFileSync(join(outside, 'gmail-backfill.json'), 'elsewhere');
  rmSync(join(root, 'connector-state'), { recursive: true, force: true });
  symlinkSync(outside, join(root, 'connector-state'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = removeLegacyDerivedFiles(root);
  expect(result.failed.map((path) => path.replaceAll('\\', '/'))).toEqual([
    'connector-state/gmail-backfill.json',
    'connector-state/imessage-backfill.json',
    'connector-state/gmail-paused',
  ]);
  expect(readFileSync(join(outside, 'gmail-backfill.json'), 'utf8')).toBe('elsewhere');
});

it('removes a symlinked memory store as a link, never its target', () => {
  const root = profile();
  const outside = mkdtempSync(join(tmpdir(), 'brief-legacy-memory-'));
  dirs.push(outside);
  writeFileSync(join(outside, 'keep.txt'), 'keep');
  rmSync(join(root, 'memory'), { recursive: true, force: true });
  symlinkSync(outside, join(root, 'memory'), process.platform === 'win32' ? 'junction' : 'dir');
  removeLegacyDerivedFiles(root);
  expect(existsSync(join(root, 'memory'))).toBe(false);
  expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
});
