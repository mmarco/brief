import { replaceOwnedFile } from '../../shared/node/fileReplace';
/** Disposable bytes confer no authority; a live grant independently verifies ownership. */
import { mkdir, readdir, lstat, readFile, writeFile, rm, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { MEDIA_POLICY } from './media-policy';
import { CONTENT_MEDIA_SOURCES } from '../../shared/web/contentMedia';
import { openSourceFile, safeSourceFilePath, type SourceFileIdentity } from '../storage/sourceFileSafety';
export interface PreviewCacheEntry {
  key: string;
  source: string;
  account: string;
  recordId: string;
  fileId: string;
  fingerprint: string;
  originalDigest: string;
  outputDigest: string;
  identity: SourceFileIdentity;
  mimeType: string;
  policyVersion: string;
  representation: string;
  pages: number;
  page: number;
  width?: number;
  height?: number;
  limited: boolean;
  lastUsed: number;
}
export const previewCacheKey = (identity: unknown): string =>
  createHash('sha256').update(JSON.stringify(identity)).digest('hex');
/** Sources whose previews come from Brief's private copies; Obsidian reads its vault in place (D104). */
const CACHE_SOURCES: readonly string[] = CONTENT_MEDIA_SOURCES.filter((source) => source !== 'obsidian');
export class MediaCache {
  private entries = new Map<string, PreviewCacheEntry>();
  private pins = new Map<string, number>();
  private reserved = 0;
  private ready: Promise<void> | null = null;
  constructor(
    readonly root: string,
    private readonly current: (entry: PreviewCacheEntry) => boolean,
    private readonly budget: number = MEDIA_POLICY.cache,
  ) {}
  private scope(entry: Pick<PreviewCacheEntry, 'source' | 'account'>): string {
    if (!CACHE_SOURCES.includes(entry.source) || !/^[a-zA-Z0-9-]+$/.test(entry.account))
      throw Error('preview-cache-invalid');
    return join(this.root, entry.source);
  }
  relative(entry: PreviewCacheEntry): string {
    return `${entry.account}/complete/${entry.key}`;
  }
  async init(): Promise<void> {
    return (this.ready ??= this.load());
  }
  private async load(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if ((await lstat(this.root)).isSymbolicLink()) throw Error('preview-cache-unsafe');
    for (const source of await readdir(this.root)) {
      if (!CACHE_SOURCES.includes(source)) continue;
      const scope = join(this.root, source);
      if (!(await lstat(scope)).isDirectory() || (await lstat(scope)).isSymbolicLink())
        throw Error('preview-cache-unsafe');
      for (const account of await readdir(scope)) {
        const partition = { source, account };
        this.scope(partition);
        await safeSourceFilePath(scope, account, account + '/complete');
        await safeSourceFilePath(scope, account, account + '/staging');
        await rm(join(scope, account, 'staging'), { recursive: true, force: true });
        const complete = join(scope, account, 'complete');
        let names: string[] = [];
        try {
          names = await readdir(complete);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        for (const name of names.filter((name) => name.endsWith('.json') && /^[0-9a-f]{64}\.json$/.test(name))) {
          const path = await safeSourceFilePath(scope, account, account + '/complete/' + name);
          try {
            const info = await lstat(path);
            if (!info.isFile() || info.size > 16 * 1024) throw Error('preview-cache-invalid');
            let metadata: string;
            if (process.platform === 'win32') {
              const checked = await openSourceFile(scope, account, account + '/complete/' + name, { size: info.size });
              try {
                metadata = await checked.file.readFile('utf8');
              } finally {
                await checked.file.close();
              }
            } else metadata = await readFile(path, 'utf8');
            const entry = JSON.parse(metadata) as PreviewCacheEntry;
            if (
              entry.key !== name.slice(0, -5) ||
              entry.source !== source ||
              entry.account !== account ||
              !this.validMetadata(entry) ||
              !this.current(entry)
            )
              throw Error('preview-cache-stale');
            const opened = await openSourceFile(scope, account, this.relative(entry), entry.identity);
            try {
              const hash = createHash('sha256');
              for await (const chunk of opened.file.createReadStream({
                autoClose: false,
                start: 0,
                highWaterMark: 64 * 1024,
              }))
                hash.update(chunk as Buffer);
              if (hash.digest('hex') !== entry.outputDigest) throw Error('preview-cache-corrupt');
            } finally {
              await opened.file.close();
            }
            this.entries.set(entry.key, entry);
          } catch {
            await rm(path, { force: true });
            await rm(join(complete, name.slice(0, -5)), { force: true });
          }
        }
        // Interrupted publication may leave an artifact without its completed metadata.
        for (const name of names.filter((name) => /^[0-9a-f]{64}$/.test(name)))
          if (!this.entries.has(name))
            await rm(await safeSourceFilePath(scope, account, account + '/complete/' + name), { force: true });
        for (const name of names.filter((name) => /^[0-9a-f]{64}\.json\.pending$/.test(name)))
          await rm(await safeSourceFilePath(scope, account, account + '/complete/' + name), { force: true });
      }
    }
  }
  private validMetadata(entry: PreviewCacheEntry): boolean {
    return (
      /^[0-9a-f]{64}$/.test(entry.key) &&
      /^[0-9a-f]{64}$/.test(entry.originalDigest) &&
      /^[0-9a-f]{64}$/.test(entry.outputDigest) &&
      Number.isSafeInteger(entry.identity?.size) &&
      entry.identity.size > 0 &&
      entry.identity.size <= MEDIA_POLICY.avOutput &&
      ['image/png', 'image/jpeg', 'video/mp4', 'video/webm', 'audio/mp4', 'audio/ogg'].includes(entry.mimeType) &&
      typeof entry.policyVersion === 'string' &&
      entry.policyVersion.length > 0 &&
      entry.policyVersion.length <= 128 &&
      typeof entry.representation === 'string' &&
      entry.representation.length > 0 &&
      entry.representation.length <= 128 &&
      typeof entry.fingerprint === 'string' &&
      typeof entry.recordId === 'string' &&
      /^[0-9a-f]{64}$/.test(entry.fileId) &&
      Number.isInteger(entry.page) &&
      entry.page >= 0 &&
      Number.isInteger(entry.pages) &&
      entry.pages > entry.page &&
      entry.pages <= MEDIA_POLICY.pages
    );
  }
  async get(key: string, signal?: AbortSignal): Promise<PreviewCacheEntry | null> {
    await this.init();
    const entry = this.entries.get(key);
    if (!entry) return null;
    try {
      if (signal?.aborted) throw Error('preview-cancelled');
      if (!this.current(entry)) throw Error('preview-cache-stale');
      const opened = await openSourceFile(this.scope(entry), entry.account, this.relative(entry), entry.identity);
      try {
        const hash = createHash('sha256');
        for await (const chunk of opened.file.createReadStream({
          autoClose: false,
          start: 0,
          highWaterMark: 64 * 1024,
          ...(signal ? { signal } : {}),
        }))
          hash.update(chunk as Buffer);
        if (hash.digest('hex') !== entry.outputDigest) throw Error('preview-cache-corrupt');
      } finally {
        await opened.file.close();
      }
      if (!this.current(entry)) throw Error('preview-cache-stale');
      entry.lastUsed = Date.now();
      return entry;
    } catch {
      if (signal?.aborted) throw Error('preview-cancelled');
      if (!this.pins.get(key)) await this.remove(entry);
      return null;
    }
  }
  pin(key: string): () => void {
    this.pins.set(key, (this.pins.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.pins.get(key) ?? 1) - 1;
      if (count > 0) this.pins.set(key, count);
      else this.pins.delete(key);
    };
  }
  async reserve(
    partition: { source: string; account: string },
    bytes: number,
  ): Promise<{ directory: string; cleanup(): Promise<void> }> {
    await this.init();
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > this.budget) throw Error('preview-space-limit');
    const used = () => [...this.entries.values()].reduce((sum, entry) => sum + entry.identity.size, 0);
    for (const entry of [...this.entries.values()].sort((a, b) => a.lastUsed - b.lastUsed)) {
      if (used() + this.reserved + bytes <= this.budget) break;
      if (!this.pins.get(entry.key)) await this.remove(entry);
    }
    if (used() + this.reserved + bytes > this.budget) throw Error('preview-space-limit');
    this.reserved += bytes;
    try {
      const scope = this.scope(partition);
      await safeSourceFilePath(scope, partition.account, partition.account + '/staging');
      await mkdir(join(scope, partition.account, 'staging'), { recursive: true, mode: 0o700 });
      await mkdir(join(scope, partition.account, 'complete'), { recursive: true, mode: 0o700 });
      await safeSourceFilePath(scope, partition.account, partition.account + '/complete');
      const directory = await mkdtemp(join(scope, partition.account, 'staging/job-'));
      let released = false;
      return {
        directory,
        cleanup: async () => {
          if (released) return;
          released = true;
          try {
            await rm(directory, { recursive: true, force: true });
          } finally {
            this.reserved -= bytes;
          }
        },
      };
    } catch (error) {
      this.reserved -= bytes;
      throw error;
    }
  }
  async publish(output: string, entry: PreviewCacheEntry): Promise<PreviewCacheEntry> {
    if (!this.validMetadata(entry) || !this.current(entry)) throw Error('preview-cancelled');
    const root = this.scope(entry),
      relative = this.relative(entry),
      target = await safeSourceFilePath(root, entry.account, relative);
    // Never recreate a partition here. Deletion removes it after cancelling jobs.
    await replaceOwnedFile(output, target);
    try {
      const opened = await openSourceFile(root, entry.account, relative, { size: entry.identity.size });
      entry.identity = opened.identity;
      await opened.file.close();
      if (!this.current(entry)) throw Error('preview-cancelled');
      const temp = target + '.json.pending';
      await writeFile(temp, JSON.stringify(entry) + '\n', { flag: 'wx', mode: 0o600 });
      if (!this.current(entry)) {
        await rm(temp, { force: true });
        throw Error('preview-cancelled');
      }
      await replaceOwnedFile(temp, target + '.json');
      if (!this.current(entry)) throw Error('preview-cancelled');
      this.entries.set(entry.key, entry);
      return entry;
    } catch (error) {
      await rm(target, { force: true });
      await rm(target + '.json', { force: true });
      await rm(target + '.json.pending', { force: true });
      throw error;
    }
  }
  /**
   * Delete from Brief: remove every output of one record (pinned too: its leases were revoked first). The ownership
   * check already refuses the record, so nothing of it is published again and a restart drops anything a crash left.
   */
  async deleteRecord(source: string, account: string, recordId: string): Promise<number> {
    await this.init();
    this.scope({ source, account });
    let removed = 0;
    for (const entry of [...this.entries.values()])
      if (entry.source === source && entry.account === account && entry.recordId === recordId) {
        this.pins.delete(entry.key);
        await this.remove(entry);
        removed++;
      }
    return removed;
  }
  async deleteAccount(source: string, account: string): Promise<void> {
    await this.init();
    const root = this.scope({ source, account });
    for (const [key, entry] of this.entries)
      if (entry.source === source && entry.account === account) {
        this.entries.delete(key);
        this.pins.delete(key);
      }
    await safeSourceFilePath(root, account, account + '/complete');
    await rm(join(root, account), { recursive: true, force: true });
  }
  private async remove(entry: PreviewCacheEntry): Promise<void> {
    const target = await safeSourceFilePath(this.scope(entry), entry.account, this.relative(entry));
    await rm(target, { force: true });
    await rm(target + '.json', { force: true });
    this.entries.delete(entry.key);
  }
}
