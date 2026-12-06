import { lstatFile as lstat, statFile } from '../../shared/node/fileStat';
import { nodeIdsEqual } from '../../shared/node/fileNodeId';
/** Stream native chooser bytes into private, verified local draft copies. No provider or renderer bytes. */
import { createHash } from 'node:crypto';
import { chmod, mkdir, link, unlink, open } from 'node:fs/promises';
import { constants, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Db } from '../../db/index';
import { whatsappFileLease } from '../../db/whatsapp/whatsappSendFiles';
import {
  currentDraftFile,
  deleteDraftFileCleanup,
  deleteDraftFileJob,
  draftFileJob,
  draftFileJobIds,
  draftFileCleanupRows,
  draftFileRow,
  failDraftFileCleanup,
  failDraftFile,
  markDraftFileMissing,
  markDraftFileVerified,
  markDraftFileWriting,
  publishDraftFile,
  queueDraftFileCleanup,
  readyDraftFileAtPath,
  requireDraftFile,
  type DraftFileRow,
} from '../../db/chat/chatDraftFiles';
import {
  openSelectedSourceFile,
  openSourceFile,
  safeSourceFilePath,
  type SourceFileIdentity,
} from '../storage/sourceFileSafety';
export interface DraftFileSelection {
  fileId: string;
  path: string;
  identity: SourceFileIdentity;
}
export interface DraftFileProgress {
  fileId: string;
  draftId: string;
  accountId: string;
  copied: number;
  total: number;
  state: 'pending' | 'ready' | 'failed';
}
export interface DraftFileHooks {
  afterCreation?: () => Promise<void>;
  afterVerification?: () => Promise<void>;
  afterLink?: () => Promise<void>;
  afterCommit?: () => Promise<void>;
}
async function digestHandle(file: FileHandle): Promise<{ bytes: number; digest: string }> {
  const hash = createHash('sha256'),
    buffer = Buffer.allocUnsafe(64 * 1024);
  let bytes = 0;
  for (;;) {
    const read = await file.read(buffer, 0, buffer.length, bytes);
    if (!read.bytesRead) break;
    hash.update(buffer.subarray(0, read.bytesRead));
    bytes += read.bytesRead;
  }
  return { bytes, digest: hash.digest('hex') };
}
export async function verifiedChatDraftFile(
  db: Db,
  root: string,
  id: string,
  operationId?: string | { provider: 'imessage'; partId: string },
): Promise<string> {
  const currentLease = () =>
    typeof operationId === 'string'
      ? whatsappFileLease(db, operationId, id)
      : operationId
        ? imessageFileLease(db, operationId.partId, id)
        : null;
  const lease = currentLease();
  if (operationId && !lease) throw new Error('chat-file-lease-missing');
  const row = lease ?? requireDraftFile(db, id);
  if (
    (!lease && (row as DraftFileRow).state !== 'ready') ||
    row.bytes === null ||
    !row.digest ||
    row.expected_device === null ||
    row.expected_inode === null
  )
    throw new Error('chat-file-not-ready');
  try {
    const opened = await openSourceFile(root, row.account_id, row.relative_path, {
      size: row.bytes,
      device: row.expected_device,
      inode: row.expected_inode,
    });
    try {
      const proof = await digestHandle(opened.file);
      if (proof.bytes !== row.bytes || proof.digest !== row.digest) throw new Error('chat-file-changed');
    } finally {
      await opened.file.close();
    }
    if (lease ? !currentLease() : !currentDraftFile(db, row as DraftFileRow)) throw new Error('chat-file-stale');
    return await safeSourceFilePath(root, row.account_id, row.relative_path);
  } catch (error) {
    if (!lease) markDraftFileMissing(db, id, (row as DraftFileRow).generation);
    throw error;
  }
}

export async function verifiedImessageAttemptFile(
  db: Db,
  root: string,
  partId: string,
  fileId: string,
): Promise<string> {
  return verifiedChatDraftFile(db, root, fileId, { provider: 'imessage', partId });
}

export async function inspectImessageDraftFile(
  db: Db,
  root: string,
  id: string,
  accountId: string,
): Promise<import('../../shared/web/imessageSend').ImessageFrozenFile> {
  const row = draftFileRow(db, id);
  if (
    !row ||
    row.account_id !== accountId ||
    row.state !== 'ready' ||
    !row.digest ||
    row.bytes === null ||
    row.bytes > 100 * 1024 * 1024
  )
    throw new Error('imessage-file-not-ready');
  await verifiedChatDraftFile(db, root, id);
  const current = draftFileRow(db, id);
  if (
    !current ||
    current.account_id !== accountId ||
    current.state !== 'ready' ||
    current.digest !== row.digest ||
    current.bytes !== row.bytes ||
    current.filename !== row.filename
  )
    throw new Error('imessage-file-stale');
  return { id, filename: row.filename, bytes: row.bytes, sha256: row.digest };
}

