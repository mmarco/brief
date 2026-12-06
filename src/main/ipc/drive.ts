import type { Db } from '../../db';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { googleDriveWebViewLink } from '../../db/google/googleDriveRepository';
import { verifiedGoogleFileUrl } from '../../source/googleDriveUrl';
import { mediaOwner } from '../media/sourceMediaProtocol';
import type { DrivePreviewStore } from '../google/googleDrivePreview';
import { resolveDriveHit } from '../google/googleDriveResolveHit';
import type { GoogleDriveClient } from '../../connectors/google-drive/api-client';
import type { DomainHandlers } from './registry';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type DriveRequest = keyof ReturnType<typeof createDriveIpc>;

export function createDriveIpc(deps: {
  db: () => Db | undefined;
  preview: DrivePreviewStore;
  openExternal: (url: string) => Promise<void>;
  client: (key: string, signal: AbortSignal) => GoogleDriveClient;
  announce: (accountId: string) => void;
}) {
  const active = new Map<string, AbortController>();
  return {
    resolveDriveHit: async (event, accountId, fileId, requestId) => {
      const db = deps.db();
      if (!db) throw new Error('DB not open');
      const key = `${event.sender.id}:${requestId}`;
      const controller = new AbortController();
      active.set(key, controller);
      try {
        const id = await resolveDriveHit(db, accountId, fileId, deps.client, controller.signal);
        if (id) deps.announce(accountId);
        return id;
      } finally {
        active.delete(key);
      }
    },
    cancelDriveHit: (event, requestId) => {
      const key = `${event.sender.id}:${requestId}`;
      active.get(key)?.abort();
      active.delete(key);
    },
    drivePreview: (event, recordId) => {
      const frame = event.senderFrame;
      if (!frame) return { kind: 'unavailable', reason: 'Preview is unavailable' };
      return deps.preview.prepare(
        mediaOwner(event.sender, frame),
        recordId,
        () => !event.sender.isDestroyed() && !frame.isDestroyed(),
      );
    },
    releaseDrivePreview: (event, id) => {
      const frame = event.senderFrame;
      if (frame) deps.preview.release(mediaOwner(event.sender, frame), id);
    },
    openDriveFile: async (_event, recordId) => {
      const db = deps.db(),
        record = db && getSourceRecord(db, recordId);
      if (!db || !record || record.kind !== 'google-drive' || record.state !== 'live') return false;
      const row = googleDriveWebViewLink(db, recordId, record.account_id);
      const url = verifiedGoogleFileUrl(row?.web_view_link ?? null);
      if (!url) return false;
      try {
        await deps.openExternal(url);
        return true;
      } catch {
        return false;
      }
    },
  } satisfies DomainHandlers;
}
