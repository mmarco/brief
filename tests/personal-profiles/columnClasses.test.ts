/**
 * add-personal-test-profiles task 4.1: the column classes of design D5. An empty database at LATEST_SCHEMA_VERSION
 * is made by the project's migrations; every column of every table must resolve to exactly one class, and the map
 * must name no table or column that does not exist.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, open, type Db } from '../../src/db/index';
import {
  COLUMN_CLASSES,
  ColumnClassRefusal,
  KEPT_ON_PURPOSE,
  assertColumnClasses,
  keepColumns,
  resolveColumn,
  unclassifiedColumns,
} from '../../scripts/personal-profiles/columnClasses';
import { sampleRuleMap } from '../../scripts/personal-profiles/sample';

let db: Db;
const tables = (): string[] =>
  (
    db
      .prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type<>'view' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
const columns = (table: string): string[] =>
  (db.prepare('SELECT name FROM pragma_table_xinfo(?)').all(table) as Array<{ name: string }>).map((c) => c.name);

beforeAll(() => {
  db = open(':memory:');
});
afterAll(() => db.close());

describe('column classes', () => {
  it('give every column of every table of the latest schema exactly one class', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const table of tables())
      for (const column of columns(table)) if (!resolveColumn(table, column)) missing.push(`${table}.${column}`);
    // The message lists every column without a class.
    expect(missing, `columns without a class:\n${missing.join('\n')}`).toEqual([]);
    expect(unclassifiedColumns(db)).toEqual([]);
    expect(() => assertColumnClasses(db)).not.toThrow();
  });

  it('name no table or column that does not exist, and each reference column exists', () => {
    const real = new Set(tables());
    const extra: string[] = [];
    for (const [table, entry] of Object.entries(COLUMN_CLASSES)) {
      if (entry.runtime) {
        expect(real.has(table), table).toBe(false);
        continue;
      }
      if (!real.has(table)) {
        extra.push(table);
        continue;
      }
      if (entry.columns === 'derived') continue;
      const own = new Set(columns(table));
      for (const column of Object.keys(entry.columns)) if (!own.has(column)) extra.push(`${table}.${column}`);
      for (const column of own) {
        const rule = resolveColumn(table, column)!;
        if (rule.refColumn) expect(own.has(rule.refColumn), `${table}.${column} -> ${rule.refColumn}`).toBe(true);
      }
    }
    expect(extra, `names that do not exist:\n${extra.join('\n')}`).toEqual([]);
  });

  it('make each table that the sample empties derived', () => {
    for (const [table, rule] of Object.entries(sampleRuleMap()))
      if (rule.kind === 'empty' || rule.kind === 'shadow')
        expect(resolveColumn(table, columns(table)[0] ?? 'x')?.class, table).toBe('derived');
  });

  it('stop the build and name the table and column when a column has no class', () => {
    const extra = open(':memory:');
    extra.exec('CREATE TABLE unknown_table(x TEXT); ALTER TABLE source_records ADD COLUMN leaked TEXT');
    expect(unclassifiedColumns(extra)).toEqual(['source_records.leaked', 'unknown_table.x']);
    expect(() => assertColumnClasses(extra)).toThrow(ColumnClassRefusal);
    expect(() => assertColumnClasses(extra)).toThrow(/source_records\.leaked/);
    extra.close();
  });

  it('keep only ids, enums, flags, counts, sizes and versions', () => {
    const list = keepColumns();
    expect(list.length).toBeGreaterThan(100);
    expect([...list].sort()).toEqual(list);
    // A kept column whose name reads as content needs a reviewed exception here.
    const reviewed = new Set([
      'chat_navigation_state.sources_json',
      'chat_tool_calls.name',
      'apple_mail_message_headers.name',
      'gmail_message_headers.name',
      'outlook_mail_message_headers.name',
      'source_retention_operations.account_ids',
      'email_compose_files.storage_key',
      'source_renormalization_progress.cursor',
      'source_version_backfill_progress.cursor',
      'chats.title_is_custom',
      'contact_identities.name_source',
      'contact_recognition_facts.name_known',
      // Flags and enums with a CHECK of the schema, or Brief's own values (audited for the review of 2026-12-16).
      'source_participant_identifiers.resource',
      'apple_calendar_event_participants.is_resource',
      'google_calendar_event_participants.is_resource',
      'source_participant_identifiers.source_context',
      'slack_profiles.external',
      'chats.view_anchor_message_id',
    ]);
    // The `context` column of a record table is the enum personal, work or ambiguous (a CHECK of the schema).
    const reviewedNames = new Set(['context']);
    const contentLike =
      /(^|_)(name|email|phone|address|body|title|text|label|path|url|uri|link|json|handle|value|query|preview|subject|caption|description|comment|location|key|token|cursor|error|failure|identifier|snapshot|summary|content|stream|scope|resource|ref|target|anchor|etag|checkpoint|context|external)(_|$)/;
    const enumLike = /_(code|kind|id|count|at|state|status|role|format|type|level)$/;
    const suspicious = list.filter((entry) => {
      const column = entry.split('.')[1]!;
      return contentLike.test(column) && !enumLike.test(column) && !reviewed.has(entry) && !reviewedNames.has(column);
    });
    expect(suspicious).toEqual([]);
  });

  it('rewrite the store identity of Apple Notes and the file names of a content disposition, never keep', () => {
    // An iCloud Notes store keeps the account address in `inode` (src/main/appleNotesSourceDriver.ts icloudNotesBinding).
    expect(resolveColumn('apple_notes_stores', 'inode')).toEqual({ class: 'pseudonym', kind: 'opaque' });
    // `attachment; filename="..."` holds the name of the file.
    for (const table of ['gmail_attachments', 'apple_mail_attachments'])
      expect(resolveColumn(table, 'disposition'), table).toEqual({ class: 'text', format: 'disposition' });
  });

  it('give the Teams checkpoint stream the pseudonym of its conversation id, never keep', () => {
    // The stream holds `history:` and the real Teams conversation id (src/source/teamsHistoryStreams.ts).
    expect(resolveColumn('teams_checkpoints', 'stream')).toEqual({ class: 'pseudonym', kind: 'teamsStream' });
  });

  it('rewrite the JSON lists of Brief ids, which can hold other values, with the JSON rule', () => {
    // Brief's own account and record ids in them stay (anonymize.ts keepId); any other value is rewritten.
    for (const [table, column] of [
      ['chat_navigation_state', 'hidden_accounts_json'],
      ['chat_tool_calls', 'record_ids_json'],
    ])
      expect(resolveColumn(table!, column!), `${table}.${column}`).toMatchObject({ class: 'text', format: 'json' });
  });

  it('list the columns kept on purpose although they describe the contributor', () => {
    expect([...KEPT_ON_PURPOSE].sort()).toEqual([...KEPT_ON_PURPOSE]);
    for (const entry of KEPT_ON_PURPOSE) {
      const [table, column] = entry.split('.');
      expect(resolveColumn(table!, column!)?.class, entry).toBe('keep');
    }
    // Every calendar time-zone name column is in the list.
    const zones = keepColumns().filter((entry) => /_time_zone$|\.time_zone$/.test(entry));
    expect(zones.length).toBeGreaterThan(0);
    for (const entry of zones) expect(KEPT_ON_PURPOSE, entry).toContain(entry);
  });
});
