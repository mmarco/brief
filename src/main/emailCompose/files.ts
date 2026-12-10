import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, posix } from 'node:path';
import type { Db } from '../../db/index';
import { writeWithoutHolding } from '../../db/writeRetry';
import { readEmailDraft, requireEmailAccount } from '../../db/email-compose/drafts';
import { getEmailAttempt } from '../../db/email-compose/attempts';
import {
  addEmailFile,
  emailFileForOperation,
  forgetReleasedEmailFile,
  listEmailFiles,
  releasableEmailFilesByIds,
  removeUnselectedEmailBatch,
  releasableEmailFiles,
  type EmailFile,
} from '../../db/email-compose/files';
import { sourceFileLeaf } from '../../shared/node/sourceFileName';
import type { VerifiedComposeFile } from '../../shared/node/emailComposeProvider';
import type { ComposeAttachment } from '../../shared/web/gmailCompose';
import { openSelectedSourceFile, openSourceFile, safeSourceFilePath } from '../storage/sourceFileSafety';

export type ComposeFileOwner = {
  accountId: string;
  generation: number;
  draftId: string;
  revision: number;
  attemptId?: string;
  /**
   * A provider's own read-back of the draft at `revision` (add-browser-session-sources task 17.1). The user can type
   * while a save runs, so the draft may hold a newer local revision by then: `revision` or later passes, and only
   * unselected provider files are staged.
   */
  observation?: true;
};
const MAX_BYTES = 25 * 1024 * 1024;

