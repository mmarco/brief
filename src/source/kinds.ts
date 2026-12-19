/**
 * The registry of source kinds. `contract.ts` re-exports it; it lives here so
 * the per-kind payload modules (`payloads/`) can name a kind without
 * importing the contract that dispatches to them.
 */
/** Must list exactly the rows of the `source_kinds` table (migration 017); a test pins it. */
export const SOURCE_KINDS = [
  'gmail',
  'apple-mail',
  'imessage',
  'apple-notes',
  'apple-calendar',
  'apple-contacts',
  'google-calendar',
  'google-contacts',
  'google-drive',
  'whatsapp',
  'obsidian',
  'slack',
  'outlook-mail',
  'teams',
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
