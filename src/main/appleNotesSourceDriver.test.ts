import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { appleNotesControlGeneration } from '../db/apple/appleNotes';
import { accountImporting } from '../db/source/accountImporting';
import { BrowserNeedsUpdateError } from '../shared/node/browser-session/errors';
import { buildNoteData } from '../connectors/apple-notes/browser/__fixtures__/noteBody';
import type { IcloudNotesPage, IcloudNotesReads } from '../connectors/apple-notes/source-client';
import { runAppleNotesSource } from './appleNotesSourceDriver';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Apple Notes source driver', () => {
  it('reads through a fake client of the acquisition seam for 1 run (add-browser-session-sources task 11.1)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-note-seam-'));
    dirs.push(dir);
    const db = open(join(dir, 'brief.db'));
    try {
      const client: IcloudNotesReads = {
        account: async () => 'ada@icloud.example',
        changes: async () => ({
          changes: [
            { kind: 'folder', key: 'f1', name: 'Projects', parentKey: null },
            {
              kind: 'note',
              key: 'n1',
              title: 'Plan',
              snippet: 'Plan text',
              body: buildNoteData('Plan text'),
              locked: false,
              folderKey: 'f1',
              createdAt: 1,
              modifiedAt: 2,
              deleted: false,
            },
          ],
          syncToken: 't1',
          moreComing: false,
        }),
        folders: async () => [],
        records: async () => [],
      };
      const result = await runAppleNotesSource(db, {
        client,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
      expect(result.accountOutcomes?.map((o) => o.state)).toEqual(['completed']);
      expect(db.prepare('SELECT native_key,body FROM apple_notes_notes').all()).toEqual([
        { native_key: 'n1', body: 'Plan text' },
      ]);
    } finally {
      db.close();
    }
  });

  describe('a failed run leaves the phase as it was (make-source-imports-resilient 14.3, D10)', () => {
    const page: IcloudNotesPage = {
      changes: [
        {
          kind: 'note',
          key: 'n1',
          title: 'Plan',
          snippet: 'Plan text',
          body: buildNoteData('Plan text'),
          locked: false,
          folderKey: null,
          createdAt: 1,
          modifiedAt: 2,
          deleted: false,
        },
      ],
      syncToken: 't1',
      moreComing: false,
    };
    /** A client whose zone answer has the form of the test, or another form: the run fails as a changed page. */
    const client = (broken: boolean): IcloudNotesReads => ({
      account: async () => 'ada@icloud.example',
      changes: async () => {
        if (broken) throw new BrowserNeedsUpdateError('icloud.notes.changes');
        return page;
      },
      folders: async () => [],
      records: async () => [],
    });
    const run = (db: Db, activate: boolean, broken: boolean) =>
      runAppleNotesSource(db, {
        client: client(broken),
        activate,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
    const state = (db: Db) => {
      const id = db.prepare("SELECT id FROM source_accounts WHERE source='apple-notes'").pluck().get() as string;
      const row = db.prepare('SELECT phase,cleanup_error FROM apple_notes_cutover_state WHERE account_id=?').get(id);
      return {
        ...(row as { phase: string; cleanup_error: string | null }),
        importing: accountImporting(db, 'apple-notes', id),
      };
    };
    const tempDb = (): Db => {
      const dir = mkdtempSync(join(tmpdir(), 'brief-note-phase-'));
      dirs.push(dir);
      return open(join(dir, 'brief.db'));
    };

    it('keeps an import that has not finished as importing', async () => {
      const db = tempDb();
      try {
        await expect(run(db, true, true)).rejects.toMatchObject({ code: 'source-needs-update' });
        // The code stays as a log field; no page shows it.
        expect(state(db)).toEqual({ phase: 'importing', cleanup_error: 'source-needs-update', importing: true });
      } finally {
        db.close();
      }
    });

    it('keeps a complete import complete, so the row does not read as importing again', async () => {
      const db = tempDb();
      try {
        await run(db, true, false);
        const before = state(db);
        expect(before).toMatchObject({ phase: 'complete', importing: false });
        await expect(run(db, false, true)).rejects.toMatchObject({ code: 'source-needs-update' });
        expect(state(db)).toEqual({
          phase: 'complete',
          cleanup_error: 'source-needs-update',
          importing: before.importing,
        });
      } finally {
        db.close();
      }
    });
  });
});
