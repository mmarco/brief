/** Validation adapter for the actual production Gmail source driver and repository. */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { open } from '../../db';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import type { GmailSourceClient } from '../../connectors/gmail/source-client';
import { runGmailSource } from '../../main/gmailSourceDriver';
import { verifyRun, type RunManifest } from './run';

function lanePaths(run: RunManifest, lane: 'gmail') {
  verifyRun(run);
  const root = join(run.root, lane);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (realpathSync(root) !== root) throw new Error('symlink-lane');
  for (const leaf of ['source.db', 'source.db-wal', 'source.db-shm', 'files']) {
    const path = join(root, leaf);
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error('symlink-lane-output');
  }
  return { db: join(root, 'source.db'), files: join(root, 'files') };
}
export async function gmailBaseline(run: RunManifest, client: GmailSourceClient, mailbox: string, now: number) {
  const paths = lanePaths(run, 'gmail'),
    db = open(paths.db);
  try {
    const account = activateGmail(db, mailbox, 0);
    const result = await runGmailSource(db, client, account, {
      days: 365,
      now: () => now,
      workDomains: ['work.test'],
      signal: new AbortController().signal,
      filesRoot: paths.files,
    });
    // The driver sets aside a message it cannot read and goes on. A baseline with a message missing is not a
    // baseline: report the first reason as an acquisition error.
    const aside = db
      .prepare(
        'SELECT reason_code AS reason FROM source_set_aside_items WHERE account_id = ? ORDER BY reason_code LIMIT 1',
      )
      .get(account.id) as { reason: string } | undefined;
    if (aside) throw new Error(aside.reason);
    return result;
  } finally {
    db.close();
  }
}
