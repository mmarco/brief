/**
 * The original view's images (native-email-rendering D3, D8): grants, the cache under `<userData>/email-images/`,
 * and the `brief-email-image:` response. A full reader's `emailOriginal` read begins one grant per open email; its
 * prepared HTML names only slots of that grant. A slot is a remote URL or a held inline part. The frame's own image
 * request is the only trigger for a download, so nothing downloads for an email no reader shows.
 *
 *   brief-email-image://<grant>/<slot> ──▶ cached file? ──yes──▶ bytes
 *                                              │no
 *                                              ▼
 *                    one download per URL at a time, at most 6 in all ──▶ checked image ──▶ atomic file + cache row
 *
 * A grant is bound to the window that opened the email and is released when the email leaves the reader; release
 * aborts its downloads. A cache row is written only while the record is live and viewable; a late download for a
 * record forgotten meanwhile leaves an orphan file the daily cleanup removes. The cache confers no access by itself.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { Db } from '../../db/index.js';
import {
  cachedImage,
  cachedImageHashes,
  isEmailRecordViewable,
  upsertImageCacheEntry,
} from '../../db/email-original/emailOriginal.js';
import type { EmailInlinePart, EmailOriginalSourceKind } from '../../db/email-original/emailOriginalReads.js';
import { fetchEmailImage, sniffImageType, type FetchedImage, type ImageFetch } from './imageFetch.js';
import { allowEmailFrame, forgetEmailFrame, forgetEmailFrames } from '../media/frameTree.js';

export const EMAIL_IMAGE_SCHEME = 'brief-email-image';
/** Downloads in flight across all emails. */
export const EMAIL_IMAGE_CONCURRENCY = 6;
/** Remote images one email may download; later ones show as empty images. */
export const EMAIL_IMAGES_PER_EMAIL = 100;
const STAGING = '.staging';

type SlotTarget = { kind: 'remote'; url: string; urlHash: string } | { kind: 'inline'; path: string; mimeType: string };

interface Download {
  promise: Promise<FetchedImage | null>;
  controller: AbortController;
  waiters: Set<Grant>;
}

interface Grant {
  window: number;
  /** The name the email's frame carries (frameTree.allowEmailFrame). */
  frameName: string;
  recordId: string;
  slots: Map<string, SlotTarget>;
  abort: AbortController;
}

export interface EmailImageGrant {
  grant: string;
  /** The name the email's frame must carry to be trusted as an email frame (native-email-rendering D5). */
  frameName: string;
  remoteSlot(url: string): string;
  inlineSlot(contentId: string): string | null;
  /** The URL hashes of the remote slots, in the order they were named: the email's image uses. */
  urlHashes(): string[];
}

export interface EmailImageDeps {
  /** `<userData>/email-images`. */
  root: string;
  /** `<userData>/source-files`: held inline parts live under `<source>/<relative path>`. */
  filesRoot: string;
  db(): Db | null;
  fetch: ImageFetch;
  /** The dev and e2e fixture image server, the one origin on this Mac a download may reach. */
  allowOrigin?: string | undefined;
  now?: () => number;
}

export interface EmailImages {
  begin(
    window: number,
    recordId: string,
    source: EmailOriginalSourceKind,
    inline: readonly EmailInlinePart[],
  ): EmailImageGrant;
  release(window: number, grant: string): void;
  releaseWindow(window: number): void;
  /** Whether `url` names a slot of a grant this window holds. */
  allowed(window: number, url: string): boolean;
  respond(request: Request): Promise<Response>;
  /** Removes interrupted downloads' staging files (launch). */
  cleanupStaging(): void;
  /** Deletes cache files by their relative paths (the daily cleanup's expired rows). */
  removeFiles(relativePaths: readonly string[]): void;
  /** Deletes cache files no cache row names (orphans of late downloads and crashes). */
  removeOrphans(): void;
}

export const emailImageUrlHash = (url: string): string => createHash('sha256').update(url).digest('hex');
const relativePathOf = (hash: string): string => `${hash.slice(0, 2)}/${hash}`;

