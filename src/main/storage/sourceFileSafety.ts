import { openContainedFile, nativeIdSupportsNodeInode, type FileIdentity } from '../../shared/node/fileIdentity';
import { fileNodeId, nodeIdMatches, type FileNodeId } from '../../shared/node/fileNodeId';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { createReadStream, constants, type BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, sep, join, parse } from 'node:path';
import { requireSource } from '../../source/contract';
export interface SourceFileIdentity {
  device: FileNodeId;
  inode: FileNodeId;
  physical?: FileIdentity;
  size: number;
  mtimeMs: number;
}
/** Main-owned native chooser selection. No renderer API accepts this path. */
export async function openSelectedSourceFile(
  path: string,
  expected?: SourceFileIdentity,
): Promise<{ file: FileHandle; identity: SourceFileIdentity }> {
  const absolute = resolve(path),
    root = parse(absolute).root;
  const recheck = async (): Promise<void> => {
    let component = root;
    for (const part of absolute.slice(root.length).split(sep)) {
      component = join(component, part);
      requireSource(!(await lstat(component)).isSymbolicLink(), 'unsafe-file-symlink');
    }
  };
  await recheck();
  const info = await lstat(absolute);
  requireSource(info.isFile(), 'selected-file-not-regular');
  return openCheckedPath(absolute, recheck, expected ?? { size: info.size });
}
/**
 * The one file-safety owner, with two roots: Brief's private copies
 * (`<root>/<account>/<relative>`) and, for Obsidian (add-obsidian-source
 * D104), the vault itself, read in place. Both share every check: containment,
 * no symbolic link on any component, O_NOFOLLOW, and the same file before,
 * during and after opening.
 */
async function openCheckedPath(
  path: string,
  recheck: () => Promise<unknown>,
  expected: { size: number; device?: FileNodeId; inode?: FileNodeId; mtimeMs?: number; physical?: FileIdentity },
  exact?: (info: BigIntStats) => boolean,
): Promise<{ file: FileHandle; identity: SourceFileIdentity }> {
  if (process.platform === 'win32') {
    // Initial absence keeps the existing recovery contract; containment still authorizes the eventual handle.
    await lstat(path);
    const absolute = resolve(path),
      drive = parse(absolute).root;
    const checked = await openContainedFile({
      root: drive,
      relativePath: absolute.slice(drive.length).split(sep).join('/'),
      ...(expected.physical ? { expectedIdentity: expected.physical } : {}),
    }).catch((error) => {
      requireSource(false, 'media-file-changed');
      throw error;
    });
    try {
      const info = await checked.file.stat({ bigint: true });
      requireSource(nativeIdSupportsNodeInode(checked.identity.file, info.ino), 'media-file-changed');
      const mtimeMs = Number(info.mtimeNs / 1_000_000_000n) * 1000 + Number(info.mtimeNs % 1_000_000_000n) / 1e6;
      await recheck();
      requireSource(
        Number(info.size) === expected.size &&
          (expected.device === undefined || nodeIdMatches(info.dev, expected.device)) &&
          (expected.inode === undefined || nodeIdMatches(info.ino, expected.inode)) &&
          (expected.mtimeMs === undefined || mtimeMs === expected.mtimeMs) &&
          (!exact || exact(info)),
        'media-file-changed',
      );
      return {
        file: checked.file,
        identity: {
          device: fileNodeId(info.dev),
          inode: fileNodeId(info.ino),
          size: Number(info.size),
          mtimeMs,
          physical: checked.identity,
        },
      };
    } catch (error) {
      await checked.file.close();
      throw error;
    }
  }
  const before = await lstat(path);
  requireSource(before.isFile() && before.size === expected.size, 'media-file-changed');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    await recheck();
    const after = await lstat(path);
    requireSource(
      info.isFile() &&
        info.size === expected.size &&
        info.dev === before.dev &&
        info.ino === before.ino &&
        info.dev === after.dev &&
        info.ino === after.ino &&
        info.size === after.size &&
        info.mtimeMs === after.mtimeMs &&
        info.mtimeMs === before.mtimeMs &&
        (expected.device === undefined || info.dev === expected.device) &&
        (expected.inode === undefined || info.ino === expected.inode) &&
        (expected.mtimeMs === undefined || info.mtimeMs === expected.mtimeMs),
      'media-file-changed',
    );
    if (exact) requireSource(exact(await file.stat({ bigint: true })), 'media-file-changed');
    return { file, identity: { device: info.dev, inode: info.ino, size: info.size, mtimeMs: info.mtimeMs } };
  } catch (error) {
    await file.close();
    throw error;
  }
}
/** Open the checked inode, never a subsequently substituted path. Caller owns close. */
export async function openSourceFile(
  root: string,
  account: string,
  relative: string,
  expected: { size: number; device?: FileNodeId; inode?: FileNodeId; mtimeMs?: number; physical?: FileIdentity },
): Promise<{ file: FileHandle; identity: SourceFileIdentity }> {
  const path = await safeSourceFilePath(root, account, relative);
  return openCheckedPath(path, () => safeSourceFilePath(root, account, relative), expected);
}
/**
 * Open a vault file in place (D104). It must still be the file the last check
 * recorded, matching device, inode, size and modification time exactly
 * (nanoseconds, as text); a file edited since is `media-file-changed` until
 * the next check records it. Caller owns close.
 */
