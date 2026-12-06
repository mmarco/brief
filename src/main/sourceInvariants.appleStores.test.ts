/**
 * Per-source invariants for the three local Apple stores (task 11.5 of
 * refactor-reliability-foundation), pinned on the current drivers before the
 * source-module refactor moves them:
 *
 *   (A) an empty walk over stored records deletes and marks nothing;
 *   (B) a partial walk (a source error after a committed page, or an
 *       incomplete snapshot) deletes and marks nothing, and the run fails;
 *   (C) an abort after a committed page keeps that page and its checkpoint
 *       (Apple Contacts, published on complete: an abort mid-snapshot keeps
 *       the prior cards and publishes nothing partial);
 *   (D) a result arriving after Disconnect is rejected.
 *
 * Existing coverage already proves Apple Mail A and D
 * (appleMailSourceDriver.test.ts) and Apple Contacts B and D
 * (appleContactsSourceDriver.test.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open, type Db } from '../db';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { appleMailAccounts } from '../db/apple/appleMailAccounts';
import { appleNotesAccounts, appleNotesControlGeneration, startAppleNotesDisconnect } from '../db/apple/appleNotes';
import { APPLE_MAIL_STREAM } from '../connectors/apple-mail/source-connector';
import { APPLE_NOTES_STREAM } from '../connectors/apple-notes/source-connector';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { createContactsFixture } from '../connectors/apple-contacts/test-fixtures';
import type { RawContact } from '../connectors/apple-contacts/native/index';
import type { SourceEnvelope } from '../source/contract';
import { appleMailDriverFixture } from './testing/appleMailDriverFixture';
import { runAppleMailSource } from './appleMailSourceDriver';
import { runAppleNotesSource } from './appleNotesSourceDriver';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT, runAppleContactsSource } from './appleContactsSourceDriver';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Every source record of one kind, with its state and revision. */
function records(db: Db, kind: string): Array<{ native_key: string; state: string; revision: number }> {
  return db
    .prepare('SELECT native_key,state,revision FROM source_records WHERE kind=? ORDER BY account_id,native_key')
    .all(kind) as Array<{ native_key: string; state: string; revision: number }>;
}

function upsertKeys(e: SourceEnvelope): string[] {
  return e.type === 'batch' || e.type === 'snapshot-page'
    ? e.mutations.flatMap((m) => (m.type === 'upsert' ? [m.payload.nativeKey] : []))
    : [];
}

/** A committed batch that carried at least one record. */
function isRecordPage(e: SourceEnvelope, committed: boolean): boolean {
  return committed && e.type === 'batch' && e.mutations.length > 0;
}

