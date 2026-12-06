import { lstatFile as lstat } from '../../shared/node/fileStat';
import { nodeIdsEqual } from '../../shared/node/fileNodeId';
/** Async local naming, independent of source acquisition or retrieval readiness. */
import { randomUUID } from 'node:crypto';
import { link, unlink } from 'node:fs/promises';
import type { SourceFileJob, SourceFileJobs } from './sourceFilePaths';
import type { FileNameSnapshot } from '../../db/source/sourceFileJobs';
import type { Db } from '../../db/index';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { fileNameReservation, reserveFileName, retireFileName } from '../../db/source/sourceFileNames';
import {
  fileRelocation,
  fileRelocations,
  prepareFileRelocation,
  commitFileRelocation,
  finishFileRelocation,
  type FileRelocation,
} from '../../db/source/sourceFileRelocations';
import { sourceFileLeaf, needsSourceFileHeader } from '../../shared/node/sourceFileName';
import { readSourceFileHeader } from '../../shared/node/sourceFileType';
import { requireSource } from '../../source/contract';
import { safeSourceFilePath, hashSourceFile } from './sourceFileSafety';
const flights = new WeakMap<Db, Map<string, Promise<string>>>();
export interface FileNamingHooks {
  afterIntent?: () => Promise<void>;
  afterLink?: () => Promise<void>;
  afterVerify?: () => Promise<void>;
  afterCommit?: () => Promise<void>;
}
function sameSnapshot(row: FileNameSnapshot | undefined, old: FileNameSnapshot): boolean {
  return (
    !!row &&
    row.state === old.state &&
    row.fingerprint === old.fingerprint &&
    row.revision === old.revision &&
    row.generation === old.generation &&
    row.relative_path === old.relative_path &&
    row.byte_count === old.byte_count &&
    row.digest === old.digest
  );
}
async function verified(root: string, snapshot: FileNameSnapshot): Promise<string> {
  requireSource(snapshot.relative_path && snapshot.digest && snapshot.byte_count !== null, 'local-file-missing');
  const path = await safeSourceFilePath(root, snapshot.account_id, snapshot.relative_path);
  const stat = await lstat(path);
  requireSource(stat.isFile() && stat.size === snapshot.byte_count, 'local-file-missing');
  const info = await hashSourceFile(path);
  requireSource(info.digest === snapshot.digest && info.bytes === snapshot.byte_count, 'local-file-changed');
  return path;
}
async function removeOwned<J extends SourceFileJob>(
  jobs: SourceFileJobs<J>,
  root: string,
  account: string,
  relative: string,
  token: string,
): Promise<void> {
  if (jobs.pathInUse(relative)) return;
  const path = await safeSourceFilePath(root, account, relative);
  const reservation = fileNameReservation(jobs.db, jobs.source, account, relative.slice(account.length + 1));
  if (!reservation || reservation.token !== token) return;
  const stat = await lstat(path).catch((e) => {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  });
  if (
    stat &&
    nodeIdsEqual(stat.dev, reservation.device) &&
    nodeIdsEqual(stat.ino, reservation.inode) &&
    !jobs.pathInUse(relative) &&
    fileNameReservation(jobs.db, jobs.source, account, reservation.basename)?.token === token
  )
    await unlink(path);
}
async function settle<J extends SourceFileJob>(
  jobs: SourceFileJobs<J>,
  root: string,
  r: FileRelocation,
  hooks: FileNamingHooks = {},
): Promise<void> {
  const row = jobs.snapshot(r.attachment_id);
  const c = getSourceConnection(jobs.db, r.account_id);
  if (
    row?.relative_path === r.new_path &&
    row.fingerprint === r.fingerprint &&
    row.digest === r.digest &&
    row.state === jobs.readyState
  ) {
    // Keep the last verified copy until the committed destination verifies too.
    await verified(root, row);
    // Commit survived a crash. The old opaque path cannot be reused as a readable name.
    if (!jobs.pathInUse(r.old_path)) {
      const old = await safeSourceFilePath(root, r.account_id, r.old_path);
      const stat = await lstat(old).catch((e) => {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      });
      const ownership = fileNameReservation(
        jobs.db,
        jobs.source,
        r.account_id,
        r.new_path.slice(r.account_id.length + 1),
      );
      // An older build may have committed this journal with an unqualified cleanup row.
      if (ownership)
        jobs.queuePathCleanup(r.account_id, r.old_path, { device: ownership.device, inode: ownership.inode });
      if (stat && ownership && nodeIdsEqual(stat.dev, ownership.device) && nodeIdsEqual(stat.ino, ownership.inode)) {
        try {
          const info = await hashSourceFile(old);
          requireSource(info.digest === r.digest && info.bytes === r.byte_count, 'local-file-changed');
          await unlink(old);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
      }
    }
    finishFileRelocation(jobs.db, r.id);
    return;
  }
  if (
    !row ||
    row.relative_path !== r.old_path ||
    row.fingerprint !== r.fingerprint ||
    row.revision !== r.revision ||
    row.generation !== r.generation ||
    row.digest !== r.digest ||
    row.byte_count !== r.byte_count ||
    row.state !== jobs.readyState ||
    c.phase === 'deleting' ||
    c.generation !== r.connection_generation
  ) {
    await removeOwned(jobs, root, r.account_id, r.new_path, r.id);
    finishFileRelocation(jobs.db, r.id);
    return;
  }
  const oldPath = await verified(root, row),
    path = await safeSourceFilePath(root, r.account_id, r.new_path);
  const reservation = fileNameReservation(
    jobs.db,
    jobs.source,
    r.account_id,
    r.new_path.slice(r.account_id.length + 1),
  );
  requireSource(reservation?.token === r.id, 'stale-file-relocation');
  try {
    await link(oldPath, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    const stat = await lstat(path);
    if (!nodeIdsEqual(stat.dev, reservation.device) || !nodeIdsEqual(stat.ino, reservation.inode) || !stat.isFile()) {
      retireFileName(jobs.db, reservation);
      finishFileRelocation(jobs.db, r.id);
      requireSource(false, 'file-name-conflict');
    }
  }
  await hooks.afterLink?.();
  const info = await hashSourceFile(path);
  requireSource(info.digest === r.digest && info.bytes === r.byte_count, 'local-file-changed');
  await hooks.afterVerify?.();
  jobs.db
    .transaction(() => {
      jobs.relocate(row, r.new_path, r.connection_generation, { device: reservation.device, inode: reservation.inode });
      commitFileRelocation(jobs.db, r.id);
    })
    .immediate();
  await hooks.afterCommit?.();
  await settle(jobs, root, { ...r, phase: 'committed' });
}
export async function recoverFileRelocations<J extends SourceFileJob>(
  jobs: SourceFileJobs<J>,
  root: string,
  account?: string,
): Promise<void> {
  // Join live Reveal work before deletion cleanup; recovery never races its link/commit.
  const running = flights.get(jobs.db);
  if (running)
    for (const [key, promise] of running) if (key.startsWith(jobs.source + '/')) await promise.catch(() => {});
  for (;;) {
    const rows = fileRelocations(jobs.db, jobs.source, account);
    if (!rows.length) break;
    for (const row of rows) await settle(jobs, root, row);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
export function namedSourceFile<J extends SourceFileJob>(
  jobs: SourceFileJobs<J>,
  root: string,
  id: string,
  hooks: FileNamingHooks = {},
): Promise<string> {
  let running = flights.get(jobs.db);
  if (!running) {
    running = new Map();
    flights.set(jobs.db, running);
  }
  const key = jobs.source + '/' + id,
    existing = running.get(key);
  if (existing) return existing;
  const promise = Promise.resolve()
    .then(async () => {
      const unfinished = fileRelocation(jobs.db, jobs.source, id);
      if (unfinished) await settle(jobs, root, unfinished);
      let row = jobs.snapshot(id);
      requireSource(row && row.state === jobs.readyState, 'local-file-missing');
      let oldPath = await verified(root, row);
      const connection = getSourceConnection(jobs.db, row.account_id);
      requireSource(connection.phase !== 'deleting', 'stale-file-relocation');
      const basename = row.relative_path!.slice(row.account_id.length + 1);
      const allocated = fileNameReservation(jobs.db, jobs.source, row.account_id, basename);
      if (
        allocated &&
        allocated.attachment_id === id &&
        allocated.fingerprint === row.fingerprint &&
        allocated.token !== ''
      ) {
        requireSource(sameSnapshot(jobs.snapshot(id), row), 'stale-file-relocation');
        return oldPath;
      }
      const detected = needsSourceFileHeader(row) ? await readSourceFileHeader(oldPath) : undefined;
      const leaf = sourceFileLeaf(row, detected);
      for (;;) {
        const stat = await lstat(oldPath),
          token = randomUUID();
        requireSource(sameSnapshot(jobs.snapshot(id), row), 'stale-file-relocation');
        const reservation = reserveFileName(
          jobs.db,
          jobs.source,
          row.account_id,
          id,
          row.fingerprint,
          leaf,
          row.timestamp,
          token,
          stat.dev,
          stat.ino,
          (p) => jobs.pathQueued(p) || jobs.pathInUse(p),
        );
        const r: FileRelocation = {
          id: token,
          source: jobs.source,
          account_id: row.account_id,
          attachment_id: id,
          fingerprint: row.fingerprint,
          revision: row.revision,
          generation: row.generation,
          connection_generation: connection.generation,
          old_path: row.relative_path!,
          new_path: row.account_id + '/' + reservation.basename,
          digest: row.digest!,
          byte_count: row.byte_count!,
          phase: 'prepared',
        };
        prepareFileRelocation(jobs.db, r);
        await hooks.afterIntent?.();
        try {
          await settle(jobs, root, r, hooks);
        } catch (e) {
          if ((e as { code?: string }).code === 'file-name-conflict') continue;
          throw e;
        }
        const named = jobs.snapshot(id);
        requireSource(
          named &&
            named.state === jobs.readyState &&
            named.relative_path === r.new_path &&
            named.fingerprint === row.fingerprint &&
            getSourceConnection(jobs.db, row.account_id).phase !== 'deleting',
          'stale-file-relocation',
        );
        oldPath = await verified(root, named);
        row = named;
        requireSource(
          sameSnapshot(jobs.snapshot(id), row) &&
            getSourceConnection(jobs.db, row.account_id).generation === connection.generation,
          'stale-file-relocation',
        );
        return oldPath;
      }
    })
    .finally(() => running!.delete(key));
  running.set(key, promise);
  return promise;
}