/** Verified bytes and a byte-derived preview, kept in the backfill process. */
export async function inspectWhatsappDraftFile(
  db: Db,
  root: string,
  id: string,
  accountId: string,
): Promise<import('../../shared/web/whatsappSend').WhatsappFrozenFile> {
  const row = draftFileRow(db, id);
  if (!row || row.account_id !== accountId || row.state !== 'ready' || !row.digest || row.bytes === null)
    throw new Error('whatsapp-file-not-ready');
  const path = await verifiedChatDraftFile(db, root, id);
  const { fileTypeFromFile } = await import('file-type');
  const detected = await fileTypeFromFile(path);
  const mime = detected?.mime ?? 'application/octet-stream';
  const presentation =
    mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp'
      ? 'image'
      : mime === 'video/mp4'
        ? 'video'
        : mime === 'audio/ogg' || mime === 'audio/mpeg' || mime === 'audio/mp4'
          ? 'audio'
          : 'document';
  return { id, sha256: row.digest, bytes: row.bytes, filename: row.filename, mime, presentation };
}
async function privateDirectory(root: string, row: DraftFileRow): Promise<void> {
  const path = await safeSourceFilePath(root, row.account_id, row.relative_path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await safeSourceFilePath(root, row.account_id, row.relative_path);
  await chmod(root, 0o700);
  await chmod(dirname(dirname(path)), 0o700);
  await chmod(dirname(path), 0o700);
}
async function publish(db: Db, root: string, row: DraftFileRow, hooks: DraftFileHooks = {}): Promise<void> {
  const job = draftFileJob(db, row.id);
  if (!job || !job.digest || job.bytes === null || job.expected_device === null || job.expected_inode === null)
    throw new Error('chat-file-unverified');
  if (!currentDraftFile(db, row)) throw new Error('chat-file-stale');
  const temp = await safeSourceFilePath(root, row.account_id, job.temp_relative_path),
    destination = await safeSourceFilePath(root, row.account_id, row.relative_path);
  const opened = await openSourceFile(root, row.account_id, job.temp_relative_path, {
    size: job.bytes,
    device: job.expected_device,
    inode: job.expected_inode,
  });
  try {
    const proof = await digestHandle(opened.file);
    if (proof.bytes !== job.bytes || proof.digest !== job.digest) throw new Error('chat-file-changed');
  } finally {
    await opened.file.close();
  }
  if (!currentDraftFile(db, row)) throw new Error('chat-file-stale');
  try {
    await link(temp, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const verified = await openSourceFile(root, row.account_id, row.relative_path, {
    size: job.bytes,
    device: job.expected_device,
    inode: job.expected_inode,
  });
  try {
    const proof = await digestHandle(verified.file);
    if (proof.digest !== job.digest || proof.bytes !== job.bytes) throw new Error('chat-file-changed');
  } finally {
    await verified.file.close();
  }
  await hooks.afterLink?.();
  db.transaction(() => {
    if (!currentDraftFile(db, row)) throw new Error('chat-file-stale');
    publishDraftFile(db, row, job);
    queueDraftFileCleanup(db, row, job.temp_relative_path, job.expected_device, job.expected_inode);
  }).immediate();
  await hooks.afterCommit?.();
  await cleanupChatDraftFiles(db, root, row.account_id);
  deleteDraftFileJob(db, row.id);
}
export async function copyChatDraftFile(
  db: Db,
  root: string,
  selection: DraftFileSelection,
  options: { signal?: AbortSignal; progress?: (p: DraftFileProgress) => void; hooks?: DraftFileHooks } = {},
): Promise<void> {
  const row = draftFileRow(db, selection.fileId);
  if (!row || !currentDraftFile(db, row)) return;
  let source: FileHandle | undefined, target: FileHandle | undefined;
  try {
    const opened = await openSelectedSourceFile(selection.path, selection.identity);
    source = opened.file;
    const job = draftFileJob(db, row.id);
    if (!job || job.phase !== 'queued') throw new Error('chat-file-stale');
    await privateDirectory(root, row);
    const path = await safeSourceFilePath(root, row.account_id, job.temp_relative_path);
    const writing = await open(
      path,
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    target = writing;
    const identity = await statFile(writing);
    db.transaction(() => {
      if (!currentDraftFile(db, row)) throw new Error('chat-file-stale');
      // A hard-linked publication has the same inode; deletion must know it even if the ready commit is interrupted.
      markDraftFileWriting(db, row.id, identity.dev, identity.ino);
    }).immediate();
    await options.hooks?.afterCreation?.();
    let copied = 0,
      lastProgress = 0;
    const hash = createHash('sha256'),
      buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      options.signal?.throwIfAborted();
      if (!currentDraftFile(db, row)) throw new Error('chat-file-stale');
      const read = await source.read(buffer, 0, buffer.length, copied);
      if (!read.bytesRead) break;
      const bytes = buffer.subarray(0, read.bytesRead);
      let offset = 0;
      while (offset < bytes.length) {
        const written = await writing.write(bytes, offset, bytes.length - offset, copied + offset);
        if (!written.bytesWritten) throw new Error('chat-file-write-failed');
        offset += written.bytesWritten;
      }
      hash.update(bytes);
      copied += bytes.length;
      if (Date.now() - lastProgress >= 200 || copied === selection.identity.size) {
        lastProgress = Date.now();
        options.progress?.({
          fileId: row.id,
          draftId: row.draft_id,
          accountId: row.account_id,
          copied,
          total: selection.identity.size,
          state: 'pending',
        });
      }
    }
    await writing.sync();
    const digest = hash.digest('hex');
    const sourceProof = await digestHandle(source),
      targetProof = await digestHandle(writing);
    const rechecked = await openSelectedSourceFile(selection.path, selection.identity);
    await rechecked.file.close();
    if (
      copied !== selection.identity.size ||
      sourceProof.bytes !== copied ||
      sourceProof.digest !== digest ||
      targetProof.bytes !== copied ||
      targetProof.digest !== digest
    )
      throw new Error('chat-file-changed');
    db.transaction(() => {
      if (!currentDraftFile(db, row)) throw new Error('chat-file-stale');
      markDraftFileVerified(db, row.id, copied, digest);
    }).immediate();
    await writing.close();
    target = undefined;
    await source.close();
    source = undefined;
    await options.hooks?.afterVerification?.();
    await publish(db, root, row, options.hooks);
    options.progress?.({
      fileId: row.id,
      draftId: row.draft_id,
      accountId: row.account_id,
      copied,
      total: copied,
      state: 'ready',
    });
  } catch {
    // Keep the last committed private copy; an interrupted published job is recovered, never downgraded.
    const current = draftFileRow(db, row.id);
    if (current?.state !== 'ready') failDraftFile(db, current ?? row);
    options.progress?.({
      fileId: row.id,
      draftId: row.draft_id,
      accountId: row.account_id,
      copied: 0,
      total: selection.identity.size,
      state: current?.state === 'ready' ? 'ready' : 'failed',
    });
  } finally {
    await source?.close();
    await target?.close();
  }
  await cleanupChatDraftFiles(db, root, row.account_id);
}
export async function cleanupChatDraftFiles(db: Db, root: string, accountId?: string): Promise<void> {
  let after = '';
  for (;;) {
    const rows = draftFileCleanupRows(db, after, accountId);
    if (!rows.length) break;
    for (const row of rows) {
      try {
        const path = await safeSourceFilePath(root, row.account_id, row.relative_path),
          info = await lstat(path).catch((error) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
            throw error;
          });
        const live = readyDraftFileAtPath(db, row.relative_path);
        if (
          !live &&
          info?.isFile() &&
          row.expected_device !== null &&
          row.expected_inode !== null &&
          nodeIdsEqual(info.dev, row.expected_device) &&
          nodeIdsEqual(info.ino, row.expected_inode)
        )
          await unlink(path);
        if (!live) deleteDraftFileCleanup(db, row.id);
      } catch {
        failDraftFileCleanup(db, row.id);
      }
      after = row.id;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
export async function recoverChatDraftFiles(db: Db, root: string): Promise<void> {
  let after = '';
  for (;;) {
    const ids = draftFileJobIds(db, after);
    if (!ids.length) break;
    for (const id of ids) {
      const row = draftFileRow(db, id),
        job = draftFileJob(db, id);
      if (!row || !job) continue;
      try {
        if (row.state === 'ready' && job.phase === 'published') {
          queueDraftFileCleanup(db, row, job.temp_relative_path, job.expected_device, job.expected_inode);
          deleteDraftFileJob(db, id);
        } else if (job.phase === 'verified' && currentDraftFile(db, row)) await publish(db, root, row);
        else failDraftFile(db, row, 'chat-file-copy-interrupted');
      } catch {
        failDraftFile(db, draftFileRow(db, id) ?? row, 'chat-file-recovery-failed');
      }
      after = id;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  await cleanupChatDraftFiles(db, root);
}
import { imessageFileLease } from '../../db/imessage/imessageSendFiles';
