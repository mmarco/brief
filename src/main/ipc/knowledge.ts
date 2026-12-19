import type { IpcMainInvokeEvent } from 'electron';
import { basename, extname } from 'node:path';
import type { Db } from '../../db';
import {
  getAddedKnowledgeFile,
  markAddedKnowledgeFileRemoving,
  setKnowledgeStar,
} from '../../db/knowledge/knowledgeStorage';
import { knowledgeGeneration, knowledgeItem, knowledgeOriginVersion } from '../../db/knowledge/knowledgeReads';
import type {
  KnowledgeFileAction,
  KnowledgeFileDetail,
  KnowledgeFileKey,
  KnowledgeKey,
} from '../../shared/web/knowledge';
import { writeWithoutHolding } from '../../db/writeRetry';
import type { ContentMedia, PdfDocument } from '../media/contentMedia';
import { mediaFrameTreeIsTrusted, mediaOwner } from '../media/sourceMediaProtocol';
import { MEDIA_POLICY } from '../media/media-policy';
import { overlayMessageDetails, type LiveMessageDetail } from '../reactions/reactionWriters';
import type { InspectionDetail } from '../../shared/web/sourceInspection';
import type { BackfillClient } from '../workers/backfill-client';
import type { ReaderPort, ReadArgs, ReadName, ReadResult } from '../workers/reader-protocol';
import type { RetrievalClient } from '../workers/retrieval-client';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
import { exportSourceFile, type ExportDestination } from '../storage/sourceFileExport';
import { createKnowledgeAttachmentActivation } from './knowledgeAttachments';
import {
  createKnowledgeFilePreview,
  type KnowledgePdfPresenter,
  type PreparedKnowledgePdf,
} from './knowledgeFilePreview';
import type { ResolvedSourceFile } from '../storage/sourceFileResolution';
import { isTrustedSender, type DomainHandlers, type SenderCheck } from './registry';

interface KnowledgeDeps {
  db(): Db | undefined;
  media: ContentMedia;
  senderCheck: SenderCheck;
  reader(): ReaderPort;
  retrieval(): RetrievalClient | undefined;
  backfill(): BackfillClient;
  detail(d: InspectionDetail): InspectionDetail;
  messageDetail: LiveMessageDetail;
  verifyFiles(db: Db, d: InspectionDetail, attachmentId?: string): Promise<void>;
  requestAttachment(e: IpcMainInvokeEvent, id: string, action: 'retry' | 'fetch' | 'cancel'): Promise<void>;
  resolveFile?(db: Db, id: string): Promise<ResolvedSourceFile | null>;
  sourcePdf?(
    event: IpcMainInvokeEvent,
    key: Extract<KnowledgeFileKey, { kind: 'attachment' }>,
    current: () => boolean,
  ): Promise<{ document: PdfDocument; release(): void } | null>;
  preview?: KnowledgePdfPresenter;
  chooseFiles(e: IpcMainInvokeEvent): Promise<string[]>;
  chooseExport(e: IpcMainInvokeEvent, filename: string): Promise<ExportDestination | null>;
  reveal(path: string): void;
  openPdf(document: PdfDocument): Promise<void>;
  closePdf(id: string): void;
  announce(): void;
}

