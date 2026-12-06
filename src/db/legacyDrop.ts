/**
 * The guard in front of migration 035 (design.md Decision 8): the legacy
 * tables may only be dropped from a profile whose legacy data was already
 * cleaned, or that never had any. Read-only; missing tables count as empty.
 */
import type Database from 'better-sqlite3';

/** Tables whose rows mean the profile still holds un-cleaned legacy data. */
export const LEGACY_DATA_TABLES = [
  'content',
  'topics',
  'groups',
  'briefs',
  'brief_jobs',
  'contact_identifiers',
] as const;

/** The profile holds legacy rows and no completed legacy-cleanup marker. Nothing was changed. */
export class LegacyProfileNotCleanedError extends Error {
  constructor(readonly tables: readonly string[]) {
    super(
      `This Brief profile still holds data in the retired legacy format (${tables.join(', ')}) ` +
        'and was never cleaned, so this version cannot upgrade it. Nothing was changed.',
    );
    this.name = 'LegacyProfileNotCleanedError';
  }
}

export function legacyDropPrecheck(db: Database.Database): void {
  const exists = (table: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  // Table names come from the constant above, never from input.
  const holding = LEGACY_DATA_TABLES.filter((t) => exists(t) && !!db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get());
  if (holding.length === 0) return;
  const cleaned =
    exists('legacy_cleanup_state') &&
    !!db.prepare("SELECT 1 FROM legacy_cleanup_state WHERE phase IN ('db-cleared','complete')").get();
  if (!cleaned) throw new LegacyProfileNotCleanedError(holding);
}