export function createComposeFileStore(deps: { db: () => Db; root: string; now: () => number }) {
  const accountFolder = (account: string) => createHash('sha256').update(account).digest('hex');
  const relative = (file: EmailFile) =>
    posix.join(accountFolder(file.accountId), file.draftId, file.storageKey, file.name);
  function authorize(owner: ComposeFileOwner): void {
    const draft = readEmailDraft(deps.db(), owner.draftId);
    if (!draft || draft.accountId !== owner.accountId || draft.generation !== owner.generation)
      throw new Error('email-compose-file-owner');
    requireEmailAccount(deps.db(), draft);
    if (owner.attemptId) {
      const attempt = getEmailAttempt(deps.db(), owner.attemptId);
      if (
        !attempt ||
        attempt.draftId !== owner.draftId ||
        attempt.accountId !== owner.accountId ||
        attempt.localRevision !== owner.revision ||
        !['prepared', 'dispatching', 'accepted', 'unknown'].includes(attempt.state)
      )
        throw new Error('email-compose-file-owner');
    } else if (
      (owner.observation ? draft.revision < owner.revision : draft.revision !== owner.revision) ||
      draft.state !== 'active'
    )
      throw new Error('email-compose-stale-draft');
  }
  async function stageComposeFiles(
    owner: ComposeFileOwner,
    pickedPaths: readonly string[],
    options: { origin?: 'local' | 'provider'; selected?: boolean; mimeTypes?: readonly string[] } = {},
  ): Promise<ComposeAttachment[]> {
    authorize(owner);
    if (owner.attemptId || pickedPaths.length > 100) throw new Error('email-compose-file-limit');
    if (owner.observation && (options.origin !== 'provider' || options.selected !== false))
      throw new Error('email-compose-file-owner');
    if (options.mimeTypes && options.mimeTypes.length !== pickedPaths.length)
      throw new Error('email-compose-invalid-file');
    const result: ComposeAttachment[] = [];
    let stagedBytes = 0;
    try {
      for (const path of pickedPaths) {
        authorize(owner);
        const selected = await openSelectedSourceFile(path);
        let destination: string | undefined;
        try {
          const held = options.selected === false ? [] : listEmailFiles(deps.db(), owner.draftId);
          if (
            held.length >= 100 ||
            selected.identity.size > MAX_BYTES ||
            held.reduce((sum, file) => sum + file.size, selected.identity.size) > MAX_BYTES ||
            stagedBytes + selected.identity.size > MAX_BYTES
          )
            throw new Error('email-compose-file-limit');
          const name = sourceFileLeaf({ filename: basename(path) }),
            storageKey = randomUUID();
          const folder = accountFolder(owner.accountId),
            rel = posix.join(folder, owner.draftId, storageKey, name);
          destination = await safeSourceFilePath(deps.root, folder, rel);
          await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
          await safeSourceFilePath(deps.root, folder, rel);
          const output = await open(destination, 'wx', 0o600);
          const hash = createHash('sha256');
          let size = 0;
          try {
            for await (const chunk of selected.file.createReadStream({ autoClose: false })) {
              const bytes = chunk as Buffer;
              size += bytes.length;
              if (size > selected.identity.size || size > MAX_BYTES) throw new Error('email-compose-file-changed');
              hash.update(bytes);
              await output.writeFile(bytes);
            }
            const after = await selected.file.stat();
            if (size !== selected.identity.size || after.size !== size || after.mtimeMs !== selected.identity.mtimeMs)
              throw new Error('email-compose-file-changed');
            await output.sync();
          } finally {
            await output.close();
          }
          authorize(owner);
          const db = deps.db(),
            sha256 = hash.digest('hex');
          const file = await writeWithoutHolding(db, () =>
            addEmailFile(db, {
              ...owner,
              name,
              mimeType: options.mimeTypes?.[result.length] ?? 'application/octet-stream',
              origin: options.origin ?? 'local',
              selected: options.selected ?? true,
              size,
              sha256,
              storageKey,
              now: deps.now(),
            }),
          );
          destination = undefined;
          stagedBytes += file.size;
          result.push({ attachmentId: file.id, name: file.name, size: file.size, forwarded: false });
        } finally {
          await selected.file.close();
          if (destination)
            await unlink(destination).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error;
            });
        }
      }
      return result;
    } catch (error) {
      if (options.selected === false && result.length) {
        const db = deps.db();
        const ids = result.map((file) => file.attachmentId);
        await writeWithoutHolding(db, () => removeUnselectedEmailBatch(db, owner, ids)).catch(() => {});
        await (async () => releaseRows(owner.accountId, releasableEmailFilesByIds(db, owner, ids)))().catch(() => {});
      }
      throw error;
    }
  }
  async function resolveComposeFiles(
    owner: ComposeFileOwner,
    fileIds: readonly string[],
  ): Promise<VerifiedComposeFile[]> {
    authorize(owner);
    if (fileIds.length > 100 || new Set(fileIds).size !== fileIds.length) throw new Error('email-compose-file-limit');
    const resolved: VerifiedComposeFile[] = [];
    let total = 0;
    for (const id of fileIds) {
      const file = emailFileForOperation(deps.db(), owner.draftId, id, owner.attemptId);
      if (!file || file.accountId !== owner.accountId) throw new Error('email-compose-file-unavailable');
      const rel = relative(file),
        folder = accountFolder(owner.accountId);
      const opened = await openSourceFile(deps.root, folder, rel, { size: file.size });
      try {
        const hash = createHash('sha256');
        let bytes = 0;
        for await (const chunk of opened.file.createReadStream({ autoClose: false })) {
          const buffer = chunk as Buffer;
          bytes += buffer.length;
          hash.update(buffer);
          if (bytes > file.size) throw new Error('email-compose-file-changed');
        }
        const after = await opened.file.stat();
        if (
          bytes !== file.size ||
          after.size !== file.size ||
          after.mtimeMs !== opened.identity.mtimeMs ||
          hash.digest('hex') !== file.sha256
        )
          throw new Error('email-compose-file-changed');
      } finally {
        await opened.file.close();
      }
      total += file.size;
      if (total > MAX_BYTES) throw new Error('email-compose-file-limit');
      authorize(owner);
      resolved.push({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        sha256: file.sha256,
        path: await safeSourceFilePath(deps.root, folder, rel),
      });
    }
    return resolved;
  }
  async function releaseRows(accountId: string, files: readonly EmailFile[]): Promise<void> {
    const db = deps.db();
    for (const file of files) {
      const path = await safeSourceFilePath(deps.root, accountFolder(accountId), relative(file));
      await unlink(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      await rmdir(dirname(path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error;
      });
      await writeWithoutHolding(db, () => forgetReleasedEmailFile(db, accountId, file.id));
    }
  }
  async function releaseComposeFiles(owner: ComposeFileOwner): Promise<void> {
    const db = deps.db();
    const draft = readEmailDraft(db, owner.draftId);
    if (!draft || draft.accountId !== owner.accountId || draft.generation !== owner.generation)
      throw new Error('email-compose-file-owner');
    await releaseRows(owner.accountId, releasableEmailFiles(db, owner.accountId, 50, owner.draftId));
  }
  return { stageComposeFiles, resolveComposeFiles, releaseComposeFiles };
}
