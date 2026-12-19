/**
 * add-personal-test-profiles design D9: the rules of the leak check that the first real build showed to be wrong. The
 * source is a small database with real table and column names and invented values of the same shape as the values of
 * that build; the fixture is a folder in the temporary folder. Addresses use example.com, phone numbers 555-01xx.
 */
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/index';
import {
  LeakNeedles,
  collectLeakNeedles,
  generatedFileSamples,
  searchFixture,
} from '../../scripts/personal-profiles/leakCheck';

const KEY = Buffer.alloc(32, 6);
const DICTIONARY = new Set(['hello']);
let root = '';
let needles: LeakNeedles;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-leak-rules-')));
  const db = new Database(join(root, 'source.db'));
  db.exec(`
    CREATE TABLE gmail_messages(provider_revision TEXT, body TEXT, body_format TEXT);
    CREATE TABLE slack_profiles(phone TEXT, real_name TEXT);
    CREATE TABLE whatsapp_chats(name TEXT);
    CREATE TABLE apple_notes_folders(folder_key TEXT);
    CREATE TABLE slack_emoji(name TEXT);
    CREATE TABLE source_checkpoints(checkpoint_json TEXT);
  `);
  // A code under an enum key of a JSON column: the JSON rule keeps it.
  db.prepare('INSERT INTO source_checkpoints VALUES(?)').run(JSON.stringify({ kind: 'zephyrsheet-mode' }));
  // A Gmail history id: 7 digits, of an opaque column.
  db.prepare('INSERT INTO gmail_messages VALUES(?,?,?)').run(
    '7350543',
    'Hello Kkkkkkkkkk Zephyrword Zephyrsheet uslackbot',
    'text',
  );
  db.prepare('INSERT INTO slack_profiles VALUES(?,?)').run('+1 202-555-0143', 'Avery Quillon');
  db.prepare('INSERT INTO slack_profiles VALUES(?,?)').run('555-0177', 'Jordan Quillon');
  // The official WhatsApp account names itself with its own address.
  db.prepare('INSERT INTO whatsapp_chats VALUES(?)').run('0@s.whatsapp.net');
  db.prepare('INSERT INTO apple_notes_folders VALUES(?)').run('DefaultFolder-CloudKit');
  db.prepare('INSERT INTO apple_notes_folders VALUES(?)').run('ZephyrFolder-CloudKit');
  for (const name of ['aaaaaa', 'booooo', 'zephyr-party']) db.prepare('INSERT INTO slack_emoji VALUES(?)').run(name);
  needles = collectLeakNeedles(db as unknown as Db, { key: KEY, dictionary: DICTIONARY });
  db.close();
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function fixtureWith(files: Record<string, string | Buffer>): string {
  const dir = realpathSync(mkdtempSync(join(root, 'fixture-')));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

describe('the collection rules of the leak check', () => {
  it('skips digit values of fewer than 10 digits as short-number, and checks only phone numbers as phone forms', () => {
    expect(needles.has('7350543')).toBe(false);
    expect(needles.has('2025550143')).toBe(true);
    expect(needles.has('5550177')).toBe(false);
    expect(needles.skipped['short-number']).toBeGreaterThanOrEqual(2);
    // The history id is no phone number: no find inside a hash or an id.
    expect(searchFixture(needles, fixtureWith({ 'connector-state/a.txt': 'rev 7350543 and 5550177 ok' })).passed).toBe(
      true,
    );
  });

  it('skips a value that the opaque rule keeps (only structure parts, or a provider constant) as kept', () => {
    expect(needles.has('0@s.whatsapp.net')).toBe(false);
    expect(needles.has('DefaultFolder-CloudKit')).toBe(false);
    expect(needles.has('ZephyrFolder-CloudKit')).toBe(true);
    // A word of text that is a whole provider constant, in any letter case (a lower-case search key of Slackbot).
    expect(needles.has('uslackbot')).toBe(false);
    expect(needles.skipped.kept).toBeGreaterThanOrEqual(2);
  });

  it('skips a value of fewer than 3 distinct characters as repeat', () => {
    for (const value of ['aaaaaa', 'booooo', 'Kkkkkkkkkk']) expect(needles.has(value), value).toBe(false);
    expect(needles.skipped.repeat).toBeGreaterThanOrEqual(3);
    expect(needles.has('Zephyrword')).toBe(true);
  });
});

describe('the common words of the leak check', () => {
  it('reads the JSON keys of every row of a JSON column, also after the column reached its word limit', () => {
    const db = new Database(join(root, 'keys.db'));
    db.exec('CREATE TABLE gmail_messages(provider_revision TEXT, body TEXT, body_format TEXT)');
    db.exec('CREATE TABLE source_record_versions(value_json TEXT)');
    db.prepare('INSERT INTO gmail_messages VALUES(?,?,?)').run('1', 'Hello Zephyrkeyname', 'text');
    db.prepare('INSERT INTO source_record_versions VALUES(?)').run(JSON.stringify({ note: 'Quillon wordone' }));
    db.prepare('INSERT INTO source_record_versions VALUES(?)').run(JSON.stringify({ zephyrKeyname: [] }));
    const limited = collectLeakNeedles(db as unknown as Db, {
      key: KEY,
      dictionary: DICTIONARY,
      limits: { wordsPerColumn: 1 },
    });
    db.close();
    expect(limited.columnsAtLimit).toBe(1);
    expect(limited.has('Zephyrkeyname')).toBe(false);
  });
});

describe('the exclusions of the leak check', () => {
  it('counts a word of the kept settings of preferences.json as settings, but not a name there', () => {
    const dir = fixtureWith({
      'preferences.json': JSON.stringify({ permissions: { zephyrword: 'granted' }, owner: 'Avery Quillon' }),
    });
    const report = searchFixture(needles, dir, { details: true });
    expect(report.details).toContainEqual(expect.objectContaining({ value: 'Zephyrword', excluded: 'settings' }));
    expect(report.finds).toContainEqual(expect.objectContaining({ location: 'preferences.json', class: 'pseudonym' }));
  });

  it('counts a word of a JSON code that the JSON rule keeps as keep-value', () => {
    const report = searchFixture(needles, fixtureWith({ 'connector-state/a.json': '{"kind":"zephyrsheet-mode"}' }), {
      details: true,
    });
    expect(report.passed).toBe(true);
    expect(report.details).toContainEqual(expect.objectContaining({ value: 'Zephyrsheet', excluded: 'keep-value' }));
  });

  it('counts the filler word of a generated image with a letter of its checksum after it as generated-file', async () => {
    const words = new LeakNeedles();
    const origin = words.origin({ table: 'notes', column: 'body', class: 'text' });
    words.add('Fixtures', origin);
    const dir = fixtureWith({ 'slack-emoji/a.png': Buffer.from('tEXtComment\u0000fixture fixture fixtures~ß') });
    const report = searchFixture(words, dir, { generated: await generatedFileSamples(), details: true });
    expect(report.passed).toBe(true);
    expect(report.details).toContainEqual(expect.objectContaining({ value: 'Fixtures', excluded: 'generated-file' }));
  });
});
