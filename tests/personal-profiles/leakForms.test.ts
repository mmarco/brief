/**
 * add-personal-test-profiles design D9: the encoded forms of the leak check. Each case plants one encoded form of a
 * source value in a file of a generated fixture directory in the temporary folder, and the check must fail. The values
 * are invented; addresses use example.com and phone numbers use 555-01xx.
 */
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LeakNeedles, MIN_WORD_LETTERS, searchFixture } from '../../scripts/personal-profiles/leakCheck';

const NAME = 'José Quillamorph';
const EMAIL = 'avery.quillon@example.com';
const SORT_NAME = 'Quillon, Avery';
const LOCAL_PHONE = '555-0143';
const PHONE = '+1 (202) 555-0177';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function needles(): LeakNeedles {
  const out = new LeakNeedles();
  const origin = out.origin({ table: 'contacts', column: 'value', class: 'pseudonym' });
  out.add(NAME, origin);
  out.add(EMAIL, origin);
  out.add(SORT_NAME, origin);
  out.addPhoneForms(LOCAL_PHONE, origin);
  out.addPhoneForms(PHONE, origin);
  return out;
}
const NEEDLES = needles();

/** A fixture directory whose only file holds `content` between neutral bytes. */
function fixtureWith(content: string | Buffer): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-leak-forms-')));
  made.push(dir);
  mkdirSync(join(dir, 'connector-state'));
  const body = Buffer.concat([Buffer.from('<p>start '), Buffer.from(content), Buffer.from(' end</p>')]);
  writeFileSync(join(dir, 'connector-state', 'note.txt'), body);
  return dir;
}

const found = (content: string | Buffer): boolean => !searchFixture(NEEDLES, fixtureWith(content)).passed;

