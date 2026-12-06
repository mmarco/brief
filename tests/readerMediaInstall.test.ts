import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { installed } = createRequire(import.meta.url)('../scripts/reader-media-resources.cjs');
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

it('accepts only pinned signing variants and rejects changed executable bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-media-install-contract-'));
  const lock = {
    version: 'owned-fixture',
    outputs: { arm64: { ffmpeg: hash('legacy'), ffprobe: hash('legacy') } },
    signedOutputAlternates: { arm64: { ffmpeg: [hash('current')], ffprobe: [hash('current')] } },
  };
  try {
    mkdirSync(join(root, 'ffmpeg/arm64'), { recursive: true });
    mkdirSync(join(root, 'pdfjs/web'), { recursive: true });
    writeFileSync(join(root, 'pdfjs/web/viewer.html'), 'owned viewer');
    writeFileSync(join(root, '.installed.json'), JSON.stringify({ version: lock.version }));
    for (const content of ['legacy', 'current']) {
      for (const name of ['ffmpeg', 'ffprobe']) writeFileSync(join(root, 'ffmpeg/arm64', name), content);
      expect(installed(root, lock, 'arm64')).toBe(true);
    }
    writeFileSync(join(root, 'ffmpeg/arm64/ffprobe'), 'current with changed executable bytes');
    expect(installed(root, lock, 'arm64')).toBe(false);
    expect(installed(root, lock, 'x64')).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