describe('Apple Mail source invariants', () => {
  /** The driver fixture's one message plus ROWIDs 2 and 3 in the same inbox. */
  async function mailFixture() {
    const fixture = await appleMailDriverFixture();
    dirs.push(fixture.root);
    const source = new Database(fixture.options.indexPath);
    try {
      source.exec(`INSERT INTO messages(ROWID,message_id,sender,date_sent,date_received,mailbox,deleted,flags,read,flagged)
        VALUES(2,2000006,1,99999,100000,1,0,0,0,0),(3,3000009,1,99999,100000,1,0,0,0,0)`);
    } finally {
      source.close();
    }
    return fixture;
  }

  it.skipIf(process.platform === 'win32')(
    'B: a walk that fails after a committed page deletes and marks nothing, and the run fails (requires replacing a held SQLite file, which Windows refuses)',
    async () => {
      const { db, options } = await mailFixture();
      try {
        await runAppleMailSource(db, options);
        const before = records(db, 'apple-mail');
        expect(before).toHaveLength(3);
        expect(before.every((r) => r.state === 'live')).toBe(true);

        // The store is replaced under the walk after its first committed page.
        let committedPages = 0;
        await expect(
          runAppleMailSource(db, {
            ...options,
            activate: false,
            afterAccept: async (e, committed) => {
              if (!isRecordPage(e, committed)) return;
              if (++committedPages === 1) {
                const file = options.indexPath;
                writeFileSync(file + '.replacement', readFileSync(file));
                renameSync(file + '.replacement', file);
              }
            },
          }),
        ).rejects.toThrow('mail-store-reimport-required');

        expect(committedPages).toBe(1);
        expect(records(db, 'apple-mail')).toEqual(before);
        expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 3 });
        expect(db.prepare('SELECT phase FROM apple_mail_cutover_state').get()).toEqual({ phase: 'error' });
      } finally {
        db.close();
      }
    },
  );

  it('C: an abort after a committed page keeps its record and checkpoint, and the walk resumes after it', async () => {
    const { db, options } = await mailFixture();
    try {
      const abort = new AbortController();
      await expect(
        runAppleMailSource(db, {
          ...options,
          signal: abort.signal,
          afterAccept: async (e, committed) => {
            if (isRecordPage(e, committed)) abort.abort();
          },
        }),
      ).rejects.toThrow();

      const account = appleMailAccounts(db)[0]!;
      expect(records(db, 'apple-mail')).toEqual([{ native_key: '1', state: 'live', revision: 1 }]);
      expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 1 });
      expect(sourceCheckpoint(db, account.id, APPLE_MAIL_STREAM)).toMatchObject({
        phase: 'walk',
        after: 1,
        through: 3,
        days: options.days,
      });

      const upserts: string[] = [];
      await runAppleMailSource(db, {
        ...options,
        activate: false,
        step: 'metadata',
        beforeAccept: async (e) => {
          upserts.push(...upsertKeys(e));
        },
      });
      expect(upserts).toEqual(['2', '3']);
      expect(records(db, 'apple-mail').map((r) => r.state)).toEqual(['live', 'live', 'live']);
      expect(sourceCheckpoint(db, account.id, APPLE_MAIL_STREAM)).toMatchObject({ phase: 'done' });
    } finally {
      db.close();
    }
  });
});

