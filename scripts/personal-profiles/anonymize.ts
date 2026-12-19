/**
 * The anonymize step of the personal test profiles (add-personal-test-profiles design D5 to D7). It works in place on
 * a sampled COPY of a profile (sample.ts made it) and never on a source profile.
 *
 * 1. It stops before any change when a column has no class (columnClasses.ts).
 * 2. It empties the derived tables (the rules of sampleRules.ts empty the search index and the vector table), then
 *    stores the file index policy "off" (fileIndexOff.ts).
 * 3. Table by table, in name order and in one transaction per table, it gives each column its class: keep, time,
 *    pseudonym (pseudonym.ts), text (shapeText.ts) or drop. Rows are read in pages of PAGE_ROWS by rowid or primary
 *    key, so a table is never in memory. A table whose primary key or unique index has a rewritten column is copied to
 *    a temporary table and written back, so a new key never meets an old key; a text value that meets a key of another
 *    row is written again with another variant of the text rule. Two rows whose keys become one (case variants of one
 *    address) are kept once; the report counts them.
 * 4. It replaces each file of the data folders with a generated file (files.ts), at the path that the path rule gives
 *    (the same rule as the path columns), and writes the new size and digest into the rows that name the file.
 * 5. It runs VACUUM, so deleted and rewritten rows leave no bytes in free pages, and removes the log files.
 * The app's own triggers, foreign-key actions and CHECK constraints stay off during the rewrite and come back after it.
 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { RECORD_FILE_OWNERS } from '../../src/db/source/sourceRecordFiles';
import { loadSqliteVec } from '../../src/main/sqliteVecExtension';
import type { Db } from '../../src/db/index';
import {
  assertColumnClasses,
  isDerivedTable,
  resolveColumn,
  schemaTables,
  type ColumnClass,
  type ColumnRule,
} from './columnClasses';
import { DATABASE_FILE } from './copy';
import { writeFileIndexOff } from './fileIndexOff';
import { generateFile } from './files';
import { Pseudonymizer, looksLikeAddress } from './pseudonym';
import { sampleRuleMap } from './sample';
import { TextShaper } from './shapeText';

/** Rows read and written per page. */
export const PAGE_ROWS = 500;
/** Variants of the text rule that a row tries when its new key meets another row's key. */
const KEY_VARIANTS = 8;

export interface AnonymizeOptions {
  /** The secret of design D5 (`personal/key`). */
  key: Buffer;
  /** The region of phone numbers without a country code; default US. */
  region?: string;
  say?: (line: string) => void;
}

export interface AnonymizeReport {
  /** Tables that had a column to rewrite. */
  tables: number;
  /** Rows read and rewritten. */
  rows: number;
  /** Columns by class, over the tables of the database. */
  columns: Record<ColumnClass, number>;
  /** Derived tables that the step emptied. */
  emptied: string[];
  /** Rows kept once because two source rows got one key, by table. */
  merged: Record<string, number>;
  /** Files replaced by generated files; files removed (previews). */
  files: { generated: number; removed: number };
}

const q = (name: string): string => `"${name.replace(/"/g, '""')}"`;

interface Column {
  name: string;
  type: string;
  notnull: number;
  dflt: string | null;
  pk: number;
  hidden: number;
}

interface Plan {
  table: string;
  withoutRowid: boolean;
  columns: Column[];
  rules: Map<string, ColumnRule>;
  /** Columns whose value changes. */
  rewritten: Column[];
  /** True when a rewritten column is part of the primary key or a unique index. */
  keyed: boolean;
}

type Value = string | number | bigint | Buffer | null;

function tableTypes(db: Db): Map<string, { type: string; wr: number }> {
  return new Map(
    (
      db.prepare("SELECT name, type, wr FROM pragma_table_list WHERE schema='main'").all() as Array<{
        name: string;
        type: string;
        wr: number;
      }>
    ).map((row) => [row.name, { type: row.type, wr: row.wr }]),
  );
}

