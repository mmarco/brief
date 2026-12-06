/**
 * Shared backfill-window constants for every connector that lets the user
 * pick how far back the first import reaches (iMessage D5, Apple Mail D3,
 * Gmail D5). The renderer's dropdown and each connector's config validator
 * derive from this one file so the lists cannot drift.
 *
 * Pure constants — renderer-safe (no node:fs, no Electron imports).
 *
 * `imessageBackfill.ts` and `appleMailBackfill.ts` re-export these under
 * their historical names so existing import sites keep compiling; new code
 * should import from here.
 */

export const ALLOWED_BACKFILL_DAYS = [90, 180, 365, 730] as const;
export type AllowedBackfillDays = (typeof ALLOWED_BACKFILL_DAYS)[number];
export const DEFAULT_BACKFILL_DAYS: AllowedBackfillDays = 365;

export const BACKFILL_WINDOW_OPTIONS: ReadonlyArray<{
  label: string;
  days: AllowedBackfillDays;
}> = [
  { label: '3 months', days: 90 },
  { label: '6 months', days: 180 },
  { label: '12 months', days: 365 },
  { label: '24 months', days: 730 },
];