describe('Apple Notes source invariants', () => {
  /** The shared NoteStore fixture plus `extra` notes in account-a's folder. */
  function notesFixture(extra: number) {
    const dir = mkdtempSync(join(tmpdir(), 'brief-note-invariants-'));
    dirs.push(dir);
    const path = join(dir, 'NoteStore.sqlite');
    const source = makeSourceNoteStore(path);
    const insert = source.prepare(`INSERT INTO ZICCLOUDSYNCINGOBJECT
      (Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE1,ZSNIPPET,ZACCOUNT7,ZFOLDER,ZCREATIONDATE1,ZMODIFICATIONDATE1,ZISPINNED,ZMARKEDFORDELETION)
      VALUES (?,12,?,?,'snippet',1,10,100,200,0,0)`);
    for (let i = 1; i <= extra; i++) insert.run(100 + i, `note-a-${100 + i}`, `Note ${100 + i}`);
    source.close();
    const dbPath = join(dir, 'brief.db');
    const db = open(dbPath);
    const opts = { path, controlGeneration: appleNotesControlGeneration(db), signal: new AbortController().signal };
    return { path, dbPath, db, opts };
  }
  const accountA = (db: Db) => appleNotesAccounts(db).find((a) => a.native_key === 'account-a')!;

  it('A: an empty store over stored notes deletes and marks nothing', async () => {
    const { path, db, opts } = notesFixture(2);
    try {
      await runAppleNotesSource(db, { ...opts, activate: true });
      const before = records(db, 'apple-notes');
      expect(before).toHaveLength(4);

      // Every note is gone from the store: the walk is empty and completes.
      const source = new Database(path);
      source.exec('DELETE FROM ZICCLOUDSYNCINGOBJECT WHERE Z_ENT=12; DELETE FROM ZICNOTEDATA');
      source.close();
      const empty = await runAppleNotesSource(db, { ...opts, activate: false });
      expect(empty.accountOutcomes?.map((o) => o.state)).toEqual(['completed', 'completed']);
      expect(records(db, 'apple-notes')).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 4 });

      // The whole store is empty, accounts and folders included.
      const bare = new Database(path);
      bare.exec('DELETE FROM ZICCLOUDSYNCINGOBJECT');
      bare.close();
      await runAppleNotesSource(db, { ...opts, activate: false }).catch(() => undefined);
      expect(records(db, 'apple-notes')).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 4 });
    } finally {
      db.close();
    }
  });

  it('B: a walk whose next page fails after a committed page deletes and marks nothing, and the run fails', async () => {
    // account-a holds 26 notes: one page of 20, then a second page of 6.
    const { path, db, opts } = notesFixture(25);
    try {
      await runAppleNotesSource(db, { ...opts, activate: true });
      const before = records(db, 'apple-notes');
      expect(before).toHaveLength(27);

      const source = new Database(path);
      source.prepare('UPDATE ZICCLOUDSYNCINGOBJECT SET ZIDENTIFIER=NULL WHERE Z_PK=125').run();
      source.close();
      const a = accountA(db);
      let committedPages = 0;
      await expect(
        runAppleNotesSource(db, {
          ...opts,
          activate: false,
          afterAccept: async (e, committed) => {
            if (e.accountId === a.id && isRecordPage(e, committed)) committedPages++;
          },
        }),
      ).rejects.toThrow('missing-note-identifier');

      // stop-unchanged-source-rewrites D3: a read page of up to 20 notes commits as one batch, so the first page is
      // one committed page and the second page's read fails before it commits.
      expect(committedPages).toBe(1);
      expect(records(db, 'apple-notes')).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 27 });
      expect(db.prepare('SELECT phase FROM apple_notes_cutover_state WHERE account_id=?').get(a.id)).toEqual({
        phase: 'error',
      });
    } finally {
      db.close();
    }
  });

  it('C: an abort after a committed page keeps its notes and checkpoint, and the walk resumes after it', async () => {
    // stop-unchanged-source-rewrites D3: the committed page is one read page of up to 20 notes. account-a holds 23
    // notes: a page of 20 (Z_PK 100-119), then 3.
    const { db, opts } = notesFixture(22);
    try {
      const abort = new AbortController();
      let firstAccount = '';
      await expect(
        runAppleNotesSource(db, {
          ...opts,
          activate: true,
          signal: abort.signal,
          afterAccept: async (e, committed) => {
            if (isRecordPage(e, committed)) {
              firstAccount = e.accountId;
              abort.abort();
            }
          },
        }),
      ).rejects.toThrow();

      const a = accountA(db);
      expect(firstAccount).toBe(a.id);
      const firstPage = records(db, 'apple-notes');
      expect(firstPage).toHaveLength(20);
      expect(firstPage.every((r) => r.state === 'live' && r.revision === 1)).toBe(true);
      expect(firstPage.map((r) => r.native_key)).not.toContain('note-a-120');
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 20 });
      expect(sourceCheckpoint(db, a.id, APPLE_NOTES_STREAM)).toMatchObject({
        phase: 'walk',
        accountKey: 'account-a',
        after: 119,
        through: 200,
      });

      const upserts: string[] = [];
      await runAppleNotesSource(db, {
        ...opts,
        activate: false,
        beforeAccept: async (e) => {
          if (e.accountId === a.id) upserts.push(...upsertKeys(e));
        },
      });
      expect(upserts).toEqual(['note-a-120', 'note-a-121', 'note-a-122']);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 24 });
      expect(sourceCheckpoint(db, a.id, APPLE_NOTES_STREAM)).toMatchObject({ phase: 'done' });
    } finally {
      db.close();
    }
  });

  it('D: a note arriving after a Disconnect from another connection is rejected', async () => {
    // stop-unchanged-source-rewrites D3: a committed page is one read page of up to 20 notes. account-a holds 21
    // notes: a page of 20 (Z_PK 100-119), then note-a-120 alone.
    const { dbPath, db, opts } = notesFixture(20);
    const other = open(dbPath);
    try {
      let pages = 0;
      await expect(
        runAppleNotesSource(db, {
          ...opts,
          activate: true,
          beforeAccept: async (e) => {
            if (e.type === 'batch' && e.mutations.length && ++pages === 2) startAppleNotesDisconnect(other);
          },
        }),
      ).rejects.toThrow();

      expect(pages).toBeGreaterThanOrEqual(2);
      // Only the page accepted before the Disconnect landed.
      const landed = records(db, 'apple-notes');
      expect(landed).toHaveLength(20);
      expect(landed.every((r) => r.state === 'live' && r.revision === 1)).toBe(true);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 20 });
      expect(db.prepare("SELECT count(*) n FROM source_records WHERE native_key='note-a-120'").get()).toEqual({ n: 0 });
      expect(appleNotesAccounts(db).every((a) => getSourceConnection(db, a.id).enabled === 0)).toBe(true);
    } finally {
      other.close();
      db.close();
    }
  });
});

