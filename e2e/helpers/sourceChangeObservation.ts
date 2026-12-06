import { expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Opt-in human changes only. The harness reads held facts and never edits a provider. */
export async function observeSourceChanges(
  read: () => Record<string, string>,
  refresh: () => Promise<void>,
): Promise<void> {
  const dir = process.env.BRIEF_SOURCE_OBSERVATION_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const baseline = read();
  const waitFor = async (phase: 'changed' | 'restored'): Promise<void> => {
    writeFileSync(join(dir, `${phase}.ready`), 'ready\n', { mode: 0o600 });
    console.log(`[qa-source-observation] baseline held; waiting for ${phase}`);
    await expect.poll(() => existsSync(join(dir, phase)), { timeout: 15 * 60_000, intervals: [1000] }).toBe(true);
    await refresh();
  };
  await waitFor('changed');
  const changed = read();
  for (const key of Object.keys(baseline))
    expect(changed[key], `${key} changed after acquisition`).not.toBe(baseline[key]);
  console.log('[qa-source-observation] changed facts acquired');
  await waitFor('restored');
  expect(read(), 'restored source facts match baseline').toEqual(baseline);
  console.log('[qa-source-observation] restored facts acquired');
}

export function contactGroupObservation(
  file: string,
  accountId: string,
  includeFavorites: boolean,
): Record<string, string> {
  const db = new Database(file, { readonly: true });
  try {
    return contactGroupSignatures(db, accountId, includeFavorites);
  } finally {
    db.close();
  }
}

export function gmailMuteObservation(file: string, accountId: string | null = null): Record<string, string> {
  const db = new Database(file, { readonly: true });
  try {
    return gmailMuteSignatures(db, accountId);
  } finally {
    db.close();
  }
}

function contactGroupSignatures(
  db: Database.Database,
  accountId: string,
  includeFavorites: boolean,
): Record<string, string> {
  const signatures: Record<string, string> = {};
  for (const favorite of includeFavorites ? [0, 1] : [0]) {
    const hash = createHash('sha256');
    for (const row of db
      .prepare(
        `SELECT m.native_group_id,m.native_contact_key FROM contact_imported_group_members m
        JOIN contact_imported_groups g ON g.account_id=m.account_id AND g.native_group_id=m.native_group_id
        WHERE m.account_id=? AND g.is_favorite=? ORDER BY m.native_group_id,m.native_contact_key`,
      )
      .iterate(accountId, favorite))
      hash.update(JSON.stringify(row)).update('\n');
    signatures[favorite ? 'favorites' : 'memberships'] = hash.digest('hex');
  }
  return signatures;
}

function gmailMuteSignatures(db: Database.Database, accountId: string | null): Record<string, string> {
  const hash = createHash('sha256');
  for (const row of db
    .prepare(
      'SELECT account_id,native_thread_id FROM gmail_muted_threads WHERE (? IS NULL OR account_id=?) ORDER BY account_id,native_thread_id',
    )
    .iterate(accountId, accountId))
    hash.update(JSON.stringify(row)).update('\n');
  return { mutedThreads: hash.digest('hex') };
}

export interface SourceChangeEvidence {
  signatures: Record<string, string>;
  complete: boolean;
}

/** Read feature facts and their current-generation complete-set witness in one SQLite snapshot. */
export function sourceChangeEvidence(
  file: string,
  source: 'google-contacts' | 'gmail',
  accountId: string,
): SourceChangeEvidence {
  const db = new Database(file, { readonly: true });
  try {
    return db
      .transaction(() => {
        const state =
          source === 'google-contacts'
            ? db
                .prepare(
                  `SELECT 1 FROM contact_imported_group_state s
                 JOIN source_connections c ON c.account_id=s.account_id
                 JOIN source_accounts a ON a.id=s.account_id
                 WHERE s.account_id=? AND a.source='google-contacts' AND c.enabled=1 AND c.phase='idle'
                   AND s.complete=1 AND s.generation=CAST(c.generation AS TEXT)
                   AND NOT EXISTS (
                     SELECT 1 FROM contact_imported_groups g
                     WHERE g.account_id=s.account_id AND g.complete=0
                   )`,
                )
                .get(accountId)
            : db
                .prepare(
                  `SELECT 1 FROM gmail_mute_state s
                 JOIN source_connections c ON c.account_id=s.account_id
                 JOIN source_accounts a ON a.id=s.account_id
                 WHERE s.account_id=? AND a.source='gmail' AND c.enabled=1
                   AND c.phase NOT IN ('deleting','disconnecting')
                   AND s.generation=CAST(c.generation AS TEXT)`,
                )
                .get(accountId);
        return {
          signatures:
            source === 'google-contacts'
              ? contactGroupSignatures(db, accountId, true)
              : gmailMuteSignatures(db, accountId),
          complete: Boolean(state),
        };
      })
      .deferred();
  } finally {
    db.close();
  }
}

export function observationMatches(
  evidence: SourceChangeEvidence,
  baseline: Record<string, string>,
  phase: 'changed' | 'restored',
): boolean {
  if (!evidence.complete) return false;
  const keys = Object.keys(baseline);
  if (
    keys.length === 0 ||
    keys.length !== Object.keys(evidence.signatures).length ||
    !keys.every((key) => Object.prototype.hasOwnProperty.call(evidence.signatures, key))
  )
    return false;
  return keys.every((key) =>
    phase === 'changed' ? evidence.signatures[key] !== baseline[key] : evidence.signatures[key] === baseline[key],
  );
}