function keyColumns(db: Db, table: string, columns: readonly Column[]): Set<string> {
  const out = new Set(columns.filter((c) => c.pk > 0).map((c) => c.name));
  for (const index of db.prepare('SELECT name, "unique" AS u FROM pragma_index_list(?)').all(table) as Array<{
    name: string;
    u: number;
  }>)
    if (index.u === 1)
      for (const { name } of db.prepare('SELECT name FROM pragma_index_info(?)').all(index.name) as Array<{
        name: string | null;
      }>)
        if (name) out.add(name);
  return out;
}

function planTable(db: Db, table: string, withoutRowid: boolean): Plan {
  const columns = (
    db
      .prepare('SELECT name, type, "notnull", dflt_value AS dflt, pk, hidden FROM pragma_table_xinfo(?)')
      .all(table) as Column[]
  ).filter((c) => c.hidden === 0);
  const rules = new Map(columns.map((c) => [c.name, resolveColumn(table, c.name)!]));
  const rewritten = columns.filter((c) => rules.get(c.name)!.class !== 'keep');
  const keys = keyColumns(db, table, columns);
  return { table, withoutRowid, columns, rules, rewritten, keyed: rewritten.some((c) => keys.has(c.name)) };
}

/** The value of a dropped column: NULL, else its default, else '' or 0. */
function dropped(column: Column): Value {
  if (column.notnull === 0) return null;
  const dflt = column.dflt?.trim();
  if (dflt !== undefined) {
    if (/^'.*'$/s.test(dflt)) return dflt.slice(1, -1).replace(/''/g, "'");
    if (/^-?\d+(\.\d+)?$/.test(dflt)) return Number(dflt);
  }
  return /INT|REAL|NUM/i.test(column.type) ? 0 : '';
}

/** The rewrite of one database: the pseudonyms, the text rules and Brief's own ids. */
export class Rewriter {
  readonly pseudonyms: Pseudonymizer;
  readonly shaper: TextShaper;
  private readonly isId: Database.Statement;

  constructor(
    private readonly db: Db,
    options: AnonymizeOptions,
  ) {
    this.pseudonyms = new Pseudonymizer(options.key, { region: options.region ?? 'US' });
    db.exec('DROP TABLE IF EXISTS temp.anon_ids; CREATE TEMP TABLE anon_ids(id TEXT PRIMARY KEY) WITHOUT ROWID;');
    this.isId = db.prepare('SELECT 1 FROM temp.anon_ids WHERE id=?');
    this.shaper = new TextShaper(this.pseudonyms, {
      keepId: (value) => value.length <= 100 && this.isId.get(value) !== undefined,
    });
  }

  /** Brief's own ids: the values of the kept id columns. JSON values and path parts that equal one stay. */
  collectIds(plans: readonly Plan[]): void {
    for (const plan of plans)
      for (const column of plan.columns)
        if (
          plan.rules.get(column.name)!.class === 'keep' &&
          /^(id|local_id|storage_key|operation_id|connection_operation_id)$/.test(column.name)
        )
          this.db
            .prepare(
              `INSERT OR IGNORE INTO temp.anon_ids(id) SELECT DISTINCT ${q(column.name)} FROM ${q(plan.table)}
               WHERE typeof(${q(column.name)})='text' AND length(${q(column.name)})<=100`,
            )
            .run();
  }

  private time(value: Value): Value {
    if (typeof value === 'bigint') {
      const size = value < 0n ? -value : value;
      if (size >= 100_000_000_000_000_000n) return value + BigInt(this.pseudonyms.time.offsetMs) * 1_000_000n;
      return BigInt(this.pseudonyms.time.number(Number(value)));
    }
    if (typeof value === 'number') return this.pseudonyms.time.number(value);
    if (typeof value === 'string') return this.pseudonyms.time.text(value) ?? this.pseudonyms.value('opaque', value);
    return value;
  }

