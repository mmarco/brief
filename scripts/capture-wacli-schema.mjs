#!/usr/bin/env node
/**
 * Capture the wacli.db schema the pinned wacli produces (add-whatsapp-source).
 *
 *   node scripts/capture-wacli-schema.mjs --helper-source /path/to/reviewed/wacli
 *
 * Runs the installed binary's offline auth status against a throwaway store
 * with HOME pointed inside it. That creates the base mirror without pairing.
 * A temporary Go harness compiled from an archive of the reviewed helper
 * commit calls briefops.Open on that noncredential mirror to add the extension.
 * The unpaired binary cannot initialize it: status is read-only, while
 * execute requires linked auth before opening the ledger.
 *
 * Writes, deterministically (re-running on the same wacli gives no diff):
 *   seeds/wacli-fixture/schema.sql
 *     Every CREATE statement in sqlite_master order (FTS5 shadow tables
 *     left out: CREATE VIRTUAL TABLE makes them) plus both migration rows.
 *     Base schema is binary-captured; extension is source-validated.
 *   src/connectors/whatsapp/__fixtures__/schema-shapes.json
 *     The version and each table's columns; no data. A contract test checks
 *     the reader's required columns against it.
 *
 * Run after bumping wacli.lock.json and installing its binary. Then check
 * both schema constants in src/connectors/whatsapp/schema.ts.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const Database = createRequire(import.meta.url)('better-sqlite3');
const binary = process.env.BRIEF_WACLI_BINARY ?? join(root, 'resources', 'wacli', 'wacli');
const lock = JSON.parse(readFileSync(join(root, 'wacli.lock.json'), 'utf8'));
const helperFlag = process.argv.indexOf('--helper-source');
if (helperFlag < 0 || helperFlag !== process.argv.length - 2 || !lock.sourceCommit) {
  console.error('[capture-wacli-schema] pass --helper-source with a lock-pinned reviewed helper checkout');
  process.exit(1);
}
const helperSource = resolve(process.argv[helperFlag + 1]);

const work = mkdtempSync(join(tmpdir(), 'wacli-schema-'));
let failure;
let summary;
try {
  const head = spawnSync('git', ['-C', helperSource, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0 || head.stdout.trim() !== lock.sourceCommit) {
    throw new Error('[capture-wacli-schema] helper checkout HEAD must match lock.sourceCommit');
  }
  const store = join(work, 'store');
  const home = join(work, 'home');
  mkdirSync(home, { recursive: true });
  const env = { PATH: '/usr/bin:/bin', HOME: home, WACLI_STORE_DIR: store, NO_COLOR: '1' };
  const run = spawnSync(binary, ['--store', store, '--json', 'auth', 'status'], { env, encoding: 'utf8' });
  if (run.status !== 0) {
    throw new Error(
      `[capture-wacli-schema] wacli exited ${run.status}; is resources/wacli/wacli installed (npm run install:wacli)?`,
    );
  }
  const archive = spawnSync('git', ['-C', helperSource, 'archive', '--format=tar', lock.sourceCommit], {
    maxBuffer: 100 * 1024 * 1024,
  });
  const reviewedSource = join(work, 'reviewed-helper');
  mkdirSync(reviewedSource);
  const unpacked = spawnSync('tar', ['-xf', '-', '-C', reviewedSource], { input: archive.stdout });
  if (archive.status !== 0 || unpacked.status !== 0) {
    throw new Error('[capture-wacli-schema] could not unpack exact reviewed helper source');
  }
  const harnessDir = join(reviewedSource, 'cmd', 'brief-schema-capture');
  mkdirSync(harnessDir);
  writeFileSync(
    join(harnessDir, 'main.go'),
    `package main
import (
  "log"
  "os"
  "github.com/openclaw/wacli/internal/briefops"
)
func main() {
  ledger, err := briefops.Open(os.Args[1])
  if err != nil { log.Fatal(err) }
  if err := ledger.Close(); err != nil { log.Fatal(err) }
}
`,
  );
  const goEnv = (name) => spawnSync('go', ['env', name], { encoding: 'utf8' }).stdout.trim();
  const initialized = spawnSync('go', ['run', './cmd/brief-schema-capture', join(store, 'wacli.db')], {
    cwd: reviewedSource,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      WACLI_STORE_DIR: store,
      GOCACHE: goEnv('GOCACHE'),
      GOMODCACHE: goEnv('GOMODCACHE'),
      GOPROXY: 'off',
      GOSUMDB: 'off',
      GOWORK: 'off',
      GOMAXPROCS: '2',
    },
    encoding: 'utf8',
    timeout: 180_000,
  });
  if (initialized.status !== 0) {
    throw new Error('[capture-wacli-schema] reviewed helper source could not initialize the Brief extension');
  }
  const db = new Database(join(store, 'wacli.db'), { readonly: true, fileMustExist: true });
  const objects = db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
    )
    .all();
  const virtual = objects.filter((o) => o.type === 'table' && /^CREATE VIRTUAL TABLE/i.test(o.sql)).map((o) => o.name);
  const shadow = (name) => virtual.some((v) => name.startsWith(`${v}_`));
  const statements = objects.filter((o) => (!shadow(o.name) && !shadow(o.tbl_name)) || virtual.includes(o.name));
  const migrations = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all();
  const version = Math.max(...migrations.map((m) => m.version));
  const briefMigrations = db.prepare('SELECT version FROM brief_schema_migrations ORDER BY version').all();
  const briefSchemaVersion = Math.max(...briefMigrations.map((m) => m.version));
  const tables = {};
  for (const o of statements) {
    if (o.type !== 'table' || virtual.includes(o.name)) continue;
    tables[o.name] = db
      .prepare(`PRAGMA table_info(${JSON.stringify(o.name)})`)
      .all()
      .map((c) => ({ name: c.name, type: c.type, notnull: c.notnull === 1, pk: c.pk > 0 }));
  }
  db.close();
  const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const sql = [
    `-- wacli.db base schema captured from installed wacli ${lock.version} (schema version ${version}).`,
    `-- Brief extension ${briefSchemaVersion} source-validated at ${lock.sourceCommit}; unpaired binary cannot initialize it.`,
    '-- Generated by scripts/capture-wacli-schema.mjs; do not edit by hand.',
    '-- The fixture stub (seeds/wacli-fixture/wacli-stub.mjs) builds its store from this file.',
    ...statements.map((o) => `${o.sql.trim()};`),
    ...migrations.map(
      (m) => `INSERT INTO schema_migrations(version, name, applied_at) VALUES(${m.version}, ${quote(m.name)}, 0);`,
    ),
    ...briefMigrations.map((m) => `INSERT INTO brief_schema_migrations(version) VALUES(${m.version});`),
    '',
  ].join('\n');
  writeFileSync(join(root, 'seeds', 'wacli-fixture', 'schema.sql'), sql);
  writeFileSync(
    join(root, 'src', 'connectors', 'whatsapp', '__fixtures__', 'schema-shapes.json'),
    `${JSON.stringify({ wacli: lock.version, schemaVersion: version, briefSchemaVersion, briefSchemaSourceCommit: lock.sourceCommit, tables }, null, 2)}\n`,
  );
  summary = `[capture-wacli-schema] wacli ${lock.version}: base schema ${version}, source-validated Brief extension ${briefSchemaVersion}, ${Object.keys(tables).length} tables.`;
} catch (error) {
  failure = error;
} finally {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    failure ??= new Error('[capture-wacli-schema] could not clean temporary scratch');
  }
}
if (failure) {
  console.error(
    failure instanceof Error && failure.message.startsWith('[capture-wacli-schema]')
      ? failure.message
      : '[capture-wacli-schema] capture failed',
  );
  process.exitCode = 1;
} else {
  console.log(summary);
}
