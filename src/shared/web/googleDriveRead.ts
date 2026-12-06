/**
 * The outcome of an explicit read of a Drive file's text for Ask (complete-uat-ws05-search-drive D6, REV-17/18):
 * `complete` / `partial` stored the current text; every other outcome stored nothing and changed no lifecycle.
 */
export const DRIVE_READ_OUTCOMES = [
  'complete',
  'partial',
  'unsupported',
  'too-large',
  'changed',
  'account-changed',
  'not-current',
  'failed',
] as const;
export type DriveReadOutcome = (typeof DRIVE_READ_OUTCOMES)[number];
