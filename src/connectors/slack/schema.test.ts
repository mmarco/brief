import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import shapes from './__fixtures__/schema-shapes.json';
import { SLACK_EXT_VERSION, SLACRAWL_REQUIRED_COLUMNS, SLACRAWL_SCHEMA_VERSION } from './schema';

describe('the pinned slacrawl schema contract', () => {
  it('matches the captured schema of the locked slacrawl fork', () => {
    const lock = JSON.parse(readFileSync('slacrawl.lock.json', 'utf8')) as { version: string };
    expect(shapes.slacrawl).toBe(lock.version);
    expect(shapes.schemaVersion).toBe(SLACRAWL_SCHEMA_VERSION);
    expect(shapes.extVersion).toBe(SLACK_EXT_VERSION);
  });

  it('every column the reader names exists in the captured shapes', () => {
    const tables = shapes.tables as Record<string, Array<{ name: string }>>;
    for (const [table, columns] of Object.entries(SLACRAWL_REQUIRED_COLUMNS)) {
      const present = new Set((tables[table] ?? []).map((c) => c.name));
      for (const column of columns) expect(present.has(column), `${table}.${column}`).toBe(true);
    }
  });

  it('the fixture schema is the captured one', () => {
    const sql = readFileSync('seeds/slacrawl-fixture/schema.sql', 'utf8');
    expect(sql).toContain(`(schema version ${SLACRAWL_SCHEMA_VERSION}, brief extension ${SLACK_EXT_VERSION})`);
    expect(sql).toContain(`PRAGMA user_version = ${SLACRAWL_SCHEMA_VERSION};`);
  });
});