const mimeByExtension: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
};
const pdfRecordId = (id: string): string => 'knowledge-added:' + id;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function validPngHeader(header: Buffer): boolean {
  if (header.length < 24 || !header.subarray(0, 8).equals(pngSignature)) return false;
  if (header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR') return false;
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  return width > 0 && height > 0 && width * height <= MEDIA_POLICY.pixels;
}

export function createKnowledgeIpc(deps: KnowledgeDeps) {
  const imageWindows = new Set<number>();
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('knowledge-unavailable');
    return db;
  };
  const activate = createKnowledgeAttachmentActivation(deps.db, (id, action, e: IpcMainInvokeEvent) =>
    deps.requestAttachment(e, id, action),
  );
  async function scoped<T>(work: (db: Db, generation: string) => Promise<T>): Promise<T> {
    const db = need();
    const generation = knowledgeGeneration(db);
    const value = await work(db, generation);
    if (deps.db() !== db || knowledgeGeneration(db) !== generation) throw new Error('invalid-knowledge-scope');
    return value;
  }
  async function read<K extends ReadName>(name: K, ...args: ReadArgs<K>): Promise<ReadResult<K>> {
    return deps.reader().read(name, ...args);
  }
  async function scopedOrigin<T>(key: KnowledgeKey, work: (db: Db, generation: string) => Promise<T>): Promise<T> {
    return scoped(async (db, generation) => {
      const version = knowledgeOriginVersion(db, key);
      const result = await work(db, generation);
      if (deps.db() !== db || knowledgeOriginVersion(db, key) !== version) {
        throw new Error('knowledge-origin-unavailable');
      }
      return result;
    });
  }
  async function detail(db: Db, load: () => Promise<InspectionDetail | null>): Promise<InspectionDetail | null> {
    const initial = await load();
    if (!initial) return null;
    await deps.verifyFiles(db, initial);
    const current = await load();
    return current ? deps.detail(current) : null;
  }
  async function ownedFile(db: Db, id: string) {
    const metadata = getAddedKnowledgeFile(db, id);
    if (!metadata) throw new Error('knowledge-file-unavailable');
    const result = await deps.backfill().knowledgeFiles({ action: 'verify', id });
    if (result.action !== 'verify' || !result.path) throw new Error('knowledge-file-unavailable');
    const path = result.path;
    const current = (): boolean => {
      if (deps.db() !== db) return false;
      const live = getAddedKnowledgeFile(db, id);
      return live?.digest === metadata.digest && live.device === metadata.device && live.inode === metadata.inode;
    };
    if (!current()) throw new Error('knowledge-file-unavailable');
    const initial = await openSelectedSourceFile(path);
    await initial.file.close();
    const { identity } = initial;
    if (
      identity.size !== metadata.bytes ||
      String(identity.device) !== metadata.device ||
      String(identity.inode) !== metadata.inode ||
      !current()
    )
      throw new Error('knowledge-file-unavailable');
    const open = async () => {
      if (!current()) throw new Error('knowledge-file-unavailable');
      const opened = await openSelectedSourceFile(path, identity);
      if (current()) return opened.file;
      await opened.file.close();
      throw new Error('knowledge-file-unavailable');
    };
    return { ...metadata, path, filename: metadata.name, open, identity, current };
  }

  function fileAuthority(key: KnowledgeFileKey) {
    const db = need();
    const generation = knowledgeGeneration(db);
    const version = knowledgeOriginVersion(db, key);
    if (version === null) throw new Error('knowledge-file-unavailable');
    return {
      db,
      generation,
      current: () => deps.db() === db && knowledgeOriginVersion(db, key) === version,
    };
  }

  function limitedPreview(detail: KnowledgeFileDetail | null): KnowledgeFileDetail | null {
    if (!detail?.pdf || detail.row.sizeBytes === null || detail.row.sizeBytes <= MEDIA_POLICY.pdfInput) return detail;
    return {
      ...detail,
      pdf: false,
      actions: detail.actions.filter((action) => action !== 'open-pdf'),
      reason: 'This PDF exceeds the 256 MiB preview limit.',
    };
  }

  async function preparePdf(
    event: IpcMainInvokeEvent,
    key: KnowledgeFileKey,
    signal: AbortSignal,
  ): Promise<PreparedKnowledgePdf> {
    const authority = fileAuthority(key);
    const current = () => !signal.aborted && !event.sender.isDestroyed() && authority.current();
    const selected = limitedPreview(await read('inspectKnowledgeFile', authority.generation, key));
    if (!selected?.pdf || !current()) throw new Error('knowledge-preview-unavailable');
    if (key.kind === 'attachment') {
      const prepared = await deps.sourcePdf?.(event, key, current);
      if (prepared && current()) return { ...prepared, current };
      prepared?.release();
      throw new Error('knowledge-preview-unavailable');
    }
    const file = await ownedFile(authority.db, key.id);
    if (!current() || file.bytes > MEDIA_POLICY.pdfInput || file.mime !== 'application/pdf')
      throw new Error('knowledge-preview-unavailable');
    return {
      document: {
        id: pdfRecordId(key.id),
        recordId: pdfRecordId(key.id),
        filename: file.filename,
        signal,
        open: async () => {
          if (!current() || !file.current()) return null;
          const handle = await file.open();
          if (current()) return { file: handle, identity: file.identity, mimeType: 'application/pdf', signal };
          await handle.close();
          return null;
        },
      },
      current: () => current() && file.current(),
      release: () => undefined,
    };
  }
  const preview = createKnowledgeFilePreview(preparePdf, deps.preview);

  async function knowledgeImage(event: IpcMainInvokeEvent, key: { kind: 'added'; id: string }) {
    const frame = event.senderFrame;
    if (!frame) return null;
    const authority = fileAuthority(key);
    const selected = await read('inspectKnowledgeFile', authority.generation, key);
    if (!selected || selected.row.fileType !== 'image' || !['ready', 'copied'].includes(selected.state ?? ''))
      return null;
    const file = await ownedFile(authority.db, key.id);
    if (file.mime !== 'image/png' || file.bytes < 24 || file.bytes > MEDIA_POLICY.imageInput) return null;
    const owner = mediaOwner(event.sender, frame);
    const current = () =>
      !event.sender.isDestroyed() &&
      authority.current() &&
      file.current() &&
      isTrustedSender(event, deps.senderCheck) &&
      mediaFrameTreeIsTrusted(event.sender) &&
      mediaOwner(event.sender, event.sender.mainFrame).frame === owner.frame;
    if (!current()) return null;
    const opened = await file.open();
    try {
      const header = Buffer.alloc(24);
      const { bytesRead } = await opened.read(header, 0, header.length, 0);
      if (bytesRead !== header.length || !validPngHeader(header) || !current()) return null;
    } finally {
      await opened.close();
    }
    if (!imageWindows.has(owner.window)) {
      imageWindows.add(owner.window);
      event.sender.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) deps.media.releaseWindow(owner.window);
      });
      event.sender.once('destroyed', () => {
        deps.media.releaseWindow(owner.window);
        imageWindows.delete(owner.window);
      });
    }
    const grant = deps.media.grantKnowledgeImage(key.id, owner, current, async (signal) => {
      if (!current() || signal.aborted) return null;
      const handle = await file.open();
      if (!current() || signal.aborted) {
        await handle.close();
        return null;
      }
      return { file: handle, identity: file.identity, mimeType: 'image/png', signal };
    });
    if (current()) return grant;
    deps.media.release(owner, grant.grantId);
    return null;
  }

  async function removeFile(id: string): Promise<void> {
    const db = need();
    const removed = await writeWithoutHolding(db, () => markAddedKnowledgeFileRemoving(db, id));
    if (!removed) return;
    deps.media.revokeKnowledgeImage(id);
    deps.closePdf(pdfRecordId(id));
    deps.announce();
    await deps.backfill().knowledgeFiles({ action: 'remove', id });
  }

  async function fileAction(e: IpcMainInvokeEvent, key: KnowledgeFileKey, action: KnowledgeFileAction) {
    const authority = fileAuthority(key);
    const selected = limitedPreview(await read('inspectKnowledgeFile', authority.generation, key));
    if (!authority.current() || !selected?.actions.includes(action)) throw new Error('knowledge-file-unavailable');
    if (action === 'remove' && key.kind === 'added') return removeFile(key.id);
    if ((action === 'download' || action === 'retry' || action === 'cancel') && key.kind === 'attachment') {
      if (action === 'cancel') await deps.requestAttachment(e, key.attachmentId, 'cancel');
      else await activate(key, e);
      deps.announce();
      return;
    }
    if (action === 'open-pdf') {
      const controller = new AbortController();
      const prepared = await preparePdf(e, key, controller.signal);
      const signal = AbortSignal.any([controller.signal, prepared.document.signal]);
      const timer = setInterval(() => {
        if (!prepared.current()) controller.abort();
      }, 500);
      timer.unref();
      let closed = false;
      const release = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        prepared.release();
      };
      try {
        await deps.openPdf({
          ...prepared.document,
          signal,
          onClose: release,
          open: async () => {
            if (!prepared.current() || signal.aborted) return null;
            const file = await prepared.document.open();
            if (file && (!prepared.current() || signal.aborted)) {
              await file.file.close();
              return null;
            }
            return file ? { ...file, signal } : null;
          },
        });
      } catch (error) {
        release();
        throw error;
      }
      return;
    }
    const file =
      key.kind === 'added'
        ? await ownedFile(authority.db, key.id)
        : await deps.resolveFile?.(authority.db, key.attachmentId);
    if (!file || !authority.current() || !file.current()) throw new Error('knowledge-file-unavailable');
    if ('source' in file && (file.source !== selected.row.source || file.accountId !== selected.row.accountId))
      throw new Error('knowledge-file-unavailable');
    if (action === 'reveal') deps.reveal(file.path);
    if (action === 'save')
      await exportSourceFile(
        {
          ...file,
          current: () => authority.current() && file.current(),
        },
        (filename) => deps.chooseExport(e, filename),
      );
  }

  return {
    listKnowledge: async (_e, request) =>
      scoped((_db, generation) => {
        if (!(request.q ?? '').trim()) return read('listKnowledge', generation, request);
        const retrieval = deps.retrieval();
        if (!retrieval) throw new Error('retrieval-unavailable');
        return retrieval.queryKnowledge(generation, request);
      }),
    knowledgeSources: async () => scoped((_db, generation) => read('knowledgeSources', generation)),
    inspectKnowledge: async (_e, key) =>
      scopedOrigin(key, (db, generation) => detail(db, () => read('inspectKnowledge', generation, key))),
    inspectKnowledgeFile: async (_e, key) =>
      scopedOrigin(key, async (_db, generation) => limitedPreview(await read('inspectKnowledgeFile', generation, key))),
    inspectFilePage: async (_e, key, page) =>
      scopedOrigin(key, async (_db, generation) => read('inspectFilePage', generation, key, page)),
    resolveFileMatch: async (_e, id, revision, page) =>
      scoped(async (_db, generation) => read('resolveFileMatch', generation, id, revision, page)),
    knowledgeImage,
    knowledgeFileAction: fileAction,
    openKnowledgeFilePreview: preview.open,
    updateKnowledgeFilePreview: preview.update,
    closeKnowledgeFilePreview: preview.close,
    resolveKnowledgeAttachment: async (_e, key) =>
      scopedOrigin(key, async (_db, generation) => {
        const target = await read('resolveKnowledgeAttachment', generation, key);
        return target ? { recordId: target.recordId, conversation: target.conversation } : null;
      }),
    knowledgeChatHistory: async (_e, key, selection, window) =>
      scopedOrigin(key, async (_db, generation) => {
        const history = await read('knowledgeChatHistory', generation, key, selection, window);
        return {
          ...history,
          history: {
            ...history.history,
            messages: overlayMessageDetails(history.history.messages, deps.messageDetail),
          },
        };
      }),
    knowledgeEmailHistory: async (_e, key, selection, window) =>
      scopedOrigin(key, (_db, generation) => read('knowledgeEmailHistory', generation, key, selection, window)),
    knowledgeAttachmentDetail: async (_e, key, recordId) =>
      scopedOrigin(key, (db, generation) =>
        detail(db, () => read('knowledgeAttachmentDetail', generation, key, recordId)),
      ),
    activateKnowledgeAttachment: async (e, key) => {
      if (knowledgeItem(need(), key)?.availability === 'local') {
        await scopedOrigin(key, async (db, generation) => {
          const current = await read('knowledgeAttachmentDetail', generation, key, key.recordId);
          if (current) await deps.verifyFiles(db, current, key.attachmentId);
        });
      }
      if (await activate(key, e)) deps.announce();
    },
    setKnowledgeStar: async (_e, key, starred) => {
      const db = need();
      await writeWithoutHolding(db, () => {
        if (!knowledgeItem(db, key)) throw new Error('knowledge-item-unavailable');
        setKnowledgeStar(db, key, starred);
      });
      deps.announce();
    },
    knowledgeAddFiles: async (e) => {
      const db = need();
      const paths = await deps.chooseFiles(e);
      if (!paths.length) return [];
      if (deps.db() !== db || e.sender.isDestroyed()) throw new Error('knowledge-unavailable');
      const controller = new AbortController();
      const cancel = () => controller.abort();
      e.sender.once('destroyed', cancel);
      try {
        const result = await deps.backfill().knowledgeFiles(
          {
            action: 'copy',
            selections: paths.map((path) => {
              const mime = mimeByExtension[extname(path).toLowerCase()];
              return { path, name: basename(path), ...(mime ? { mime } : {}) };
            }),
          },
          controller.signal,
        );
        if (result.action !== 'copy') throw new Error('knowledge-import-unavailable');
        return result.files.map((file) =>
          file.state === 'ready' ? { name: file.name, id: file.id } : { name: file.name, error: file.error },
        );
      } finally {
        e.sender.removeListener('destroyed', cancel);
        deps.announce();
      }
    },
  } satisfies DomainHandlers;
}
