import { describe, expect, it } from 'vitest';
import { makeSourceNoteStore } from './source-fixtures.js';
import { listNativeAccounts, sourceHighWatermark, sourceNotePage, type SourceNoteRow } from './source-reader.js';
import { mapSourceNote } from './source-mapper.js';

/** Every note of every native account, through the real bounded reader. */
function readAll(db: ReturnType<typeof makeSourceNoteStore>): SourceNoteRow[] {
  const high = sourceHighWatermark(db);
  return listNativeAccounts(db).flatMap((account) => sourceNotePage(db, account, 0, high, 200));
}

/** Title, decoded body and body status, through the real decoder and mapper. */
function mapped(row: SourceNoteRow): { title: string | null; body: string; bodyStatus: string } {
  const mutation = mapSourceNote(row, 'epoch');
  if (mutation.type !== 'upsert') throw new Error(`unexpected ${mutation.type}`);
  const { title, body, bodyStatus } = mutation.payload;
  return { title, body, bodyStatus };
}

describe('source NoteStore fixture', () => {
  it('binds identical note identifiers to distinct native accounts via ZACCOUNT7', () => {
    const db = makeSourceNoteStore();
    try {
      const rows = db
        .prepare(
          `
        SELECT n.ZIDENTIFIER AS noteKey, a.ZIDENTIFIER AS accountKey,
               f.ZIDENTIFIER AS folderKey, f.ZACCOUNT8 = n.ZACCOUNT7 AS folderMatches
        FROM ZICCLOUDSYNCINGOBJECT n
        JOIN ZICCLOUDSYNCINGOBJECT a ON a.Z_PK = n.ZACCOUNT7 AND a.Z_ENT = 14
        JOIN ZICCLOUDSYNCINGOBJECT f ON f.Z_PK = n.ZFOLDER AND f.Z_ENT = 15
        WHERE n.Z_ENT = 12 ORDER BY n.Z_PK
      `,
        )
        .all() as Array<{ noteKey: string; accountKey: string; folderKey: string; folderMatches: number }>;
      expect(rows).toEqual([
        { noteKey: 'same-native-key', accountKey: 'account-a', folderKey: 'folder-a', folderMatches: 1 },
        { noteKey: 'same-native-key', accountKey: 'account-b', folderKey: 'folder-b', folderMatches: 1 },
      ]);
    } finally {
      db.close();
    }
  });

  describe('with body states (the BRIEF_APPLE_NOTES_FIXTURE store)', () => {
    it('decodes one note to each body state through the real decoder and mapper', () => {
      const db = makeSourceNoteStore(':memory:', { bodyStates: true });
      try {
        const rows = readAll(db).filter((row) => row.noteKey.startsWith('uat-'));
        expect(rows.every((row) => row.accountKey === 'account-a' && row.folderKey === 'folder-a')).toBe(true);
        expect(rows.every((row) => row.createdAt !== null && row.modifiedAt !== null)).toBe(true);
        const byKey = Object.fromEntries(rows.map((row) => [row.noteKey, mapped(row)]));
        expect(
          Object.fromEntries(Object.entries(byKey).map(([key, note]) => [key, [note.title, note.bodyStatus]])),
        ).toEqual({
          'uat-ok-note': ['UAT ok note', 'ok'],
          'uat-partial-note': ['UAT partial note', 'partial'],
          'uat-table-note': ['UAT table note', 'partial'],
          'uat-locked-note': ['UAT locked note', 'encrypted'],
          'uat-empty-note': ['UAT empty note', 'source-empty'],
        });
        // The ok note's text carries a Markdown list and a pipe table, which the
        // one Markdown viewer renders.
        expect(byKey['uat-ok-note']!.body).toContain('\n- Milk\n- Eggs\n');
        expect(byKey['uat-ok-note']!.body).toContain('| Item | Qty |\n| --- | --- |\n| Milk | 2 |');
        // U+FFFC is dropped; the surrounding text survives.
        expect(byKey['uat-partial-note']!.body).toBe('UAT partial note\nBefore the photo\nAfter the photo');
        // A table-only note decodes to nothing; only its snippet makes it partial.
        expect(byKey['uat-table-note']!.body).toBe('');
        expect(rows.find((row) => row.noteKey === 'uat-table-note')!.snippet).not.toBe('');
        expect(byKey['uat-locked-note']!.body).toBe('');
        expect(byKey['uat-empty-note']!.body).toBe('');
        expect(rows.find((row) => row.noteKey === 'uat-empty-note')!.snippet).toBe('');
      } finally {
        db.close();
      }
    });

    it('leaves the two same-native-key notes exactly as the plain store has them', () => {
      const plain = makeSourceNoteStore();
      const withStates = makeSourceNoteStore(':memory:', { bodyStates: true });
      try {
        const existing = readAll(plain);
        expect(existing.map((row) => [row.rowId, row.noteKey])).toEqual([
          [100, 'same-native-key'],
          [200, 'same-native-key'],
        ]);
        expect(readAll(withStates).filter((row) => row.noteKey === 'same-native-key')).toEqual(existing);
        expect(existing.map((row) => mapped(row).bodyStatus)).toEqual(['not-downloaded', 'not-downloaded']);
      } finally {
        plain.close();
        withStates.close();
      }
    });
  });
});
