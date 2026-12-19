/**
 * iMessage attachment copies: the shared source-file store plus a copy step
 * that only ever READS the original. The original must be a regular file
 * inside the Messages attachments root, reached with no symlink at any level;
 * it is opened O_RDONLY|O_NOFOLLOW and stat'ed before and after the copy, so a
 * file Messages rewrote mid-copy is retried instead of published half-changed.
 * The backfill worker reads originals under the app's existing Full Disk Access.
 */
import { lstat, realpath, open } from 'node:fs/promises';
import { constants, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Db } from '../../db/index';
import { requireSource } from '../../source/contract';
import { automaticDownloadLimitBytesFor } from '../../shared/web/messageAttachmentSize';
import { limitSourceFileStream } from '../../shared/node/limitSourceFileStream';
import {
  imessageFileEngine,
  requeueImessageFile,
  unavailableImessageFiles,
  SOURCE_FILE_UNAVAILABLE,
  type ImessageFileJob,
} from '../../db/imessage/imessageFiles';
import {
  cleanupSourceFiles,
  fileJobsPort,
  publishSourceFiles,
  verifiedSourceFile,
  type SourceFileHooks,
  type SourceFileJobs,
} from './sourceFileStore';

export interface ImessageCopyHooks extends SourceFileHooks<ImessageFileJob> {
  /** Test seam between reading the original and re-checking it. */
  afterRead?: (job: ImessageFileJob) => Promise<void>;
}
export function imessageFileJobs(db: Db): SourceFileJobs<ImessageFileJob> {
  return fileJobsPort(db, imessageFileEngine, 'copied');
}

/** The original's real path, or a coded refusal: unavailable, or unsafe. */
export async function resolveImessageOriginal(attachmentsRoot: string, originalPath: string | null): Promise<string> {
  requireSource(originalPath, SOURCE_FILE_UNAVAILABLE);
  let rootReal: string;
  try {
    rootReal = await realpath(attachmentsRoot);
  } catch {
    return requireSource(false, SOURCE_FILE_UNAVAILABLE) as never;
  }
  const absolute = resolve(originalPath);
  // The helper reports the path as chat.db spells it; match it to the root as
  // given or as resolved, and refuse anything that lands outside.
  const rel = [resolve(attachmentsRoot), rootReal]
    .map((r) => relative(r, absolute))
    .find((r) => r !== '' && !r.startsWith('..') && !isAbsolute(r));
  requireSource(rel, 'unsafe-original-path');
  let cursor = rootReal;
  for (const part of rel.split(sep)) {
    cursor = join(cursor, part);
    let info;
    try {
      info = await lstat(cursor);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return requireSource(false, SOURCE_FILE_UNAVAILABLE) as never;
      throw e;
    }
    requireSource(!info.isSymbolicLink(), 'unsafe-original-path');
  }
  requireSource((await lstat(cursor)).isFile(), 'unsafe-original-path');
  return cursor;
}

async function copyOriginal(
  attachmentsRoot: string,
  job: ImessageFileJob,
  tempPath: string,
  signal: AbortSignal,
  afterRead?: (job: ImessageFileJob) => Promise<void>,
  automaticLimit = automaticDownloadLimitBytesFor('imessage'),
): Promise<void> {
  const original = await resolveImessageOriginal(attachmentsRoot, job.original_path);
  const before = await lstat(original);
  const handle = await open(original, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await pipeline(
      handle.createReadStream({ autoClose: false }),
      limitSourceFileStream(job.requested_at == null ? automaticLimit : undefined),
      createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
  } finally {
    await handle.close();
  }
  await afterRead?.(job);
  const after = await lstat(original);
  requireSource(after.size === before.size && after.mtimeMs === before.mtimeMs, 'attachment-changed');
}

/** Copy every pending attachment of one account, one at a time. */
export async function copyImessageFiles(
  db: Db,
  root: string,
  attachmentsRoot: string,
  account: string,
  generation: number,
  signal: AbortSignal,
  hooks: ImessageCopyHooks = {},
  maxJobs?: number,
): Promise<void> {
  // A stat is cheap: an original that came back (downloaded from iCloud) is eligible again.
  for (const job of unavailableImessageFiles(db, account)) {
    signal.throwIfAborted();
    try {
      await resolveImessageOriginal(attachmentsRoot, job.original_path);
      requeueImessageFile(db, job.id);
    } catch {
      /* still unavailable or unsafe */
    }
  }
  await publishSourceFiles(
    db,
    imessageFileJobs(db),
    root,
    account,
    generation,
    signal,
    {
      cancelledCode: 'copy-cancelled',
      failedCode: 'copy-failed',
      automaticLimitBytes: () => automaticDownloadLimitBytesFor('imessage'),
      ...(maxJobs === undefined ? {} : { maxJobs }),
      acquire: (job, tempPath, abortSignal) =>
        copyOriginal(
          attachmentsRoot,
          job,
          tempPath,
          abortSignal,
          hooks.afterRead,
          automaticDownloadLimitBytesFor('imessage'),
        ),
    },
    hooks,
  );
}
export async function cleanupImessageFiles(db: Db, root: string, account?: string): Promise<void> {
  await cleanupSourceFiles(imessageFileJobs(db), root, account);
}
export async function verifiedImessageFile(db: Db, root: string, id: string): Promise<string | null> {
  return verifiedSourceFile(imessageFileJobs(db), root, id);
}
