#!/usr/bin/env node
/** Prepare a private, owned P0 profile from the user's real Brief data. */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const source = join(homedir(), 'Library', 'Application Support', 'Brief');
const sourceDb = join(source, 'brief.db');
const timeoutMs = 120_000;
const sourceStats = () => {
  const db = statSync(sourceDb);
  return { size: db.size, mtimeMs: db.mtimeMs, ino: db.ino };
};
const before = sourceStats();
// An immutable read may not ignore a live WAL. Require a quiet, checkpointed
// source and fail closed if ingestion starts during this snapshot.
if (existsSync(`${sourceDb}-wal`) || existsSync(`${sourceDb}-shm`)) {
  throw new Error(
    'Normal profile has WAL/SHM files; close the normal app or arrange a quiet window before snapshotting',
  );
}
const dir = mkdtempSync(join(tmpdir(), 'brief-manuscript-p0-'));
const destination = join(dir, 'brief.db');
const sqlPath = destination.replaceAll("'", "''");
const uri = `${pathToFileURL(sourceDb).href}?mode=ro&immutable=1`;
const started = Date.now();
const vacuum = spawnSync('sqlite3', [uri, `VACUUM INTO '${sqlPath}'`], { encoding: 'utf8', timeout: timeoutMs });
if (vacuum.error || vacuum.status !== 0) {
  throw new Error(
    `VACUUM INTO failed after ${Date.now() - started} ms; owned directory retained at ${dir}: ${vacuum.error?.message ?? vacuum.stderr.trim()}`,
  );
}
const after = sourceStats();
if (
  JSON.stringify(before) !== JSON.stringify(after) ||
  existsSync(`${sourceDb}-wal`) ||
  existsSync(`${sourceDb}-shm`)
) {
  throw new Error(`Normal profile changed while snapshotting; discard owned directory ${dir}`);
}
const check = spawnSync('sqlite3', ['-readonly', destination, 'PRAGMA quick_check; PRAGMA foreign_key_check;'], {
  encoding: 'utf8',
  timeout: timeoutMs,
});
if (check.error || check.status !== 0 || check.stdout.trim() !== 'ok') {
  throw new Error(
    `Snapshot consistency check failed; owned directory retained at ${dir}: ${check.error?.message ?? check.stdout.trim()}`,
  );
}
const copied = new Database(destination, { readonly: true, fileMustExist: true });
const schema = copied.prepare('SELECT max(version) AS version FROM schema_migrations').get().version;
const records = copied
  .prepare('SELECT kind, state, count(*) AS count FROM source_records GROUP BY kind, state ORDER BY kind, state')
  .all();
const accounts = copied
  .prepare('SELECT source AS kind, count(*) AS count FROM source_accounts GROUP BY source ORDER BY source')
  .all();
const contacts = copied.prepare('SELECT count(*) AS count FROM contacts').get().count;
const chats = copied.prepare('SELECT count(*) AS count FROM chats').get().count;
copied.close();

const prefs = join(source, 'preferences.json');
if (existsSync(prefs)) cpSync(prefs, join(dir, 'preferences.json'), { errorOnExist: true });
const files = join(source, 'source-files');
let assetRootCopied = false;
if (existsSync(files)) {
  if (lstatSync(files).isSymbolicLink())
    throw new Error(`Source file root is a symlink; owned directory retained at ${dir}`);
  const copiedFiles = spawnSync('/bin/cp', ['-R', files, join(dir, 'source-files')], {
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  if (copiedFiles.error || copiedFiles.status !== 0)
    throw new Error(
      `Private asset copy failed; owned directory retained at ${dir}: ${copiedFiles.error?.message ?? copiedFiles.stderr.trim()}`,
    );
  assetRootCopied = true;
}
const assetSources = assetRootCopied
  ? readdirSync(join(dir, 'source-files'))
      .filter((name) => !name.startsWith('.'))
      .sort()
  : [];
const summary = {
  createdAt: new Date().toISOString(),
  sourceDbBytes: before.size,
  snapshotMs: Date.now() - started,
  snapshotDbBytes: statSync(destination).size,
  schema,
  records,
  accounts,
  contacts,
  chats,
  sourceStatsUnchanged: true,
  quickCheck: 'ok',
  foreignKeyViolations: 0,
  assetRootCopied,
  assetSources,
};
writeFileSync(join(dir, 'snapshot-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ profile: dir, ...summary }));
