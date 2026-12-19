/**
 * add-personal-test-profiles task 5.3: the freeze and the manifest (design D9). The fixture is made from a generated
 * profile by the routine's own steps, in the temporary folder.
 */
import Database from 'better-sqlite3';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION } from '../../src/db/index';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { inspectionSummaries } from '../../src/db/source/sourceInspection';
import { listInboxFeed } from '../../src/db/inbox/inboxFeed';
import { anonymizeProfile } from '../../scripts/personal-profiles/anonymize';
import { contentCountsOf, inboxCountsOf } from '../../scripts/personal-profiles/contentCounts';
import {
  FixtureIntegrityError,
  LeakCheckFailure,
  MANIFEST_FILE,
  fixtureContentHash,
  freezeFixture,
  makeWritable,
  verifyFixture,
} from '../../scripts/personal-profiles/freeze';
import type { LeakReport } from '../../scripts/personal-profiles/leakCheck';
import { rebuildSearchIndex, type RebuildReport } from '../../scripts/personal-profiles/rebuild';
import { sampleProfile, type SampleReport } from '../../scripts/personal-profiles/sample';
import { makeGeneratedProfile } from './generatedProfile';

const KEY = Buffer.alloc(32, 8);
let root = '';
let built = '';
let sample: SampleReport;
let rebuild: RebuildReport;

const passed: LeakReport = {
  passed: true,
  checked: 120,
  skipped: {
    short: 3,
    'short-number': 0,
    repeat: 0,
    id: 1,
    kept: 2,
    common: 4,
    'fake-form': 0,
    limit: 0,
    schema: 1,
    'keep-value': 0,
    'kept-vocabulary': 2,
    'generated-file': 0,
    settings: 0,
  },
  columnsAtLimit: 0,
  searched: { files: 3, bytes: 1000 },
  unconfirmed: 0,
  finds: [],
};
const failed: LeakReport = {
  ...passed,
  passed: false,
  finds: [{ location: 'database: gmail_messages', table: 'gmail_messages', column: 'title', class: 'text', values: 1 }],
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-freeze-')));
  built = join(root, 'built');
  await makeGeneratedProfile(built);
  rmSync(join(built, 'browser-profile'), { recursive: true, force: true });
  sample = sampleProfile(built, { fraction: 0.5, key: KEY, sourceKinds: SOURCE_KINDS });
  await anonymizeProfile(built, { key: KEY });
  rebuild = await rebuildSearchIndex(built);
}, 60_000);

afterAll(() => {
  if (root) {
    makeWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});

let copies = 0;
function work(): { workDir: string; frozenDir: string } {
  const base = join(root, `case-${++copies}`);
  const workDir = join(base, 'work');
  cpSync(built, workDir, { recursive: true });
  return { workDir, frozenDir: join(base, 'frozen') };
}

const facts = () => ({ sample, rebuild, leak: passed, sampleFraction: 0.5, sourceKinds: [...SOURCE_KINDS] });

describe('freezeFixture', () => {
  it('writes the manifest, makes the fixture read-only and moves it to the frozen place', () => {
    const { workDir, frozenDir } = work();
    const manifest = freezeFixture({ workDir, frozenDir, ...facts() });
    expect(existsSync(workDir)).toBe(false);
    const stored = JSON.parse(readFileSync(join(frozenDir, MANIFEST_FILE), 'utf8')) as typeof manifest;
    expect(stored).toEqual(manifest);
    expect(manifest.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(manifest.vectors).toBe(false);
    expect(manifest.fileIndex).toBe(false);
    expect(manifest.fileIndexReason).toBe('no-file-index-runtime');
    expect(manifest.toolVersion).toMatch(/^\d+\.\d+\.\d+\+fixture\.\d+$/);
    expect(manifest.contentHash).toBe(fixtureContentHash(frozenDir));
    // Counts by source kind are the fixture's own.
    const db = new Database(join(frozenDir, 'brief.db'), { readonly: true });
    const rows = Object.fromEntries(
      (
        db.prepare('SELECT kind, count(*) AS n FROM source_records GROUP BY kind').all() as Array<{
          kind: string;
          n: number;
        }>
      ).map((row) => [row.kind, row.n]),
    );
    // The Content records that the app shows, by the app's own summaries: the smoke spec compares with these.
    const shown = contentCountsOf(inspectionSummaries(db));
    const inbox: string[] = [];
    for (let cursor: string | null = null, first = true; first || cursor; first = false) {
      const page = listInboxFeed(db, cursor ? { limit: 50, cursor } : { limit: 50 });
      inbox.push(...page.rows.map((row) => row.source));
      cursor = page.nextCursor;
    }
    db.close();
    expect(manifest.rowsBySourceKind).toEqual(rows);
    expect(Object.keys(shown).length).toBeGreaterThan(0);
    expect(manifest.contentBySourceKind).toEqual(shown);
    expect(inbox.length).toBeGreaterThan(0);
    expect(manifest.inboxBySourceKind).toEqual(inboxCountsOf(inbox));
    // The shapes that the sample kept.
    expect(manifest.shapes).toEqual(expect.arrayContaining(['many-messages', 'attachments', 'markup', 'group']));
    expect(manifest.leakCheck).toEqual({ checked: 120, skipped: passed.skipped });
    // Read-only: no write bit on the directory or a file.
    expect(statSync(frozenDir).mode & 0o222).toBe(0);
    expect(statSync(join(frozenDir, 'brief.db')).mode & 0o222).toBe(0);
    expect(() => writeFileSync(join(frozenDir, 'new.txt'), 'x')).toThrow();
    expect(verifyFixture(frozenDir).contentHash).toBe(manifest.contentHash);
    // No side files of the database stay.
    expect(existsSync(join(frozenDir, 'brief.db-wal'))).toBe(false);
    expect(existsSync(join(frozenDir, 'brief.db-shm'))).toBe(false);
  });

  it('replaces an earlier frozen fixture', () => {
    const first = work();
    freezeFixture({ workDir: first.workDir, frozenDir: first.frozenDir, ...facts() });
    const second = join(root, `case-${++copies}`, 'work');
    cpSync(built, second, { recursive: true });
    writeFileSync(join(second, 'connector-state-marker.json'), '{}');
    const manifest = freezeFixture({ workDir: second, frozenDir: first.frozenDir, ...facts() });
    expect(existsSync(join(first.frozenDir, 'connector-state-marker.json'))).toBe(true);
    expect(verifyFixture(first.frozenDir).contentHash).toBe(manifest.contentHash);
  });

  it('removes the fixture and stops with the counts when the leak check failed', () => {
    const { workDir, frozenDir } = work();
    let error: unknown;
    try {
      freezeFixture({ workDir, frozenDir, ...facts(), leak: failed });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(LeakCheckFailure);
    expect((error as Error).message).toMatch(/gmail_messages\.title/);
    expect(existsSync(workDir)).toBe(false);
    expect(existsSync(frozenDir)).toBe(false);
  });

  it('refuses a fixture whose manifest is missing or whose content changed', () => {
    const { workDir, frozenDir } = work();
    freezeFixture({ workDir, frozenDir, ...facts() });
    chmodSync(frozenDir, 0o755);
    chmodSync(join(frozenDir, 'preferences.json'), 0o644);
    writeFileSync(join(frozenDir, 'preferences.json'), '{"changed":true}');
    expect(() => verifyFixture(frozenDir)).toThrow(FixtureIntegrityError);
    rmSync(join(frozenDir, MANIFEST_FILE));
    expect(() => verifyFixture(frozenDir)).toThrow(/manifest/);
  });
});
