/**
 * The Content records that the app shows, by source kind (add-personal-test-profiles design D9 and D10).
 *
 * `rowsBySourceKind` of the manifest counts every registry row of `source_records`. The app does not show all of
 * them: a tombstone of an account Delete or a purge stays hidden, and some source kinds keep records that are not
 * Content (a Slack member profile). So the freeze also records `contentBySourceKind`: the app's own Content summaries
 * (src/db/source/sourceInspection.ts `inspectionSummaries`) added up by `contentCountsOf`. The smoke spec adds up the
 * summaries of the running app with the same function and compares the two. In the same way the freeze records
 * `inboxBySourceKind`: the rows of the app's Inbox feed (src/db/inbox/inboxFeed.ts `listInboxFeed`) by source kind.
 *
 * This module imports no database code: the Playwright spec loads it.
 */
import type { InspectionSummary } from '../../src/shared/web/sourceInspection';

export const MISSING_CONTENT_COUNTS_MESSAGE =
  'The fixture manifest has no contentBySourceKind or inboxBySourceKind: an earlier version of the routine built it. ' +
  'Run npm run test:personal:setup to build the fixture again.';

/** The count fields of a fixture manifest (freeze.ts FixtureManifest); a manifest of format 1 has neither. */
export interface CountsManifest {
  contentBySourceKind?: Record<string, number>;
  inboxBySourceKind?: Record<string, number>;
}

/**
 * The records of each source kind that the summaries show: the current records, the records retained Deleted at
 * source and the records without a date, of every account. A source kind with no records is left out.
 */
export function contentCountsOf(summaries: readonly InspectionSummary[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of summaries) {
    if (!row.accountId) continue;
    const records = row.count + (row.deletedAtSourceCount ?? 0) + (row.excludedUnknownDateCount ?? 0);
    if (records > 0) counts[row.source] = (counts[row.source] ?? 0) + records;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** The number of Inbox feed rows of each source kind, from the source kind of each row. */
export function inboxCountsOf(sources: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const source of [...sources].sort()) counts[source] = (counts[source] ?? 0) + 1;
  return counts;
}

/** The `contentBySourceKind` of a manifest; a manifest without it stops with a message that names the setup routine. */
export function manifestContentCounts(manifest: CountsManifest): Record<string, number> {
  if (!manifest.contentBySourceKind) throw new Error(MISSING_CONTENT_COUNTS_MESSAGE);
  return manifest.contentBySourceKind;
}

/** The `inboxBySourceKind` of a manifest; a manifest without it stops with a message that names the setup routine. */
export function manifestInboxCounts(manifest: CountsManifest): Record<string, number> {
  if (!manifest.inboxBySourceKind) throw new Error(MISSING_CONTENT_COUNTS_MESSAGE);
  return manifest.inboxBySourceKind;
}
