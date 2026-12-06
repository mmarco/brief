import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { Db } from '../../db/index';
import {
  beginAddedKnowledgeFile,
  finishAddedKnowledgeFile,
  getAddedKnowledgeFile,
  getAddedKnowledgeFileRow,
  listUnfinishedAddedKnowledgeFiles,
  markAddedKnowledgeFileRemoving,
  removeAddedKnowledgeFileRow,
} from '../../db/knowledge/knowledgeStorage';
import { lstatFile, statFile } from '../../shared/node/fileStat';

export interface KnowledgeFileSelection {
  /** An absolute path returned by the main process system picker. Never accept this from renderer IPC. */
  path: string;
  name: string;
  mime?: string;
}
export type KnowledgeCopyResult =
  { state: 'ready'; id: string; name: string } | { state: 'failed' | 'cancelled'; name: string; error: string };

const leaf = (id: string, stage = false): string => `${id}.${stage ? 'part' : 'bin'}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ownedPath = (root: string, id: string, stage = false): string => {
  if (!UUID.test(id)) throw new Error('knowledge-file-id-invalid');
  return join(root, leaf(id, stage));
};
const errno = (error: unknown): string =>
  error instanceof Error && error.name === 'AbortError'
    ? 'cancelled'
    : error instanceof Error && /^[a-z][a-z0-9-]*$/.test(error.message)
      ? error.message
      : 'knowledge-file-failed';
async function ownedRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('knowledge-root-unverified');
}
async function unlinkRegular(path: string): Promise<void> {
  const info = await lstatFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return;
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('knowledge-file-obstructed');
  await unlink(path);
}

async function stageFile(path: string, staging: string, signal: AbortSignal) {
  const before = await lstatFile(path);
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('knowledge-selection-not-regular');
  const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await statFile(source);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino)
      throw new Error('knowledge-selection-changed');
    const target = await open(staging, 'wx', 0o600);
    try {
      const digest = createHash('sha256');
      const buffer = Buffer.allocUnsafe(256 * 1024);
      let bytes = 0;
      for (;;) {
        signal.throwIfAborted();
        const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
        if (!bytesRead) break;
        digest.update(buffer.subarray(0, bytesRead));
        let offset = 0;
        while (offset < bytesRead) {
          const { bytesWritten } = await target.write(buffer, offset, bytesRead - offset, null);
          if (!bytesWritten) throw new Error('knowledge-copy-write-failed');
          offset += bytesWritten;
        }
        bytes += bytesRead;
      }
      const after = await statFile(source);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || bytes !== before.size)
        throw new Error('knowledge-selection-changed');
      signal.throwIfAborted();
      await target.sync();
      return { bytes, digest: digest.digest('hex') };
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

async function copyOne(
  db: Db,
  root: string,
  selection: KnowledgeFileSelection,
  signal: AbortSignal,
): Promise<KnowledgeCopyResult> {
  const { path, name } = selection;
  if (signal.aborted) return { state: 'cancelled', name, error: 'cancelled' };
  if (!isAbsolute(path) || !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\'))
    return { state: 'failed', name, error: 'knowledge-selection-invalid' };
  const id = randomUUID();
  const staging = ownedPath(root, id, true);
  const destination = ownedPath(root, id);
  let journaled = false;
  try {
    await ownedRoot(root);
    beginAddedKnowledgeFile(db, { id, name, ...(selection.mime ? { mime: selection.mime } : {}) }, Date.now());
    journaled = true;
    const { bytes, digest } = await stageFile(path, staging, signal);
    signal.throwIfAborted();
    await rename(staging, destination);
    const final = await lstatFile(destination);
    if (!final.isFile() || final.size !== bytes) throw new Error('knowledge-copy-unverified');
    signal.throwIfAborted();
    if (!finishAddedKnowledgeFile(db, id, { bytes, digest, device: String(final.dev), inode: String(final.ino) }))
      throw new Error('knowledge-copy-unpublished');
    return { state: 'ready', id, name };
  } catch (error) {
    if (journaled) {
      try {
        await cleanupRow(db, root, id);
      } catch {
        // Keep the journal row for startup recovery if cleanup could not finish.
      }
    }
    const code = errno(error);
    return { state: code === 'cancelled' ? 'cancelled' : 'failed', name, error: code };
  }
}

export async function copyKnowledgeFiles(
  db: Db,
  root: string,
  selections: readonly KnowledgeFileSelection[],
  options: { signal?: AbortSignal } = {},
): Promise<KnowledgeCopyResult[]> {
  const signal = options.signal ?? new AbortController().signal;
  const results: KnowledgeCopyResult[] = [];
  for (const selection of selections) results.push(await copyOne(db, root, selection, signal));
  return results;
}

/** Return only a Brief-owned, hash-verified file. The returned path stays in main. */
export async function verifiedKnowledgeFile(db: Db, root: string, id: string): Promise<string | null> {
  const row = getAddedKnowledgeFile(db, id);
  if (!row) return null;
  try {
    await ownedRoot(root);
    const path = ownedPath(root, id);
    const info = await lstatFile(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size !== row.bytes ||
      String(info.dev) !== row.device ||
      String(info.ino) !== row.inode
    )
      return null;
    const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const hash = createHash('sha256');
      for await (const chunk of source.createReadStream()) hash.update(chunk);
      if (hash.digest('hex') !== row.digest || getAddedKnowledgeFile(db, id)?.digest !== row.digest) return null;
      const final = await lstatFile(path);
      return String(final.dev) === row.device && String(final.ino) === row.inode ? path : null;
    } finally {
      await source.close().catch(() => {});
    }
  } catch {
    return null;
  }
}

async function cleanupRow(db: Db, root: string, id: string): Promise<void> {
  const row = getAddedKnowledgeFileRow(db, id);
  if (!row) return;
  await ownedRoot(root);
  await unlinkRegular(ownedPath(root, id, true));
  const destination = ownedPath(root, id);
  const info = await lstatFile(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (info) {
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('knowledge-file-obstructed');
    if (
      row.device !== null &&
      row.inode !== null &&
      (String(info.dev) !== row.device || String(info.ino) !== row.inode)
    )
      throw new Error('knowledge-file-ownership-changed');
    await unlink(destination);
  }
  removeAddedKnowledgeFileRow(db, id);
}

/** Call only after main accepted a confirmed removal. The row disappears before cleanup. */
export async function removeKnowledgeFile(db: Db, root: string, id: string): Promise<void> {
  if (!markAddedKnowledgeFileRemoving(db, id) && getAddedKnowledgeFileRow(db, id)?.state !== 'removing')
    throw new Error('knowledge-file-not-found');
  await cleanupRow(db, root, id);
}

/** Replay the journal after an interrupted copy or removal. Do not expose incomplete rows. */
export async function recoverKnowledgeFiles(db: Db, root: string): Promise<void> {
  await ownedRoot(root);
  let firstError: unknown;
  for (const row of listUnfinishedAddedKnowledgeFiles(db)) {
    try {
      await cleanupRow(db, root, row.id);
    } catch (error) {
      firstError ??= error;
    }
  }
  for (const name of await readdir(root)) {
    if (/^[0-9a-f-]{36}\.part$/i.test(name) && UUID.test(name.slice(0, 36))) {
      try {
        await unlinkRegular(join(root, name));
      } catch (error) {
        firstError ??= error;
      }
    }
  }
  if (firstError) throw firstError;
}

const recoveredProfiles = new WeakMap<Db, Promise<void>>();

/** Every worker finishes its initial recovery before beginning any file operation. */
export function recoverKnowledgeFilesOnce(db: Db, root: string): Promise<void> {
  const existing = recoveredProfiles.get(db);
  if (existing) return existing;
  const recovery = recoverKnowledgeFiles(db, root).catch((error) => {
    recoveredProfiles.delete(db);
    throw error;
  });
  recoveredProfiles.set(db, recovery);
  return recovery;
}
