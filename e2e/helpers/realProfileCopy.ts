/**
 * A consistent copy of the user's normal profile database for an opt-in real-copy check (qa-real-tool-ask,
 * qa-real-perf-navigation). The normal profile is opened read-only and copied with VACUUM INTO, which reads one
 * snapshot, so a running Brief-Dev's writes cannot restart it (unlike backup()). Only brief.db is copied: no
 * credential, token or helper store, so the copy cannot reach a provider account. The caller owns `dir` and deletes it.
 */
import Database from 'better-sqlite3';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const REAL_PROFILE_DB = join(homedir(), 'Library', 'Application Support', 'Brief', 'brief.db');

/** VACUUM INTO `<dir>/brief.db`; returns how long the copy took. */
export function vacuumCopyOfRealProfile(dir: string, source: string = REAL_PROFILE_DB): { copyMs: number } {
  const started = Date.now();
  const original = new Database(source, { readonly: true, fileMustExist: true });
  try {
    original.prepare('VACUUM INTO ?').run(join(dir, 'brief.db'));
  } finally {
    original.close();
  }
  return { copyMs: Date.now() - started };
}
