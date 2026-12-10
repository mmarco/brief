import { describe, it, expect, vi } from 'vitest';
import { open } from '../../db/index';
import { activateGoogleDrive } from '../../db/google/googleDriveAccounts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { resolveDriveHit } from './googleDriveResolveHit';
import type { GoogleDriveLiveClient } from '../../connectors/google-drive/live-client';

describe('online-only Drive result', () => {
  it('commits fetched metadata for Content without downloading the file', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      const getFile = vi.fn(async () => ({
        id: 'doc-1',
        name: 'Review',
        mimeType: 'application/vnd.google-apps.document',
        webViewLink: 'https://docs.google.com/document/d/doc-1/edit',
        modifiedTime: '2026-09-29T12:00:00Z',
        version: '7',
      }));
      const id = await resolveDriveHit(
        db,
        account.id,
        'doc-1',
        () => ({ getFile }) as unknown as GoogleDriveLiveClient,
        new AbortController().signal,
      );
      expect(id).toBeTruthy();
      expect(getFile).toHaveBeenCalledOnce();
      expect(
        db.prepare('SELECT normalized_body,normalized_status FROM google_drive_files WHERE record_id=?').get(id),
      ).toEqual({ normalized_body: '', normalized_status: 'not-downloaded' });
    } finally {
      db.close();
    }
  });
  it('refuses a disconnected account before contacting Google', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      setSourceEnabled(db, account.id, false);
      const makeClient = vi.fn();
      expect(await resolveDriveHit(db, account.id, 'doc-1', makeClient, new AbortController().signal)).toBeNull();
      expect(makeClient).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });
  it('drops an in-flight fetch after Disconnect changes the generation', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      let finish!: (file: { id: string; name: string; mimeType: string }) => void;
      const getFile = vi.fn(
        () =>
          new Promise<{ id: string; name: string; mimeType: string }>((resolve) => {
            finish = resolve;
          }),
      );
      const pending = resolveDriveHit(
        db,
        account.id,
        'doc-1',
        () => ({ getFile }) as unknown as GoogleDriveLiveClient,
        new AbortController().signal,
      );
      setSourceEnabled(db, account.id, false);
      finish({ id: 'doc-1', name: 'Late', mimeType: 'application/vnd.google-apps.document' });
      expect(await pending).toBeNull();
      expect(db.prepare('SELECT count(*) n FROM google_drive_files').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
  it('does not commit after cancellation or a failed metadata fetch', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      const cancelled = new AbortController();
      cancelled.abort();
      await expect(
        resolveDriveHit(
          db,
          account.id,
          'doc-1',
          () =>
            ({
              getFile: async () => ({ id: 'doc-1', name: 'Late', mimeType: 'text/plain' }),
            }) as unknown as GoogleDriveLiveClient,
          cancelled.signal,
        ),
      ).rejects.toThrow();
      await expect(
        resolveDriveHit(
          db,
          account.id,
          'doc-1',
          () =>
            ({
              getFile: async () => {
                throw new Error('network');
              },
            }) as unknown as GoogleDriveLiveClient,
          new AbortController().signal,
        ),
      ).rejects.toThrow('network');
      expect(db.prepare('SELECT count(*) n FROM google_drive_files').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});
