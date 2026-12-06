/** D90: media resources stay in the worktree during dev, never in Brief-Dev.app. */
import { app } from 'electron';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readFile, lstat } from 'node:fs/promises';
import { isDevBuild } from '../env';
import { machOPayloadHash } from '../../shared/node/machOPayload';
import { nativeMediaProcess } from './media-av';
import lock from '../../../reader-media.lock.json';
export function readerMediaResourceRoot(): string {
  return isDevBuild()
    ? resolve(process.env.BRIEF_DEV_PROJECT_DIR ?? app.getAppPath(), 'resources/reader-media')
    : join(process.resourcesPath, 'reader-media');
}
export function pdfHostRoot(): string {
  return isDevBuild()
    ? resolve(process.env.BRIEF_DEV_PROJECT_DIR ?? app.getAppPath(), 'resources/pdfjs-host')
    : join(process.resourcesPath, 'pdfjs-host');
}
function mediaHelperTarget(root: string) {
  const arch = process.arch;
  if (arch !== 'arm64' && arch !== 'x64') throw Error('preview-helper-unavailable');
  const windows = process.platform === 'win32';
  if (windows && arch !== 'arm64') throw Error('preview-helper-unavailable');
  const executable = (name: string) => name + (windows ? '.exe' : '');
  return {
    helpers: {
      ffmpeg: join(root, 'ffmpeg', arch, executable('ffmpeg')),
      ffprobe: join(root, 'ffmpeg', arch, executable('ffprobe')),
    },
    expected: windows ? lock.artifacts['win32-arm64'].outputs : lock.payloads[arch],
    hash: (bytes: Buffer) => (windows ? createHash('sha256').update(bytes).digest('hex') : machOPayloadHash(bytes)),
  };
}
export async function verifiedMediaHelpers(
  root = readerMediaResourceRoot(),
  signal: AbortSignal = new AbortController().signal,
  observe?: (pid: number, active: boolean) => void,
): Promise<{ ffmpeg: string; ffprobe: string }> {
  const { helpers, expected, hash } = mediaHelperTarget(root);
  for (const name of ['ffmpeg', 'ffprobe'] as const) {
    const path = helpers[name],
      info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024 || !expected?.[name])
      throw Error('preview-helper-unavailable');
    const bytes = await readFile(path, { signal });
    if (hash(bytes) !== expected[name]) throw Error('preview-helper-unavailable');
    // A cold Windows CreateProcessW can take over ten seconds before resuming
    // a freshly installed helper. Keep this allowance separate from conversion deadlines.
    const version = await nativeMediaProcess(
      path,
      ['-version'],
      signal,
      process.platform === 'win32' ? 20_000 : 5000,
      undefined,
      observe,
    );
    if (
      !version.startsWith(name + ' version ' + lock.sources.ffmpeg.version + ' ') ||
      version.includes('--enable-gpl') ||
      version.includes('--enable-nonfree') ||
      !version.includes('--disable-network')
    )
      throw Error('preview-helper-unavailable');
  }
  return helpers;
}
