/**
 * add-personal-test-profiles task 5.2: the leak check (design D9). The source is a generated profile and the fixture
 * is made from it by the routine's own steps, both in the temporary folder. A planted source value must be found in a
 * table, in a free page and in a file, and the report must name the table and class but never the value.
 */
import Database from 'better-sqlite3';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/index';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { anonymizeProfile } from '../../scripts/personal-profiles/anonymize';
import {
  MIN_NEEDLE_CHARS,
  collectLeakNeedles,
  formatLeakAggregate,
  formatLeakReport,
  leakCheck,
  searchFixture,
  type LeakNeedles,
} from '../../scripts/personal-profiles/leakCheck';
import { rebuildSearchIndex } from '../../scripts/personal-profiles/rebuild';
import { sampleProfile } from '../../scripts/personal-profiles/sample';
import { PERSON, PHONE, SOURCE_WORD, makeGeneratedProfile } from './generatedProfile';

const KEY = Buffer.alloc(32, 3);
/** A small, fixed list of common words, so that the result does not depend on the machine's word list. */
const DICTIONARY = new Set(['planning', 'thursday', 'regards', 'meeting', 'review', 'hello']);
let root = '';
let source = '';
let fixture = '';
let needles: LeakNeedles;

function openSource(): Db {
  return new Database(join(source, 'brief.db'), { readonly: true }) as Db;
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-leak-')));
  source = join(root, 'source');
  fixture = join(root, 'fixture');
  await makeGeneratedProfile(source);
  cpSync(source, fixture, { recursive: true });
  rmSync(join(fixture, 'browser-profile'), { recursive: true, force: true });
  sampleProfile(fixture, { fraction: 0.5, key: KEY, sourceKinds: SOURCE_KINDS });
  await anonymizeProfile(fixture, { key: KEY });
  await rebuildSearchIndex(fixture);
  const db = openSource();
  needles = collectLeakNeedles(db, { key: KEY, dictionary: DICTIONARY });
  db.close();
}, 60_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

let copies = 0;
function copyOfFixture(): string {
  const dir = join(root, `copy-${++copies}`);
  cpSync(fixture, dir, { recursive: true });
  return dir;
}

