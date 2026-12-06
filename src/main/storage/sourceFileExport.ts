/** Async verified export to a main-owned native Save-dialog destination; no provider acquisition. */
import { createHash, randomUUID } from 'node:crypto';
import { open, lstat, link, rename, unlink, type FileHandle } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve, parse, sep } from 'node:path';
import type { ResolvedSourceFile } from './sourceFileResolution';
import { openSelectedSourceFile, type SourceFileIdentity } from './sourceFileSafety';
export interface ExportDestination {
  path: string;
  overwriteConfirmed: boolean;
}
const identity = async (path: string): Promise<SourceFileIdentity | null> => {
  const info = await lstat(path).catch((e) => {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('export-destination-unsafe');
  if (process.platform === 'win32') {
    const checked = await openSelectedSourceFile(path);
    await checked.file.close();
    return checked.identity;
  }
  return { device: info.dev, inode: info.ino, size: info.size, mtimeMs: info.mtimeMs };
};
async function safeParent(path: string): Promise<void> {
  const absolute = resolve(path),
    base = parse(absolute).root;
  let cursor = base;
  for (const component of dirname(absolute).slice(base.length).split(sep)) {
    if (!component) continue;
    cursor = join(cursor, component);
    const info = await lstat(cursor);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('export-destination-unsafe');
  }
}
const equal = (a: SourceFileIdentity | null, b: SourceFileIdentity | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
export async function exportSourceFile(
  file: Pick<ResolvedSourceFile, 'filename' | 'identity' | 'bytes' | 'digest' | 'current' | 'open'>,
  choose: (filename: string) => Promise<ExportDestination | null>,
  hooks: { beforePublication?: () => Promise<void> } = {},
): Promise<boolean> {
  if (!file.current()) throw new Error('file-stale');
  const destination = await choose(file.filename);
  if (!destination) return false;
  if (!file.current()) throw new Error('file-stale');
  const path = resolve(destination.path);
  await safeParent(path);
  const before = await identity(path);
  if (before && !destination.overwriteConfirmed) throw new Error('export-overwrite-unconfirmed');
  // Never overwrite Brief's verified source inode, including a second hard-link name.
  if (before && before.device === file.identity.device && before.inode === file.identity.inode)
    throw new Error('export-source-destination');
  const temp = join(dirname(path), `.brief-export-${randomUUID()}`);
  let source: FileHandle | undefined,
    target: FileHandle | undefined,
    ownership: SourceFileIdentity | null = null;
  try {
    source = await file.open();
    target = await open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    ownership = await identity(temp);
    const hash = createHash('sha256'),
      buffer = Buffer.allocUnsafe(64 * 1024);
    let count = 0;
    for (;;) {
      if (!file.current()) throw new Error('file-stale');
      const read = await source.read(buffer, 0, buffer.length, count);
      if (!read.bytesRead) break;
      const bytes = buffer.subarray(0, read.bytesRead);
      let offset = 0;
      while (offset < bytes.length) {
        const written = await target.write(bytes, offset, bytes.length - offset, count + offset);
        if (!written.bytesWritten) throw new Error('export-write-failed');
        offset += written.bytesWritten;
      }
      hash.update(bytes);
      count += bytes.length;
    }
    await target.sync();
    if (count !== file.bytes || hash.digest('hex') !== file.digest) throw new Error('export-source-changed');
    const verified = createHash('sha256');
    let verifiedBytes = 0;
    for (;;) {
      const read = await target.read(buffer, 0, buffer.length, verifiedBytes);
      if (!read.bytesRead) break;
      verified.update(buffer.subarray(0, read.bytesRead));
      verifiedBytes += read.bytesRead;
    }
    if (verifiedBytes !== count || verified.digest('hex') !== file.digest) throw new Error('export-copy-changed');
    const verifiedIdentity = await identity(temp);
    await hooks.beforePublication?.();
    await safeParent(path);
    const rechecked = await file.open();
    await rechecked.close();
    if (!file.current()) throw new Error('file-stale');
    if (!equal(before, await identity(path))) throw new Error('export-destination-changed');
    const written = await identity(temp);
    if (
      !written ||
      !equal(written, verifiedIdentity) ||
      written.device !== ownership?.device ||
      written.inode !== ownership.inode ||
      written.size !== count
    )
      throw new Error('export-copy-changed');
    if (before) await rename(temp, path);
    else await link(temp, path); // Atomic no-overwrite publication for a new destination.
    return true;
  } finally {
    await Promise.allSettled([source?.close(), target?.close()]);
    const remaining = await identity(temp).catch(() => null);
    if (remaining && ownership && remaining.device === ownership.device && remaining.inode === ownership.inode)
      await unlink(temp).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('export-cleanup-failed');
      });
  }
}
