/** Validation adapters for the actual production source drivers and repositories. */
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { open } from '../../db';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import type { GogGmailClient } from '../../connectors/gmail/gog-client';
import { runGmailSource } from '../../main/gmailSourceDriver';
import { runAppleMailSource } from '../../main/appleMailSourceDriver';
import { verifyRun, type RunManifest } from './run';

function lanePaths(run: RunManifest, lane: 'gmail' | 'apple-mail') {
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
export async function gmailBaseline(run: RunManifest, client: GogGmailClient, mailbox: string, now: number) {
  const paths = lanePaths(run, 'gmail'),
    db = open(paths.db);
  try {
    const account = activateGmail(db, mailbox, 0);
    return await runGmailSource(db, client, account, {
      days: 365,
      now: () => now,
      workDomains: ['work.test'],
      signal: new AbortController().signal,
      filesRoot: paths.files,
    });
  } finally {
    db.close();
  }
}
export async function appleBaseline(run: RunManifest, indexPath: string, now: number) {
  verifyRun(run);
  const rel = relative(run.root, realpathSync(indexPath));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('fixture-index-outside-run');
  const paths = lanePaths(run, 'apple-mail'),
    db = open(paths.db);
  try {
    return await runAppleMailSource(db, {
      indexPath,
      activate: true,
      controlGeneration: 0,
      days: 365,
      now: () => now,
      workDomains: ['work.test'],
      signal: new AbortController().signal,
      filesRoot: paths.files,
    });
  } finally {
    db.close();
  }
}
