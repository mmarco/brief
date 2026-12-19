/**
 * The sample step of the personal test profiles (add-personal-test-profiles design D4). It works in place on a COPY
 * of a profile (copy.ts made it) and never on a source profile.
 *
 * The unit of the sample is a conversation:
 * - Inbox sources (mail and chat): the conversation identity of src/db/inbox/inboxIdentity.ts (a thread, a chat, a
 *   Slack or Teams conversation; else the record itself);
 * - calendars: a series (else the event itself);
 * - notes, Obsidian notes and Drive files: the record itself;
 * - contact cards (Apple and Google Contacts, Slack profiles): the card itself, see below.
 *
 * Per source kind, the routine orders the units by a keyed hash (HMAC-SHA256 with the key of design D5), so one key
 * gives one sample and another key gives another. It keeps, in this order:
 * 1. for each account, one conversation, so that every account of the source stays;
 * 2. for each shape that the kind has (SHAPES), one conversation with that shape;
 * 3. more conversations in hash order, while the kind's rows stay at or under `fraction` of its source rows.
 * Then it keeps each card of a Contact that a kept record refers to, and fills the card kinds the same way.
 *
 * The cut follows the table rules of sampleRules.ts; the sampler stops before it changes anything when a table with
 * rows has no rule. Direct SQL is used for the cut, because no repository owner deletes by a sample: the record
 * repositories delete one record with its lifecycle (purges, versions, retention), which a copy does not need.
 */
import Database from 'better-sqlite3';
import { createHmac } from 'node:crypto';
import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE, inboxIdentitySql } from '../../src/db/inbox/inboxIdentity';
import { RECORD_FILE_OWNERS } from '../../src/db/source/sourceRecordFiles';
import { loadSqliteVec } from '../../src/main/sqliteVecExtension';
import type { SourceKind } from '../../src/source/kinds';
import type { Db } from '../../src/db/index';
import { DATABASE_FILE } from './copy';
import type { DateWindow } from './decisions';
import { SHADOW_PREFIXES, tableRules, type ConversationSource, type Match, type TableRule } from './sampleRules';

/** The uncommon conversation shapes that the sample keeps when the source has them. */
export const SHAPES = ['many-messages', 'attachments', 'markup', 'group', 'reactions'] as const;
export type Shape = (typeof SHAPES)[number];
/** A conversation with at least this many messages has the shape `many-messages`. */
export const MANY_MESSAGES = 10;
/** A mail body with at least this many tags has the shape `markup`. */
export const MARKUP_TAGS = 40;
const MIN_KEY_BYTES = 16;
const MAX_PASSES = 50;

export interface SampleOptions {
  /** The share of each source kind's rows to keep: more than 0 and at most 1. */
  fraction: number;
  /**
   * The optional date window of the decisions (UTC days, both ends included). A conversation whose latest activity is
   * outside the window is not a candidate. A unit without a time (a contact card) stays a candidate. The fraction then
   * applies to the rows of the candidates.
   */
  dateWindow?: DateWindow;
  /** The secret of design D5; it seeds the choice. */
  key: Buffer;
  /** The source kinds that the fixture keeps; the routine removes all others. */
  sourceKinds: readonly SourceKind[];
  say?: (line: string) => void;
}

export interface SampleReport {
  sourceRows: number;
  keptRows: number;
  byKind: Record<string, { sourceRows: number; keptRows: number; sourceUnits: number; keptUnits: number }>;
  /** Conversations of each shape, in the source and in the sample. */
  shapes: Record<Shape, { source: number; kept: number }>;
  /** Tables that the sample emptied (derived data, send history, queues). */
  emptied: string[];
  /** Files removed by sampleProfile; 0 for sampleDatabase. */
  removedFiles: number;
}

/** A stop of the sample. The message names tables, never a value. */
export class SampleRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SampleRefusal';
  }
}

const CONVERSATION_SOURCES: ConversationSource[] = Object.entries(INBOX_TABLE).map(([source, table]) => ({
  source,
  table,
  native: INBOX_NATIVE_COLUMN[source as keyof typeof INBOX_NATIVE_COLUMN],
}));
const ATTACHMENT_OWNERS: Record<string, string> = Object.fromEntries(
  Object.entries(RECORD_FILE_OWNERS).map(([source, owner]) => [source, owner.attachments]),
);

/** The table rules, built from the code owners of the conversation identities and the attachment files. */
export function sampleRuleMap(): Readonly<Record<string, TableRule>> {
  return tableRules(CONVERSATION_SOURCES, ATTACHMENT_OWNERS);
}

