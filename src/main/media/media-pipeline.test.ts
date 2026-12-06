import { lstatFile as lstat } from '../../shared/node/fileStat';
/** Real library output through the supervisor/cache; only the process port is injected. */
import { expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
import { MediaPipeline, type PreviewOriginal } from './media-pipeline';
import { MediaClient } from '../workers/media-client';
import { MediaCache } from './media-cache';
import { performMediaWork } from '../workers/media-worker';
import type { MediaWorkerRequest } from '../workers/media-worker-protocol';
import type { WorkerHandle } from '../workers/utility-client';
it('deduplicates real conversion, reuses verified cache, fences replacement and never publishes after deletion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-media-pipeline-'));
  let current = true,
    runs = 0;
  let beforeReply: (() => void) | undefined;
  const fork = (): WorkerHandle => {
    let reply: (message: unknown) => void = () => {},
      exit: (code: number) => void = () => {};
    let dead = false;
    return {
      on: (event, callback) => {
        if (event === 'message') reply = callback as typeof reply;
        else exit = callback as typeof exit;
      },
      kill: () => {
        dead = true;
        queueMicrotask(() => exit(0));
        return true;
      },
      postMessage: (request) => {
        const { id, ...work } = request as MediaWorkerRequest;
        if (work.type === 'image') runs++;
        void performMediaWork(work).then(
          (value) => {
            beforeReply?.();
            if (!dead) reply({ id, type: 'result', value });
          },
          (error) => {
            if (!dead) reply({ id, type: 'error', code: error.message });
          },
        );
      },
    };
  };
  const ownership = vi.fn(() => current);
  const pipeline = new MediaPipeline({
    root: join(dir, 'cache'),
    workerPath: 'owned',
    font: resolve('resources/reader-media/pdfjs/web/standard_fonts/LiberationSans-Regular.ttf'),
    helpers: async () => {
      throw Error('unused');
    },
    current: ownership,
    client: () => new MediaClient('owned', fork),
  });
  try {
    const root = join(dir, 'source');
    await mkdir(join(root, 'account'), { recursive: true });
    const bytes = await readFile(resolve('src/connectors/testing/media/formats/pages.tiff'));
    await writeFile(join(root, 'account/file'), bytes);
    const sampleIdentity = async () => {
      const selected = await openSelectedSourceFile(join(root, 'account/file'));
      try {
        return selected.identity;
      } finally {
        await selected.file.close();
      }
    };
    const info = await sampleIdentity();
    const original: PreviewOriginal = {
      root,
      account: 'account',
      relative: 'account/file',
      identity: info,
      digest: createHash('sha256').update(bytes).digest('hex'),
      source: 'gmail',
      recordId: 'record',
      fileId: 'a'.repeat(64),
      fingerprint: 'first',
      mime: 'image/tiff',
      uti: null,
    };
    const [a, b] = await Promise.all([
      pipeline.prepare(original, 0, false, 'one'),
      pipeline.prepare(original, 0, false, 'two'),
    ]);
    expect(a.entry.key).toBe(b.entry.key);
    expect(runs).toBe(1);
    expect(a.entry).toMatchObject({ pages: 2, page: 0, width: 128, height: 96 });
    await pipeline.release('one');
    expect((await readFile(join(b.root, b.relative))).length).toBeGreaterThan(0);
    await pipeline.release('two');
    await pipeline.prepare(original, 0, false, 'cached');
    expect(runs).toBe(1);
    await pipeline.release('cached');
    await writeFile(join(root, 'account/file'), Buffer.alloc(bytes.length));
    original.identity = await sampleIdentity();
    await expect(pipeline.prepare(original, 0, false, 'changed-disk')).rejects.toThrow('media-file-changed');
    await writeFile(join(root, 'account/file'), bytes);
    original.identity = await sampleIdentity();
    await pipeline.prepare({ ...original, fingerprint: 'second' }, 0, false, 'changed');
    expect(runs).toBe(2);
    await pipeline.release('changed');
    // Idle reconciliation must not reread historical cache ownership.
    ownership.mockClear();
    await pipeline.reconcile();
    expect(ownership).not.toHaveBeenCalled();
    await pipeline.prepare(original, 0, false, 'live');
    current = false;
    const released = vi.spyOn(pipeline, 'release');
    await pipeline.reconcile();
    expect(released).toHaveBeenCalledWith('live');
    released.mockRestore();
    current = true;
    beforeReply = () => {
      current = false;
    };
    await expect(pipeline.prepare(original, 1, false, 'deleted')).rejects.toThrow('preview-cancelled');
    await pipeline.deleteAccount('gmail', 'account');
    await expect(lstat(join(dir, 'cache/gmail/account'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(root, 'account/file'))).toEqual(bytes);
  } finally {
    await pipeline.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
it('does not start a worker when the last lease expires during cache lookup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-media-cache-cancel-'));
  let clients = 0,
    release: Promise<void> | undefined;
  const pipeline = new MediaPipeline({
    root: dir,
    workerPath: 'owned',
    font: 'owned',
    helpers: async () => {
      throw Error('unexpected helper');
    },
    current: () => true,
    client: () => {
      clients++;
      throw Error('unexpected worker');
    },
  });
  const lookup = vi.spyOn(MediaCache.prototype, 'get').mockImplementation(async () => {
    release = pipeline.release('early');
    return null;
  });
  try {
    const original: PreviewOriginal = {
      root: dir,
      account: 'account',
      relative: 'account/file',
      identity: { device: 1, inode: 1, size: 1, mtimeMs: 1 },
      digest: 'a'.repeat(64),
      source: 'gmail',
      recordId: 'record',
      fileId: 'b'.repeat(64),
      fingerprint: 'first',
      mime: 'image/tiff',
      uti: null,
    };
    await expect(pipeline.prepare(original, 0, false, 'early')).rejects.toThrow('preview-cancelled');
    await release;
    expect(clients).toBe(0);
  } finally {
    lookup.mockRestore();
    await pipeline.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
it('awaits an already-released selection worker before deleting its account cache', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-media-delete-retirement-'));
  let finishExit: (() => void) | undefined;
  const kill = vi.fn(() => true);
  const fork = (): WorkerHandle => {
    const exits: Array<(code: number) => void> = [];
    return {
      on: (event, callback) => {
        if (event === 'exit') {
          exits.push(callback as (code: number) => void);
          finishExit = () => {
            for (const exited of exits) exited(0);
          };
        }
      },
      kill,
      postMessage: () => {},
    };
  };
  const pipeline = new MediaPipeline({
    root: dir,
    workerPath: 'owned',
    font: 'owned',
    helpers: async () => {
      throw Error('unexpected helper');
    },
    current: () => true,
    client: () => new MediaClient('owned', fork),
  });
  const cacheDeletion = vi.spyOn(MediaCache.prototype, 'deleteAccount');
  let preparation: Promise<unknown> | undefined,
    retirement: Promise<void> | undefined,
    deletion: Promise<void> | undefined;
  try {
    const original: PreviewOriginal = {
      root: dir,
      account: 'account',
      relative: 'account/file',
      identity: { device: 1, inode: 1, size: 1, mtimeMs: 1 },
      digest: 'a'.repeat(64),
      source: 'gmail',
      recordId: 'record',
      fileId: 'b'.repeat(64),
      fingerprint: 'first',
      mime: 'image/tiff',
      uti: null,
    };
    preparation = pipeline.prepare(original, 0, false, 'released-selection').catch((error) => error);
    await vi.waitFor(() => expect(finishExit).toBeDefined());
    // ContentMedia drops its grant before account deletion and starts this
    // retirement without awaiting it. The account operation must still own it.
    retirement = pipeline.release('released-selection');
    await vi.waitFor(() => expect(kill).toHaveBeenCalledTimes(1));
    deletion = pipeline.deleteAccount('gmail', 'account');
    await new Promise((resolve) => setImmediate(resolve));
    expect(cacheDeletion).not.toHaveBeenCalled();
    finishExit!();
    await retirement;
    await deletion;
    await preparation;
    expect(cacheDeletion).toHaveBeenCalledWith('gmail', 'account');
  } finally {
    finishExit?.();
    await retirement;
    await deletion;
    await preparation;
    cacheDeletion.mockRestore();
    await pipeline.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
it('revokes and cleans one purged record’s conversion, awaiting its worker, and leaves another record’s work alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-media-delete-record-'));
  const exits = new Map<string, () => void>();
  const kill = vi.fn((_name: string) => true);
  let forks = 0;
  const fork = (): WorkerHandle => {
    const name = ['purged', 'kept'][forks++]!;
    const exited: Array<(code: number) => void> = [];
    return {
      on: (event, callback) => {
        if (event === 'exit') {
          exited.push(callback as (code: number) => void);
          exits.set(name, () => {
            for (const exit of exited) exit(0);
          });
        }
      },
      kill: () => kill(name),
      postMessage: () => {},
    };
  };
  const purged = new Set<string>();
  const pipeline = new MediaPipeline({
    root: dir,
    workerPath: 'owned',
    font: 'owned',
    helpers: async () => {
      throw Error('unexpected helper');
    },
    current: (original) => !purged.has(original.recordId),
    client: () => new MediaClient('owned', fork),
  });
  const cacheDeletion = vi.spyOn(MediaCache.prototype, 'deleteRecord');
  const original = (recordId: string, fileId: string): PreviewOriginal => ({
    root: dir,
    account: 'account',
    relative: 'account/file',
    identity: { device: 1, inode: 1, size: 1, mtimeMs: 1 },
    digest: 'a'.repeat(64),
    source: 'gmail',
    recordId,
    fileId,
    fingerprint: 'first',
    mime: 'image/tiff',
    uti: null,
  });
  const work: Array<Promise<unknown>> = [];
  let deletion: Promise<number> | undefined;
  try {
    work.push(pipeline.prepare(original('purged', 'b'.repeat(64)), 0, false, 'purged-selection').catch((e) => e));
    await vi.waitFor(() => expect(exits.has('purged')).toBe(true));
    // One conversion runs at a time: the other record's selection waits its turn.
    work.push(pipeline.prepare(original('kept', 'c'.repeat(64)), 0, false, 'kept-selection').catch((e) => e));
    purged.add('purged');
    pipeline.revokeRecord('purged');
    await vi.waitFor(() => expect(kill).toHaveBeenCalledWith('purged'));
    deletion = pipeline.deleteRecord('gmail', 'account', 'purged');
    await new Promise((resolve) => setImmediate(resolve));
    // Completion waits for the conversion process to have actually exited.
    expect(cacheDeletion).not.toHaveBeenCalled();
    exits.get('purged')!();
    await deletion;
    expect(cacheDeletion).toHaveBeenCalledWith('gmail', 'account', 'purged');
    // The other record's selection was never revoked: it starts once the purged one has exited.
    await vi.waitFor(() => expect(exits.has('kept')).toBe(true));
    expect(kill).not.toHaveBeenCalledWith('kept');
  } finally {
    for (const exit of exits.values()) exit();
    await deletion;
    cacheDeletion.mockRestore();
    await pipeline.stop();
    await Promise.all(work);
    await rm(dir, { recursive: true, force: true });
  }
});