describe('leak check', () => {
  it('collects the pseudonym values and long words of the source, with the skipped counts', () => {
    expect(needles.checked).toBeGreaterThan(50);
    expect(needles.has(PERSON(3))).toBe(true);
    expect(needles.has(SOURCE_WORD)).toBe(true);
    // Too short, a common word, a form that the fake text can make, a value that the rule keeps: never checked.
    expect(needles.skipped.short).toBeGreaterThan(0);
    expect(needles.has('Thursday')).toBe(false);
    expect(MIN_NEEDLE_CHARS).toBeGreaterThanOrEqual(5);
  });

  it('adds the national forms of the phone values, from phone columns and WhatsApp phone addresses', () => {
    const national = Array.from({ length: 100 }, (_, n) => PHONE(n).slice(2));
    expect(national.some((form) => needles.has(form))).toBe(true);
    expect(national.some((form) => needles.has(`(${form.slice(0, 3)}) ${form.slice(3, 6)}-${form.slice(6)}`))).toBe(
      true,
    );
  });

  it('reads the words of every row and stops at the word limit, counted as limit', () => {
    const db = openSource();
    const limited = collectLeakNeedles(db, { key: KEY, dictionary: DICTIONARY, limits: { words: 1 } });
    db.close();
    expect(limited.has(SOURCE_WORD) || limited.skipped.limit > 0).toBe(true);
    expect(limited.skipped.limit).toBeGreaterThan(0);
    expect(limited.checked).toBeLessThan(needles.checked);
  });

  it('passes a clean fixture', () => {
    const report = searchFixture(needles, fixture);
    expect(report.finds).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.searched.files).toBeGreaterThan(1);
    expect(report.searched.bytes).toBeGreaterThan(100_000);
  });

  it('finds a planted source value in a table and reports the table and class without the value', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    db.prepare('UPDATE gmail_messages SET title=? WHERE rowid=(SELECT min(rowid) FROM gmail_messages)').run(
      `Re: ${PERSON(3)}`,
    );
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const report = searchFixture(needles, dir);
    expect(report.passed).toBe(false);
    expect(report.finds).toContainEqual(
      expect.objectContaining({ location: 'database: gmail_messages', class: 'pseudonym' }),
    );
    const text = [...formatLeakReport(report), JSON.stringify(report)].join('\n');
    expect(text).not.toContain(PERSON(3));
    expect(text).not.toContain('person3');
    expect(text).toMatch(/gmail_messages/);
  });

  it('finds a source value in a free page of the database', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    db.pragma('secure_delete = OFF');
    db.exec('CREATE TABLE scratch(x TEXT)');
    db.prepare('INSERT INTO scratch VALUES(?)').run(`${SOURCE_WORD} ${'x'.repeat(5000)}`);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.exec('DROP TABLE scratch');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const report = searchFixture(needles, dir);
    expect(report.passed).toBe(false);
    expect(report.finds).toContainEqual(expect.objectContaining({ location: 'database: free pages', class: 'text' }));
    expect(JSON.stringify(report)).not.toContain(SOURCE_WORD);
  });

  it('finds a source value in a file, in UTF-16 and in another letter case', () => {
    const dir = copyOfFixture();
    mkdirSync(join(dir, 'connector-state'), { recursive: true });
    writeFileSync(join(dir, 'connector-state', 'note.txt'), Buffer.from(`left ${SOURCE_WORD} here`, 'utf16le'));
    writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ owner: PERSON(4).toUpperCase() }));
    const report = searchFixture(needles, dir);
    expect(report.passed).toBe(false);
    expect(report.finds).toContainEqual(expect.objectContaining({ location: 'connector-state', class: 'text' }));
    expect(report.finds).toContainEqual(expect.objectContaining({ location: 'preferences.json', class: 'pseudonym' }));
    expect(formatLeakReport(report).join('\n')).not.toMatch(/person4|PERSON4|Quillamorphic/i);
  });

  it('counts a find in the pages of an index for the table of the index', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    db.exec('CREATE TABLE scratch_unique(x TEXT UNIQUE)');
    db.prepare('INSERT INTO scratch_unique VALUES(?)').run(PERSON(3));
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const report = searchFixture(needles, dir);
    const places = report.finds.map((find) => find.location);
    expect(places).toContain('database: scratch_unique');
    expect(places.filter((place) => place.includes('autoindex'))).toEqual([]);
  });

  it('gives the details of each value and place, and counts by place without a value', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    db.prepare('UPDATE gmail_messages SET title=? WHERE rowid=(SELECT min(rowid) FROM gmail_messages)').run(
      `Re: ${PERSON(3)} ok`,
    );
    const rowid = db.prepare('SELECT min(rowid) FROM gmail_messages').pluck().get() as number;
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ owner: PERSON(3).replace('@', '%40') }));
    const report = searchFixture(needles, dir, { details: true });
    const details = report.details ?? [];
    expect(details).toContainEqual(
      expect.objectContaining({
        value: PERSON(3),
        class: 'pseudonym',
        form: 'plain',
        place: 'database: gmail_messages',
        // The raw pass found it in a page of the table, and the SQLite pass gave the row and column.
        pass: 'both',
        offset: expect.any(Number) as number,
        rowid,
        column: 'title',
        before: 'Re: ',
        match: PERSON(3),
        after: ' ok',
      }),
    );
    expect(details).toContainEqual(
      expect.objectContaining({ value: PERSON(3), form: 'url', place: 'preferences.json', pass: 'raw', offset: 10 }),
    );
    const aggregate = formatLeakAggregate(details).join('\n');
    expect(aggregate).toMatch(/database: gmail_messages: \d+ values/);
    expect(aggregate).toMatch(/by shape: .*has-@/);
    expect(aggregate).toMatch(/by form: .*url 1/);
    expect(aggregate).not.toContain('person3');
    // Without the option there are no details.
    expect(searchFixture(needles, dir).details).toBeUndefined();
  });

  it('counts a raw find in a live record only when the SQLite pass finds it there, and counts deleted bytes', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    // Two fields of one record whose bytes join into the word: no value of the table holds it.
    db.exec('CREATE TABLE scratch_pair(a TEXT, b TEXT)');
    db.prepare('INSERT INTO scratch_pair VALUES(?, ?)').run(
      `aa ${SOURCE_WORD.slice(0, 5)}`,
      `${SOURCE_WORD.slice(5)} bb`,
    );
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const joined = searchFixture(needles, dir, { details: true });
    expect(joined.unconfirmed).toBeGreaterThan(0);
    expect(joined.passed).toBe(true);

    // The bytes of a deleted row stay in a live page of the table when secure_delete is off: they count.
    const again = new Database(join(dir, 'brief.db'));
    again.pragma('secure_delete = OFF');
    again.exec('CREATE TABLE scratch_rows(x TEXT)');
    for (let n = 0; n < 5; n++) again.prepare('INSERT INTO scratch_rows VALUES(?)').run(`row ${n} ${'x'.repeat(50)}`);
    again.prepare('INSERT INTO scratch_rows VALUES(?)').run(`gone ${SOURCE_WORD} here`);
    again.prepare('DELETE FROM scratch_rows WHERE x LIKE ?').run('gone%');
    again.pragma('wal_checkpoint(TRUNCATE)');
    again.close();
    const deleted = searchFixture(needles, dir, { details: true });
    expect(deleted.passed).toBe(false);
    expect(deleted.finds).toContainEqual(
      expect.objectContaining({ location: 'database: scratch_rows', class: 'text' }),
    );
    expect(deleted.details).toContainEqual(
      expect.objectContaining({ value: SOURCE_WORD, pass: 'raw', area: 'deleted', table: 'scratch_rows' }),
    );
  });

  it('takes freed bytes next to an unclear letter as a stale copy when a live value of the table holds the longer word', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    db.pragma('secure_delete = OFF');
    db.exec('CREATE TABLE scratch_stale(n INTEGER, x TEXT)');
    for (let n = 0; n < 5; n++) db.prepare('INSERT INTO scratch_stale VALUES(?, ?)').run(n, `row ${'x'.repeat(50)}`);
    // The byte before the value's first letter is the last byte of the integer 200 (0xC8), which is no text. The first
    // letter belongs to a longer word.
    const value = `e${SOURCE_WORD.toLowerCase()} kept `.padEnd(60, 'x');
    db.prepare('INSERT INTO scratch_stale VALUES(?, ?)').run(200, value);
    db.prepare('INSERT INTO scratch_stale VALUES(?, ?)').run(201, value);
    // The freed bytes of one row equal the live value of the other.
    db.prepare('DELETE FROM scratch_stale WHERE n=201').run();
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const report = searchFixture(needles, dir);
    expect(report.passed).toBe(true);

    // Without the live row the same bytes may be a whole value after its record header: they count.
    const again = new Database(join(dir, 'brief.db'));
    again.pragma('secure_delete = OFF');
    again.prepare('DELETE FROM scratch_stale WHERE n=200').run();
    again.pragma('wal_checkpoint(TRUNCATE)');
    again.close();
    expect(searchFixture(needles, dir).passed).toBe(false);
  });

  it('labels each detail with the source table and column and with the fixture table and column', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    db.prepare('UPDATE gmail_messages SET title=? WHERE rowid=(SELECT min(rowid) FROM gmail_messages)').run(
      `Re: ${PERSON(3)} ok`,
    );
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const detail = searchFixture(needles, dir, { details: true }).details?.find((d) => d.value === PERSON(3));
    expect(detail).toMatchObject({ table: 'gmail_messages', column: 'title' });
    expect(detail?.originTable).toEqual(expect.any(String));
    expect(detail?.originColumn).toEqual(expect.any(String));
    expect(detail?.origin).toBe(`${detail?.originTable}.${detail?.originColumn}`);
  });

  it('does not count a value that is in the fixture schema, and counts it as schema', () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    // A whole word of the schema text (an identifier that is part of a longer one is no find at all).
    db.exec(`CREATE VIEW scratch_view AS SELECT 1 AS ${SOURCE_WORD.toLowerCase()}`);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const report = searchFixture(needles, dir, { details: true });
    expect(report.passed).toBe(true);
    expect(report.skipped.schema).toBeGreaterThan(needles.skipped.schema);
    expect(report.details).toContainEqual(
      expect.objectContaining({ value: SOURCE_WORD, place: 'database: sqlite_schema', excluded: 'schema' }),
    );
    // The collection is unchanged, so the next fixture is checked on its own.
    expect(needles.excluded.size).toBe(needles.skipped['keep-value'] + needles.skipped['kept-vocabulary']);
  });

  it('runs the collection and the search in one call on handles that the caller gives', async () => {
    const db = openSource();
    const report = await leakCheck({ source: db, fixtureDir: fixture, key: KEY, dictionary: DICTIONARY });
    db.close();
    expect(report.passed).toBe(true);
    expect(formatLeakReport(report).join('\n')).toMatch(/checked/);
  });
});
