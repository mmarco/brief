import { expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));
const { verifiedMediaHelpers } = await import('../src/main/media/media-resources');
it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64')(
  'verifies exact Windows ARM64 converter bytes and versions in Unicode resources, rejecting tampering',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-media-resources-Ω & '));
    try {
      const folder = join(root, 'ffmpeg', 'arm64');
      mkdirSync(folder, { recursive: true });
      for (const name of ['ffmpeg', 'ffprobe'])
        copyFileSync(resolve('resources/reader-media/ffmpeg/arm64', name + '.exe'), join(folder, name + '.exe'));
      const helpers = await verifiedMediaHelpers(root);
      expect(helpers).toEqual({ ffmpeg: join(folder, 'ffmpeg.exe'), ffprobe: join(folder, 'ffprobe.exe') });
      const tampered = join(root, 'unverified-copy');
      const badFolder = join(tampered, 'ffmpeg', 'arm64');
      mkdirSync(badFolder, { recursive: true });
      for (const name of ['ffmpeg', 'ffprobe'])
        copyFileSync(resolve('resources/reader-media/ffmpeg/arm64', name + '.exe'), join(badFolder, name + '.exe'));
      appendFileSync(join(badFolder, 'ffmpeg.exe'), Buffer.from([0]));
      const observed = vi.fn();
      await expect(verifiedMediaHelpers(tampered, undefined, observed)).rejects.toThrow('preview-helper-unavailable');
      expect(observed).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
  60000,
);
