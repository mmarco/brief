/** Fresh-profile defaults (simplify-ai-provider-settings D7): what a new profile starts with, and what a damaged one does not. */
import { afterEach, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import { priorityContextSettings, setPriorityContextSettings } from '../db/inbox/priorities';
import { readPrefs, updatePrefs } from './prefs-store';
import { isFreshProfile, openProfileDb } from './freshProfile';

const dirs: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function profile(): { prefsFile: string; dbFile: string } {
  const root = mkdtempSync(join(tmpdir(), 'brief-fresh-profile-'));
  dirs.push(root);
  return { prefsFile: join(root, 'preferences.json'), dbFile: join(root, 'brief.db') };
}

function start(paths: { prefsFile: string; dbFile: string }): Db {
  const db = openProfileDb(paths, (path) => open(path));
  dbs.push(db);
  return db;
}

it('fresh profile turns both history choices on', () => {
  const paths = profile();
  expect(isFreshProfile(paths)).toBe(true);

  const db = start(paths);

  expect(priorityContextSettings(db)).toMatchObject({ historyEnabled: true, includeSentReplies: true });
  // The first start leaves a preferences file, so the next start is not "a database without preferences".
  expect(existsSync(paths.prefsFile)).toBe(true);
  expect(readPrefs(paths.prefsFile).llm?.priorityMatchingConsent).toBe(true);
  expect(isFreshProfile(paths)).toBe(false);
});

it('fresh profile keeps its choices at the next start', () => {
  const paths = profile();
  start(paths).close();
  dbs.splice(0);
  const db = start(paths);
  setPriorityContextSettings(db, { includeSentReplies: false });
  db.close();
  dbs.splice(0);

  const again = start(paths);

  expect(priorityContextSettings(again)).toMatchObject({ historyEnabled: true, includeSentReplies: false });
  expect(readPrefs(paths.prefsFile).llm?.priorityMatchingConsent).toBe(true);
});

it('v24 profile with both off keeps them off', () => {
  const paths = profile();
  open(paths.dbFile).close();
  updatePrefs(paths.prefsFile, { llm: { priorityMatchingConsent: true } });

  const db = start(paths);

  expect(priorityContextSettings(db)).toMatchObject({ historyEnabled: false, includeSentReplies: false });
  expect(readPrefs(paths.prefsFile).llm?.priorityMatchingConsent).toBe(true);
});

/** A profile an older build left: a database and a version 23 preferences file, matching off and no consent. */
function v23Profile(): { prefsFile: string; dbFile: string } {
  const paths = profile();
  open(paths.dbFile).close();
  writeFileSync(
    paths.prefsFile,
    JSON.stringify({
      version: 23,
      permissions: { full_disk_access: 'unprompted', automation: 'unprompted' },
      llm: { ask: { backend: 'anthropic' }, priorityMatching: false, priorityMatchingConsent: false },
    }),
  );
  return paths;
}

it('v23 profile with history off turns both on', () => {
  const paths = v23Profile();
  expect(isFreshProfile(paths)).toBe(false);

  const db = start(paths);

  // Owner decision 2026-12-12 (default-on-matching-at-upgrade): the upgrade turns all four on once.
  expect(priorityContextSettings(db)).toMatchObject({ historyEnabled: true, includeSentReplies: true });
  // The preferences are saved, so the next start reads version 24 and does not repeat the write.
  expect(JSON.parse(readFileSync(paths.prefsFile, 'utf-8')).version).toBe(24);
  expect(readPrefs(paths.prefsFile).llm).toMatchObject({ priorityMatching: true, priorityMatchingConsent: true });
});

it("second start after upgrade keeps user's off choice", () => {
  const paths = v23Profile();
  const db = start(paths);
  setPriorityContextSettings(db, { historyEnabled: false, includeSentReplies: false });
  updatePrefs(paths.prefsFile, { llm: { priorityMatching: false, priorityMatchingConsent: false } });
  db.close();
  dbs.splice(0);

  const again = start(paths);

  expect(priorityContextSettings(again)).toMatchObject({ historyEnabled: false, includeSentReplies: false });
  expect(readPrefs(paths.prefsFile).llm).toMatchObject({ priorityMatching: false, priorityMatchingConsent: false });
});

it('db without prefs file is not fresh', () => {
  const paths = profile();
  open(paths.dbFile).close();

  expect(isFreshProfile(paths)).toBe(false);
  const db = start(paths);
  expect(priorityContextSettings(db)).toMatchObject({ historyEnabled: false, includeSentReplies: false });
});

it('unreadable prefs file is not fresh', () => {
  const paths = profile();
  writeFileSync(paths.prefsFile, '{ not json');

  expect(isFreshProfile(paths)).toBe(false);
  const db = start(paths);
  expect(priorityContextSettings(db)).toMatchObject({ historyEnabled: false, includeSentReplies: false });
  expect(readPrefs(paths.prefsFile).llm?.priorityMatchingConsent).toBe(false);
});

it('db without prefs file reads consent false', () => {
  const paths = profile();
  open(paths.dbFile).close();
  // A missing file reads as the defaults, which give consent for a fresh profile.
  expect(readPrefs(paths.prefsFile).llm?.priorityMatchingConsent).toBe(true);

  start(paths);

  expect(existsSync(paths.prefsFile)).toBe(true);
  expect(readPrefs(paths.prefsFile).llm?.priorityMatchingConsent).toBe(false);
});
