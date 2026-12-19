/**
 * Google Drive in the item resilience suite (make-source-imports-resilient 7.3, 7.4, D13). The real driver
 * (`runGoogleDriveSource`), the real connector and the browser client read the fixture Drive web app in a test
 * Chromium, and the real ingestion commits to a database in memory.
 *
 * My Drive has 5 files, and 1 list page holds 2 of them, so its walk takes 3 pages. The shared drive "Team" has 1
 * file. The item faults touch the third file of My Drive. The containers are My Drive and each shared drive; the
 * container fault is a second shared drive whose lists answer 403.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { activateGoogleDrive } from '../../db/google/googleDriveAccounts';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  useBrowserFixture,
} from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceSetup,
} from '../../index/testing/sourceItemResilience';
import { runGoogleDriveSource } from '../../main/googleDriveSourceDriver';
import { createGoogleDriveBrowserClient } from './browser/client';
import { createDriveWebFixture, type DriveWebFile, type DriveWebFixture } from './browser/__fixtures__/driveWeb';
import { GOOGLE_DRIVE_STREAM, parseDriveCheckpoint } from './source-connector';

const EMAIL = 'fixture-user@gmail.com';
/** The file that the item faults touch: the first of the second list page of My Drive. */
const FAULTY = 'f3';

const browser = useBrowserFixture();

const doc = (id: string, extra: Partial<DriveWebFile> = {}): DriveWebFile => ({
  id,
  name: `File ${id}`,
  mimeType: 'application/vnd.google-apps.document',
  modifiedTime: '2026-11-30T10:00:00.000Z',
  ownedByMe: true,
  version: '1',
  ...extra,
});

/**
 * 1 Google Drive account on the fixture pages: 5 files in My Drive and 1 in the shared drive "Team". `denied` adds a
 * second shared drive with 1 file whose lists answer 403.
 */
async function driveSetup(
  clock: ResilienceClock,
  o: { denied?: boolean } = {},
): Promise<ResilienceSetup & { fixture: DriveWebFixture }> {
  const fixture = createDriveWebFixture({
    accounts: () => [{ email: EMAIL }],
    files: () => [
      ...['f1', 'f2', 'f3', 'f4', 'f5'].map((id) => doc(id)),
      doc('s1', { driveId: 'team', ownedByMe: false }),
      ...(o.denied ? [doc('s2', { driveId: 'closed', ownedByMe: false })] : []),
    ],
  });
  fixture.setPageSize(2);
  fixture.setDrives(EMAIL, [{ id: 'team', name: 'Team' }, ...(o.denied ? [{ id: 'closed', name: 'Closed' }] : [])]);
  if (o.denied) fixture.setDriveFault('closed', 'denied');
  browser.serve(fixture.route);
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateGoogleDrive(db, EMAIL);
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'google-drive' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runGoogleDriveSource(
            db,
            createGoogleDriveBrowserClient(page, {
              origins: browser.origins('google'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: EMAIL,
              now: clock.now,
            }),
            account,
            { signal, now: clock.now },
          ),
        browserAccount,
      ),
    heal: () => fixture.heal(),
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    // An item fault loses 1 of the 6 files.
    expected: { stored: 5, kind: 'file', containerKind: 'drive' },
  };
}

/** A removed file whose read answers 503 for ever, in the change list of the first walk. */
function deadRemoval(fixture: DriveWebFixture, id: string): void {
  fixture.setStartPosition(1);
  fixture.drop(EMAIL, id);
  fixture.setFileFault(id, 'read-503');
}

sourceItemResilienceSuite({
  source: 'google-drive',
  containers: true,
  optional: {
    // The file's list entry and its read by id keep their other form: the due read by id sets it aside again.
    'item-still-fails': {
      async setup(clock) {
        const s = await driveSetup(clock);
        s.fixture.setFileFault(FAULTY, 'list-form');
        return s;
      },
    },
    'held-refresh-fails': {
      async setup(clock) {
        const s = await driveSetup(clock);
        return {
          ...s,
          // The change list of the next run reports a held file removed, and its read answers 503 for ever: the
          // removal is not proven, so the held file stays.
          refreshFails: () => {
            s.fixture.drop(EMAIL, 'f1');
            s.fixture.setFileFault('f1', 'read-503');
            return 'f1';
          },
          expected: { ...s.expected, stored: 6 },
        };
      },
    },
  },
  async setup(fault, clock) {
    switch (fault) {
      case 'bad-item':
      case 'item-returns': {
        const s = await driveSetup(clock);
        s.fixture.setFileFault(FAULTY, 'list-form');
        return s;
      }
      case 'dead-item': {
        // The removed file is not 1 of the 6: every file is stored, and the removed one is set aside.
        const s = await driveSetup(clock);
        deadRemoval(s.fixture, 'gone');
        return { ...s, expected: { ...s.expected, stored: 6 } };
      }
      case 'dead-container': {
        // The files of My Drive and of "Team" are stored; "Closed" is set aside.
        const s = await driveSetup(clock, { denied: true });
        return { ...s, expected: { ...s.expected, stored: 6 } };
      }
      case 'bad-page': {
        // The first page of My Drive commits; the second answers in another form.
        const s = await driveSetup(clock);
        s.fixture.setMalformed('files', { fromPage: 1 });
        return { ...s, expected: { ...s.expected, stored: 2 } };
      }
    }
  },
});

