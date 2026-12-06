import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { VerifiedComposeFile } from '../../shared/node/emailComposeProvider';
import { sourceFileLeaf } from '../../shared/node/sourceFileName';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
import type { ComposeFileOwner } from './files';

const MAX_BYTES = 25 * 1024 * 1024;

export interface ProviderObservedAttachment {
  name: string;
  mimeType: string;
  size?: number;
  sha256?: string;
  /** Downloads exactly one provider attachment to an absent, owned path with exclusive creation. */
  download(path: string, signal: AbortSignal): Promise<void>;
}

export interface ProviderFileStorePort {
  stageComposeFiles(
    owner: ComposeFileOwner,
    paths: readonly string[],
    options: { origin: 'provider'; selected: false; mimeTypes: readonly string[] },
  ): Promise<readonly { attachmentId: string }[]>;
  resolveComposeFiles(owner: ComposeFileOwner, ids: readonly string[]): Promise<VerifiedComposeFile[]>;
}

export interface ProviderFileMaterializerDeps {
  /** Private userData path dedicated to disposable provider downloads. */
  stagingRoot: string;
  files(): ProviderFileStorePort;
  authorize(owner: ComposeFileOwner): void;
  /** Account/draft-scoped candidate IDs for the exact name, size and digest. */
  findReusable(owner: ComposeFileOwner, key: { name: string; size: number; sha256: string }): readonly string[];
}

async function hashOwnedDownload(path: string, signal: AbortSignal): Promise<{ size: number; sha256: string }> {
  const selected = await openSelectedSourceFile(path);
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const chunk of selected.file.createReadStream({ autoClose: false })) {
      if (signal.aborted) throw new Error('email-compose-cancelled');
      const bytes = chunk as Buffer;
      size += bytes.length;
      if (size > MAX_BYTES) throw new Error('email-compose-file-limit');
      hash.update(bytes);
    }
    const after = await selected.file.stat();
    if (size !== selected.identity.size || after.size !== size || after.mtimeMs !== selected.identity.mtimeMs)
      throw new Error('email-compose-provider-file-changed');
  } finally {
    await selected.file.close();
  }
  return { size, sha256: hash.digest('hex') };
}

/** Downloads, hashes and records actual provider bytes as unselected private files. */
export function createProviderFileMaterializer(deps: ProviderFileMaterializerDeps) {
  return {
    async stageObserved(
      owner: ComposeFileOwner,
      attachments: readonly ProviderObservedAttachment[],
      signal: AbortSignal,
    ): Promise<VerifiedComposeFile[]> {
      deps.authorize(owner);
      if (attachments.length > 100) throw new Error('email-compose-file-limit');
      await mkdir(deps.stagingRoot, { recursive: true, mode: 0o700 });
      const directory = await mkdtemp(join(deps.stagingRoot, 'observed-'));
      const result: VerifiedComposeFile[] = [];
      let total = 0;
      try {
        for (let i = 0; i < attachments.length; i++) {
          if (signal.aborted) throw new Error('email-compose-cancelled');
          deps.authorize(owner);
          const part = attachments[i]!;
          const name = sourceFileLeaf({ filename: part.name });
          if (
            !part.mimeType ||
            part.mimeType.length > 255 ||
            (part.size !== undefined && (!Number.isSafeInteger(part.size) || part.size < 0 || part.size > MAX_BYTES)) ||
            (part.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(part.sha256))
          )
            throw new Error('email-compose-provider-file-invalid');
          const partDirectory = join(directory, String(i));
          await mkdir(partDirectory, { mode: 0o700 });
          const path = join(partDirectory, name);
          await part.download(path, signal);
          const actual = await hashOwnedDownload(path, signal);
          total += actual.size;
          if (total > MAX_BYTES || (part.size !== undefined && part.size !== actual.size))
            throw new Error('email-compose-provider-file-size');
          if (part.sha256 !== undefined && part.sha256 !== actual.sha256)
            throw new Error('email-compose-provider-file-hash');
          const key = { name, ...actual };
          let verified: VerifiedComposeFile | null = null;
          for (const id of deps.findReusable(owner, key).slice(0, 8)) {
            try {
              const candidate = (await deps.files().resolveComposeFiles(owner, [id]))[0];
              if (
                candidate &&
                candidate.name === name &&
                candidate.mimeType === part.mimeType &&
                candidate.size === actual.size &&
                candidate.sha256 === actual.sha256
              ) {
                verified = candidate;
                break;
              }
            } catch {
              /* A stale or altered private copy cannot be reused. */
            }
          }
          if (!verified) {
            deps.authorize(owner);
            const staged = await deps.files().stageComposeFiles(owner, [path], {
              origin: 'provider',
              selected: false,
              mimeTypes: [part.mimeType],
            });
            const id = staged[0]?.attachmentId;
            if (!id) throw new Error('email-compose-provider-file-stage');
            const readback = (await deps.files().resolveComposeFiles(owner, [id]))[0];
            if (
              !readback ||
              readback.name !== name ||
              readback.mimeType !== part.mimeType ||
              readback.size !== actual.size ||
              readback.sha256 !== actual.sha256
            )
              throw new Error('email-compose-provider-file-readback');
            verified = readback;
          }
          result.push(verified);
        }
        deps.authorize(owner);
        return result;
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
