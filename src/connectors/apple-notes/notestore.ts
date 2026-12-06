/**
 * Read-only access to Apple Notes' NoteStore.sqlite.
 *
 *   ~/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite
 *                          │
 *                          ▼ better-sqlite3 (readonly: true)
 *                          │
 *                  ZICCLOUDSYNCINGOBJECT
 *                          │
 *                          ▼  one row = one note OR one folder OR ...
 *                          │
 *           listNotes()       listFolders()      latestModifiedAt()
 *              │
 *              ▼  LEFT JOIN ZICNOTEDATA ON Z_PK = n.ZNOTEDATA
 *           NoteRow.noteData (gzip+protobuf blob) ──▶ notedata.ts
 *
 * NoteStore is a Core Data SQLite database. The schema is reverse-engineered
 * (Apple does not publish it). Two reference projects map fields → meanings:
 *   - threeplanetssoftware/apple_cloud_notes_parser (Ruby)
 *   - RhetTbull/apple-notes-parser (Python)
 *
 * `ZICCLOUDSYNCINGOBJECT.ZSNIPPET` is Apple's own pre-rendered preview: one
 * line, capped at 255 chars. Inc 6 shipped it as the note BODY, which made
 * every note un-summarizable and all but unsearchable. It is now what it was
 * always meant to be — the `preview` — and the real body comes from the
 * `ZICNOTEDATA.ZDATA` blob this module now joins in. This module stays a
 * reader: it hands the raw blob out, `notedata.ts` decodes it.
 *
 * Time conversion: every timestamp in NoteStore is CFAbsoluteTime
 * (seconds since 2001-01-01 UTC). Convert via `coreDataToMs` from
 * `src/shared/node/time.ts`.
 *
 * IRON RULE: NoteStore.sqlite is opened READ-ONLY. Brief never writes
 * to the user's Notes database.
 */

import Database, { type Database as DbType } from 'better-sqlite3';
import { coreDataToMs } from '../../shared/node/time.js';

export interface NoteRow {
  /** Stable per-note id. ZICCLOUDSYNCINGOBJECT.ZIDENTIFIER. */
  id: string;
  title: string;
  /** Plain-text snippet pre-rendered by the Notes app. Preview, not body. */
  snippet: string;
  /** Display name of the containing folder ("Notes", "Recipes", ...). */
  folderName: string;
  createdAtMs: number;
  modifiedAtMs: number;
  pinned: boolean;
  /**
   * `ZICNOTEDATA.ZDATA` — the gzipped protobuf holding the actual note text.
   * Handed over raw; `decodeNoteRow` in notedata.ts is what turns it into a
   * body. NULL when iCloud has not downloaded this note's data to this
   * machine yet (or, rarely, when the note has no ZICNOTEDATA row at all).
   */
  noteData: Buffer | null;
  /**
   * `ZICNOTEDATA.ZCRYPTOINITIALIZATIONVECTOR` — non-null only for password-
   * protected notes, whose text is AES-encrypted and undecryptable without
   * the user's password. Presence alone is the signal; the bytes are unused.
   */
  cryptoIv: Buffer | null;
}

export interface FolderRow {
  id: string;
  name: string;
  parentId: string | null;
}

/**
 * Open the NoteStore SQLite database read-only.
 *
 * THIS IS LOAD-BEARING. The `readonly: true` flag prevents any accidental
 * mutation of the user's notes — even a spurious `BEGIN; ROLLBACK;` would
 * trip a CloudKit sync invariant. If you remove this flag, please delete
 * this entire connector first; we don't have permission to touch
 * NoteStore.sqlite for any reason.
 */
export type NoteStoreOpener = (path: string) => DbType;

export const defaultNoteStoreOpener: NoteStoreOpener = (path) =>
  new Database(path, { readonly: true, fileMustExist: true });

/**
 * List all non-trashed notes in the store. Optional `since` filter on
 * modifiedAtMs (caller passes the last-seen value for incremental
 * watch). Returns rows ordered by modifiedAtMs DESC so the freshest
 * notes land first.
 *
 * The query joins the synthetic note row to its folder row through
 * ZNOTE.ZFOLDER → ZICCLOUDSYNCINGOBJECT (the same table holds both
 * notes and folders, distinguished by ZICCLOUDSYNCINGOBJECT.Z_ENT), and
 * to its body blob through ZNOTEDATA → ZICNOTEDATA.Z_PK (a LEFT join: a
 * note whose data iCloud has not synced down still belongs in the list,
 * it just reports `not-downloaded` once decoded).
 *
 * Newer NoteStore schemas use `ZICNOTE.ZTITLE1` (notes) and
 * `ZICFOLDER.ZTITLE2` (folders). Keep the column names anchored to
 * what `apple_cloud_notes_parser` documents — those have been stable
 * across macOS 13/14/15 schemas.
 */
