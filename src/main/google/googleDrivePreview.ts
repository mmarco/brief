/** Short-lived, main-memory-only provider preview capabilities. */
import { randomBytes } from 'node:crypto';
import type { Db } from '../../db/index';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { getSourceConnection, sourceAccountKeyRow } from '../../db/source/sourceAccounts';
import { googleDrivePreviewFile } from '../../db/google/googleDriveRepository';
import type { GoogleDriveClient } from '../../connectors/google-drive/api-client';
import type { DrivePreview } from '../../shared/web/googleDrivePreview';
import type { MediaOwner } from '../media/contentMedia';

const LIFE_MS = 60_000;
const SCHEME = 'brief-drive-preview';
interface Grant {
  owner: MediaOwner;
  accountId: string;
  recordId: string;
  revision: number;
  generation: number;
  expiresAt: number;
  bytes: Uint8Array | null;
  mimeType: string | null;
}
const sameOwner = (a: MediaOwner, b: MediaOwner) => a.window === b.window && a.frame === b.frame;
const parse = (url: string): string | null => /^brief-drive-preview:\/\/image\/([0-9a-f]{64})$/.exec(url)?.[1] ?? null;
export function createDrivePreview(deps: {
  db: () => Db | undefined;
  client: (key: string, signal: AbortSignal) => GoogleDriveClient;
  now?: () => number;
}) {
  const grants = new Map<string, Grant>();
  const now = deps.now ?? Date.now;
  const current = (grant: Grant): boolean => {
    const db = deps.db(),
      record = db && getSourceRecord(db, grant.recordId);
    if (
      !db ||
      !record ||
      record.kind !== 'google-drive' ||
      record.state !== 'live' ||
      record.account_id !== grant.accountId ||
      record.revision !== grant.revision
    )
      return false;
    const connection = getSourceConnection(db, grant.accountId);
    return (
      connection.enabled === 1 &&
      connection.generation === grant.generation &&
      connection.phase === 'idle' &&
      now() < grant.expiresAt
    );
  };
  const sweep = (): void => {
    for (const [id, g] of grants) if (!current(g)) grants.delete(id);
  };
  return {
    async prepare(owner: MediaOwner, recordId: string, alive: () => boolean): Promise<DrivePreview> {
      sweep();
      const db = deps.db(),
        record = db && getSourceRecord(db, recordId);
      if (!db || !record || record.kind !== 'google-drive' || record.state !== 'live')
        return { kind: 'unavailable', reason: 'File metadata is unavailable' };
      const connection = getSourceConnection(db, record.account_id);
      if (!connection.enabled || connection.phase !== 'idle')
        return { kind: 'unavailable', reason: 'Reconnect Google Drive to preview' };
      const row = googleDrivePreviewFile(db, recordId, record.account_id);
      if (!row) return { kind: 'unavailable', reason: 'File metadata is unavailable' };
      const key = sourceAccountKeyRow(db, record.account_id);
      const abort = new AbortController();
      try {
        const client = deps.client(key.account_key, abort.signal);
        let cells: { tab: string; rows: string[][] } | null = null;
        if (row.mime_type === 'application/vnd.google-apps.spreadsheet') {
          try {
            cells = await client.firstSheetCells(row.file_id);
          } catch {
            /* Provider fallback below. */
          }
        }
        let image: null | { bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } = null;
        if (!cells && row.mime_type === 'application/vnd.google-apps.presentation') {
          try {
            image = await client.firstSlideImage(row.file_id);
          } catch {
            /* Provider fallback below. */
          }
        }
        if (!cells && !image) image = await client.thumbnail(row.file_id);
        if ((!image && !cells) || !alive())
          return { kind: 'unavailable', reason: 'No preview is available for this file' };
        const grantId = randomBytes(32).toString('hex');
        const grant: Grant = {
          owner,
          accountId: record.account_id,
          recordId,
          revision: record.revision,
          generation: connection.generation,
          expiresAt: now() + LIFE_MS,
          bytes: image?.bytes ?? null,
          mimeType: image?.mimeType ?? null,
        };
        if (!current(grant)) return { kind: 'unavailable', reason: 'File access changed' };
        for (const [id, g] of grants) if (sameOwner(g.owner, owner)) grants.delete(id);
        if (grants.size >= 8) grants.delete(grants.keys().next().value!);
        grants.set(grantId, grant);
        if (cells)
          return {
            kind: 'cells',
            grantId,
            rows: cells.rows,
            label: `First tab: ${cells.tab} · first 12 rows and 8 columns only`,
          };
        return {
          kind: 'image',
          grantId,
          url: `${SCHEME}://image/${grantId}`,
          label:
            row.mime_type === 'application/vnd.google-apps.presentation'
              ? 'First slide preview · may not show the full deck'
              : 'Google Drive thumbnail preview · may not show the full file',
        };
      } catch {
        return { kind: 'unavailable', reason: 'Preview could not be loaded' };
      }
    },
    allowed(owner: MediaOwner, url: string): boolean {
      const id = parse(url),
        grant = id && grants.get(id);
      return !!grant && !!grant.bytes && sameOwner(grant.owner, owner) && current(grant);
    },
    resource(url: string): { bytes: Uint8Array; mimeType: string } | null {
      const id = parse(url),
        grant = id && grants.get(id);
      return grant && current(grant) && grant.bytes && grant.mimeType
        ? { bytes: grant.bytes, mimeType: grant.mimeType }
        : null;
    },
    release(owner: MediaOwner, id: string): void {
      const grant = grants.get(id);
      if (grant && sameOwner(grant.owner, owner)) grants.delete(id);
    },
    deleteAccount(accountId: string): void {
      for (const [id, g] of grants) if (g.accountId === accountId) grants.delete(id);
    },
    stop(): void {
      grants.clear();
    },
  };
}
export type DrivePreviewStore = ReturnType<typeof createDrivePreview>;
export const DRIVE_PREVIEW_SCHEME = SCHEME;
