/**
 * Historical import path for the Apple Mail backfill-window constants.
 * The values live in `backfillWindow.ts` (shared with iMessage and Gmail
 * since Inc 12); this file only re-exports them under the Inc 11 names.
 */
export {
  ALLOWED_BACKFILL_DAYS as ALLOWED_MAIL_BACKFILL_DAYS,
  DEFAULT_BACKFILL_DAYS as DEFAULT_MAIL_BACKFILL_DAYS,
  BACKFILL_WINDOW_OPTIONS as MAIL_BACKFILL_WINDOW_OPTIONS,
  type AllowedBackfillDays as AllowedMailBackfillDays,
} from './backfillWindow.js';