const q = (name: string): string => `"${name.replace(/"/g, '""')}"`;

function tableExists(db: Db, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

function ruleOf(rules: Readonly<Record<string, TableRule>>, name: string): TableRule | undefined {
  const own = rules[name];
  if (own) return own;
  const prefix = Object.keys(SHADOW_PREFIXES).find((p) => name.startsWith(p));
  return prefix ? { kind: 'shadow' } : undefined;
}

/** The tables of the main schema, without views and without SQLite's own. */
function userTables(db: Db): Array<{ name: string; type: string }> {
  return db
    .prepare(
      `SELECT name, type FROM pragma_table_list
       WHERE schema='main' AND type IN ('table','virtual','shadow') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    )
    .all() as Array<{ name: string; type: string }>;
}

/** Stops when a table with rows has no rule. Runs before any change. */
function assertRules(db: Db, rules: Readonly<Record<string, TableRule>>): void {
  const missing = userTables(db)
    .filter(({ name, type }) => type !== 'shadow' && !ruleOf(rules, name))
    .filter(({ name }) => db.prepare(`SELECT 1 FROM ${q(name)} LIMIT 1`).get() !== undefined)
    .map(({ name }) => name);
  if (missing.length > 0)
    throw new SampleRefusal(
      `The sample has no rule for these tables with rows: ${missing.join(', ')}. Add each to scripts/personal-profiles/sampleRules.ts.`,
    );
}

// ---------------------------------------------------------------------------------------------------------------
// Units and shapes.

interface Unit {
  unit: string;
  kind: string;
  account: string;
  card: boolean;
  rows: number;
  shapes: Set<Shape>;
  order: string;
  /** The latest activity of the unit's records in ms since 1970, or null when no record has a time. */
  latest: number | null;
}

/**
 * The record tables whose `timestamp` column (ms since 1970) is the record's activity time: a message's time, a
 * note's or file's modification, an event's start. Contact cards and Slack profiles have none.
 */
const RECORD_TIME_TABLES = [
  'gmail_messages',
  'outlook_mail_messages',
  'apple_mail_messages',
  'imessage_messages',
  'whatsapp_messages',
  'slack_messages',
  'teams_messages',
  'apple_notes_notes',
  'obsidian_notes',
  'google_drive_files',
  'apple_calendar_events',
  'google_calendar_events',
] as const;

/** The window as [first ms, first ms after the last day), from UTC days. */
function windowBounds(window: DateWindow | undefined): [number, number] | null {
  if (!window) return null;
  const from = window.from ? Date.parse(`${window.from}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
  const to = window.to ? Date.parse(`${window.to}T00:00:00Z`) + 86_400_000 : Number.POSITIVE_INFINITY;
  return [from, to];
}

/** The statements that set the unit of each record, after each record starts as its own unit. */
function unitStatements(db: Db): string[] {
  const statements: string[] = [];
  for (const { source, table } of CONVERSATION_SOURCES)
    if (tableExists(db, table))
      statements.push(`UPDATE temp.sample_unit_of SET unit='conversation:'||m.account_id||':'||${inboxIdentitySql(
        source as keyof typeof INBOX_TABLE,
      )}
        FROM ${table} m WHERE m.record_id=sample_unit_of.record_id`);
  if (tableExists(db, 'google_calendar_events'))
    statements.push(`UPDATE temp.sample_unit_of SET unit='series:'||e.account_id||':'||e.calendar_id||':'||e.series_id
      FROM google_calendar_events e WHERE e.record_id=sample_unit_of.record_id AND e.series_id IS NOT NULL`);
  if (tableExists(db, 'apple_calendar_events'))
    statements.push(`UPDATE temp.sample_unit_of SET unit='series:'||e.account_id||':'||e.series_id
      FROM apple_calendar_events e WHERE e.record_id=sample_unit_of.record_id AND e.series_id IS NOT NULL`);
  for (const table of ['apple_contacts_cards', 'google_contacts_cards', 'slack_profiles'])
    if (tableExists(db, table))
      statements.push(`UPDATE temp.sample_unit_of SET card=1 WHERE record_id IN (SELECT record_id FROM ${table})`);
  return statements;
}

const jsonArrayLength = (column: string, path: string): string =>
  `(CASE WHEN json_valid(${column}) THEN coalesce(json_array_length(${column},'${path}'),0) ELSE 0 END)`;

/** For each shape but `many-messages`: queries that return the units with that shape. */
function shapeQueries(db: Db): Record<Exclude<Shape, 'many-messages'>, string[]> {
  const units = (from: string, where = '1'): string =>
    `SELECT DISTINCT u.unit FROM ${from} JOIN temp.sample_unit_of u ON u.record_id=m.record_id WHERE ${where}`;
  const has = (table: string): boolean => tableExists(db, table);
  const shapes: Record<Exclude<Shape, 'many-messages'>, string[]> = {
    attachments: [],
    markup: [],
    group: [],
    reactions: [],
  };
  for (const owner of Object.values(RECORD_FILE_OWNERS))
    if (has(owner.attachments)) shapes.attachments.push(units(`${owner.attachments} m`));
  if (has('google_calendar_attachments')) shapes.attachments.push(units('google_calendar_attachments m'));
  if (has('teams_messages')) {
    shapes.attachments.push(units('teams_messages m', `${jsonArrayLength('m.payload', '$.message.files')}>0`));
    shapes.reactions.push(units('teams_messages m', `${jsonArrayLength('m.payload', '$.message.reactions')}>0`));
    if (has('teams_conversations'))
      shapes.group.push(
        units(
          'teams_messages m JOIN teams_conversations c ON c.account_id=m.account_id AND c.conversation=m.conversation',
          "c.kind<>'direct'",
        ),
      );
  }
  for (const table of ['gmail_messages', 'apple_mail_messages', 'outlook_mail_messages'])
    if (has(table))
      shapes.markup.push(
        units(`${table} m`, `m.body_format='html' AND length(m.body)-length(replace(m.body,'<',''))>=${MARKUP_TAGS}`),
      );
  if (has('imessage_chats'))
    shapes.group.push(
      units(
        'imessage_messages m JOIN imessage_chats c ON c.account_id=m.account_id AND c.chat_guid=m.chat_guid',
        'c.is_group=1',
      ),
    );
  if (has('whatsapp_chats'))
    shapes.group.push(
      units(
        'whatsapp_messages m JOIN whatsapp_chats c ON c.account_id=m.account_id AND c.chat_jid=m.chat_jid',
        "c.kind='group'",
      ),
    );
  if (has('slack_messages')) {
    shapes.group.push(units('slack_messages m', "m.conversation_kind IN ('channel','private','mpim')"));
    shapes.reactions.push(units('slack_messages m', `${jsonArrayLength('m.reactions_json', '$')}>0`));
  }
  for (const table of ['imessage_reactions', 'whatsapp_reactions'])
    if (has(table)) shapes.reactions.push(units(`${table} m`));
  return shapes;
}

function loadUnits(db: Db, key: Buffer): Unit[] {
  db.exec(`DROP TABLE IF EXISTS temp.sample_unit_of;
    CREATE TEMP TABLE sample_unit_of(record_id TEXT PRIMARY KEY, kind TEXT NOT NULL, account_id TEXT NOT NULL,
      unit TEXT NOT NULL, card INTEGER NOT NULL DEFAULT 0);
    INSERT INTO temp.sample_unit_of(record_id,kind,account_id,unit) SELECT id,kind,account_id,'record:'||id FROM source_records;`);
  for (const statement of unitStatements(db)) db.prepare(statement).run();
  db.exec(`DROP TABLE IF EXISTS temp.sample_record_time;
    CREATE TEMP TABLE sample_record_time(record_id TEXT PRIMARY KEY, ts INTEGER NOT NULL);`);
  for (const table of RECORD_TIME_TABLES)
    if (tableExists(db, table) && db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='timestamp'").get(table))
      db.prepare(
        `INSERT OR REPLACE INTO temp.sample_record_time(record_id, ts)
         SELECT record_id, timestamp FROM ${table} WHERE typeof(timestamp) IN ('integer','real')`,
      ).run();
  const rows = db
    .prepare(
      `SELECT u.unit, min(u.kind) AS kind, min(u.account_id) AS account, max(u.card) AS card, count(*) AS n,
         max(t.ts) AS latest
       FROM temp.sample_unit_of u LEFT JOIN temp.sample_record_time t ON t.record_id=u.record_id GROUP BY u.unit`,
    )
    .all() as Array<{ unit: string; kind: string; account: string; card: number; n: number; latest: number | null }>;
  db.exec('DROP TABLE temp.sample_record_time');
  const units = new Map<string, Unit>();
  for (const row of rows)
    units.set(row.unit, {
      unit: row.unit,
      kind: row.kind,
      account: row.account,
      card: row.card === 1,
      rows: row.n,
      shapes: new Set(row.n >= MANY_MESSAGES ? (['many-messages'] as const) : []),
      order: createHmac('sha256', key).update(row.unit).digest('hex'),
      latest: row.latest,
    });
  for (const [shape, queries] of Object.entries(shapeQueries(db)) as Array<[Shape, string[]]>)
    for (const query of queries)
      for (const { unit } of db.prepare(query).all() as Array<{ unit: string }>) units.get(unit)?.shapes.add(shape);
  // Cards are never conversations: a card has no shape.
  for (const unit of units.values()) if (unit.card) unit.shapes.clear();
  return [...units.values()].sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

/** One record of a conversation with a shape: what a spec opens. */
export interface ShapeRecord {
  source: string;
  accountId: string;
  recordId: string;
}

/**
 * For each shape that the database has, one record of a conversation with that shape: of an Inbox conversation
 * (src/db/inbox/inboxIdentity.ts) when one has the shape, else of any conversation. The `personal` specs open these
 * on a run clone, so the specs hold no fixture content. It writes temporary tables only, so a read-only handle works.
 */
export function shapeRecords(db: Db): Partial<Record<Shape, ShapeRecord>> {
  const units = loadUnits(db, Buffer.alloc(MIN_KEY_BYTES));
  const record = db.prepare(
    'SELECT record_id AS recordId, kind AS source, account_id AS accountId FROM temp.sample_unit_of WHERE unit=? ORDER BY record_id LIMIT 1',
  );
  const inbox = (unit: Unit): boolean => unit.unit.startsWith('conversation:') && unit.kind in INBOX_TABLE;
  const found: Partial<Record<Shape, ShapeRecord>> = {};
  try {
    for (const shape of SHAPES) {
      const unit = units.find((u) => u.shapes.has(shape) && inbox(u)) ?? units.find((u) => u.shapes.has(shape));
      if (unit) found[shape] = record.get(unit.unit) as ShapeRecord;
    }
  } finally {
    db.exec('DROP TABLE IF EXISTS temp.sample_unit_of');
  }
  return found;
}

// ---------------------------------------------------------------------------------------------------------------
// The choice.

/** The units of one source kind, conversations or cards, and the rows that the sample keeps of them. */
interface Plan {
  units: Unit[];
  target: number;
}

const keptRowsOf = (plan: Plan, chosen: ReadonlySet<Unit>): number =>
  plan.units.reduce((sum, unit) => sum + (chosen.has(unit) ? unit.rows : 0), 0);

/**
 * Steps 1 and 2: one conversation of each account and of each shape. A pick takes the first unit in hash order that
 * fits the plan's budget, else the smallest one.
 */
function chooseRequired(plan: Plan, chosen: Set<Unit>): void {
  const pickFrom = (candidates: readonly Unit[]): Unit | undefined => {
    if (candidates.length === 0) return undefined;
    const budget = plan.target - keptRowsOf(plan, chosen);
    return (
      candidates.find((unit) => unit.rows <= budget) ??
      candidates.reduce((small, unit) => (unit.rows < small.rows ? unit : small))
    );
  };
  const keptAccounts = new Set(plan.units.filter((unit) => chosen.has(unit)).map((unit) => unit.account));
  for (const account of new Set(plan.units.map((unit) => unit.account)))
    if (!keptAccounts.has(account)) {
      const pick = pickFrom(plan.units.filter((unit) => unit.account === account));
      if (pick) chosen.add(pick);
    }
  for (const shape of SHAPES)
    if (!plan.units.some((unit) => chosen.has(unit) && unit.shapes.has(shape))) {
      const pick = pickFrom(plan.units.filter((unit) => unit.shapes.has(shape)));
      if (pick) chosen.add(pick);
    }
}

/**
 * The required picks can pass a small kind's target (an account with one long thread). The routine takes that excess
 * from the targets of the kinds that still have room, in proportion to their room, so the total stays near the
 * fraction.
 */
function rebalance(plans: readonly Plan[], chosen: ReadonlySet<Unit>): void {
  const kept = plans.map((plan) => keptRowsOf(plan, chosen));
  const excess = plans.reduce((sum, plan, i) => sum + Math.max(0, kept[i]! - plan.target), 0);
  const room = plans.reduce((sum, plan, i) => sum + Math.max(0, plan.target - kept[i]!), 0);
  if (excess === 0 || room === 0) return;
  plans.forEach((plan, i) => {
    const own = Math.max(0, plan.target - kept[i]!);
    plan.target -= Math.min(own, Math.round((excess * own) / room));
  });
}

/** Step 3: more units in hash order while the plan's rows stay at or under its target. */
function fill(plan: Plan, chosen: Set<Unit>): void {
  let kept = keptRowsOf(plan, chosen);
  for (const unit of plan.units)
    if (!chosen.has(unit) && kept + unit.rows <= plan.target) {
      chosen.add(unit);
      kept += unit.rows;
    }
}

function choosePlans(plans: readonly Plan[], chosen: Set<Unit>): void {
  for (const plan of plans) chooseRequired(plan, chosen);
  rebalance(plans, chosen);
  for (const plan of plans) fill(plan, chosen);
}

/** The card units of each Contact that a kept record refers to, and the Slack profiles of kept senders. */
function referencedCards(db: Db): Set<string> {
  const queries: string[] = [];
  if (tableExists(db, 'contact_source_cards'))
    queries.push(`SELECT DISTINCT u.unit FROM contact_source_cards a JOIN temp.sample_unit_of u ON u.record_id=a.record_id
      WHERE u.card=1 AND a.contact_id IN (
        SELECT ci.contact_id FROM temp.sample_keep k JOIN source_participant_identifiers p ON p.record_id=k.record_id
          JOIN contact_identities ci ON ci.identity_kind=p.identity_kind AND ci.identity_value=p.identity_value
        UNION SELECT h.contact_id FROM temp.sample_keep k JOIN source_participant_identifiers p ON p.record_id=k.record_id
          JOIN contact_identity_holders h ON h.identity_kind=p.identity_kind AND h.identity_value=p.identity_value)`);
  if (tableExists(db, 'slack_profiles'))
    queries.push(`SELECT DISTINCT u.unit FROM slack_profiles sp JOIN temp.sample_unit_of u ON u.record_id=sp.record_id
      WHERE EXISTS(SELECT 1 FROM slack_messages m JOIN temp.sample_keep k ON k.record_id=m.record_id
        WHERE m.account_id=sp.account_id AND m.sender_user_id=sp.user_id)`);
  const out = new Set<string>();
  for (const query of queries) for (const { unit } of db.prepare(query).all() as Array<{ unit: string }>) out.add(unit);
  return out;
}

function writeKeep(db: Db, chosen: Iterable<Unit>): void {
  db.exec(`DROP TABLE IF EXISTS temp.sample_keep;
    CREATE TEMP TABLE sample_keep(record_id TEXT PRIMARY KEY);
    DROP TABLE IF EXISTS temp.sample_keep_unit;
    CREATE TEMP TABLE sample_keep_unit(unit TEXT PRIMARY KEY);`);
  const insert = db.prepare('INSERT OR IGNORE INTO temp.sample_keep_unit(unit) VALUES(?)');
  for (const unit of chosen) insert.run(unit.unit);
  db.exec(`INSERT INTO temp.sample_keep(record_id)
    SELECT u.record_id FROM temp.sample_unit_of u JOIN temp.sample_keep_unit k ON k.unit=u.unit`);
}

function choose(db: Db, units: readonly Unit[], options: SampleOptions): Set<Unit> {
  const kinds = new Set<string>(options.sourceKinds);
  const bounds = windowBounds(options.dateWindow);
  const candidate = (unit: Unit): boolean =>
    bounds === null || unit.latest === null || (unit.latest >= bounds[0] && unit.latest < bounds[1]);
  const chosen = new Set<Unit>();
  const groups = (card: boolean): Map<string, Unit[]> => {
    const out = new Map<string, Unit[]>();
    for (const unit of units)
      if (unit.card === card && kinds.has(unit.kind) && candidate(unit)) {
        const group = out.get(unit.kind) ?? [];
        group.push(unit);
        out.set(unit.kind, group);
      }
    return out;
  };
  const plans = (card: boolean): Plan[] =>
    [...groups(card).values()].map((group) => ({
      units: group,
      target: Math.round(options.fraction * group.reduce((sum, unit) => sum + unit.rows, 0)),
    }));
  choosePlans(plans(false), chosen);
  writeKeep(db, chosen);
  const referenced = referencedCards(db);
  for (const unit of units) if (unit.card && kinds.has(unit.kind) && referenced.has(unit.unit)) chosen.add(unit);
  choosePlans(plans(true), chosen);
  writeKeep(db, chosen);
  return chosen;
}

// ---------------------------------------------------------------------------------------------------------------
// The cut.

interface ForeignKey {
  table: string;
  parent: string;
  from: string[];
  to: string[];
  setNull: boolean;
}

function foreignKeys(db: Db, table: string): ForeignKey[] {
  const rows = db.prepare('SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq').all(table) as Array<{
    id: number;
    table: string;
    from: string;
    to: string | null;
    on_delete: string;
  }>;
  const keys = new Map<number, ForeignKey>();
  for (const row of rows) {
    const key = keys.get(row.id) ?? {
      table,
      parent: row.table,
      from: [],
      to: [],
      setNull: row.on_delete.toUpperCase() === 'SET NULL',
    };
    key.from.push(row.from);
    if (row.to !== null) key.to.push(row.to);
    keys.set(row.id, key);
  }
  const out: ForeignKey[] = [];
  for (const key of keys.values()) {
    if (!tableExists(db, key.parent)) continue;
    // A key without parent columns names the parent's primary key.
    if (key.to.length === 0)
      key.to = (
        db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').all(key.parent) as Array<{
          name: string;
        }>
      ).map((column) => column.name);
    out.push(key);
  }
  return out;
}

const pairs = (left: string, from: readonly string[], right: string, to: readonly string[]): string =>
  from.map((column, i) => `${right}.${q(to[i]!)}=${left}.${q(column)}`).join(' AND ');
const notNull = (alias: string, columns: readonly string[]): string =>
  columns.map((column) => `${alias}.${q(column)} IS NOT NULL`).join(' AND ');

function foreignKeySql(key: ForeignKey): string {
  const missing = `${notNull('t', key.from)} AND NOT EXISTS(SELECT 1 FROM ${q(key.parent)} p WHERE ${pairs('t', key.from, 'p', key.to)})`;
  return key.setNull
    ? `UPDATE ${q(key.table)} AS t SET ${key.from.map((column) => `${q(column)}=NULL`).join(',')} WHERE ${missing}`
    : `DELETE FROM ${q(key.table)} AS t WHERE ${missing}`;
}

function matchSql(table: string, match: Match): string {
  const where = match.where ? ` AND ${match.where}` : '';
  return `DELETE FROM ${q(table)} AS t WHERE ${match.nullable ? `${notNull('t', match.columns)} AND ` : ''}
    NOT EXISTS(SELECT 1 FROM ${q(match.table)} p WHERE ${pairs('t', match.columns, 'p', match.to)}${where})`;
}

/** Parents before children, so that one pass removes most dependants; the passes repeat until nothing changes. */
function orderTables(names: readonly string[], parents: Map<string, Set<string>>): string[] {
  const out: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string): void => {
    if (state.get(name)) return;
    state.set(name, 'visiting');
    for (const parent of parents.get(name) ?? []) if (parent !== name && names.includes(parent)) visit(parent);
    state.set(name, 'done');
    out.push(name);
  };
  for (const name of names) visit(name);
  return out;
}

function cut(db: Db, rules: Readonly<Record<string, TableRule>>): string[] {
  const tables = userTables(db).filter(({ type }) => type !== 'shadow');
  const emptied: string[] = [];
  const passes = new Map<string, string[]>();
  const parents = new Map<string, Set<string>>();
  for (const { name } of tables) {
    const rule = ruleOf(rules, name);
    if (!rule || rule.kind === 'shadow') continue;
    if (rule.kind === 'empty') {
      if (name === 'rag_vec') loadSqliteVec(db);
      for (const statement of rule.emptySql ?? [`DELETE FROM ${q(name)}`]) db.prepare(statement).run();
      emptied.push(name);
      continue;
    }
    const statements: string[] = [];
    const used = new Set<string>();
    for (const key of foreignKeys(db, name)) {
      statements.push(foreignKeySql(key));
      used.add(key.parent);
    }
    for (const match of rule.match ?? []) {
      statements.push(matchSql(name, match));
      used.add(match.table);
    }
    statements.push(...(rule.sql ?? []));
    parents.set(name, used);
    passes.set(name, statements);
  }
  const order = orderTables([...passes.keys()], parents);
  const prepared = order.flatMap((name) => passes.get(name)!.map((sql) => db.prepare(sql)));
  for (let pass = 1; ; pass++) {
    let changed = 0;
    for (const statement of prepared) changed += statement.run().changes;
    if (changed === 0) break;
    if (pass >= MAX_PASSES) throw new SampleRefusal(`The cut did not settle after ${MAX_PASSES} passes.`);
  }
  return emptied;
}

// ---------------------------------------------------------------------------------------------------------------
// The step.

function rowsByKind(db: Db): Map<string, number> {
  return new Map(
    (
      db.prepare('SELECT kind, count(*) AS n FROM source_records GROUP BY kind').all() as Array<{
        kind: string;
        n: number;
      }>
    ).map((row) => [row.kind, row.n]),
  );
}

const PARTICIPANTS_TABLE = 'source_participant_identifiers';
const HELPER_INDEX = 'personal_sample_participant_identity';

/** Samples an open copy of a profile database in place. */
export function sampleDatabase(db: Db, options: SampleOptions): SampleReport {
  if (!(Number.isFinite(options.fraction) && options.fraction > 0 && options.fraction <= 1))
    throw new SampleRefusal('The sample fraction must be more than 0 and at most 1.');
  if (options.key.length < MIN_KEY_BYTES)
    throw new SampleRefusal(`The sample key must have at least ${MIN_KEY_BYTES} bytes.`);
  const say = options.say ?? (() => {});
  const rules = sampleRuleMap();
  assertRules(db, rules);

  const sourceRows = rowsByKind(db);
  const units = loadUnits(db, options.key);
  say(`Sample: ${units.length} conversations and cards in ${sourceRows.size} source kinds.`);
  const chosen = choose(db, units, options);

  // The cut follows declared keys by itself; the app's own foreign-key actions and triggers stay off meanwhile.
  const foreignKeysOn = db.pragma('foreign_keys', { simple: true }) === 1;
  db.pragma('foreign_keys = OFF');
  const triggers = db
    .prepare("SELECT name, tbl_name AS tableName, sql FROM sqlite_master WHERE type='trigger' AND sql IS NOT NULL")
    .all() as Array<{ name: string; tableName: string; sql: string }>;
  let emptied: string[] = [];
  // The Contact rule of the cut looks up participants by identity, inside an OR; the app's index on those columns is
  // partial, so without this helper index SQLite reads the whole participant table once per Contact identity. The
  // index goes after the cut; the VACUUM of the anonymize step removes its pages.
  const helperIndex = tableExists(db, PARTICIPANTS_TABLE);
  if (helperIndex)
    db.exec(`CREATE INDEX IF NOT EXISTS ${HELPER_INDEX} ON ${PARTICIPANTS_TABLE}(identity_kind, identity_value)`);
  try {
    db.transaction(() => {
      for (const { name } of triggers) db.exec(`DROP TRIGGER ${q(name)}`);
      db.prepare('DELETE FROM source_records WHERE id NOT IN (SELECT record_id FROM temp.sample_keep)').run();
      emptied = cut(db, rules);
      // A trigger of a dropped table (the vector table) goes with it; the worker makes both again.
      for (const { tableName, sql } of triggers) if (tableExists(db, tableName)) db.exec(sql);
    })();
  } finally {
    if (helperIndex) db.exec(`DROP INDEX IF EXISTS ${HELPER_INDEX}`);
    if (foreignKeysOn) db.pragma('foreign_keys = ON');
  }
  db.exec(
    'DROP TABLE IF EXISTS temp.sample_unit_of; DROP TABLE IF EXISTS temp.sample_keep; DROP TABLE IF EXISTS temp.sample_keep_unit;',
  );

  const keptRows = rowsByKind(db);
  const byKind: SampleReport['byKind'] = {};
  for (const [kind, n] of sourceRows) {
    const all = units.filter((unit) => unit.kind === kind);
    byKind[kind] = {
      sourceRows: n,
      keptRows: keptRows.get(kind) ?? 0,
      sourceUnits: all.length,
      keptUnits: all.filter((unit) => chosen.has(unit)).length,
    };
  }
  const shapes = Object.fromEntries(
    SHAPES.map((shape) => {
      const all = units.filter((unit) => unit.shapes.has(shape));
      return [shape, { source: all.length, kept: all.filter((unit) => chosen.has(unit)).length }];
    }),
  ) as SampleReport['shapes'];
  const sum = (values: Iterable<number>): number => [...values].reduce((a, b) => a + b, 0);
  say(`Sample: kept ${sum(keptRows.values())} of ${sum(sourceRows.values())} records.`);
  return {
    sourceRows: sum(sourceRows.values()),
    keptRows: sum(keptRows.values()),
    byKind,
    shapes,
    emptied,
    removedFiles: 0,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Files.

/** Removes the files under `root` whose path (relative to `root`) `keep` refuses; then the empty folders. */
function pruneFolder(root: string, keep: (relativePath: string) => boolean): number {
  if (!existsSync(root)) return 0;
  let removed = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        if (readdirSync(path).length === 0) rmdirSync(path);
      } else if (!keep(relative(root, path).split(sep).join('/'))) {
        rmSync(path, { force: true });
        removed += 1;
      }
    }
  };
  walk(root);
  return removed;
}

function column(db: Db, sql: string, ...args: unknown[]): string[] {
  return (
    db
      .prepare(sql)
      .raw()
      .all(...args) as Array<[string | null]>
  )
    .map(([value]) => value)
    .filter((value): value is string => typeof value === 'string' && value !== '');
}

/**
 * Removes each file of the profile's data folders that no kept row names (design D4: the routine keeps each file
 * that a kept row refers to, and removes the rest). The layouts come from the file owners in src/main:
 * - `source-files/<source>/<account_id>/<name>`: the file jobs of RECORD_FILE_OWNERS and the retained version copies
 *   (`src/main/storage/sourceFileStore.ts`);
 * - `slack-emoji/<account_id>/<file>` and its `.still.png` (`src/main/storage/slackEmojiStore.ts`);
 * - `email-images/<relative_path>` (`email_image_cache`);
 * - `email-compose-files/.../<draft>/<storage_key>/<name>` (`src/main/emailCompose/files.ts`);
 * - `chat-draft-files/<relative_path>` (`chat_draft_files`, `chat_draft_file_jobs`);
 * - `media-previews/`: derived previews; all go, and the app makes them again.
 * Other folders (`connector-state`) hold no file of a conversation and stay.
 */
export function pruneProfileFiles(profileDir: string, db: Db): number {
  let removed = 0;
  const has = (table: string): boolean => tableExists(db, table);
  for (const [source, owner] of Object.entries(RECORD_FILE_OWNERS)) {
    const named = new Set<string>();
    if (has(owner.jobs))
      for (const path of column(
        db,
        `SELECT relative_path FROM ${owner.jobs} UNION SELECT temp_path FROM ${owner.jobs}`,
      ))
        named.add(path);
    if (has('source_version_attachment_copies'))
      for (const path of column(
        db,
        'SELECT relative_path FROM source_version_attachment_copies WHERE source=?',
        source,
      ))
        named.add(path);
    removed += pruneFolder(join(profileDir, 'source-files', source), (path) => named.has(path));
  }
  if (has('slack_emoji')) {
    const named = new Set(column(db, 'SELECT relative_path FROM slack_emoji'));
    for (const path of [...named]) named.add(path.replace(/\.[a-z]+$/, '.still.png'));
    removed += pruneFolder(join(profileDir, 'slack-emoji'), (path) => named.has(path));
  }
  if (has('email_image_cache')) {
    const named = new Set(column(db, 'SELECT relative_path FROM email_image_cache'));
    removed += pruneFolder(join(profileDir, 'email-images'), (path) => named.has(path));
  }
  if (has('email_compose_files')) {
    const keys = new Set(column(db, 'SELECT storage_key FROM email_compose_files'));
    removed += pruneFolder(join(profileDir, 'email-compose-files'), (path) =>
      path.split('/').some((part) => keys.has(part)),
    );
  }
  if (has('chat_draft_files')) {
    const named = new Set(column(db, 'SELECT relative_path FROM chat_draft_files'));
    if (has('chat_draft_file_jobs'))
      for (const path of column(db, 'SELECT temp_relative_path FROM chat_draft_file_jobs')) named.add(path);
    removed += pruneFolder(join(profileDir, 'chat-draft-files'), (path) => named.has(path));
  }
  removed += pruneFolder(join(profileDir, 'media-previews'), () => false);
  return removed;
}

/** Samples the database of a profile COPY in place, then removes the files that no kept row names. */
export function sampleProfile(profileDir: string, options: SampleOptions): SampleReport {
  const db = new Database(join(profileDir, DATABASE_FILE), { fileMustExist: true });
  try {
    const report = sampleDatabase(db, options);
    report.removedFiles = pruneProfileFiles(profileDir, db);
    return report;
  } finally {
    db.close();
  }
}
