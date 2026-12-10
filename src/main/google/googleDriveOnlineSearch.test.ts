import { describe, it, expect, vi } from 'vitest';
import { open } from '../../db/index';
import { activateGoogleDrive } from '../../db/google/googleDriveAccounts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { driveQuery, searchGoogleDriveOnline } from './googleDriveOnlineSearch';
import type { GoogleDriveLiveClient } from './googleDriveLiveClient';

describe('online Drive search', () => {
  // Value: protects=online search stops after a fixed provider request budget and reports incomplete coverage; fails_when=hundreds of empty shared drives cause unbounded sequential requests or falsely report complete; why_new=result cap tests stop only after 50 hits and do not bound empty corpora; seam=none
  it('bounds requests across many empty shared drives and reports partial coverage', async () => {
    const db = open(':memory:');
    try {
      activateGoogleDrive(db, 'a@example.com');
      const listFiles = vi.fn(async () => ({ files: [], nextPageToken: null, incompleteSearch: false }));
      const client = {
        listDrives: async () => ({
          drives: Array.from({ length: 150 }, (_, i) => ({ id: `drive-${i}`, name: `Drive ${i}` })),
          nextPageToken: null,
        }),
        listFiles,
      } as unknown as GoogleDriveLiveClient;
      const result = await searchGoogleDriveOnline(db, 'project', () => client, new AbortController().signal);
      expect(listFiles.mock.calls.length).toBeLessThan(100);
      expect(result).toEqual({ status: 'partial', hits: [] });
    } finally {
      db.close();
    }
  });
  // Value: protects=online Drive results deduplicate file IDs across corpora and cap the remote section at 50; fails_when=duplicate files render twice or an unbounded provider page leaks through; why_new=existing account search test covers distinct account hits but neither cap nor same account dedup; seam=none
  it('deduplicates a file across corpora and caps online matches at fifty', async () => {
    const db = open(':memory:');
    try {
      activateGoogleDrive(db, 'a@example.com');
      const file = (id: string) => ({ id, name: `File ${id}`, mimeType: 'application/pdf' });
      const listFiles = vi.fn(async (o: { corpus: string }) => ({
        files:
          o.corpus === 'user'
            ? [file('shared'), ...Array.from({ length: 48 }, (_, i) => file(`own-${i}`))]
            : [file('shared'), file('last'), file('overflow')],
        nextPageToken: null,
        incompleteSearch: false,
      }));
      const client = {
        listDrives: async () => ({ drives: [{ id: 'team', name: 'Team' }], nextPageToken: null }),
        listFiles,
      } as unknown as GoogleDriveLiveClient;
      const result = await searchGoogleDriveOnline(db, 'project', () => client, new AbortController().signal);
      expect(result.status).toBe('partial');
      expect(result.hits).toHaveLength(50);
      expect(result.hits.filter((hit) => hit.fileId === 'shared')).toHaveLength(1);
      expect(result.hits.at(-1)?.fileId).toBe('last');
      expect(listFiles).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
  });
  it('answers from a fake GoogleDriveLiveClient (add-browser-session-sources task 6.4)', async () => {
    const db = open(':memory:');
    try {
      activateGoogleDrive(db, 'a@example.com');
      const unused = async () => {
        throw new Error('not used by search');
      };
      const live: GoogleDriveLiveClient = {
        listFiles: async () => ({
          files: [{ id: 'f1', name: 'Budget', mimeType: 'application/pdf' }],
          nextPageToken: null,
          incompleteSearch: false,
        }),
        listDrives: async () => ({ drives: [], nextPageToken: null }),
        getFile: unused,
        exportText: unused,
        downloadText: unused,
        thumbnail: unused,
        firstSlideImage: unused,
        firstSheetCells: unused,
      };
      const result = await searchGoogleDriveOnline(db, 'budget', () => live, new AbortController().signal);
      expect(result).toMatchObject({ status: 'ok', hits: [{ fileId: 'f1', title: 'Budget' }] });
    } finally {
      db.close();
    }
  });
  it('escapes Google query literals and refuses control characters', () => {
    expect(driveQuery("  a'b\\c  ")).toBe("fullText contains 'a\\'b\\\\c' and trashed = false");
    expect(driveQuery('budget plan')).toBe(
      "fullText contains 'budget' and fullText contains 'plan' and trashed = false",
    );
    expect(() => driveQuery('a\n')).toThrow('invalid-drive-query');
    expect(() => driveQuery('word '.repeat(9))).toThrow('invalid-drive-query');
  });
  // Value: protects=a quoted phrase reaches Google as one exact-phrase condition (REV-31); fails_when=the phrase is split into words; why_new=REV-31; seam=none
  it('sends a quoted phrase as one exact-phrase condition', () => {
    expect(driveQuery('"budget review" plan')).toBe(
      "fullText contains '\"budget review\"' and fullText contains 'plan' and trashed = false",
    );
    expect(driveQuery('“São  Paulo”')).toBe('fullText contains \'"São Paulo"\' and trashed = false');
    expect(driveQuery('"o\'neil plan"')).toBe("fullText contains '\"o\\'neil plan\"' and trashed = false");
    // An unbalanced quote stays punctuation of its word, as before.
    expect(driveQuery('"budget plan')).toBe(
      "fullText contains '\"budget' and fullText contains 'plan' and trashed = false",
    );
    expect(driveQuery('x"y z')).toBe("fullText contains 'x\"y' and fullText contains 'z' and trashed = false");
    expect(() => driveQuery('""')).toThrow('invalid-drive-query');
  });
  it('searches each account and shared drive without exposing file content or a token', async () => {
    const db = open(':memory:');
    try {
      activateGoogleDrive(db, 'a@example.com');
      activateGoogleDrive(db, 'b@example.com');
      const queries: string[] = [];
      const makeClient = (_key: string) =>
        ({
          listDrives: async () => ({ drives: [{ id: 'team', name: 'Team' }], nextPageToken: null }),
          listFiles: async (o: { corpus: string; q: string }) => {
            queries.push(o.q);
            return {
              files:
                o.corpus === 'drive'
                  ? [
                      {
                        id: 'slide',
                        name: 'Launch',
                        mimeType: 'application/vnd.google-apps.presentation',
                        webViewLink: 'https://docs.google.com/presentation/d/slide/edit',
                      },
                    ]
                  : [],
              nextPageToken: null,
              incompleteSearch: false,
            };
          },
        }) as unknown as GoogleDriveLiveClient;
      const result = await searchGoogleDriveOnline(db, 'launch', makeClient, new AbortController().signal);
      expect(result.status).toBe('ok');
      expect(result.hits[0]).toMatchObject({ fileId: 'slide', title: 'Launch', recordId: null });
      expect(result.hits).toHaveLength(2);
      expect(JSON.stringify(result)).not.toContain('Bearer');
      expect(queries).toHaveLength(4);
    } finally {
      db.close();
    }
  });
  it('names owners other than the user and the modified time, with one request per corpus as before (search-ask-together)', async () => {
    const db = open(':memory:');
    try {
      activateGoogleDrive(db, 'a@example.com');
      const listFiles = vi.fn(async (o: { corpus: string }) => ({
        files:
          o.corpus === 'user'
            ? [
                {
                  id: 'deck',
                  name: 'Q4 Board Deck',
                  mimeType: 'application/pdf',
                  modifiedTime: '2026-09-18T10:00:00Z',
                  owners: [
                    { displayName: 'Me', emailAddress: 'A@example.com' },
                    { displayName: 'Priya Shah', emailAddress: 'priya@x.test' },
                    { emailAddress: 'ops@x.test' },
                  ],
                },
              ]
            : [],
        nextPageToken: null,
        incompleteSearch: false,
      }));
      const client = {
        listDrives: async () => ({ drives: [], nextPageToken: null }),
        listFiles,
      } as unknown as GoogleDriveLiveClient;
      const result = await searchGoogleDriveOnline(db, 'board', () => client, new AbortController().signal);
      expect(result.hits[0]).toMatchObject({
        fileId: 'deck',
        ownerNames: ['Priya Shah', 'ops@x.test'],
        modifiedAt: Date.parse('2026-09-18T10:00:00Z'),
      });
      expect(listFiles).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });
  it('keeps My Drive matches but labels shared-drive failure as partial', async () => {
    const db = open(':memory:');
    try {
      activateGoogleDrive(db, 'a@example.com');
      const client = {
        listDrives: async () => {
          throw new Error('shared drives unavailable');
        },
        listFiles: async () => ({
          files: [{ id: 'mine', name: 'Project', mimeType: 'application/pdf' }],
          nextPageToken: null,
          incompleteSearch: false,
        }),
      } as unknown as GoogleDriveLiveClient;
      const result = await searchGoogleDriveOnline(db, 'project', () => client, new AbortController().signal);
      expect(result).toMatchObject({ status: 'partial', hits: [{ fileId: 'mine' }] });
    } finally {
      db.close();
    }
  });
  it('reports unavailable when Google is offline and drops results from a disconnected account', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, 'a@example.com');
      const offline = {
        listDrives: async () => {
          throw new Error('offline');
        },
        listFiles: async () => {
          throw new Error('offline');
        },
      } as unknown as GoogleDriveLiveClient;
      expect((await searchGoogleDriveOnline(db, 'project', () => offline, new AbortController().signal)).status).toBe(
        'unavailable',
      );
      const changed = {
        listDrives: async () => ({ drives: [], nextPageToken: null }),
        listFiles: async () => {
          setSourceEnabled(db, account.id, false);
          return {
            files: [{ id: 'mine', name: 'Project', mimeType: 'application/pdf' }],
            nextPageToken: null,
            incompleteSearch: false,
          };
        },
      } as unknown as GoogleDriveLiveClient;
      const result = await searchGoogleDriveOnline(db, 'project', () => changed, new AbortController().signal);
      expect(result).toEqual({ status: 'unavailable', hits: [] });
    } finally {
      db.close();
    }
  });
});