export function listNotes(db: DbType, opts: { since?: number; limit?: number } = {}): NoteRow[] {
  const since = opts.since ?? -Infinity;
  const limit = opts.limit ?? 100000;

  // Filter out trashed (ZMARKEDFORDELETION=1) and folder rows. Folders
  // live in the same table; we filter with a non-null ZTITLE1 (only notes
  // populate ZTITLE1, folders populate ZTITLE2).
  const rows = db
    .prepare<
      [],
      {
        id: string;
        ztitle1: string | null;
        zsnippet: string | null;
        folderName: string | null;
        zcreationdate1: number | null;
        zmodificationdate1: number | null;
        zispinned: number | null;
        zdata: Buffer | null;
        zcryptoiv: Buffer | null;
      }
    >(
      `
      SELECT
        n.ZIDENTIFIER         AS id,
        n.ZTITLE1             AS ztitle1,
        n.ZSNIPPET            AS zsnippet,
        f.ZTITLE2             AS folderName,
        n.ZCREATIONDATE1      AS zcreationdate1,
        n.ZMODIFICATIONDATE1  AS zmodificationdate1,
        n.ZISPINNED           AS zispinned,
        d.ZDATA                        AS zdata,
        d.ZCRYPTOINITIALIZATIONVECTOR  AS zcryptoiv
      FROM ZICCLOUDSYNCINGOBJECT n
      LEFT JOIN ZICCLOUDSYNCINGOBJECT f
        ON f.Z_PK = n.ZFOLDER
      LEFT JOIN ZICNOTEDATA d
        ON d.Z_PK = n.ZNOTEDATA
      WHERE n.ZTITLE1 IS NOT NULL
        AND COALESCE(n.ZMARKEDFORDELETION, 0) = 0
      ORDER BY n.ZMODIFICATIONDATE1 DESC
      `,
    )
    .all();

  const out: NoteRow[] = [];
  for (const r of rows) {
    if (!r.id) continue;
    const modifiedAtMs = coreDataToMs(r.zmodificationdate1 ?? 0);
    if (modifiedAtMs <= since) continue;
    out.push({
      id: r.id,
      title: r.ztitle1 ?? '',
      snippet: r.zsnippet ?? '',
      folderName: r.folderName ?? '',
      createdAtMs: coreDataToMs(r.zcreationdate1 ?? 0),
      modifiedAtMs,
      pinned: r.zispinned === 1,
      noteData: toBuffer(r.zdata),
      cryptoIv: toBuffer(r.zcryptoiv),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Normalize a SQLite BLOB column to a Buffer.
 *
 * better-sqlite3 hands blobs back as Buffer today, but the declared row type
 * is ours, not the driver's: a Uint8Array (a different driver, a fixture that
 * inserted one) would flow straight through to `gunzipSync` and fail there
 * instead of here. `Buffer.from(view)` copies; blobs are small and this runs
 * once per note.
 */
function toBuffer(value: Buffer | Uint8Array | null | undefined): Buffer | null {
  if (value === null || value === undefined) return null;
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

/**
 * List all folders. Folders live in the same ZICCLOUDSYNCINGOBJECT
 * table as notes; folder rows populate ZTITLE2.
 */
export function listFolders(db: DbType): FolderRow[] {
  const rows = db
    .prepare<
      [],
      {
        id: string;
        name: string | null;
        parentId: string | null;
      }
    >(
      `
      SELECT
        f.ZIDENTIFIER  AS id,
        f.ZTITLE2      AS name,
        p.ZIDENTIFIER  AS parentId
      FROM ZICCLOUDSYNCINGOBJECT f
      LEFT JOIN ZICCLOUDSYNCINGOBJECT p
        ON p.Z_PK = f.ZPARENT
      WHERE f.ZTITLE2 IS NOT NULL
      `,
    )
    .all();

  return rows.filter((r) => r.id).map((r) => ({ id: r.id, name: r.name ?? '', parentId: r.parentId ?? null }));
}

/**
 * Largest ZMODIFICATIONDATE1 in the store, converted to unix-ms.
 * Returns 0 when the store has no notes. The watch loop stores this
 * value and re-checks every 60s — when it advances, the connector
 * re-runs `listNotes({ since: previousValue })`.
 */
export function latestModifiedAt(db: DbType): number {
  const row = db
    .prepare<[], { v: number | null }>(
      `SELECT MAX(ZMODIFICATIONDATE1) AS v FROM ZICCLOUDSYNCINGOBJECT WHERE ZTITLE1 IS NOT NULL`,
    )
    .get();
  if (!row || row.v === null) return 0;
  return coreDataToMs(row.v);
}
