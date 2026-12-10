/**
 * The Apple Notes acquisition seam (add-browser-session-sources D14, task 11.1). `runAppleNotesSource` reads Apple
 * Notes only through `IcloudNotesReads`: the iCloud web app's CloudKit zone sync in the signed-in browser
 * (`createIcloudNotesBrowserClient`, browser/client.ts). It gives every change after a sync token, removals included.
 *
 * The value types are plain note facts, mapped to the existing `apple-notes` payload (browser/connector.ts), so the
 * payload, the repository and the projector do not change.
 */

/** 1 change of the Notes zone, as the iCloud zone sync gives it. */
export type IcloudNoteChange =
  | {
      kind: 'note';
      key: string;
      title: string | null;
      snippet: string | null;
      /** The gzip of the note's protobuf body, or null when the record has no body. */
      body: Buffer | null;
      /** The note is locked with a password: its body is not readable. */
      locked: boolean;
      folderKey: string | null;
      createdAt: number | null;
      modifiedAt: number | null;
      /** The note is in Recently Deleted (`Deleted` = 1). */
      deleted: boolean;
    }
  | { kind: 'folder'; key: string; name: string | null; parentKey: string | null }
  /** The zone sync's proof that a record no longer exists (a record with `deleted: true`). */
  | { kind: 'removed'; key: string }
  /** A record of another type (attachments, media, per-user state). */
  | { kind: 'other'; key: string }
  /**
   * A record that Brief could not read (make-source-imports-resilient 14.2): a per-record error, a record of another
   * form, or a body asset that iCloud did not give. `key` is null when the record has no usable name; `digest` is then
   * a digest of the raw record, the same each time iCloud sends the same record (review S5). `code` is an item code of
   * the shared table.
   */
  | { kind: 'unreadable'; key: string | null; code: string; digest?: string };

export interface IcloudNotesPage {
  changes: IcloudNoteChange[];
  /** The token after this page. */
  syncToken: string;
  /** More changes follow after `syncToken`. */
  moreComing: boolean;
}

export interface IcloudNotesReads {
  /** The signed-in Apple Account's address, lower case. */
  account(): Promise<string>;
  /**
   * The zone's changes after `syncToken` (null: every record). `expired` when the provider no longer knows the token:
   * the walk starts again from null.
   */
  changes(syncToken: string | null): Promise<IcloudNotesPage | { expired: true }>;
  /** The folders with these keys. A folder that does not exist is not in the answer. */
  folders(keys: readonly string[]): Promise<Array<Extract<IcloudNoteChange, { kind: 'folder' }>>>;
  /**
   * The records with these keys, by record lookup (make-source-imports-resilient D6): the retry unit of a set-aside
   * note. A key that iCloud does not find is not in the answer: absence is never evidence.
   */
  records(keys: readonly string[]): Promise<IcloudNoteChange[]>;
}