  /** The new value of one column of one row. */
  value(plan: Plan, column: Column, row: Record<string, Value>, variant: number): Value {
    const rule = plan.rules.get(column.name)!;
    const value = row[column.name] ?? null;
    if (rule.class === 'keep' || value === null) return value;
    if (rule.class === 'drop') return dropped(column);
    if (rule.class === 'time') return this.time(value);
    if (Buffer.isBuffer(value)) return Buffer.alloc(value.length);
    const text = String(value);
    if (rule.class === 'pseudonym') {
      if (rule.kind) return this.pseudonyms.value(rule.kind, text);
      const kind = row[rule.refColumn!];
      return this.pseudonyms.identity(typeof kind === 'string' ? kind : null, text);
    }
    if (rule.format) return this.shaper.format(text, rule.format, variant);
    const format = row[rule.refColumn!];
    return this.shaper.body(text, typeof format === 'string' ? format : null, variant);
  }
}

/**
 * Reads a table in pages: by rowid, or by primary key for a table without rowid. `extra` names more columns to read
 * (the original rowid of a copy).
 */
function* pages(
  db: Db,
  from: string,
  plan: Plan,
  useRowid: boolean,
  extra = '',
): Generator<Array<Record<string, Value>>> {
  const names = `${extra}${plan.columns.map((c) => q(c.name)).join(',')}`;
  const pk = plan.columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
  if (useRowid) {
    const read = db
      .prepare(`SELECT rowid AS __page, ${names} FROM ${from} WHERE rowid>? ORDER BY rowid LIMIT ${PAGE_ROWS}`)
      .safeIntegers(true);
    let last: bigint = -(2n ** 63n);
    for (;;) {
      const rows = read.all(last) as Array<Record<string, Value>>;
      if (rows.length === 0) return;
      last = rows[rows.length - 1]!.__page as bigint;
      yield rows;
    }
  }
  const keys = pk.map((c) => q(c.name)).join(',');
  const first = db.prepare(`SELECT ${names} FROM ${from} ORDER BY ${keys} LIMIT ${PAGE_ROWS}`).safeIntegers(true);
  const next = db
    .prepare(
      `SELECT ${names} FROM ${from} WHERE (${keys})>(${pk.map(() => '?').join(',')}) ORDER BY ${keys} LIMIT ${PAGE_ROWS}`,
    )
    .safeIntegers(true);
  let rows = first.all() as Array<Record<string, Value>>;
  while (rows.length > 0) {
    yield rows;
    const last = rows[rows.length - 1]!;
    rows = next.all(...pk.map((c) => last[c.name])) as Array<Record<string, Value>>;
  }
}

