import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const require = createRequire(import.meta.url);
const archiveBytes = Buffer.from('fixture for the prepared source archive');
const sha256 = createHash('sha256').update(archiveBytes).digest('hex');
const sourceCommit = 'a'.repeat(40);

describe('wacli source distribution', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'brief-wacli-release-'));
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('rejects missing or changed source archives before packaging', () => {
    const { verifyWacliSource } = require('../scripts/wacli-source-release.cjs');
    const pin = { sourceCommit, sourceArchiveSha256: sha256 };
    expect(() => verifyWacliSource(directory, 'darwin-arm64', pin)).toThrow(/prepare.*wacli/i);
    writeFileSync(join(directory, 'wacli-source.tar.gz'), 'different archive');
    expect(() => verifyWacliSource(directory, 'darwin-arm64', pin)).toThrow(/checksum/i);
  });

  it('writes a versioned source download and puts a link beside the installer', () => {
    const { verifyWacliSource, writeWacliDownloads } = require('../scripts/wacli-source-release.cjs');
    const archive = join(directory, 'wacli-source.tar.gz');
    writeFileSync(archive, archiveBytes);
    const source = verifyWacliSource(directory, 'win32-arm64', { sourceCommit, sourceArchiveSha256: sha256 });
    const installer = join(directory, 'Brief-1.92.0-windows-arm64-unsigned-setup.exe');
    writeFileSync(installer, 'fixture installer');

    const { archivePath, downloadNotesPath } = writeWacliDownloads(installer, source);
    expect(readFileSync(archivePath)).toEqual(archiveBytes);
    const notes = readFileSync(downloadNotesPath, 'utf8');
    expect(notes).toContain(`](./${basename(installer)})`);
    expect(notes).toContain(`](./${basename(archivePath)})`);
    expect(notes).toContain(sourceCommit);
    expect(notes).toContain(sha256);

    writeFileSync(archivePath, 'existing conflicting release artifact');
    expect(() => writeWacliDownloads(installer, source)).toThrow(/checksum/i);
    expect(readFileSync(archivePath, 'utf8')).toBe('existing conflicting release artifact');
  });

  it('packages the archive and notices in both desktop installers', () => {
    const config = parse(readFileSync('electron-builder.yml', 'utf8'));
    for (const [platform, target] of [
      ['mac', 'darwin-arm64'],
      ['win', 'win32-arm64'],
    ] as const) {
      expect(config[platform].extraResources).toContainEqual({
        from: `release/wacli-sources/${target}`,
        to: 'wacli-source',
        filter: ['wacli-source.tar.gz'],
      });
      expect(config[platform].extraResources).toContainEqual({
        from: 'resources/wacli-notices',
        to: 'wacli-source',
        filter: ['GPL-3.0.txt', 'NOTICE.txt'],
      });
    }
  });
});