describe('Google Drive item faults (make-source-imports-resilient 7.3)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };
  const asides = (s: ResilienceSetup): Array<[string, string, string]> =>
    s.db
      .prepare('SELECT kind, item_key, reason_code FROM source_set_aside_items WHERE account_id=? ORDER BY item_key')
      .raw()
      .all(s.accountId) as Array<[string, string, string]>;
  const stored = (s: ResilienceSetup): number =>
    s.db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(s.accountId) as number;

  it('stores a file with an empty name as "Untitled file"', async () => {
    const s = await driveSetup(clock);
    s.fixture.put(EMAIL, doc('f0', { name: '' }));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([]);
      expect(s.db.prepare("SELECT title FROM google_drive_files WHERE file_id='f0'").pluck().get()).toBe(
        'Untitled file',
      );
    } finally {
      s.close?.();
    }
  });

  it('sets aside 1 file whose list entry has another form, and stores the others', async () => {
    const s = await driveSetup(clock);
    s.fixture.setFileFault(FAULTY, 'list-form');
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([['file', FAULTY, 'google-drive-file-unreadable']]);
      expect(stored(s)).toBe(5);
    } finally {
      s.close?.();
    }
  });

  // Review M2: the read of 1 due file by id answers in another form. The file stays in the list, and the account goes on.
  it('keeps a due file whose read by id still has another form in the list, and the run completes', async () => {
    let time = clock.now();
    const s = await driveSetup({ now: () => time });
    s.fixture.setFileFault(FAULTY, 'list-form');
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([['file', FAULTY, 'google-drive-file-unreadable']]);
      expect(s.db.prepare('SELECT tries FROM source_set_aside_items WHERE account_id=?').pluck().get(s.accountId)).toBe(
        2,
      );
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      s.heal?.();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([]);
      expect(stored(s)).toBe(6);
    } finally {
      s.close?.();
    }
  });

  it('sets aside a change with no file id under a page key, and the change page commits', async () => {
    const s = await driveSetup(clock);
    s.fixture.setStartPosition(1);
    s.fixture.addChangeWithoutFileId(EMAIL);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      const rows = asides(s);
      expect(rows.map(([kind, , code]) => [kind, code])).toContainEqual(['file', 'google-drive-file-unreadable']);
      for (const [, key] of rows) expect(key).toMatch(/^page:/);
      expect(parseDriveCheckpoint(sourceCheckpoint(s.db, s.accountId, GOOGLE_DRIVE_STREAM()))?.phase).toBe('complete');
      expect(stored(s)).toBe(6);
    } finally {
      s.close?.();
    }
  });

  // Review S5: the key of an entry with no id is a digest of its stable fields, so each read of it gives the same key.
  it('gives a file entry with no id the same key at each read, also after the file changes', async () => {
    const s = await driveSetup(clock);
    s.fixture.setFileFault(FAULTY, 'no-id');
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      const first = asides(s);
      expect(first).toEqual([['file', expect.stringMatching(/^page:/), 'google-drive-file-unreadable']]);
      // A change token that the change list refuses walks My Drive again. The file is edited, and a new file moves it
      // to another place in the list.
      s.db
        .prepare('UPDATE source_checkpoints SET checkpoint_json=? WHERE account_id=? AND stream_id=?')
        .run(
          JSON.stringify({ version: 1, phase: 'complete', startToken: '987', pageToken: null, changeToken: '987' }),
          s.accountId,
          GOOGLE_DRIVE_STREAM(),
        );
      s.fixture.put(EMAIL, doc(FAULTY, { modifiedTime: '2026-12-01T10:00:00.000Z', version: '2' }));
      s.fixture.put(EMAIL, doc('f0'));
      expect(await s.run()).toEqual({ state: 'completed' });
      // The fixture's change log is shared by the corpora: the change list of "Team" names the edited file by its id,
      // which is a set-aside row of its own. The entry with no id keeps its 1 row.
      expect(asides(s).filter(([, key]) => key.startsWith('page:'))).toEqual(first);
    } finally {
      s.close?.();
    }
  });

  it('sets aside a shared drive whose lists answer 403, and reads My Drive and the other shared drives at every run', async () => {
    const s = await driveSetup(clock, { denied: true });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([['drive', 'closed', 'google-drive-drive-denied']]);
      expect(stored(s)).toBe(6);
      s.fixture.put(EMAIL, doc('f6'));
      s.fixture.put(EMAIL, doc('s3', { driveId: 'team', ownedByMe: false }));
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(stored(s)).toBe(8);
      expect(asides(s)).toEqual([['drive', 'closed', 'google-drive-drive-denied']]);
    } finally {
      s.close?.();
    }
  });

  it('keeps a quota 403 of 1 shared drive a rate limit, and sets nothing aside', async () => {
    const s = await driveSetup(clock);
    s.fixture.setDriveFault('team', 'quota');
    try {
      // The run ends with Drive's own rate-limit error (`GoogleDriveError` code `rate-limited`, which the sync runtime
      // records as `google-drive-rate-limited`).
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'rate-limited' });
      expect(asides(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });

  it('ends the run as a Drive outage after 5 dead files in a row, and sets none aside', async () => {
    const s = await driveSetup(clock);
    for (const id of ['g1', 'g2', 'g3', 'g4', 'g5']) deadRemoval(s.fixture, id);
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'google-drive-unavailable' });
      expect(asides(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most files of a run have another form, and sets none aside', async () => {
    const s = await driveSetup(clock);
    s.fixture.setPageSize(10);
    for (const id of ['f1', 'f2', 'f3', 'f4']) s.fixture.setFileFault(id, 'list-form');
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(asides(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });
});