function isKeyConflict(error: unknown): boolean {
  const code = (error as { code?: string }).code ?? '';
  return code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/** Rewrites one table in place (no rewritten key column). Returns the rows read. */
function rewriteInPlace(db: Db, rewriter: Rewriter, plan: Plan): number {
  const set = plan.rewritten.map((c) => `${q(c.name)}=?`).join(',');
  const pk = plan.columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
  const where = plan.withoutRowid ? pk.map((c) => `${q(c.name)}=?`).join(' AND ') : 'rowid=?';
  const update = db.prepare(`UPDATE ${q(plan.table)} SET ${set} WHERE ${where}`);
  let rows = 0;
  for (const page of pages(db, q(plan.table), plan, !plan.withoutRowid))
    for (const row of page) {
      const values = plan.rewritten.map((c) => rewriter.value(plan, c, row, 0));
      update.run(...values, ...(plan.withoutRowid ? pk.map((c) => row[c.name]) : [row.__page]));
      rows++;
    }
  return rows;
}

/** Rewrites one table whose key changes: copy, empty, write back row by row. Returns rows read and merged. */
function rewriteKeyed(db: Db, rewriter: Rewriter, plan: Plan): { rows: number; merged: number } {
  const copy = 'temp.anon_rows';
  db.exec(`DROP TABLE IF EXISTS ${copy}`);
  db.exec(
    `CREATE TEMP TABLE anon_rows AS SELECT ${plan.withoutRowid ? '' : 'rowid AS __rowid, '}* FROM ${q(plan.table)}`,
  );
  // An INTEGER PRIMARY KEY column is the rowid itself: it is written once, as the column.
  const rowidColumn = !plan.withoutRowid && !plan.columns.some((c) => c.pk === 1 && /^INTEGER$/i.test(c.type));
  db.prepare(`DELETE FROM ${q(plan.table)}`).run();
  const names = plan.columns.map((c) => c.name);
  const insert = db.prepare(
    `INSERT INTO ${q(plan.table)}(${rowidColumn ? 'rowid, ' : ''}${names.map(q).join(',')})
     VALUES(${rowidColumn ? '?, ' : ''}${names.map(() => '?').join(',')})`,
  );
  let rows = 0;
  let merged = 0;
  for (const page of pages(db, copy, plan, true, plan.withoutRowid ? '' : '__rowid, '))
    for (const row of page) {
      rows++;
      for (let variant = 0; ; variant++) {
        const values = plan.columns.map((c) => rewriter.value(plan, c, row, variant));
        try {
          insert.run(...(rowidColumn ? [row.__rowid] : []), ...values);
          break;
        } catch (error) {
          if (!isKeyConflict(error)) throw error;
          if (variant + 1 >= KEY_VARIANTS) {
            merged++;
            break;
          }
        }
      }
    }
  db.exec(`DROP TABLE ${copy}`);
  return { rows, merged };
}

/** Empties the derived tables, with the empty statements of the sample rules where a plain DELETE cannot. */
function emptyDerived(db: Db, types: Map<string, { type: string }>): string[] {
  const rules = sampleRuleMap();
  const emptied: string[] = [];
  for (const table of schemaTables(db)) {
    if (!isDerivedTable(table) || types.get(table)?.type === 'shadow') continue;
    // The shadow tables of the vector table go with it.
    if (!tableExists(db, table)) continue;
    for (const statement of rules[table]?.emptySql ?? [`DELETE FROM ${q(table)}`]) db.prepare(statement).run();
    emptied.push(table);
  }
  return emptied;
}

/** Applies the column classes to an open COPY of a profile database in place. Files and VACUUM are not part of it. */
export function anonymizeDatabase(db: Db, options: AnonymizeOptions): AnonymizeReport & { rewriter: Rewriter } {
  // The vector table of the retrieval worker needs its module before SQLite can read its columns.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='rag_vec'").get()) loadSqliteVec(db);
  assertColumnClasses(db);
  const say = options.say ?? (() => {});
  const types = tableTypes(db);
  const plans = schemaTables(db)
    .filter((table) => types.get(table)?.type === 'table' && !isDerivedTable(table))
    .map((table) => planTable(db, table, types.get(table)!.wr === 1));
  const columns: Record<ColumnClass, number> = { keep: 0, time: 0, pseudonym: 0, text: 0, drop: 0, derived: 0 };
  for (const table of schemaTables(db))
    for (const { name } of db.prepare('SELECT name FROM pragma_table_xinfo(?)').all(table) as Array<{ name: string }>)
      columns[resolveColumn(table, name)!.class]++;

  const rewriter = new Rewriter(db, options);
  const foreignKeysOn = db.pragma('foreign_keys', { simple: true }) === 1;
  db.pragma('foreign_keys = OFF');
  // A rewritten value is written back as it is; a CHECK of the schema never stops the build.
  db.pragma('ignore_check_constraints = ON');
  db.pragma('secure_delete = ON');
  const triggers = db
    .prepare("SELECT name, tbl_name AS tableName, sql FROM sqlite_master WHERE type='trigger' AND sql IS NOT NULL")
    .all() as Array<{ name: string; tableName: string; sql: string }>;
  const report: AnonymizeReport = {
    tables: 0,
    rows: 0,
    columns,
    emptied: [],
    merged: {},
    files: { generated: 0, removed: 0 },
  };
  try {
    db.transaction(() => {
      for (const { name } of triggers) db.exec(`DROP TRIGGER ${q(name)}`);
      report.emptied = emptyDerived(db, types);
      // The file index settings of the source go with the derived tables; the fixture stores the "off" policy, so an
      // app on a clone of it sends no file page to a cloud vendor (fileIndexOff.ts).
      writeFileIndexOff(db);
    })();
    rewriter.collectIds(plans);
    for (const plan of plans) {
      if (plan.rewritten.length === 0) continue;
      db.transaction(() => {
        if (plan.keyed) {
          const { rows, merged } = rewriteKeyed(db, rewriter, plan);
          report.rows += rows;
          if (merged > 0) report.merged[plan.table] = merged;
        } else report.rows += rewriteInPlace(db, rewriter, plan);
      })();
      report.tables++;
    }
    say(`Anonymize: rewrote ${report.rows} rows in ${report.tables} tables.`);
  } finally {
    db.transaction(() => {
      // A trigger of a dropped table (the vector table) goes with it; the worker makes both again.
      const exists = db.prepare('SELECT 1 FROM sqlite_master WHERE type=? AND name=?');
      for (const { name, tableName, sql } of triggers)
        if (exists.get('table', tableName) && !exists.get('trigger', name)) db.exec(sql);
    })();
    if (foreignKeysOn) db.pragma('foreign_keys = ON');
    db.pragma('ignore_check_constraints = OFF');
  }
  return Object.assign(report, { rewriter });
}

// ---------------------------------------------------------------------------------------------------------------
// Files.

/**
 * The data folders whose files are generated again at the path that the path rule gives; media previews are derived
 * and go. `email-compose-files` has its own layout and its own step (regenerateComposeFiles).
 */
const FILE_FOLDERS = ['slack-emoji', 'email-images', 'chat-draft-files', 'connector-state'];
const COMPOSE_FILES = 'email-compose-files';
const PREVIEWS = 'media-previews';
/** An added knowledge file: `connector-state/knowledge-files/<id>.bin` (src/main/workers/knowledgeFileWorker.ts). */
const KNOWLEDGE_FILE_RE = /^knowledge-files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.bin$/i;

function filesUnder(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(root, path).split(sep).join('/'));
      else rmSync(path, { force: true }); // A link or a special file is never part of a fixture.
    }
  };
  walk(root);
  return out.sort();
}