describe('the encoded forms of the leak check', () => {
  it('passes neutral content', () => {
    expect(found('Avery quill on example dot com, call later')).toBe(false);
  });

  it('finds URL-encoded forms in upper and lower hex, with %20 or + for a space', () => {
    expect(found(encodeURIComponent(EMAIL))).toBe(true);
    expect(found('avery.quillon%40example.com')).toBe(true);
    expect(found('Jos%C3%A9%20Quillamorph')).toBe(true);
    expect(found('jos%c3%a9+quillamorph')).toBe(true);
    expect(found('Quillon%2C%20Avery')).toBe(true);
    expect(found('avery.quillon%2540example.com')).toBe(false);
  });

  it('finds HTML-entity forms of @ and of non-ASCII letters', () => {
    expect(found('avery.quillon&#64;example.com')).toBe(true);
    expect(found('avery.quillon&#x40;example.com')).toBe(true);
    expect(found('avery.quillon&commat;example.com')).toBe(true);
    expect(found('Jos&#233; Quillamorph')).toBe(true);
    expect(found('Jos&#xE9; Quillamorph')).toBe(true);
    expect(found('Jos&eacute; Quillamorph')).toBe(true);
  });

  it('finds JSON \\u escapes of @ and of non-ASCII letters', () => {
    expect(found('avery.quillon\\u0040example.com')).toBe(true);
    expect(found('Jos\\u00E9 Quillamorph')).toBe(true);
  });

  it('finds base64 at each of the three byte alignments', () => {
    for (const prefix of ['', 'a', 'ab'])
      for (const value of [EMAIL, NAME])
        expect(found(Buffer.from(`${prefix}${value} and more`).toString('base64')), `${prefix}|${value}`).toBe(true);
  });

  it('finds quoted-printable forms of non-ASCII letters', () => {
    expect(found('Jos=C3=A9 Quillamorph')).toBe(true);
    expect(found('Jos=C3=A9_Quillamorph')).toBe(true);
  });

  it('finds the NFD form and other letter cases of non-ASCII letters', () => {
    expect(found(NAME.normalize('NFD'))).toBe(true);
    expect(found(NAME.toUpperCase())).toBe(true);
    expect(found(NAME.toLowerCase())).toBe(true);
    expect(found(Buffer.from(NAME.toUpperCase().normalize('NFD'), 'utf16le'))).toBe(true);
  });

  it('finds national phone forms of 10 digits or more, as stored and without separators, as whole digit runs', () => {
    // A form of fewer than 10 digits is a chance match in any id or hash: it is skipped as short-number.
    expect(NEEDLES.skipped['short-number']).toBeGreaterThan(0);
    expect(found(`call ${LOCAL_PHONE} today`)).toBe(false);
    expect(found('call 5550143 today')).toBe(false);
    expect(found('tel 2025550177.')).toBe(true);
    expect(found('(202) 555-0177')).toBe(true);
    expect(found('12025550177')).toBe(true);
    // Inside a longer digit run (a time stamp, an id), the digits are a chance match.
    expect(found('id 8455501439 and 92025550177999')).toBe(false);
    expect(found('id 92025550177 and 84555-0143')).toBe(false);
    expect(found('id 202555017799 and 555014399')).toBe(false);
  });

  it('finds a word only as a whole word, in UTF-8 and in UTF-16', () => {
    const words = new LeakNeedles();
    words.add('Zephyrline', words.origin({ table: 'notes', column: 'body', class: 'text' }));
    const foundWord = (content: string | Buffer): boolean => !searchFixture(words, fixtureWith(content)).passed;
    for (const hit of ['a zephyrline.', '"Zephyrline"', 'ZEPHYRLINE-x', '(zephyrline)'])
      expect(foundWord(hit), hit).toBe(true);
    for (const miss of ['zephyrlines', 'xzephyrline', '_zephyrline', 'zephyrline9'])
      expect(foundWord(miss), miss).toBe(false);
    expect(foundWord('éZephyrline')).toBe(false);
    expect(foundWord(Buffer.from(' Zephyrline ', 'utf16le'))).toBe(true);
    // The text around the word is UTF-16 too, as in a real file (the big-endian form also matches one byte later).
    expect(foundWord(Buffer.from(' axZephyrline ', 'utf16le'))).toBe(false);
    expect(foundWord(Buffer.from(' Zephyrlineé ', 'utf16le'))).toBe(false);
  });

  it('finds a pseudonym value only where no letter or digit touches its letter or digit ends', () => {
    expect(found(`<${EMAIL}>`)).toBe(true);
    expect(found(`9${EMAIL}`)).toBe(false);
    expect(found(`x${NAME}`)).toBe(false);
    // Base64 is cut from inside a longer run: its forms match anywhere.
    expect(found(`x${Buffer.from(`ab${EMAIL} and more`).toString('base64')}y`)).toBe(true);
  });

  /** A database of one table in a fixture folder, made by `build`, in write-ahead mode and checkpointed. */
  function databaseFixture(build: (db: Database.Database) => void): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-leak-pages-')));
    made.push(dir);
    const db = new Database(join(dir, 'brief.db'));
    db.pragma('journal_mode = WAL');
    db.pragma('secure_delete = OFF');
    build(db);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    return dir;
  }
  const wordNeedles = (): LeakNeedles => {
    const out = new LeakNeedles();
    out.add('Zephyrline', out.origin({ table: 'notes', column: 'body', class: 'text' }));
    return out;
  };

  it('judges the pages of the schema table by the schema, also their freed bytes', () => {
    const dir = databaseFixture((db) => {
      db.exec('CREATE TABLE notes(body TEXT)');
      // A dropped view leaves its schema record in the freed space of a schema page.
      db.exec('CREATE VIEW scratch_view AS SELECT 1 AS zephyrline, 2 AS two');
      db.exec('DROP VIEW scratch_view');
    });
    expect(readFileSync(join(dir, 'brief.db')).includes('zephyrline')).toBe(true);
    const report = searchFixture(wordNeedles(), dir);
    expect(report.passed).toBe(true);
    expect(report.unconfirmed).toBeGreaterThan(0);
  });

  it('counts bytes after the payload of a live overflow page, which no value holds', () => {
    let pages: number[] = [];
    let size = 0;
    const dir = databaseFixture((db) => {
      db.exec('CREATE TABLE notes(body TEXT)');
      // The overflow of 3711 bytes leaves the end of its page unused (page size 4096).
      db.prepare('INSERT INTO notes VALUES(?)').run('a'.repeat(4200));
      db.pragma('wal_checkpoint(TRUNCATE)');
      pages = db
        .prepare("SELECT pageno FROM dbstat WHERE name='notes' AND pagetype='overflow'")
        .pluck()
        .all() as number[];
      size = db.pragma('page_size', { simple: true }) as number;
    });
    const path = join(dir, 'brief.db');
    const file = readFileSync(path);
    // The last page of the chain has no next page; its payload is a run of `a`, then unused bytes.
    const last = pages.find((page) => file.readUInt32BE((page - 1) * size) === 0)!;
    const start = (last - 1) * size;
    const tail = file.subarray(start, start + size).lastIndexOf(0x61) + 100;
    expect(tail).toBeLessThan(size - 20);
    Buffer.from(' Zephyrline ').copy(file, start + tail);
    writeFileSync(path, file);
    const report = searchFixture(wordNeedles(), dir, { details: true });
    expect(report.passed).toBe(false);
    expect(report.details).toContainEqual(expect.objectContaining({ area: 'overflow', table: 'notes' }));
  });

  it('finds a value that a page boundary splits in the database, through SQLite', () => {
    // A small page size puts a long value on many overflow pages; each overflow page starts with a 4-byte pointer.
    let dir = '';
    for (let pad = 0; pad < 600 && !dir; pad++) {
      const candidate = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-leak-split-')));
      made.push(candidate);
      const db = new Database(join(candidate, 'brief.db'));
      db.pragma('page_size = 512');
      db.exec('CREATE TABLE notes(body TEXT)');
      db.prepare('INSERT INTO notes VALUES(?)').run(`${'y'.repeat(1000 + pad)} ${EMAIL} ${'y'.repeat(1000)}`);
      db.close();
      if (!readFileSync(join(candidate, 'brief.db')).includes(EMAIL)) dir = candidate;
    }
    expect(dir).not.toBe('');
    const report = searchFixture(NEEDLES, dir);
    expect(report.passed).toBe(false);
    expect(report.finds).toContainEqual(expect.objectContaining({ location: 'database: notes', class: 'pseudonym' }));
  });

  it('checks words of 7 letters or more', () => {
    expect(MIN_WORD_LETTERS).toBe(7);
  });
});
