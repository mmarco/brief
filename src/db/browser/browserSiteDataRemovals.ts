/**
 * The durable journal of site-data removals (add-browser-session-sources D11). A row means that the removal of
 * that provider's cookies and site storage is pending. It completes at the next start if Brief stops first.
 */
import type { BrowserProvider } from '../../shared/web/browserSession';
import type { Db } from '../index';
import { stmt } from '../statements';
import { markSignedInRecordUnusable } from './browserSignedInRecords';

export function requestSiteDataRemoval(db: Db, provider: BrowserProvider, at: number): void {
  db.transaction(() => {
    stmt(db, 'INSERT OR IGNORE INTO browser_site_data_removals(provider, requested_at) VALUES (?, ?)').run(
      provider,
      at,
    );
    markSignedInRecordUnusable(db, provider);
  })();
}

export function pendingSiteDataRemovals(db: Db): Array<{ provider: BrowserProvider; requestedAt: number }> {
  return (
    stmt(
      db,
      'SELECT provider, requested_at FROM browser_site_data_removals ORDER BY requested_at, provider',
    ).all() as Array<{
      provider: BrowserProvider;
      requested_at: number;
    }>
  ).map((row) => ({ provider: row.provider, requestedAt: row.requested_at }));
}

export function completeSiteDataRemoval(db: Db, provider: BrowserProvider): void {
  stmt(db, 'DELETE FROM browser_site_data_removals WHERE provider = ?').run(provider);
}