const denied = (status: number): Response => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
const image = (bytes: Buffer, contentType: string): Response =>
  new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });

/** A fixed number of downloads at once; the rest wait in order. */
function limiter(size: number): <T>(work: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= size) await new Promise<void>((go) => waiting.push(go));
    active++;
    try {
      return await work();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export function createEmailImages(deps: EmailImageDeps): EmailImages {
  const now = deps.now ?? Date.now;
  const grants = new Map<string, Grant>();
  const inFlight = new Map<string, Download>();
  const limit = limiter(EMAIL_IMAGE_CONCURRENCY);

  const parse = (url: string): { grant: Grant; slot: SlotTarget } | null => {
    try {
      const u = new URL(url);
      if (u.protocol !== `${EMAIL_IMAGE_SCHEME}:`) return null;
      const grant = grants.get(u.hostname);
      const slot = grant?.slots.get(u.pathname.slice(1));
      return grant && slot ? { grant, slot } : null;
    } catch {
      return null;
    }
  };

  const viewable = (db: Db, recordId: string): boolean => isEmailRecordViewable(db, recordId);

  const readCached = (db: Db, hash: string): FetchedImage | null => {
    const row = cachedImage(db, hash);
    if (!row) return null;
    try {
      return { bytes: readFileSync(join(deps.root, row.relativePath)), contentType: row.contentType };
    } catch {
      return null;
    }
  };

  const store = (db: Db, recordIds: readonly string[], hash: string, fetched: FetchedImage): void => {
    const path = relativePathOf(hash);
    const staging = join(deps.root, STAGING);
    mkdirSync(staging, { recursive: true });
    mkdirSync(join(deps.root, hash.slice(0, 2)), { recursive: true });
    const temp = join(staging, `${hash}.${randomBytes(4).toString('hex')}`);
    writeFileSync(temp, fetched.bytes);
    renameSync(temp, join(deps.root, path));
    // Only for a record still live and viewable: a late download for a forgotten one leaves an orphan file.
    if (recordIds.some((id) => viewable(db, id)))
      upsertImageCacheEntry(db, {
        urlHash: hash,
        relativePath: path,
        contentType: fetched.contentType,
        byteCount: fetched.bytes.length,
        fetchedAt: now(),
      });
  };

  const remote = async (grant: Grant, slot: Extract<SlotTarget, { kind: 'remote' }>): Promise<Response> => {
    const db = deps.db();
    if (!db || !viewable(db, grant.recordId)) return denied(404);
    const cached = readCached(db, slot.urlHash);
    if (cached) return image(cached.bytes, cached.contentType);
    let download = inFlight.get(slot.urlHash);
    if (!download) {
      const controller = new AbortController();
      const started: Download = {
        controller,
        waiters: new Set(),
        promise: limit(() =>
          controller.signal.aborted
            ? Promise.resolve(null)
            : fetchEmailImage(deps.fetch, slot.url, controller.signal, { allowOrigin: deps.allowOrigin }),
        ).finally(() => inFlight.delete(slot.urlHash)),
      };
      inFlight.set(slot.urlHash, started);
      void started.promise.then((fetched) => {
        const open = deps.db();
        if (!fetched || !open) return;
        try {
          // A cache row for an image any waiting email may still show (the first requester may be gone).
          const recordIds = [grant.recordId, ...[...started.waiters].map((g) => g.recordId)];
          store(open, recordIds, slot.urlHash, fetched);
        } catch {
          /* the image still shows from memory; the next open downloads it again */
        }
      });
      download = started;
    }
    // A download is cancelled only when every reader waiting for it has let its email go.
    const shared = download;
    shared.waiters.add(grant);
    const leave = (): void => {
      shared.waiters.delete(grant);
      if (shared.waiters.size === 0) shared.controller.abort();
    };
    grant.abort.signal.addEventListener('abort', leave, { once: true });
    const fetched = await shared.promise;
    grant.abort.signal.removeEventListener('abort', leave);
    shared.waiters.delete(grant);
    if (!fetched || grant.abort.signal.aborted) return denied(404);
    return image(fetched.bytes, fetched.contentType);
  };

  const inline = (slot: Extract<SlotTarget, { kind: 'inline' }>): Response => {
    try {
      const bytes = readFileSync(slot.path);
      const contentType = sniffImageType(bytes);
      return contentType ? image(bytes, contentType) : denied(404);
    } catch {
      return denied(404);
    }
  };

  const inside = (root: string, path: string): boolean => {
    const rel = relative(resolve(root), resolve(path));
    return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep);
  };

  return {
    begin(window, recordId, source, inlineParts) {
      const id = randomBytes(32).toString('hex');
      const frameName = `brief-email-${randomBytes(16).toString('hex')}`;
      const grant: Grant = { window, frameName, recordId, slots: new Map(), abort: new AbortController() };
      allowEmailFrame(window, frameName);
      grants.set(id, grant);
      const byUrl = new Map<string, string>();
      const hashes: string[] = [];
      let remoteCount = 0;
      const address = (slot: string): string => `${EMAIL_IMAGE_SCHEME}://${id}/${slot}`;
      return {
        grant: id,
        frameName,
        remoteSlot(url) {
          const known = byUrl.get(url);
          if (known) return address(known);
          if (remoteCount >= EMAIL_IMAGES_PER_EMAIL) return 'data:,';
          const slot = `r${remoteCount++}`;
          const urlHash = emailImageUrlHash(url);
          grant.slots.set(slot, { kind: 'remote', url, urlHash });
          byUrl.set(url, slot);
          hashes.push(urlHash);
          return address(slot);
        },
        inlineSlot(contentId) {
          const part = inlineParts.find((p) => p.contentId === contentId);
          if (!part?.relativePath || !part.mimeType.toLowerCase().startsWith('image/')) return null;
          const sourceRoot = join(deps.filesRoot, source);
          const path = join(sourceRoot, part.relativePath);
          if (!inside(sourceRoot, path)) return null;
          const slot = `i${grant.slots.size}`;
          grant.slots.set(slot, { kind: 'inline', path, mimeType: part.mimeType });
          return address(slot);
        },
        urlHashes: () => [...hashes],
      };
    },
    release(window, id) {
      const grant = grants.get(id);
      if (!grant || grant.window !== window) return;
      grant.abort.abort();
      forgetEmailFrame(window, grant.frameName);
      grants.delete(id);
    },
    releaseWindow(window) {
      forgetEmailFrames(window);
      for (const [id, grant] of grants)
        if (grant.window === window) {
          grant.abort.abort();
          grants.delete(id);
        }
    },
    allowed(window, url) {
      const found = parse(url);
      return found !== null && found.grant.window === window;
    },
    async respond(request) {
      if (request.method !== 'GET') return denied(405);
      const found = parse(request.url);
      if (!found) return denied(403);
      return found.slot.kind === 'remote' ? remote(found.grant, found.slot) : inline(found.slot);
    },
    cleanupStaging() {
      rmSync(join(deps.root, STAGING), { recursive: true, force: true });
    },
    removeFiles(relativePaths) {
      for (const path of relativePaths) {
        const full = join(deps.root, path);
        if (inside(deps.root, full)) rmSync(full, { force: true });
      }
    },
    removeOrphans() {
      const db = deps.db();
      if (!db || !existsSync(deps.root)) return;
      // One read of the cache index, not one query per file.
      const kept = new Set(cachedImageHashes(db));
      for (const dir of readdirSync(deps.root)) {
        if (dir === STAGING || !/^[0-9a-f]{2}$/.test(dir)) continue;
        const full = join(deps.root, dir);
        if (!statSync(full).isDirectory()) continue;
        for (const name of readdirSync(full))
          if (!/^[0-9a-f]{64}$/.test(name) || !kept.has(name)) rmSync(join(full, name), { force: true });
      }
    },
  };
}
