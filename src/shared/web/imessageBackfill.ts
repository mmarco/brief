/**
 * Historical import path for the iMessage backfill-window constants.
 * The values live in `backfillWindow.ts` (shared with Apple Mail and Gmail
 * since Inc 12); this file only re-exports them.
 */
export {
  ALLOWED_BACKFILL_DAYS,
  DEFAULT_BACKFILL_DAYS,
  BACKFILL_WINDOW_OPTIONS,
  type AllowedBackfillDays,
} from './backfillWindow.js';