describe('Apple Contacts source invariants', () => {
  async function contactsFixture() {
    const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-invariants-'));
    dirs.push(dir);
    const db = open(join(dir, 'brief.db'));
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const native = createContactsFixture();
    const options = {
      accountId: account.id,
      generation: connection.generation,
      fixture: true,
      native,
      phoneRegion: 'US',
      signal: new AbortController().signal,
    };
    await runAppleContactsSource(db, options);
    return { db, native, options };
  }

  it('A: an empty complete snapshot over stored cards is refused and deletes nothing', async () => {
    const { db, native, options } = await contactsFixture();
    try {
      const before = records(db, 'apple-contacts');
      expect(before).toHaveLength(5);
      expect(before.every((r) => r.state === 'live')).toBe(true);

      // By design an empty snapshot is never deletion authority (contacts-empty-unverified).
      const empty = {
        ...native,
        fetchBoundedSnapshot: async () => ({
          cards: [],
          complete: true,
          changed: false,
          authorization: 'authorized' as const,
        }),
      };
      await expect(runAppleContactsSource(db, { ...options, native: empty })).rejects.toThrow(
        'contacts-empty-unverified',
      );

      expect(records(db, 'apple-contacts')).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
    } finally {
      db.close();
    }
  });

  it('C: an abort mid-snapshot keeps the prior cards live and publishes nothing partial', async () => {
    const { db, native, options } = await contactsFixture();
    try {
      const before = records(db, 'apple-contacts');
      const full = await native.fetchBoundedSnapshot(20_000, 64 * 1024 * 1024);
      const template = full.cards.find((c) => c.identifier === 'FIXTURE-ALICE')!;
      // Drops Jo, renames Alice and adds 150 cards: two pages of at most 100.
      const added: RawContact[] = Array.from({ length: 150 }, (_, i) => ({
        ...template,
        identifier: `INVARIANT-${i}`,
        givenName: `Person${i}`,
        emailAddresses: [{ label: 'home', value: `person${i}@example.com` }],
      }));
      const cards = [
        ...full.cards
          .filter((c) => c.identifier !== 'FIXTURE-JO')
          .map((c) => (c.identifier === 'FIXTURE-ALICE' ? { ...c, givenName: 'Renamed' } : c)),
        ...added,
      ];
      const changedBook = { ...native, fetchBoundedSnapshot: async () => ({ ...full, cards }) };

      const abort = new AbortController();
      let pages = 0;
      await expect(
        runAppleContactsSource(db, {
          ...options,
          native: changedBook,
          signal: abort.signal,
          afterAccept: async (e) => {
            if (e.type === 'snapshot-page' && ++pages === 1) abort.abort();
          },
        }),
      ).rejects.toThrow();

      expect(pages).toBe(1);
      expect(records(db, 'apple-contacts')).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
      expect(db.prepare("SELECT count(*) n FROM source_records WHERE native_key LIKE 'INVARIANT-%'").get()).toEqual({
        n: 0,
      });
      expect(
        db
          .prepare("SELECT count(*) n FROM source_snapshot_runs WHERE account_id=? AND status='completed'")
          .get(options.accountId),
      ).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });
});
