import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import shapes from './__fixtures__/schema-shapes.json';
import { WACLI_REQUIRED_COLUMNS, WACLI_SCHEMA_VERSION, BRIEF_SCHEMA_VERSION, BRIEF_REQUIRED_COLUMNS } from './schema';

describe('the pinned wacli schema contract', () => {
  it('matches the captured schema of the locked wacli', () => {
    const lock = JSON.parse(readFileSync('wacli.lock.json', 'utf8')) as { version: string };
    expect(shapes.wacli).toBe(lock.version);
    expect(shapes.schemaVersion).toBe(WACLI_SCHEMA_VERSION);
  });

  it('every column the reader names exists in the captured shapes', () => {
    const tables = shapes.tables as Record<string, Array<{ name: string }>>;
    for (const [table, columns] of Object.entries(WACLI_REQUIRED_COLUMNS)) {
      const present = new Set((tables[table] ?? []).map((c) => c.name));
      for (const column of columns) expect(present.has(column), `${table}.${column}`).toBe(true);
    }
  });

  it('pins the independent Brief send ledger extension', () => {
    expect(BRIEF_SCHEMA_VERSION).toBe(1);
    expect(shapes.briefSchemaVersion).toBe(BRIEF_SCHEMA_VERSION);
    const lock = JSON.parse(readFileSync('wacli.lock.json', 'utf8')) as { sourceCommit: string };
    expect(shapes.briefSchemaSourceCommit).toBe(lock.sourceCommit);
    const tables = shapes.tables as Record<string, Array<{ name: string }>>;
    for (const [table, columns] of Object.entries(BRIEF_REQUIRED_COLUMNS)) {
      const present = new Set((tables[table] ?? []).map((c) => c.name));
      for (const column of columns) expect(present.has(column), `${table}.${column}`).toBe(true);
    }
  });

  it('the fixture schema is the captured one', () => {
    const sql = readFileSync('seeds/wacli-fixture/schema.sql', 'utf8');
    expect(sql).toContain(`(schema version ${WACLI_SCHEMA_VERSION})`);
    expect(sql).toContain(`VALUES(${WACLI_SCHEMA_VERSION},`);
    expect(sql).toContain(`INSERT INTO brief_schema_migrations(version) VALUES(${BRIEF_SCHEMA_VERSION});`);
  });

  it('cleans capture scratch after a reviewed source-commit mismatch', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'brief-wacli-capture-failure-'));
    try {
      const result = spawnSync(
        process.execPath,
        ['scripts/capture-wacli-schema.mjs', '--helper-source', process.cwd()],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            TMPDIR: scratch,
            TEMP: scratch,
            TMP: scratch,
            BRIEF_WACLI_BINARY: resolve('seeds/wacli-fixture/wacli-stub.sh'),
          },
          encoding: 'utf8',
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('helper checkout HEAD must match lock.sourceCommit');
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
