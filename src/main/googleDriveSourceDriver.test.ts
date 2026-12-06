import { describe, it, expect, vi } from 'vitest';
import { open } from '../db';
import { activateGoogleDrive } from '../db/google/googleDriveAccounts';
import { runGoogleDriveSource } from './googleDriveSourceDriver';
import { getSourceRecord } from '../db/source/sourceRecords';
import { GoogleDriveError, type GoogleDriveClient, type DriveFile } from '../connectors/google-drive/api-client';

const file = (id: string, name: string): DriveFile => ({
  id,
  name,
  mimeType: 'application/vnd.google-apps.document',
  modifiedTime: '2026-09-29T12:00:00Z',
  version: '1',
});
describe('Google Drive metadata stream', () => {
  // Value: protects=explicit Drive removals delete ineligible files and expired scan cursors restart safely; fails_when=trashed or forbidden files remain live or a stale cursor stalls import; why_new=existing stream tests cover not-found removal and expired change cursors only; seam=none
  it('deletes trashed and inaccessible removals, then recovers an expired scan cursor', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      let changes = 0;
      const client = {
        listDrives: async () => ({ drives: [], nextPageToken: null }),
        listFiles: async () => ({
          files: [file('trashed', 'Old plan'), file('forbidden', 'Private plan')],
          nextPageToken: null,
          incompleteSearch: false,
        }),
        startPageToken: async () => 'start',
        listChanges: async () => ({
          changes:
            ++changes === 1
              ? []
              : [
                  { fileId: 'trashed', removed: false, file: { ...file('trashed', 'Old plan'), trashed: true } },
                  { fileId: 'forbidden', removed: true },
                ],
          nextPageToken: null,
          newStartPageToken: `after-${changes}`,
        }),
        getFile: async (id: string) => {
          if (id === 'forbidden') throw new GoogleDriveError('permission-denied');
          return { ...file(id, 'Old plan'), trashed: true };
        },
      } as unknown as GoogleDriveClient;
      const run = () => runGoogleDriveSource(db, client, account, { signal: new AbortController().signal });
      await run();
      await run();
      const states = db
        .prepare('SELECT native_key,state FROM source_records WHERE account_id=? ORDER BY native_key')
        .all(account.id) as Array<{ native_key: string; state: string }>;
      expect.soft(states).toEqual([
        { native_key: 'forbidden', state: 'deleted' },
        { native_key: 'trashed', state: 'deleted' },
      ]);

      const second = activateGoogleDrive(db, 'b@example.com');
      let expired = false,
        starts = 0;
      const paged = {
        listDrives: async () => ({ drives: [], nextPageToken: null }),
        startPageToken: async () => `start-${++starts}`,
        listFiles: async (o: { pageToken?: string }) => {
          if (o.pageToken === 'expired') {
            expired = true;
            throw new GoogleDriveError('page-expired');
          }
          return expired
            ? { files: [file('resumed', 'Resumed')], nextPageToken: null, incompleteSearch: false }
            : { files: [file('before', 'Before')], nextPageToken: 'expired', incompleteSearch: false };
        },
        listChanges: async () => ({ changes: [], nextPageToken: null, newStartPageToken: 'after' }),
        getFile: async () => file('resumed', 'Resumed'),
      } as unknown as GoogleDriveClient;
      await runGoogleDriveSource(db, paged, second, { signal: new AbortController().signal, maxCommittedPages: 2 });
      let resumed = false;
      try {
        await runGoogleDriveSource(db, paged, second, { signal: new AbortController().signal });
        resumed = true;
      } catch {
        /* The assertion below records the stale-cursor failure. */
      }
      expect.soft(expired).toBe(true);
      expect.soft(resumed).toBe(true);
      expect.soft(starts).toBe(2);
      expect
        .soft(db.prepare("SELECT title FROM google_drive_files WHERE file_id='resumed'").get())
        .toEqual({ title: 'Resumed' });
    } finally {
      db.close();
    }
  });
  it('applies a rename and then an explicit provider removal without treating a scan omission as deletion', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      let changes = 0;
      const client = {
        listDrives: async () => ({ drives: [], nextPageToken: null }),
        listFiles: async () => ({ files: [file('mine', 'Original')], nextPageToken: null, incompleteSearch: false }),
        startPageToken: async () => 'start',
        listChanges: async () => {
          changes++;
          return changes === 1
            ? { changes: [], nextPageToken: null, newStartPageToken: 'after-1' }
            : changes === 2
              ? {
                  changes: [{ fileId: 'mine', removed: false, file: { ...file('mine', 'Renamed'), version: '2' } }],
                  nextPageToken: null,
                  newStartPageToken: 'after-2',
                }
              : { changes: [{ fileId: 'mine', removed: true }], nextPageToken: null, newStartPageToken: 'after-3' };
        },
        getFile: async () => {
          throw new GoogleDriveError('not-found');
        },
      } as unknown as GoogleDriveClient;
      const run = () => runGoogleDriveSource(db, client, account, { signal: new AbortController().signal });
      await run();
      await run();
      expect(db.prepare("SELECT title FROM google_drive_files WHERE file_id='mine'").get()).toEqual({
        title: 'Renamed',
      });
      await run();
      expect(
        db.prepare("SELECT state FROM source_records WHERE account_id=? AND native_key='mine'").get(account.id),
      ).toEqual({ state: 'deleted' });
    } finally {
      db.close();
    }
  });
  it('keeps the last verified metadata when an expiry rescan is incomplete', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      let complete = true;
      const client = {
        listDrives: async () => ({ drives: [], nextPageToken: null }),
        listFiles: async () => ({
          files: complete ? [file('mine', 'Original')] : [],
          nextPageToken: null,
          incompleteSearch: !complete,
        }),
        startPageToken: async () => 'start',
        listChanges: async () => {
          if (!complete) throw new GoogleDriveError('page-expired');
          return { changes: [], nextPageToken: null, newStartPageToken: 'after' };
        },
        getFile: async () => file('mine', 'Original'),
      } as unknown as GoogleDriveClient;
      await runGoogleDriveSource(db, client, account, { signal: new AbortController().signal });
      complete = false;
      await expect(
        runGoogleDriveSource(db, client, account, { signal: new AbortController().signal }),
      ).rejects.toMatchObject({ code: 'unavailable' });
      expect(db.prepare("SELECT title FROM google_drive_files WHERE file_id='mine'").get()).toEqual({
        title: 'Original',
      });
      expect(
        db.prepare('SELECT last_error FROM google_drive_account_state WHERE account_id=?').get(account.id),
      ).toEqual({ last_error: 'google-drive-unavailable' });
    } finally {
      db.close();
    }
  });
  it('commits paged My Drive, shared files and shared drives, then resumes changes without file bodies', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      const listFiles = vi.fn(async (o: { corpus: string; pageToken?: string }) =>
        o.corpus === 'drive'
          ? { files: [file('shared-drive', 'Board deck')], nextPageToken: null, incompleteSearch: false }
          : o.pageToken
            ? { files: [file('shared-with-me', 'Shared memo')], nextPageToken: null, incompleteSearch: false }
            : { files: [file('mine', 'My plan')], nextPageToken: 'next', incompleteSearch: false },
      );
      const client = {
        listDrives: vi.fn(async () => ({ drives: [{ id: 'drive-1', name: 'Team' }], nextPageToken: null })),
        listFiles,
        startPageToken: vi.fn(async () => 'start'),
        listChanges: vi.fn(async () => ({ changes: [], nextPageToken: null, newStartPageToken: 'after' })),
        getFile: vi.fn(async () => file('mine', 'My plan')),
      } as unknown as GoogleDriveClient;
      const run = () =>
        runGoogleDriveSource(db, client, account, { signal: new AbortController().signal, maxCommittedPages: 1 });
      for (let n = 0; n < 8; n++) await run();
      const names = db
        .prepare('SELECT title,normalized_body,normalized_status FROM google_drive_files ORDER BY title')
        .all() as Array<{ title: string; normalized_body: string; normalized_status: string }>;
      expect(names).toEqual([
        { title: 'Board deck', normalized_body: '', normalized_status: 'not-downloaded' },
        { title: 'My plan', normalized_body: '', normalized_status: 'not-downloaded' },
        { title: 'Shared memo', normalized_body: '', normalized_status: 'not-downloaded' },
      ]);
      expect(listFiles).toHaveBeenCalledWith(
        expect.objectContaining({ corpus: 'drive', driveId: 'drive-1', q: 'trashed = false' }),
      );
      const old = getSourceRecord(
        db,
        (db.prepare("SELECT record_id id FROM google_drive_files WHERE file_id='mine'").get() as { id: string }).id,
      )!;
      expect(old.kind).toBe('google-drive');
    } finally {
      db.close();
    }
  });
});
