import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { rmSync } from 'node:fs';
import { defaultMailIndexPath, MailNotConfiguredError } from './path.js';

function mkHome(): string {
  const home = join(tmpdir(), `brief-mail-path-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(home, 'Library', 'Mail'), { recursive: true });
  return home;
}

function placeIndex(home: string, version: string): string {
  const p = join(home, 'Library', 'Mail', version, 'MailData', 'Envelope Index');
  mkdirSync(join(home, 'Library', 'Mail', version, 'MailData'), { recursive: true });
  writeFileSync(p, 'sqlite-placeholder');
  return p;
}

describe('defaultMailIndexPath', () => {
  const homes: string[] = [];
  afterEach(() => {
    while (homes.length > 0) {
      const h = homes.pop();
      if (h) rmSync(h, { recursive: true, force: true });
    }
  });

  it('picks the only V dir when one exists', () => {
    const home = mkHome();
    homes.push(home);
    const expected = placeIndex(home, 'V10');
    expect(defaultMailIndexPath(home).replaceAll('\\', '/')).toBe(expected.replaceAll('\\', '/'));
  });

  it('prefers the highest version number across multiple V dirs', () => {
    const home = mkHome();
    homes.push(home);
    placeIndex(home, 'V8');
    placeIndex(home, 'V9');
    const newest = placeIndex(home, 'V11');
    expect(defaultMailIndexPath(home).replaceAll('\\', '/')).toBe(newest.replaceAll('\\', '/'));
  });

  it('falls through to the next-newest version if newest has no Envelope Index file', () => {
    const home = mkHome();
    homes.push(home);
    // Create V11/MailData/ but without Envelope Index — this is the
    // "Mail upgraded recently and the new format dir is empty" case.
    mkdirSync(join(home, 'Library', 'Mail', 'V11', 'MailData'), { recursive: true });
    const older = placeIndex(home, 'V10');
    expect(defaultMailIndexPath(home).replaceAll('\\', '/')).toBe(older.replaceAll('\\', '/'));
  });

  it('throws MailNotConfiguredError when no V dir exists', () => {
    const home = mkHome();
    homes.push(home);
    expect(() => defaultMailIndexPath(home)).toThrow(MailNotConfiguredError);
  });

  it('throws MailNotConfiguredError when Library/Mail itself is missing', () => {
    const home = join(tmpdir(), `brief-mail-missing-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    expect(() => defaultMailIndexPath(home)).toThrow(MailNotConfiguredError);
  });

  it('ignores non-V directories', () => {
    const home = mkHome();
    homes.push(home);
    mkdirSync(join(home, 'Library', 'Mail', 'Bundles'), { recursive: true });
    mkdirSync(join(home, 'Library', 'Mail', 'PersistenceInfo.plist'), { recursive: true });
    const v10 = placeIndex(home, 'V10');
    expect(defaultMailIndexPath(home).replaceAll('\\', '/')).toBe(v10.replaceAll('\\', '/'));
  });

  it('skips empty (zero-byte) Envelope Index files', () => {
    const home = mkHome();
    homes.push(home);
    // Empty file in V11; valid file in V10.
    mkdirSync(join(home, 'Library', 'Mail', 'V11', 'MailData'), { recursive: true });
    writeFileSync(join(home, 'Library', 'Mail', 'V11', 'MailData', 'Envelope Index'), '');
    const v10 = placeIndex(home, 'V10');
    expect(defaultMailIndexPath(home).replaceAll('\\', '/')).toBe(v10.replaceAll('\\', '/'));
  });
});
