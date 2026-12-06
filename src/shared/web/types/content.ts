/** Content sources, body states and index statistics. Part of the shared types (src/shared/web/types.ts re-exports every file here). */

/**
 * The source app a Content item — or, for `'apple-contacts'`, a Contact
 * record — came from. Property of Content/Contact records, never an
 * entity of its own. Adding a source = adding a connector = adding to
 * this enum.
 *
 * Some sources (`'apple-contacts'`) emit ONLY Contact records, never
 * Content. Those are excluded from `RowContentSource` below since they
 * never appear in a Content row list. If you add a source that emits
 * both, list it in both types.
 */
export type ContentSource =
  | 'gmail'
  | 'outlook'
  | 'outlook-mail'
  | 'imessage'
  | 'whatsapp'
  | 'slack'
  | 'teams'
  | 'apple-notes'
  | 'obsidian'
  | 'apple-mail'
  | 'apple-contacts' /** Contact-only source — no Content rows */
  | 'google-contacts' /** Contact-only source — no Content rows */
  | 'notion'
  | 'confluence'
  | 'dropbox'
  | 'onedrive'
  | 'google-calendar'
  | 'google-drive'
  | 'apple-calendar'
  | 'outlook-calendar'
  | 'meeting-transcript';

/**
 * Shape of a Content item. Same shape regardless of which connector
 * produced it. This is the universal record format — what every
 * connector emits and what the index stores.
 *
 * Required fields are minimal on purpose. Connectors fill in what they have.
 */
/**
 * Why a Content row's `bodyMd` is empty. Every source has a different way of
 * failing to hand over a body, and they all previously collapsed to `''`:
 *
 *   ok             body materialized normally
 *   source-empty   the source really has no body (a title-only note)
 *   not-downloaded iCloud/IMAP has not synced the body to this machine yet
 *   partial        body exists but is incomplete (`.partial.emlx`, a note
 *                  whose text lives in a table attachment we do not decode)
 *   encrypted      password-protected and undecryptable without the password
 *   failed         the decoder threw; see logs
 */
export type ContentBodyStatus = 'ok' | 'source-empty' | 'not-downloaded' | 'partial' | 'encrypted' | 'failed';

/**
 * A mail body prepared for the original view (native-email-rendering D2): a complete, sanitized document whose images
 * are `brief-email-image:` slots of `grant`, for the reader's script-free `srcdoc` frame only.
 */
/**
 * Where a prepared email holds a remote image's slot until the reader shows the image (native-email-rendering D4). A
 * frame that runs no script disables lazy loading (HTML's own privacy rule), so the reader, not the frame, sets `src`
 * on the images the email actually displays: a dark-mode or mobile-only copy is never requested.
 */
export const EMAIL_IMAGE_SLOT_ATTRIBUTE = 'data-brief-src';

export interface EmailOriginal {
  html: string;
  /** Released through releaseEmailOriginal when the email leaves the reader. */
  grant: string;
  /** The `name` the email's frame carries: main trusts only a frame with a live name (native-email-rendering D5). */
  frameName: string;
  /** Stored attachment IDs of the inline parts the email shows in place, so the media section does not repeat them (D12). */
  inlineAttachmentIds: string[];
}

/**
 * Snapshot of index row counts. Returned by main.getStats() and
 * rendered by the debug page. Lives in shared/ so the preload can
 * reference the type without pulling in the DB module.
 */
export interface IndexStats {
  contacts: number;
  contactIdentities: number;
  /** Live source records across every source. */
  sourceRecords: number;
  /** Live Apple and Google Calendar occurrences. */
  calendarOccurrences: number;
}