export async function openVaultFile(
  vault: string,
  relative: string,
  expected: { device: string; inode: string; size: number; mtimeNs: string },
): Promise<{ file: FileHandle; identity: SourceFileIdentity }> {
  const path = await safeVaultFilePath(vault, relative);
  return openCheckedPath(
    path,
    () => safeVaultFilePath(vault, relative),
    { size: expected.size },
    (info) =>
      String(info.dev) === expected.device &&
      String(info.ino) === expected.inode &&
      Number(info.size) === expected.size &&
      String(info.mtimeNs) === expected.mtimeNs,
  );
}
/** A relative path of plain, non-empty components: no `.`, `..`, backslash or leading slash. */
function plainRelative(relative: string): boolean {
  return (
    !relative.startsWith('/') &&
    !relative.includes('\\') &&
    (process.platform !== 'win32' || !relative.includes(':')) &&
    !relative.split('/').some((x) => x === '..' || x === '.' || !x)
  );
}
/** No component from `base`'s parent through `parts` may be a symbolic link; a missing one is left to the open. */
async function refuseLinkedComponents(base: string, parts: readonly string[]): Promise<void> {
  let cursor = resolve(base, '..');
  try {
    requireSource(!(await lstat(cursor)).isSymbolicLink(), 'unsafe-file-symlink');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  for (const part of [base.slice(cursor.length + 1), ...parts]) {
    cursor = join(cursor, part);
    try {
      const info = await lstat(cursor);
      requireSource(!info.isSymbolicLink(), 'unsafe-file-symlink');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
}
export async function safeSourceFilePath(root: string, account: string, relative: string): Promise<string> {
  requireSource(/^[a-zA-Z0-9-]+$/.test(account), 'invalid-file-account');
  requireSource(relative.startsWith(account + '/') && plainRelative(relative), 'invalid-file-path');
  const base = resolve(root),
    path = resolve(base, relative);
  requireSource(path.startsWith(base + sep), 'invalid-file-path');
  // Inspect every existing directory from the store's parent through the target.
  await refuseLinkedComponents(base, relative.split('/'));
  return path;
}
/** The vault mode's path: inside the vault, no account folder, the same component checks. */
export async function safeVaultFilePath(vault: string, relative: string): Promise<string> {
  requireSource(plainRelative(relative), 'invalid-file-path');
  const base = resolve(vault),
    path = resolve(base, relative);
  requireSource(path.startsWith(base + sep), 'invalid-file-path');
  await refuseLinkedComponents(base, relative.split('/'));
  return path;
}
export async function hashSourceFile(
  path: string,
  signal?: AbortSignal,
): Promise<{
  bytes: number;
  digest: string;
}> {
  if (process.platform === 'win32') {
    signal?.throwIfAborted();
    const opened = await openSelectedSourceFile(path);
    try {
      // The native descriptor open yields; do not construct a FileHandle stream with an already-aborted signal.
      signal?.throwIfAborted();
      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of opened.file.createReadStream({ autoClose: false, ...(signal ? { signal } : {}) })) {
        hash.update(chunk as Buffer);
        bytes += (chunk as Buffer).length;
      }
      return { bytes, digest: hash.digest('hex') };
    } finally {
      await opened.file.close();
    }
  }
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path, signal ? { signal } : {})) {
    const b = chunk as Buffer;
    hash.update(b);
    bytes += b.length;
  }
  return { bytes, digest: hash.digest('hex') };
}
