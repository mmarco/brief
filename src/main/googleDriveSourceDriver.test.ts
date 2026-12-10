import { describe, it, expect, vi } from 'vitest';
import { open } from '../db';
import { activateGoogleDrive } from '../db/google/googleDriveAccounts';
import { runGoogleDriveSource } from './googleDriveSourceDriver';
import { getSourceRecord } from '../db/source/sourceRecords';
import { recordSetAside, SET_ASIDE_MAX_WAIT_MS } from '../db/source/sourceSetAside';
import { advanceGoogleDriveCorpus } from '../db/google/googleDriveAccounts';
import {
  GoogleDriveError,
  type GoogleDriveSourceClient,
  type DriveFile,
} from '../connectors/google-drive/source-client';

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
      } as unknown as GoogleDriveSourceClient;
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
      } as unknown as GoogleDriveSourceClient;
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
      } as unknown as GoogleDriveSourceClient;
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
      } as unknown as GoogleDriveSourceClient;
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
  // Value: protects=1 shared drive that Google refuses is set aside, the other corpora are read and the check completes,
  // the drive is not read again before its wait ends, and it leaves the list when a later walk passes or when the
  // drive list no longer gives it; fails_when=1 refused drive stops the Drive import, or stays set aside for ever;
  // why_new=make-source-imports-resilient 7.3, 7.4; seam=fake client
  it('sets aside a refused shared drive, reads it again when it is due, and restores it', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      let time = Date.UTC(2026, 0, 1);
      let refused = true;
      let drives = [
        { id: 'closed', name: 'Closed' },
        { id: 'team', name: 'Team' },
      ];
      const reads: string[] = [];
      /** Every list of the drive "Closed" answers 403 while `refused`. */
      const gate = (driveId?: string) => {
        if (driveId === 'closed' && refused) throw new GoogleDriveError('permission-denied', 403);
      };
      const client = {
        listDrives: async () => ({ drives, nextPageToken: null }),
        startPageToken: async (driveId?: string) => {
          gate(driveId);
          return 'start';
        },
        listFiles: async (o: { driveId?: string }) => {
          gate(o.driveId);
          reads.push(o.driveId ?? 'my-drive');
          return { files: [file(`in-${o.driveId ?? 'my'}`, 'A file')], nextPageToken: null, incompleteSearch: false };
        },
        listChanges: async (_token: string, driveId?: string) => {
          gate(driveId);
          if (driveId) reads.push(driveId);
          return { changes: [], nextPageToken: null, newStartPageToken: 'after' };
        },
        getFile: async (id: string) => file(id, 'A file'),
      } as unknown as GoogleDriveSourceClient;
      const run = () =>
        runGoogleDriveSource(db, client, account, { signal: new AbortController().signal, now: () => time });
      const asides = () =>
        db
          .prepare('SELECT kind, item_key, reason_code, tries FROM source_set_aside_items WHERE account_id=?')
          .all(account.id);
      const checkedAt = () =>
        (
          db.prepare('SELECT last_success_at FROM google_drive_account_state WHERE account_id=?').get(account.id) as
            { last_success_at: number | null } | undefined
        )?.last_success_at;

      // The refused drive is set aside; My Drive and "Team" are read, and the check completes.
      expect(await run()).not.toHaveProperty('yielded');
      expect(asides()).toEqual([
        { kind: 'drive', item_key: 'closed', reason_code: 'google-drive-drive-denied', tries: 1 },
      ]);
      expect([...new Set(reads)].sort()).toEqual(['my-drive', 'team']);
      expect(checkedAt()).toBe(time);

      // Before its wait ends, the drive is not read again and keeps its count of tries.
      time += 60_000;
      await run();
      expect(asides()).toMatchObject([{ item_key: 'closed', tries: 1 }]);

      // When it is due, its walk is its retry: a pass takes it off the list.
      time += SET_ASIDE_MAX_WAIT_MS;
      refused = false;
      await run();
      expect(asides()).toEqual([]);
      expect(reads).toContain('closed');

      // A due drive that the drive list no longer gives leaves the list with no read.
      refused = true;
      time += 1;
      await run();
      expect(asides()).toMatchObject([{ item_key: 'closed', tries: 1 }]);
      drives = [{ id: 'team', name: 'Team' }];
      time += SET_ASIDE_MAX_WAIT_MS;
      await run();
      expect(asides()).toEqual([]);
    } finally {
      db.close();
    }
  });

  // Review S6: a due file is taken only by the run that reads it. A run whose round-robin stops before My Drive leaves
  // its next try as it is.
  it('leaves a due file due when the run does not reach My Drive', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      const time = Date.UTC(2026, 0, 1);
      recordSetAside(db, account.id, [{ kind: 'file', key: 'f9', code: 'google-drive-file-unavailable' }], time);
      const asked: string[] = [];
      const client = {
        listDrives: async () => ({ drives: [{ id: 'team', name: 'Team' }], nextPageToken: null }),
        startPageToken: async () => 'start',
        listFiles: async () => ({ files: [file('t1', 'A file')], nextPageToken: null, incompleteSearch: false }),
        listChanges: async () => ({ changes: [], nextPageToken: null, newStartPageToken: 'after' }),
        getFile: async (id: string) => {
          asked.push(id);
          return file(id, 'Back');
        },
      } as unknown as GoogleDriveSourceClient;
      // The round-robin starts at the shared drive, and the budget ends the run after it.
      advanceGoogleDriveCorpus(db, account.id, 1);
      const later = time + SET_ASIDE_MAX_WAIT_MS + 1;
      const next = () =>
        db.prepare("SELECT next_try_at FROM source_set_aside_items WHERE item_key='f9'").pluck().get() as number;
      const before = next();
      const result = await runGoogleDriveSource(db, client, account, {
        signal: new AbortController().signal,
        now: () => later,
        maxCommittedPages: 1,
      });
      expect(result.yielded).toBe(true);
      expect(asked).toEqual([]);
      expect(next()).toBe(before);
      // The next run reaches My Drive and reads the file.
      await runGoogleDriveSource(db, client, account, { signal: new AbortController().signal, now: () => later });
      expect(asked).toEqual(['f9']);
      expect(db.prepare("SELECT count(*) FROM source_set_aside_items WHERE item_key='f9'").pluck().get()).toBe(0);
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
      } as unknown as GoogleDriveSourceClient;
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
