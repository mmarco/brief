/**
 * Main owns live decoder capabilities. No provider calls or acquisition writes.
 *
 * Retained records (retain-deleted-source-records, plan section 7): a record retained Deleted at source keeps its
 * already-held verified copies viewable through the retained-record detail owner only (`retained-reader`: never a
 * current-record reader or a Contact conversation's thumbnail
 * lease), and every grant is bound to the record's lifecycle epoch and retained version, so a transition revokes it.
 * Delete from Brief revokes at acceptance (`revokeRecordMedia`): grants, streams, preparation, conversion leases and
 * PDF windows of the record end at once, and a late reply cannot grant again; `cleanupRecordMedia` then removes the
 * record's derived outputs for the purge's durable receipt.
 */
import { randomBytes, createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { Db } from '../../db/index';
import {
  currentMediaRecord,
  currentMediaFile,
  type ContentMediaRead,
  type ContentMediaFile,
} from '../../db/contentMedia';
import { fileNameReservation } from '../../db/source/sourceFileNames';
import type { ReaderPort } from '../workers/reader-protocol';
import type {
  ContentMediaManifest,
  ContentMediaSource,
  ContentMediaDescriptor,
  ContentMediaPreparation,
} from '../../shared/web/contentMedia';
import {
  sourcePreviewType,
  sourcePreviewHeaderMime,
  sourceNativeHeaderCompatible,
  SOURCE_PREVIEW_HEADER_BYTES,
} from '../../shared/node/sourceFileType';
import type { MediaPipeline, PreviewOriginal } from './media-pipeline';
import { MEDIA_POLICY } from './media-policy';
import { openSourceFile, openVaultFile, type SourceFileIdentity } from '../storage/sourceFileSafety';
import { obsidianVault } from '../../db/obsidian/obsidian';

export interface MediaOwner {
  window: number;
  frame: string;
}
export interface VerifiedPreview {
  mimeType: string;
  open(signal: AbortSignal): Promise<OpenMedia | null>;
}
export interface OpenMedia {
  file: FileHandle;
  identity: SourceFileIdentity;
  mimeType: string;
  signal: AbortSignal;
}
interface MediaResource {
  metadata: ContentMediaFile;
  identity: SourceFileIdentity;
  mimeType: string;
  root?: string;
  relative?: string;
  sourceIdentity?: SourceFileIdentity;
  token?: string;
  abort?: AbortController;
}
/**
 * `reader` grants serve an open detail of a current record (Inbox, chat histories, Ask's thread panes).
 * `retained-reader` grants serve the retained-record detail owner (the Content page), the one reader that may show
 * a record retained Deleted at source. `thumbnail` grants (D106) serve a
 * Contact conversation's rows: images only, at most THUMBNAILS_PER_RECORD, and
 * only as small low-priority stills; they never expose the original file.
 */
export type GrantPurpose = 'reader' | 'retained-reader' | 'thumbnail';
interface MediaGrant {
  owner: MediaOwner;
  record: Omit<ContentMediaRead, 'files'>;
  resources: Map<string, MediaResource>;
  abort: AbortController;
  manifest: ContentMediaManifest;
  signature: string;
  selections: Map<string, string>;
  purpose: GrantPurpose;
}
interface KnowledgeImageGrant {
  fileId: string;
  owner: MediaOwner;
  resourceId: string;
  abort: AbortController;
  current(): boolean;
  open(signal: AbortSignal): Promise<OpenMedia | null>;
}
/** A conversation lease covers at most this many records and images per record (D106). */
export const THUMBNAIL_RECORDS = 20;
export const THUMBNAILS_PER_RECORD = 4;
export interface ContentMediaDeps {
  db(): Db | undefined;
  reader(): ReaderPort;
  root(source: ContentMediaSource): string;
  pipeline?: MediaPipeline;
  pdf?: { open(document: PdfDocument): Promise<void>; stop(): void; closeRecord?(recordId: string): void };
}
export interface PdfDocument {
  id: string;
  /** The record whose verified copy this window shows; Delete from Brief closes its windows. */
  recordId?: string;
  filename: string;
  signal: AbortSignal;
  open(): Promise<OpenMedia | null>;
  onClose?(): void;
}
export const MEDIA_SCHEME = 'brief-media';
export function parseMediaUrl(url: string): { grant: string; file: string } | null {
  // Reject query/fragment/encoding/path aliases as well as traversal and remote destinations.
  const match = /^brief-media:\/\/content\/([0-9a-f]{64})\/([0-9a-f]{64})$/.exec(url);
  return match ? { grant: match[1]!, file: match[2]! } : null;
}
const sameOwner = (a: MediaOwner, b: MediaOwner): boolean => a.window === b.window && a.frame === b.frame;
const sameFile = (a: ContentMediaFile, b: ContentMediaFile): boolean =>
  a.fingerprint === b.fingerprint &&
  a.state === b.state &&
  a.relativePath === b.relativePath &&
  a.bytes === b.bytes &&
  a.digest === b.digest &&
  a.mime === b.mime &&
  a.uti === b.uti;
const displayName = (name: string): string =>
  name
    .replaceAll('\\', '/')
    .split('/')
    .at(-1)
    ?.replace(/[\u0000-\u001f\u007f]/g, '')
    .trim() || 'Attachment';

/**
 * Open one media file for a record: a private copy under the source's root,
 * or, for Obsidian (D104), the vault file itself through the vault mode,
 * matched against the identity the last check recorded (its fingerprint).
 */
async function openMediaFile(
  deps: ContentMediaDeps,
  record: Omit<ContentMediaRead, 'files'>,
  metadata: ContentMediaFile,
  expected: { size: number } & Partial<SourceFileIdentity>,
) {
  if (record.source !== 'obsidian')
    return openSourceFile(deps.root(record.source), record.accountId, metadata.relativePath!, expected);
  const db = deps.db();
  const vault = db ? obsidianVault(db, record.accountId) : undefined;
  if (!vault || !metadata.relativePath) throw new Error('media-file-changed');
  const [inode, size, mtimeNs] = metadata.fingerprint.split(':');
  return openVaultFile(vault.path, metadata.relativePath, {
    device: vault.device,
    inode: inode!,
    size: Number(size),
    mtimeNs: mtimeNs!,
  });
}

export function createContentMedia(deps: ContentMediaDeps) {
  const grants = new Map<string, MediaGrant>();
  const teamsPdfs = new Map<string, { owner: MediaOwner; abort: AbortController }>();
  const knowledgeImages = new Map<string, KnowledgeImageGrant>();
  const pending = new Map<string, { owner: MediaOwner; abort: AbortController; recordId: string }>();
  /**
   * Per record, the lifecycle epoch revoked (Delete from Brief): a read from before it never grants. Held until the
   * purge's media cleanup, by when every preparation from before the revocation has ended and the record reads as
   * nothing at all.
   */
  const revoked = new Map<string, number>();
  const liveRecord = (db: Db, recordId: string) => currentMediaRecord(db, recordId, { retained: true });
  /** The record read still matches what the grant was issued for: lifecycle epoch, retained version and revision. */
  const sameRecord = (
    record: Omit<ContentMediaRead, 'files'> | null,
    held: Omit<ContentMediaRead, 'files'>,
    purpose: GrantPurpose,
  ): boolean =>
    !!record &&
    record.accountId === held.accountId &&
    record.source === held.source &&
    record.revision === held.revision &&
    record.epoch === held.epoch &&
    record.versionId === held.versionId &&
    // A retained record's held copies show only in its retained detail: never in a current-record reader or a
    // Contact conversation's thumbnails.
    !(record.deletedAtSource && purpose !== 'retained-reader') &&
    // Nothing read before a revoked epoch grants (the purged record itself reads as nothing at all).
    record.epoch >= (revoked.get(record.recordId) ?? 0);
  let timer: ReturnType<typeof setInterval> | null = null;
  const cancelSelection = (grant: MediaGrant, token: string): void => {
    grant.selections.delete(token);
    for (const [id, r] of grant.resources)
      if (r.token === token) {
        r.abort?.abort();
        grant.resources.delete(id);
      }
    void deps.pipeline?.release(token);
  };
  const drop = (id: string): void => {
    const grant = grants.get(id);
    if (grant) {
      grant.abort.abort();
      for (const token of grant.selections.keys()) cancelSelection(grant, token);
    }
    grants.delete(id);
    if (!grants.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  const knowledgeImage = (url: string): KnowledgeImageGrant | null => {
    const key = parseMediaUrl(url);
    const grant = key ? knowledgeImages.get(key.grant) : undefined;
    if (!key || !grant || grant.resourceId !== key.file) return null;
    if (grant.abort.signal.aborted || !grant.current()) {
      grant.abort.abort();
      knowledgeImages.delete(key.grant);
      return null;
    }
    return grant;
  };
  function current(grant: MediaGrant, id: string): boolean {
    const db = deps.db();
    if (!db || grant.abort.signal.aborted) return false;
    const record = liveRecord(db, grant.record.recordId);
    if (!record || !sameRecord(record, grant.record, grant.purpose)) return false;
    const resource = grant.resources.get(id);
    const file = currentMediaFile(db, record, resource?.metadata.id ?? id);
    return !!resource && !!file && sameFile(resource.metadata, file);
  }
  function reconcile(account?: string): void {
    void deps.pipeline?.reconcile().catch(() => undefined);
    for (const [id, grant] of grants) {
      if (account && grant.record.accountId !== account) continue;
      const db = deps.db(),
        record = db ? liveRecord(db, grant.record.recordId) : null;
      if (
        !sameRecord(record, grant.record, grant.purpose) ||
        ![...grant.resources.keys()].every((file) => current(grant, file))
      )
        drop(id);
    }
  }
  function resource(url: string): { grant: MediaGrant; resource: MediaResource } | null {
    const key = parseMediaUrl(url),
      grant = key ? grants.get(key.grant) : undefined;
    if (!key || !grant) return null;
    if (!grant.resources.has(key.file)) return null;
    // A thumbnail grant serves its prepared stills only, never an original (D106).
    if (grant.purpose === 'thumbnail' && !grant.resources.get(key.file)!.token) return null;
    if (!current(grant, key.file)) {
      drop(key.grant);
      return null;
    }
    return { grant, resource: grant.resources.get(key.file)! };
  }
  return {
    async previewTeams(owner: MediaOwner, filename: string, current: () => boolean, source: VerifiedPreview) {
      const mime = source.mimeType;
      if (!current() || !['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'].includes(mime))
        throw Error('teams-file-unavailable');
      const open = async (signal: AbortSignal) => {
        if (signal.aborted || !current()) return null;
        const held = await source.open(signal);
        if (!held) return null;
        if (signal.aborted || !current() || held.mimeType !== mime) {
          await held.file.close();
          return null;
        }
        return held;
      };
      const id = randomBytes(32).toString('hex');
      if (mime !== 'application/pdf') return this.grantKnowledgeImage('teams:' + id, owner, current, open);
      if (!deps.pdf) throw Error('teams-file-unavailable');
      const abort = new AbortController();
      const onClose = () => {
        abort.abort();
        teamsPdfs.delete(id);
      };
      teamsPdfs.set(id, { owner, abort });
      try {
        await deps.pdf.open({ id, filename, signal: abort.signal, open: () => open(abort.signal), onClose });
        if (!current()) throw Error('teams-file-unavailable');
        return null;
      } catch (error) {
        onClose();
        throw error;
      }
    },
    grantKnowledgeImage(
      fileId: string,
      owner: MediaOwner,
      current: () => boolean,
      open: (signal: AbortSignal) => Promise<OpenMedia | null>,
    ): { grantId: string; url: string } {
      const grantId = randomBytes(32).toString('hex');
      const resourceId = randomBytes(32).toString('hex');
      knowledgeImages.set(grantId, { fileId, owner, resourceId, abort: new AbortController(), current, open });
      return { grantId, url: `${MEDIA_SCHEME}://content/${grantId}/${resourceId}` };
    },
    revokeKnowledgeImage(fileId: string): void {
      for (const [id, grant] of knowledgeImages)
        if (grant.fileId === fileId) {
          grant.abort.abort();
          knowledgeImages.delete(id);
        }
    },
    async prepare(
      owner: MediaOwner,
      recordId: string,
      frameAlive: () => boolean,
      currentGrantId?: string,
      requestId = randomBytes(32).toString('hex'),
      purpose: GrantPurpose = 'reader',
      onlyFileId?: string,
    ): Promise<ContentMediaManifest | null> {
      if (pending.has(requestId)) return null;
      const preparation = { owner, abort: new AbortController(), recordId };
      pending.set(requestId, preparation);
      const alive = (): boolean => !preparation.abort.signal.aborted && frameAlive();
      try {
        const read = await deps.reader().read('readContentMedia', recordId);
        const db = deps.db();
        if (!read || !db || !alive()) return null;
        // A retained record's held copies show in its detail only; a revoked epoch never grants again.
        if (!sameRecord(read, read, purpose)) return null;
        const signature = JSON.stringify([read, onlyFileId]);
        for (const [existingId, existing] of grants) {
          // Only reuse authority the caller already holds. Concurrent initial reads
          // need separate grants so releasing a stale reply cannot revoke its successor.
          if (
            existingId === currentGrantId &&
            existing.purpose === purpose &&
            sameOwner(owner, existing.owner) &&
            existing.signature === signature &&
            !existing.abort.signal.aborted &&
            [...existing.resources.keys()].every((id) => current(existing, id))
          ) {
            try {
              for (const r of existing.resources.values()) {
                if (r.token) continue;
                const checked = await openMediaFile(deps, read, r.metadata, r.identity);
                await checked.file.close();
              }
              if (alive() && !existing.abort.signal.aborted) return existing.manifest;
            } catch {
              drop(existingId);
            }
          }
        }
        const grantId = randomBytes(32).toString('hex');
        const manifest: ContentMediaManifest = {
          recordId,
          accountId: read.accountId,
          source: read.source,
          revision: read.revision,
          grantId,
          attachments: [],
        };
        const grant: MediaGrant = {
          owner,
          record: read,
          resources: new Map(),
          abort: new AbortController(),
          manifest,
          signature,
          selections: new Map(),
          purpose,
        };
        const thumbnails = purpose === 'thumbnail';
        for (const metadata of read.files) {
          if (onlyFileId !== undefined && metadata.id !== onlyFileId) continue;
          if (!alive()) return null;
          const candidate = sourcePreviewType(metadata.mime, metadata.uti);
          if (
            thumbnails &&
            (read.source === 'obsidian' ||
              manifest.attachments.length >= THUMBNAILS_PER_RECORD ||
              (candidate && (candidate.kind !== 'image' || candidate.conversion === 'svg')))
          )
            continue;
          const classification =
            read.source !== 'obsidian' ||
            (candidate?.conversion === 'native' && ['image', 'video'].includes(candidate.kind))
              ? candidate
              : null;
          // MIME support does not confer preparation authority; verify the local copy first.
          const descriptor: ContentMediaDescriptor = {
            id: metadata.id,
            filename: displayName(metadata.filename),
            kind: classification?.kind ?? ('unsupported' as const),
            mimeType: classification?.mimeType ?? metadata.mime,
            state: metadata.state,
            url: null,
            preview: classification ? 'failed' : 'unsupported',
            version: createHash('sha256')
              .update(JSON.stringify([metadata.fingerprint, metadata.digest, metadata.mime, metadata.uti]))
              .digest('hex'),
          };
          // Obsidian (D104): only an available vault file of a live note opens, read in place,
          // matched to the last check's identity; nothing is hashed or copied.
          if (read.source === 'obsidian') {
            descriptor.preview = 'unsupported';
            if (metadata.state === 'available' && metadata.relativePath && classification) {
              let opened: Awaited<ReturnType<typeof openVaultFile>> | undefined;
              try {
                opened = await openMediaFile(deps, read, metadata, { size: metadata.bytes ?? -1 });
                if (!alive()) throw new Error('media-released');
                const header = Buffer.alloc(SOURCE_PREVIEW_HEADER_BYTES);
                const { bytesRead } = await opened.file.read(header, 0, header.length, 0);
                if (
                  !sourceNativeHeaderCompatible(
                    classification,
                    await sourcePreviewHeaderMime(header.subarray(0, bytesRead)),
                  )
                )
                  throw new Error('media-format-mismatch');
                const after = await opened.file.stat();
                if (after.size !== opened.identity.size || after.mtimeMs !== opened.identity.mtimeMs)
                  throw new Error('media-file-changed');
                grant.resources.set(metadata.id, {
                  metadata,
                  identity: opened.identity,
                  mimeType: classification.mimeType,
                });
                descriptor.url = `${MEDIA_SCHEME}://content/${grantId}/${metadata.id}`;
                descriptor.preview = 'ready';
              } catch {
                descriptor.state = 'changed';
              } finally {
                await opened?.file.close();
              }
            }
            manifest.attachments.push(descriptor);
            continue;
          }
          const displayLimit =
            classification?.kind === 'pdf'
              ? MEDIA_POLICY.pdfInput
              : classification?.conversion === 'svg'
                ? MEDIA_POLICY.svgInput
                : classification?.conversion === 'heif' || classification?.conversion === 'tiff'
                  ? MEDIA_POLICY.imageInput
                  : classification?.conversion === 'av'
                    ? MEDIA_POLICY.avInput
                    : null;
          if (displayLimit !== null && metadata.bytes !== null && metadata.bytes > displayLimit) {
            descriptor.preview = 'failed';
            descriptor.message =
              classification?.kind === 'pdf'
                ? 'This PDF exceeds the 256 MiB display limit. Use Reveal below.'
                : previewMessage('preview-input-limit');
            manifest.attachments.push(descriptor);
            continue;
          }
          // Clearly unsupported files never open; generic source payloads can use bounded header evidence.
          const normalizedMime = metadata.mime?.split(';')[0]?.trim().toLowerCase();
          const generic = !normalizedMime || normalizedMime === 'application/octet-stream';
          if (
            (classification || generic) &&
            ['copied', 'downloaded'].includes(metadata.state) &&
            metadata.relativePath &&
            metadata.bytes !== null &&
            metadata.digest
          ) {
            let opened: Awaited<ReturnType<typeof openSourceFile>> | undefined;
            try {
              const reservation = fileNameReservation(
                db,
                read.source,
                read.accountId,
                metadata.relativePath.slice(read.accountId.length + 1),
              );
              if (
                reservation &&
                (reservation.token === '' ||
                  reservation.attachment_id !== metadata.id ||
                  reservation.fingerprint !== metadata.fingerprint)
              )
                throw new Error('media-file-changed');
              opened = await openSourceFile(deps.root(read.source), read.accountId, metadata.relativePath, {
                size: metadata.bytes,
                ...(reservation ? { device: reservation.device, inode: reservation.inode } : {}),
              });
              if (!alive()) throw new Error('media-released');
              const header = Buffer.alloc(SOURCE_PREVIEW_HEADER_BYTES);
              const { bytesRead } = await opened.file.read(header, 0, header.length, 0);
              const evidence = await sourcePreviewHeaderMime(header.subarray(0, bytesRead));
              const type = classification ?? sourcePreviewType(metadata.mime, metadata.uti, evidence);
              if (
                type?.conversion === 'native' &&
                type.kind !== 'pdf' &&
                !sourceNativeHeaderCompatible(type, evidence)
              ) {
                descriptor.preview = 'unsupported';
                descriptor.message = 'This file has no supported media header. Use Reveal below.';
                throw Error('preview-format-mismatch');
              }
              // Legacy playable copies have no inode reservation. Verify acquired bytes once per view, asynchronously.
              if (thumbnails && (!type || type.kind !== 'image' || type.conversion === 'svg'))
                throw Error('thumbnail-not-image');
              if (!thumbnails && type?.conversion === 'native' && !reservation) {
                const hash = createHash('sha256');
                for await (const chunk of opened.file.createReadStream({
                  autoClose: false,
                  start: 0,
                  highWaterMark: 64 * 1024,
                  signal: preparation.abort.signal,
                })) {
                  if (!alive()) throw new Error('media-released');
                  hash.update(chunk as Buffer);
                }
                if (hash.digest('hex') !== metadata.digest) throw new Error('media-file-changed');
              }
              const after = await opened.file.stat();
              if (after.size !== opened.identity.size || after.mtimeMs !== opened.identity.mtimeMs)
                throw new Error('media-file-changed');
              if (type || generic) {
                grant.resources.set(metadata.id, {
                  metadata,
                  identity: opened.identity,
                  mimeType: type?.mimeType ?? 'application/octet-stream',
                });
                descriptor.kind = type?.kind ?? 'unsupported';
                descriptor.mimeType = type?.mimeType ?? metadata.mime;
                if (!thumbnails && type?.conversion === 'native' && type.kind !== 'pdf') {
                  descriptor.url = `${MEDIA_SCHEME}://content/${grantId}/${metadata.id}`;
                  descriptor.preview = 'ready';
                } else descriptor.preview = 'unprepared';
              }
            } catch (error) {
              descriptor.url = null;
              if (thumbnails && error instanceof Error && error.message === 'thumbnail-not-image') continue;
            } finally {
              await opened?.file.close();
            }
          }
          if (thumbnails && descriptor.kind !== 'image') continue;
          manifest.attachments.push(descriptor);
        }
        const latest = liveRecord(db, recordId);
        if (
          !alive() ||
          !sameRecord(latest, read, purpose) ||
          [...grant.resources.keys()].some((id) => !current(grant, id))
        ) {
          grant.abort.abort();
          return null;
        }
        grants.set(grantId, grant);
        if (!timer) {
          timer = setInterval(() => {
            try {
              reconcile();
            } catch {
              for (const id of grants.keys()) drop(id);
            }
          }, 250);
          timer.unref();
        }
        return manifest;
      } finally {
        if (pending.get(requestId) === preparation) pending.delete(requestId);
      }
    },
    /**
     * A Contact conversation's thumbnails (D106): one thumbnail-purpose grant
     * per record in view, listing its local images only. Nothing is acquired,
     * nothing is converted here; the renderer asks for each still through
     * prepareFile, and releases a record's grant when it leaves the view.
     */
    async previewLease(
      owner: MediaOwner,
      recordIds: readonly string[],
      frameAlive: () => boolean,
    ): Promise<ContentMediaManifest[]> {
      const manifests: ContentMediaManifest[] = [];
      for (const recordId of [...new Set(recordIds)].slice(0, THUMBNAIL_RECORDS)) {
        if (!frameAlive()) break;
        const manifest = await this.prepare(owner, recordId, frameAlive, undefined, undefined, 'thumbnail');
        if (manifest) manifests.push(manifest);
      }
      return manifests;
    },
    release(owner: MediaOwner, id: string): void {
      const knowledgeGrant = knowledgeImages.get(id);
      if (knowledgeGrant && sameOwner(owner, knowledgeGrant.owner)) {
        knowledgeGrant.abort.abort();
        knowledgeImages.delete(id);
      }
      const preparation = pending.get(id);
      if (preparation && sameOwner(owner, preparation.owner)) preparation.abort.abort();
      const grant = grants.get(id);
      if (grant && sameOwner(owner, grant.owner)) drop(id);
      for (const held of grants.values())
        if (sameOwner(owner, held.owner) && held.selections.has(id)) cancelSelection(held, id);
    },
    releaseWindow(window: number): void {
      for (const [id, grant] of teamsPdfs)
        if (grant.owner.window === window) {
          grant.abort.abort();
          teamsPdfs.delete(id);
        }
      for (const [id, grant] of knowledgeImages)
        if (grant.owner.window === window) {
          grant.abort.abort();
          knowledgeImages.delete(id);
        }
      for (const preparation of pending.values()) if (preparation.owner.window === window) preparation.abort.abort();
      for (const [id, grant] of grants) if (grant.owner.window === window) drop(id);
    },
    allowed(owner: MediaOwner, url: string): boolean {
      const added = knowledgeImage(url);
      if (added) return sameOwner(added.owner, owner);
      const found = resource(url);
      return (
        !!found &&
        !['application/pdf', 'image/svg+xml', 'application/octet-stream'].includes(found.resource.mimeType) &&
        sameOwner(found.grant.owner, owner)
      );
    },
    async open(url: string): Promise<OpenMedia | null> {
      const added = knowledgeImage(url);
      if (added) {
        const opened = await added.open(added.abort.signal);
        if (!opened) return null;
        if (knowledgeImage(url) === added) return opened;
        await opened.file.close();
        return null;
      }
      const found = resource(url);
      if (!found) return null;
      const { grant, resource: r } = found;
      if (['application/pdf', 'image/svg+xml', 'application/octet-stream'].includes(r.mimeType)) return null;
      if (r.sourceIdentity) {
        const original = await openMediaFile(deps, grant.record, r.metadata, r.sourceIdentity);
        await original.file.close();
      }
      const expected = r.identity;
      const opened = r.root
        ? await openSourceFile(r.root, grant.record.accountId, r.relative!, expected)
        : await openMediaFile(deps, grant.record, r.metadata, expected);
      if (!resource(url)) {
        await opened.file.close();
        return null;
      }
      return { ...opened, mimeType: r.mimeType, signal: r.abort?.signal ?? grant.abort.signal };
    },
    async prepareFile(owner: MediaOwner, request: ContentMediaPreparation): Promise<ContentMediaDescriptor | null> {
      if (
        !Number.isInteger(request.page) ||
        request.page < 0 ||
        request.page >= MEDIA_POLICY.pages ||
        typeof request.normalize !== 'boolean' ||
        ![request.grantId, request.fileId, request.requestId].every((value) => /^[0-9a-f]{64}$/.test(value))
      )
        return null;
      const grant = grants.get(request.grantId),
        original = grant?.resources.get(request.fileId);
      if (
        !grant ||
        grant.record.source === 'obsidian' ||
        !original ||
        !sameOwner(owner, grant.owner) ||
        !current(grant, request.fileId) ||
        !deps.pipeline ||
        grant.selections.has(request.requestId)
      )
        return null;
      const descriptor = grant.manifest.attachments.find((a) => a.id === request.fileId);
      if (
        !descriptor ||
        descriptor.kind === 'pdf' ||
        (grant.purpose === 'thumbnail' && (descriptor.kind !== 'image' || request.page !== 0))
      )
        return null;
      grant.selections.set(request.requestId, request.fileId);
      try {
        const preview: PreviewOriginal = {
          root: deps.root(grant.record.source),
          account: grant.record.accountId,
          relative: original.metadata.relativePath!,
          identity: original.identity,
          digest: original.metadata.digest!,
          source: grant.record.source,
          recordId: grant.record.recordId,
          fileId: request.fileId,
          fingerprint: original.metadata.fingerprint,
          mime: original.metadata.mime,
          uti: original.metadata.uti,
        };
        const result = await deps.pipeline.prepare(
          preview,
          request.page,
          request.normalize,
          request.requestId,
          grant.purpose === 'thumbnail',
        );
        if (!grant.selections.has(request.requestId) || !current(grant, request.fileId)) {
          await deps.pipeline.release(request.requestId);
          return null;
        }
        const id = randomBytes(32).toString('hex'),
          abort = new AbortController();
        grant.resources.set(id, {
          metadata: original.metadata,
          identity: result.entry.identity,
          mimeType: result.entry.mimeType,
          root: result.root,
          relative: result.relative,
          sourceIdentity: original.identity,
          token: request.requestId,
          abort,
        });
        return {
          ...descriptor,
          kind: result.entry.mimeType.startsWith('image/')
            ? 'image'
            : result.entry.mimeType.startsWith('audio/')
              ? 'audio'
              : 'video',
          mimeType: result.entry.mimeType,
          url: `${MEDIA_SCHEME}://content/${request.grantId}/${id}`,
          preview: result.entry.limited ? 'limited' : 'ready',
          page: result.entry.page,
          pages: result.entry.pages,
          ...(result.entry.width ? { width: result.entry.width } : {}),
          ...(result.entry.height ? { height: result.entry.height } : {}),
          ...(result.entry.limited ? { message: 'Preview resized for display. The original is unchanged.' } : {}),
        };
      } catch (error) {
        cancelSelection(grant, request.requestId);
        if (grant.abort.signal.aborted) return null;
        const code = error instanceof Error ? error.message : 'preview-failed';
        return {
          ...descriptor,
          url: null,
          preview: code === 'preview-unsupported' ? 'unsupported' : 'failed',
          page: request.page,
          message: previewMessage(code),
        };
      }
    },
    pdfDocument(owner: MediaOwner, grantId: string, fileId: string): PdfDocument | null {
      const grant = grants.get(grantId),
        r = grant?.resources.get(fileId);
      if (
        !grant ||
        grant.purpose === 'thumbnail' ||
        grant.record.source === 'obsidian' ||
        !r ||
        !sameOwner(owner, grant.owner) ||
        !current(grant, fileId) ||
        r.mimeType !== 'application/pdf' ||
        r.identity.size > MEDIA_POLICY.pdfInput
      )
        return null;
      return {
        id: grantId + fileId,
        recordId: grant.record.recordId,
        filename: displayName(r.metadata.filename),
        signal: grant.abort.signal,
        open: async () => {
          if (!current(grant, fileId)) return null;
          const opened = await openSourceFile(
            deps.root(grant.record.source),
            grant.record.accountId,
            r.metadata.relativePath!,
            r.identity,
          );
          if (!current(grant, fileId)) {
            await opened.file.close();
            return null;
          }
          return { ...opened, mimeType: 'application/pdf', signal: grant.abort.signal };
        },
      };
    },
    async openPdf(owner: MediaOwner, grantId: string, fileId: string): Promise<boolean> {
      const document = this.pdfDocument(owner, grantId, fileId);
      if (!document || !deps.pdf) return false;
      await deps.pdf.open(document);
      return true;
    },
    /**
     * Delete from Brief was accepted for the record at `epoch` (main, right after the acceptance commit): every grant
     * of it from before that epoch is dropped (its streams abort and its PDF windows close), every preparation still
     * reading it is cancelled, its conversion leases are released, and no read from before `epoch` grants again.
     * Synchronous; the derived outputs are removed by `cleanupRecordMedia`.
     */
    revokeRecordMedia(recordId: string, epoch: number): void {
      revoked.set(recordId, Math.max(epoch, revoked.get(recordId) ?? -1));
      for (const preparation of pending.values()) if (preparation.recordId === recordId) preparation.abort.abort();
      let survivors = 0;
      for (const [id, grant] of grants)
        if (grant.record.recordId === recordId) {
          if (grant.record.epoch < epoch) drop(id);
          else survivors++;
        }
      if (survivors) return;
      deps.pipeline?.revokeRecord(recordId);
      deps.pdf?.closeRecord?.(recordId);
    },
    /** The purge's media receipt: the record's derived outputs (conversions, stills) are gone from the cache. */
    async cleanupRecordMedia(source: ContentMediaSource, account: string, recordId: string): Promise<void> {
      if (source !== 'obsidian') await deps.pipeline?.deleteRecord(source, account, recordId);
      revoked.delete(recordId);
    },
    /** How many records' revocations are still held (see `revoked`). */
    revokedRecords(): number {
      return revoked.size;
    },
    async deleteAccount(source: ContentMediaSource, account: string): Promise<void> {
      for (const [id, grant] of grants)
        if (grant.record.source === source && grant.record.accountId === account) drop(id);
      if (source !== 'obsidian') await deps.pipeline?.deleteAccount(source, account);
    },
    reconcile,
    async stop(): Promise<void> {
      this.dispose();
      deps.pdf?.stop();
      await deps.pipeline?.stop();
    },
    dispose(): void {
      for (const grant of teamsPdfs.values()) grant.abort.abort();
      teamsPdfs.clear();
      for (const grant of knowledgeImages.values()) grant.abort.abort();
      knowledgeImages.clear();
      for (const preparation of pending.values()) preparation.abort.abort();
      for (const id of grants.keys()) drop(id);
    },
  };
}
export type ContentMedia = ReturnType<typeof createContentMedia>;

export function previewMessage(code: string): string {
  const messages: Record<string, string> = {
    'preview-queue-limit': 'Other media previews are busy. Select this attachment again to try later.',
    'preview-helper-unavailable': 'The local media helper is unavailable.',
    'preview-timeout': 'This preview took too long.',
    'preview-memory-limit': 'This preview exceeded the display memory limit.',
    'preview-space-limit': 'The preview cache is full.',
    'preview-input-limit': 'This file is too large to convert for display.',
    'preview-pixel-limit': 'This image exceeds the display pixel limit.',
    'preview-page-limit': 'This file has too many image pages to preview.',
    'preview-duration-limit': 'This recording exceeds the one-hour conversion limit.',
    'preview-output-limit': 'This preview exceeds the output size limit.',
    'preview-svg-unsupported': 'This SVG contains features Brief cannot safely preview.',
    'preview-unsupported': 'Brief cannot decode this format.',
  };
  return messages[code] ?? 'Local preview unavailable. Use Reveal in Finder below.';
}
