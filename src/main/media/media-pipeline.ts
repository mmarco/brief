/** Main schedules disposable representations. No source download or database write. */
import { join } from 'node:path';
import { lstatFile as lstat } from '../../shared/node/fileStat';
import { hashSourceFile, openSourceFile } from '../storage/sourceFileSafety';
import { MediaClient } from '../workers/media-client';
import { MediaScheduler } from './media-scheduler';
import { MediaCache, previewCacheKey, type PreviewCacheEntry } from './media-cache';
import { MediaMemoryMonitor } from './media-memory';
import { normalizeMedia } from './media-av';
import { MEDIA_POLICY } from './media-policy';
import type { MediaOriginal, PreparedImage } from '../workers/media-worker-protocol';
import { sourcePreviewType, type SourcePreviewType } from '../../shared/node/sourceFileType';
import type { ContentMediaSource } from '../../shared/web/contentMedia';
import lock from '../../../reader-media.lock.json';
export interface PreviewOriginal extends MediaOriginal {
  source: ContentMediaSource;
  recordId: string;
  fileId: string;
  fingerprint: string;
  mime: string | null;
  uti: string | null;
}
export interface MediaPipelineDeps {
  root: string;
  workerPath: string;
  font: string;
  current(
    original: Pick<PreviewOriginal, 'source' | 'account' | 'recordId' | 'fileId' | 'fingerprint' | 'digest'>,
  ): boolean;
  helpers(
    signal: AbortSignal,
    observe: (pid: number, active: boolean) => void,
  ): Promise<{ ffmpeg: string; ffprobe: string }>;
  otherPids?(): readonly number[];
  measured?(peakBytes: number, samples: number): void;
  client?(): MediaClient;
}
export interface PreviewResult {
  entry: PreviewCacheEntry;
  root: string;
  relative: string;
}
export const PREVIEW_VERSION = MEDIA_POLICY.version + ':' + lock.version + ':heif1.23.2:sharp0.35.5:resvg2.6.2';
export class MediaPipeline {
  private readonly cache: MediaCache;
  private readonly scheduler = new MediaScheduler<PreviewCacheEntry>();
  private activeClient: MediaClient | undefined;
  private activeNative = new Set<number>();
  get ownedPids(): readonly number[] {
    return [...this.activeNative, ...(this.activeClient?.pid ? [this.activeClient.pid] : [])];
  }
  private readonly leases = new Map<string, { original: PreviewOriginal; unpin: (() => void) | undefined }>();
  private readonly retiring = new Map<string, { original: PreviewOriginal; done: Promise<void> }>();
  constructor(private readonly deps: MediaPipelineDeps) {
    this.cache = new MediaCache(
      deps.root,
      (entry) =>
        entry.policyVersion === PREVIEW_VERSION &&
        deps.current({
          source: entry.source as ContentMediaSource,
          account: entry.account,
          recordId: entry.recordId,
          fileId: entry.fileId,
          fingerprint: entry.fingerprint,
          digest: entry.originalDigest,
        }),
    );
  }
  async init(): Promise<void> {
    await this.cache.init();
  }
  /**
   * `thumbnail` (D106) asks for a small still of an image, native formats
   * included, at low priority: a Contact conversation's rows, never a video,
   * audio, SVG or PDF.
   */
  async prepare(
    original: PreviewOriginal,
    page: number,
    normalize: boolean,
    token: string,
    thumbnail = false,
  ): Promise<PreviewResult> {
    if (this.leases.has(token) || this.retiring.has(token) || !this.deps.current(original))
      throw Error('preview-cancelled');
    const lease = { original, unpin: undefined as (() => void) | undefined };
    this.leases.set(token, lease);
    const representation = thumbnail
      ? `thumbnail:${MEDIA_POLICY.thumbnailEdge}`
      : `page:${page}:normalize:${normalize}`;
    const key = previewCacheKey([
      original.source,
      original.account,
      original.recordId,
      original.fileId,
      original.digest,
      original.fingerprint,
      original.mime,
      original.uti,
      PREVIEW_VERSION,
      representation,
    ]);
    try {
      const entry = await this.scheduler.acquire(
        key,
        token,
        async (signal) => {
          if (!this.deps.current(original)) throw Error('preview-cancelled');
          const cached = await this.cache.get(key, signal);
          // Release can arrive while cache initialization/verification awaits I/O.
          // An already-aborted signal will not emit again after listener registration.
          if (signal.aborted || !this.deps.current(original)) throw Error('preview-cancelled');
          const client = this.deps.client?.() ?? new MediaClient(this.deps.workerPath);
          this.activeClient = client;
          const abort = new AbortController(),
            pids = this.activeNative;
          let memoryExceeded = false;
          const cancel = () => abort.abort();
          signal.addEventListener('abort', cancel, { once: true });
          const memory = new MediaMemoryMonitor(
            () => [...new Set([...this.ownedPids, ...(this.deps.otherPids?.() ?? [])])],
            () => {
              memoryExceeded = true;
              abort.abort();
            },
          );
          memory.start();
          let reservation: Awaited<ReturnType<MediaCache['reserve']>> | undefined;
          try {
            if (cached) {
              const known = sourcePreviewType(original.mime, original.uti),
                av =
                  known?.kind === 'audio' ||
                  known?.kind === 'video' ||
                  cached.mimeType.startsWith('audio/') ||
                  cached.mimeType.startsWith('video/');
              await client.run<string>(
                { type: 'verify', original, limit: av ? MEDIA_POLICY.avInput : MEDIA_POLICY.imageInput },
                abort.signal,
                av ? MEDIA_POLICY.transcodeMs : MEDIA_POLICY.imageMs,
              );
              if (!this.deps.current(original) || abort.signal.aborted) throw Error('preview-cancelled');
              return cached;
            }
            const type = await client.run<SourcePreviewType | null>(
              { type: 'recognize', original, mime: original.mime, uti: original.uti },
              abort.signal,
              MEDIA_POLICY.probeMs,
            );
            if (thumbnail && (!type || type.kind !== 'image' || type.conversion === 'svg' || page !== 0))
              throw Error('preview-unsupported');
            if (
              !thumbnail &&
              (!type ||
                type.kind === 'pdf' ||
                (type.conversion === 'native' && !(normalize && ['audio', 'video'].includes(type.kind))))
            )
              throw Error('preview-unsupported');
            if (!type) throw Error('preview-unsupported');
            if ((type.kind === 'audio' || type.kind === 'video') && page !== 0) throw Error('preview-page-invalid');
            const av = type.kind === 'audio' || type.kind === 'video';
            const limit = av
              ? MEDIA_POLICY.avInput
              : type.conversion === 'svg'
                ? MEDIA_POLICY.svgInput
                : MEDIA_POLICY.imageInput;
            if (original.identity.size > limit) throw Error('preview-input-limit');
            reservation = await this.cache.reserve(
              { source: original.source, account: original.account },
              original.identity.size + (av ? MEDIA_POLICY.avOutput : MEDIA_POLICY.imageOutput),
            );
            const input = await client.run<string>(
              { type: 'stage', original, directory: reservation.directory, limit },
              abort.signal,
              av ? MEDIA_POLICY.transcodeMs : MEDIA_POLICY.imageMs,
            );
            const output = join(reservation.directory, 'output');
            const result = av
              ? await normalizeMedia(
                  await this.deps.helpers(abort.signal, (pid, active) => {
                    if (active) pids.add(pid);
                    else pids.delete(pid);
                  }),
                  input,
                  output,
                  type.kind as 'audio' | 'video',
                  normalize,
                  abort.signal,
                  (pid, active) => {
                    if (active) pids.add(pid);
                    else pids.delete(pid);
                  },
                )
              : await client.run<PreparedImage>(
                  {
                    type: 'image',
                    input,
                    output,
                    conversion: type.conversion as 'heif' | 'tiff' | 'svg' | 'native',
                    page,
                    font: this.deps.font,
                    ...(thumbnail ? { edge: MEDIA_POLICY.thumbnailEdge } : {}),
                  },
                  abort.signal,
                  MEDIA_POLICY.imageMs,
                );
            if (abort.signal.aborted || !this.deps.current(original)) throw Error('preview-cancelled');
            const originalCheck = await openSourceFile(
              original.root,
              original.account,
              original.relative,
              original.identity,
            );
            await originalCheck.file.close();
            const info = await lstat(output);
            if (!info.isFile() || info.isSymbolicLink()) throw Error('preview-output-invalid');
            const entry: PreviewCacheEntry = {
              key,
              source: original.source,
              account: original.account,
              recordId: original.recordId,
              fileId: original.fileId,
              fingerprint: original.fingerprint,
              originalDigest: original.digest,
              outputDigest: (await hashSourceFile(output, abort.signal)).digest,
              identity: { device: info.dev, inode: info.ino, size: info.size, mtimeMs: info.mtimeMs },
              ...result,
              policyVersion: PREVIEW_VERSION,
              representation,
              lastUsed: Date.now(),
            };
            return await this.cache.publish(output, entry);
          } catch (error) {
            if (memoryExceeded) throw Error('preview-memory-limit');
            throw error;
          } finally {
            memory.stop();
            signal.removeEventListener('abort', cancel);
            await client.stop();
            this.activeClient = undefined;
            pids.clear();
            await reservation?.cleanup();
            this.deps.measured?.(memory.peak, memory.samples);
          }
        },
        thumbnail ? 'low' : 'normal',
      );
      if (this.leases.get(token) !== lease || !this.deps.current(original)) throw Error('preview-cancelled');
      lease.unpin = this.cache.pin(key);
      return { entry, root: join(this.deps.root, entry.source), relative: this.cache.relative(entry) };
    } catch (error) {
      if (this.leases.get(token) === lease) this.leases.delete(token);
      throw error;
    }
  }
  async release(token: string): Promise<void> {
    const lease = this.leases.get(token);
    if (!lease) {
      await this.retiring.get(token)?.done;
      return;
    }
    this.leases.delete(token);
    lease.unpin?.();
    // Revocation is immediate, but account cleanup must still await actual exit.
    const retirement = { original: lease.original, done: this.scheduler.release(token) };
    this.retiring.set(token, retirement);
    try {
      await retirement.done;
    } finally {
      if (this.retiring.get(token) === retirement) this.retiring.delete(token);
    }
  }
  async reconcile(): Promise<void> {
    await Promise.all(
      [...this.leases].filter(([, lease]) => !this.deps.current(lease.original)).map(([token]) => this.release(token)),
    );
    // Poll only live leases. Historical entries are validated at startup and on
    // cache lookup, then removed lazily or by account deletion/LRU eviction.
    // Scanning them here would repeat synchronous database reads every 250 ms.
  }
  /**
   * Delete from Brief (retain-deleted-source-records): release every selection of the record at once, so its running
   * conversion is cancelled (a shared job keeps running only for another record's lease) and no late result is
   * granted. Synchronous; `deleteRecord` awaits the work's exit and removes the record's outputs.
   */
  revokeRecord(recordId: string): void {
    for (const [token, lease] of this.leases)
      if (lease.original.recordId === recordId) void this.release(token).catch(() => undefined);
  }
  /**
   * The purge's media cleanup: revoke the record's selections, wait until their conversion work has actually exited,
   * then remove the record's derived outputs (pinned or not). A later publication of the record is refused by the
   * cache's ownership check, and a restart drops whatever a crash left. Resolves with how many outputs were removed.
   */
  async deleteRecord(source: ContentMediaSource, account: string, recordId: string): Promise<number> {
    this.revokeRecord(recordId);
    await Promise.all(
      [...this.retiring.values()].filter((lease) => lease.original.recordId === recordId).map((lease) => lease.done),
    );
    return this.cache.deleteRecord(source, account, recordId);
  }
  async deleteAccount(source: ContentMediaSource, account: string): Promise<void> {
    await Promise.all(
      [...this.leases]
        .filter(([, lease]) => lease.original.source === source && lease.original.account === account)
        .map(([token]) => this.release(token)),
    );
    await Promise.all(
      [...this.retiring.values()]
        .filter((lease) => lease.original.source === source && lease.original.account === account)
        .map((lease) => lease.done),
    );
    await this.cache.deleteAccount(source, account);
  }
  async stop(): Promise<void> {
    await Promise.all([...this.leases.keys()].map((token) => this.release(token)));
    await this.scheduler.stop();
  }
}
