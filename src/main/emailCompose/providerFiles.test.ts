import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { VerifiedComposeFile } from '../../shared/node/emailComposeProvider';
import { createProviderFileMaterializer } from './providerFiles';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'brief-provider-files-'));
  roots.push(root);
  const held = new Map<string, VerifiedComposeFile>();
  const authorize = vi.fn();
  const stage = vi.fn(
    async (
      _owner: unknown,
      paths: readonly string[],
      options: { origin: string; selected: boolean; mimeTypes: readonly string[] },
    ) => {
      expect(options).toEqual({ origin: 'provider', selected: false, mimeTypes: ['text/plain'] });
      const result: { attachmentId: string }[] = [];
      await mkdir(join(root, 'selected'), { recursive: true });
      for (const path of paths) {
        const bytes = await readFile(path);
        const id = randomUUID();
        const dest = join(root, 'selected', id);
        await copyFile(path, dest);
        held.set(id, {
          id,
          name: basename(path),
          mimeType: options.mimeTypes[0]!,
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          path: dest,
        });
        result.push({ attachmentId: id });
      }
      return result;
    },
  );
  const files = {
    stageComposeFiles: stage,
    resolveComposeFiles: async (_owner: unknown, ids: readonly string[]) =>
      ids.map((id) => held.get(id)!).filter(Boolean),
  };
  const store = createProviderFileMaterializer({
    stagingRoot: join(root, 'staging'),
    files: () => files,
    authorize,
    findReusable: (_owner, key) =>
      [...held.values()]
        .filter((file) => file.name === key.name && file.size === key.size && file.sha256 === key.sha256)
        .map((file) => file.id),
  });
  return { store, stage, authorize };
}

const owner = { accountId: 'A', generation: 1, draftId: 'draft-1', revision: 1 };

describe('provider-observed private files', () => {
  it('stages verified provider bytes unselected and reuses an exact private copy', async () => {
    const { store, stage, authorize } = fixture();
    const download = vi.fn(async (path: string) => {
      await writeFile(path, 'actual bytes', { flag: 'wx', mode: 0o600 });
    });
    const first = await store.stageObserved(
      owner,
      [{ name: 'document.txt', mimeType: 'text/plain', download }],
      new AbortController().signal,
    );
    const second = await store.stageObserved(
      owner,
      [{ name: 'document.txt', mimeType: 'text/plain', download }],
      new AbortController().signal,
    );
    expect(first).toHaveLength(1);
    expect(second[0]?.id).toBe(first[0]?.id);
    expect(stage).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledTimes(2);
    expect(authorize).toHaveBeenCalled();
  });

  it('rejects a false provider size claim before staging', async () => {
    const { store, stage } = fixture();
    await expect(
      store.stageObserved(
        owner,
        [
          {
            name: 'wrong.txt',
            mimeType: 'text/plain',
            size: 99,
            download: async (path) => {
              await writeFile(path, 'short', { flag: 'wx', mode: 0o600 });
            },
          },
        ],
        new AbortController().signal,
      ),
    ).rejects.toThrow(/size/);
    expect(stage).not.toHaveBeenCalled();
  });
});
