import type { BrowserProvider } from '../../shared/web/browserSession';
import type { Db } from '../index';
import { stmt } from '../statements';

export interface RecordedIdentity {
  accountKey: string;
  label: string;
  tenant: string | null;
}

export interface SignedInRecord {
  identities: RecordedIdentity[];
  usable: boolean;
  recordedAt: number;
}

export function signedInRecord(db: Db, provider: BrowserProvider): SignedInRecord | null {
  const row = stmt(
    db,
    `
    SELECT identities_json, usable, recorded_at FROM browser_signed_in_records WHERE provider = ?
  `,
  ).get(provider) as { identities_json: string; usable: number; recorded_at: number } | undefined;
  if (!row) return null;
  return {
    identities: JSON.parse(row.identities_json) as RecordedIdentity[],
    usable: row.usable === 1,
    recordedAt: row.recorded_at,
  };
}

export function writeSignedInRecord(
  db: Db,
  provider: BrowserProvider,
  identities: readonly RecordedIdentity[],
  at: number,
): void {
  const stored = identities.map(({ accountKey, label, tenant }) => ({ accountKey, label, tenant }));
  stmt(
    db,
    `
    INSERT INTO browser_signed_in_records (provider, identities_json, usable, recorded_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(provider) DO UPDATE SET
      identities_json = excluded.identities_json, usable = 1, recorded_at = excluded.recorded_at
  `,
  ).run(provider, JSON.stringify(stored), at);
}

export function markSignedInRecordUnusable(db: Db, provider: BrowserProvider): void {
  stmt(db, 'UPDATE browser_signed_in_records SET usable = 0 WHERE provider = ?').run(provider);
}

export function deleteSignedInRecords(db: Db): void {
  stmt(db, 'DELETE FROM browser_signed_in_records').run();
}