interface Written {
  path: string;
  bytes: number;
  digest: string;
}

/**
 * Replaces every file under `root` with its generated file at the rewritten path. The new tree is made beside the old
 * one and then takes its place, so a new name never meets an old file.
 */
async function regenerateFolder(root: string, rewriter: Rewriter): Promise<Written[]> {
  const files = filesUnder(root);
  if (!existsSync(root)) return [];
  const staging = `${root}.anon`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const written: Written[] = [];
  for (const path of files) {
    const target = rewriter.shaper.path(path);
    const source = readFileSync(join(root, ...path.split('/')));
    const bytes = path.endsWith('.json')
      ? Buffer.from(rewriter.shaper.json(source.toString('utf8')))
      : (await generateFile(source, target, rewriter.pseudonyms)).bytes;
    const out = join(staging, ...target.split('/'));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
    written.push({ path: target, bytes: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') });
  }
  rmSync(root, { recursive: true, force: true });
  renameSync(staging, root);
  return written;
}

function tableExists(db: Db, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

/** A table whose rows name files by `relative_path`: its size column, its digest column (or null), a condition. */
type FileTarget = readonly [table: string, bytes: string, digest: string | null, where?: string];

/** Writes the size and digest of generated files into the rows that name them. */
function recordFiles(db: Db, written: readonly Written[], targets: readonly FileTarget[]): void {
  const statements = targets
    .filter(([table]) => tableExists(db, table))
    .map(([table, bytes, digest, where]) => ({
      digest: digest !== null,
      statement: db.prepare(
        `UPDATE ${q(table)} SET ${q(bytes)}=?${digest ? `, ${q(digest)}=?` : ''} WHERE relative_path=?${where ? ` AND ${where}` : ''}`,
      ),
    }));
  db.transaction(() => {
    for (const file of written)
      for (const { digest, statement } of statements)
        if (digest) statement.run(file.bytes, file.digest, file.path);
        else statement.run(file.bytes, file.path);
  })();
}

/**
 * Replaces the files of `email-compose-files` (src/main/emailCompose/files.ts). The store finds a file at
 * `<sha256(account_id)>/<draft_id>/<storage_key>/<name>`, so the path comes from the rewritten row, not from the path
 * rule: the account folder is a hash of a kept id and must stay that hash. A file whose storage key no row names goes.
 * The row gets the size and SHA-256 of its generated file.
 */
async function regenerateComposeFiles(profileDir: string, db: Db, rewriter: Rewriter): Promise<number> {
  const root = join(profileDir, COMPOSE_FILES);
  const files = filesUnder(root);
  if (!existsSync(root)) return 0;
  const rows = new Map(
    (tableExists(db, 'email_compose_files')
      ? (db.prepare('SELECT account_id, draft_id, storage_key, name FROM email_compose_files').all() as Array<{
          account_id: string;
          draft_id: string;
          storage_key: string;
          name: string;
        }>)
      : []
    ).map((row) => [row.storage_key, row]),
  );
  const update = tableExists(db, 'email_compose_files')
    ? db.prepare('UPDATE email_compose_files SET size=?, sha256=? WHERE storage_key=?')
    : null;
  const staging = `${root}.anon`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  let generated = 0;
  for (const path of files) {
    const row = path
      .split('/')
      .map((part) => rows.get(part))
      .find((match) => match !== undefined);
    if (!row || row.name.includes('/') || row.name.startsWith('.')) continue;
    const accountFolder = createHash('sha256').update(row.account_id).digest('hex');
    const target = [accountFolder, row.draft_id, row.storage_key, row.name].join('/');
    const source = readFileSync(join(root, ...path.split('/')));
    const bytes = (await generateFile(source, row.name, rewriter.pseudonyms)).bytes;
    const out = join(staging, ...target.split('/'));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
    update?.run(bytes.length, createHash('sha256').update(bytes).digest('hex'), row.storage_key);
    generated++;
  }
  rmSync(root, { recursive: true, force: true });
  renameSync(staging, root);
  return generated;
}

/**
 * Replaces the added knowledge files, which the knowledge worker finds at `knowledge-files/<id>.bin` under
 * `connector-state` (src/main/workers/knowledgeFileWorker.ts). The path stays; the row's rewritten name gives the type
 * of the generated file. A file that no row names goes. The row gets the size, SHA-256, device and inode of its
 * generated file, as the worker records them after a copy. A clone of the fixture has other inodes, so the worker
 * refuses such a file in a run clone; the row is still true for the frozen fixture.
 */
async function regenerateKnowledgeFiles(from: string, to: string, db: Db, rewriter: Rewriter): Promise<number> {
  if (!existsSync(from)) return 0;
  const hasTable = tableExists(db, 'knowledge_added_files');
  const nameOf = hasTable ? db.prepare('SELECT name FROM knowledge_added_files WHERE id=?') : null;
  const update = hasTable
    ? db.prepare('UPDATE knowledge_added_files SET bytes=?, digest=?, device=?, inode=? WHERE id=?')
    : null;
  let generated = 0;
  for (const path of filesUnder(from)) {
    const id = KNOWLEDGE_FILE_RE.exec(`knowledge-files/${path}`)?.[1];
    const row = id ? (nameOf?.get(id) as { name: string } | undefined) : undefined;
    if (!id || !row) continue;
    const bytes = (await generateFile(readFileSync(join(from, path)), row.name, rewriter.pseudonyms)).bytes;
    mkdirSync(to, { recursive: true, mode: 0o700 });
    const out = join(to, `${id}.bin`);
    writeFileSync(out, bytes);
    const info = statSync(out);
    update?.run(bytes.length, createHash('sha256').update(bytes).digest('hex'), String(info.dev), String(info.ino), id);
    generated++;
  }
  return generated;
}

// ---------------------------------------------------------------------------------------------------------------
// The settings files.

/**
 * The settings of `preferences.json` that the fixture keeps (src/main/prefs-store.ts, Preferences). Each key is a
 * decision: `true` keeps the value through the leaf rule; an object decides its own keys; `time` gets the time shift.
 * A key that is not here is dropped, so a new setting stays out of the fixture until someone decides it (fail closed).
 * Free text the person wrote (the Ask system prompt, the grouping instructions) and custom emoji names are dropped; the
 * app reads a missing setting as its default.
 */
type SettingRule = true | 'time' | 'emoji' | { readonly [key: string]: SettingRule };
const PREFERENCE_RULES: { readonly [key: string]: SettingRule } = {
  version: true,
  permissions: true,
  automaticDownloads: true,
  fda_check_pending: true,
  sourceEmbeddings: true,
  setup: { status: true, checked: true, importWindow: true, updatedAt: 'time', startedFrom: true },
  llm: {
    ask: { backend: true, models: true, efforts: true, unavailableBackend: true },
    priorityMatching: true,
    decisionModels: true,
    matchingModels: true,
    shortlistModel: true,
    priorityMatchingConsent: true,
  },
  people: {
    groupSuggestions: { enabled: true, instructionsRevision: true, consentedRoute: true, generation: true },
  },
  recentEmoji: 'emoji',
};
/** A setting value that is a word of the app: an enum, a model id, a source kind. Never free text or an address. */
const SETTING_WORD_RE = /^[A-Za-z0-9_.:/+-]{1,80}$/;

/** The leaf rule: booleans, numbers and null stay; a string stays only when it reads as a word of the app. */
function settingLeaf(value: unknown): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string')
    return SETTING_WORD_RE.test(value) && !value.includes('://') && !looksLikeAddress(value) ? value : undefined;
  if (Array.isArray(value)) return value.map(settingLeaf).filter((item) => item !== undefined);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      if (SETTING_WORD_RE.test(key)) {
        const kept = settingLeaf(item);
        if (kept !== undefined) out[key] = kept;
      }
    return out;
  }
  return undefined;
}

function settingValue(value: unknown, rule: SettingRule, pseudonyms: Pseudonymizer): unknown {
  if (rule === true) return settingLeaf(value);
  if (rule === 'time') return typeof value === 'number' ? pseudonyms.time.number(value) : undefined;
  if (rule === 'emoji')
    // A standard emoji is a few characters with no letter or digit; a custom emoji names a workspace's own picture.
    return Array.isArray(value)
      ? value
          .filter(
            (item): item is { char: string } =>
              !!item &&
              typeof item === 'object' &&
              Object.keys(item).length === 1 &&
              typeof (item as { char?: unknown }).char === 'string' &&
              (item as { char: string }).char.length <= 16 &&
              !/[\p{L}\p{N}]/u.test((item as { char: string }).char),
          )
          .map((item) => ({ char: item.char }))
      : undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const own = Object.hasOwn(rule, key) ? rule[key] : undefined;
    if (own === undefined) continue;
    const kept = settingValue(item, own, pseudonyms);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

/**
 * The fixture's `preferences.json`: only the settings of PREFERENCE_RULES. An unreadable file goes; the app makes a
 * new one. `storage-maintenance.json` (the memory of a failed launch compaction, src/main/storage/storageMaintenance.ts)
 * has no meaning for a fixture and always goes.
 */
export function fixturePreferences(value: unknown, pseudonyms: Pseudonymizer): Record<string, unknown> {
  return (settingValue(value, PREFERENCE_RULES, pseudonyms) as Record<string, unknown> | undefined) ?? {};
}

function rewriteSettingsFiles(profileDir: string, pseudonyms: Pseudonymizer): void {
  rmSync(join(profileDir, 'storage-maintenance.json'), { force: true });
  const prefs = join(profileDir, 'preferences.json');
  if (!existsSync(prefs)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(prefs, 'utf8'));
  } catch {
    rmSync(prefs, { force: true });
    return;
  }
  writeFileSync(prefs, JSON.stringify(fixturePreferences(parsed, pseudonyms), null, 2));
}

/**
 * Anonymizes the profile COPY in `profileDir`: the database (anonymizeDatabase), the files of the data folders, and
 * the settings files (only the known settings of `preferences.json` stay; `storage-maintenance.json` goes); then
 * VACUUM and the removal of the log files.
 */
export async function anonymizeProfile(profileDir: string, options: AnonymizeOptions): Promise<AnonymizeReport> {
  const say = options.say ?? (() => {});
  const db = new Database(join(profileDir, DATABASE_FILE), { fileMustExist: true }) as Db;
  let report: AnonymizeReport;
  try {
    const { rewriter, ...rest } = anonymizeDatabase(db, options);
    report = rest;
    const sourceFiles = join(profileDir, 'source-files');
    if (existsSync(sourceFiles))
      for (const source of readdirSync(sourceFiles)) {
        const written = await regenerateFolder(join(sourceFiles, source), rewriter);
        report.files.generated += written.length;
        const owner = RECORD_FILE_OWNERS[source as keyof typeof RECORD_FILE_OWNERS];
        const targets: FileTarget[] = [
          ['source_version_attachment_copies', 'byte_count', 'digest', `source='${source.replace(/'/g, "''")}'`],
        ];
        if (owner) targets.push([owner.jobs, 'byte_count', 'digest']);
        recordFiles(db, written, targets);
      }
    // The knowledge files have their own layout: they wait beside the folder while the path rule rewrites the rest.
    const knowledge = join(profileDir, 'connector-state', 'knowledge-files');
    const knowledgeAside = join(profileDir, 'knowledge-files.anon-source');
    rmSync(knowledgeAside, { recursive: true, force: true });
    if (existsSync(knowledge)) renameSync(knowledge, knowledgeAside);
    try {
      for (const folder of FILE_FOLDERS) {
        const written = await regenerateFolder(join(profileDir, folder), rewriter);
        report.files.generated += written.length;
        if (folder === 'chat-draft-files') recordFiles(db, written, [['chat_draft_files', 'bytes', 'digest']]);
        if (folder === 'email-images') recordFiles(db, written, [['email_image_cache', 'byte_count', null]]);
      }
      report.files.generated += await regenerateKnowledgeFiles(knowledgeAside, knowledge, db, rewriter);
    } finally {
      rmSync(knowledgeAside, { recursive: true, force: true });
    }
    report.files.generated += await regenerateComposeFiles(profileDir, db, rewriter);
    const previews = join(profileDir, PREVIEWS);
    report.files.removed += filesUnder(previews).length;
    rmSync(previews, { recursive: true, force: true });
    rewriteSettingsFiles(profileDir, rewriter.pseudonyms);
    db.exec('DROP TABLE IF EXISTS temp.anon_ids');
    say('Anonymize: VACUUM.');
    db.exec('VACUUM');
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
  for (const suffix of ['-wal', '-shm', '-journal'])
    rmSync(join(profileDir, `${DATABASE_FILE}${suffix}`), { force: true });
  return report;
}
