import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { evaluateBootFda, probeFda, startFdaWatcher } from './fda.js';
import { readPrefs, updatePrefs, writePrefs } from './prefs-store.js';

// The default probe path is under the home folder; each test gets its own temporary home.
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('node:os', async (actual) => ({ ...(await actual<typeof import('node:os')>()), homedir: () => home.dir }));

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'brief-fda-'));
  home.dir = join(dataDir, 'home');
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function sqliteFile(path: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  const db = new Database(path);
  db.exec('CREATE TABLE x (id INTEGER)');
  db.close();
  return path;
}

describe('probeFda default path: the iMessage chat.db', () => {
  it('returns "granted" when the iMessage chat.db opens', () => {
    sqliteFile(join(home.dir, 'Library', 'Messages', 'chat.db'));
    expect(probeFda()).toBe('granted');
  });

  it('returns "no-file" when only the Apple Notes NoteStore is present', () => {
    sqliteFile(join(home.dir, 'Library', 'Group Containers', 'group.com.apple.notes', 'NoteStore.sqlite'));
    expect(probeFda()).toBe('no-file');
  });

  it('the boot evaluation reads the iMessage chat.db by default', () => {
    const prefsPath = join(dataDir, 'prefs.json');
    sqliteFile(join(home.dir, 'Library', 'Messages', 'chat.db'));
    evaluateBootFda(prefsPath);
    expect(readPrefs(prefsPath).permissions.full_disk_access).toBe('granted');
  });
});

describe('probeFda', () => {
  it('returns "granted" when the path opens cleanly via better-sqlite3', () => {
    const path = join(dataDir, 'chat.db');
    // Build a minimal valid SQLite file at the path. probeFda just
    // needs the file to be openable in read-only mode; schema doesn't
    // matter.
    const db = new Database(path);
    db.exec('CREATE TABLE x (id INTEGER)');
    db.close();
    expect(probeFda(path)).toBe('granted');
  });

  it('returns "no-file" when the path does not exist', () => {
    expect(probeFda(join(dataDir, 'does-not-exist.sqlite'))).toBe('no-file');
  });

  it('returns "denied" when the path exists but cannot be opened as a SQLite database', () => {
    // Approximate an EACCES condition by pointing at a directory.
    // better-sqlite3 throws because directories aren't valid SQLite
    // files; the function path is the same as the real EACCES case.
    const dirPath = join(dataDir, 'not-a-db');
    mkdirSync(dirPath);
    expect(probeFda(dirPath)).toBe('denied');
  });

  // Note: better-sqlite3's readonly open doesn't immediately validate
  // the file shape — a text file at the path opens "successfully" and
  // only fails on first query. The real EACCES path (FDA missing) is
  // what we care about, and a directory at the path is the closest
  // approximation in a unit test. The directory case above covers the
  // throws→denied branch.
});

describe('evaluateBootFda', () => {
  function makeProbe(): string {
    // Return a path that probes as "granted" — used to simulate the
    // "user just granted FDA" path.
    const path = join(dataDir, 'chat.db');
    const db = new Database(path);
    db.exec('CREATE TABLE x (id INTEGER)');
    db.close();
    return path;
  }

  it('returns "fda-granted" + clears pending flag + syncs prefs when probe succeeds and pending=true', () => {
    const prefsPath = join(dataDir, 'prefs.json');
    writePrefs(prefsPath, {
      permissions: {
        full_disk_access: 'denied',
        automation: 'unprompted',
      },
    });
    updatePrefs(prefsPath, { fda_check_pending: true });

    const banner = evaluateBootFda(prefsPath, makeProbe());

    expect(banner).toBe('fda-granted');
    const after = readPrefs(prefsPath);
    expect(after.permissions.full_disk_access).toBe('granted');
    expect(after.fda_check_pending).toBeUndefined();
  });

  it('returns "fda-still-denied" + clears pending flag when pending=true but probe still denies', () => {
    const prefsPath = join(dataDir, 'prefs.json');
    writePrefs(prefsPath, {
      permissions: {
        full_disk_access: 'denied',
        automation: 'unprompted',
      },
    });
    updatePrefs(prefsPath, { fda_check_pending: true });

    const banner = evaluateBootFda(prefsPath, join(dataDir, 'no-file.sqlite'));

    expect(banner).toBe('fda-still-denied');
    const after = readPrefs(prefsPath);
    expect(after.permissions.full_disk_access).toBe('denied');
    expect(after.fda_check_pending).toBeUndefined();
  });

  it('returns null but still syncs prefs when no pending flag was set (silent boot)', () => {
    const prefsPath = join(dataDir, 'prefs.json');
    writePrefs(prefsPath, {
      permissions: {
        full_disk_access: 'denied', // Stale: file is actually now granted
        automation: 'unprompted',
      },
    });
    // No pending flag set.

    const banner = evaluateBootFda(prefsPath, makeProbe());

    expect(banner).toBeNull();
    // Prefs synced to reality even without explicit user request.
    expect(readPrefs(prefsPath).permissions.full_disk_access).toBe('granted');
  });

  it('flips granted → denied when the user revoked FDA between launches', () => {
    const prefsPath = join(dataDir, 'prefs.json');
    writePrefs(prefsPath, {
      permissions: {
        full_disk_access: 'granted', // Was granted last run
        automation: 'unprompted',
      },
    });

    const banner = evaluateBootFda(prefsPath, join(dataDir, 'gone.sqlite'));

    expect(banner).toBeNull();
    expect(readPrefs(prefsPath).permissions.full_disk_access).toBe('denied');
  });
});

describe('startFdaWatcher', () => {
  it('fires onGrant exactly once when probe transitions denied → granted', async () => {
    const path = join(dataDir, 'chat.db');
    // Initially: file doesn't exist (probe → no-file → 'denied' for the watcher).
    let granted = 0;

    const watcher = startFdaWatcher({
      chatDbPath: path,
      intervalMs: 30,
      onGrant: () => {
        granted += 1;
      },
    });

    // Wait one interval — should not have fired yet.
    await new Promise((r) => setTimeout(r, 50));
    expect(granted).toBe(0);

    // Create the file → next tick should detect grant.
    const db = new Database(path);
    db.exec('CREATE TABLE x (id INTEGER)');
    db.close();

    await new Promise((r) => setTimeout(r, 80));
    expect(granted).toBe(1);

    // Subsequent ticks must NOT re-fire — watcher self-stops.
    await new Promise((r) => setTimeout(r, 100));
    expect(granted).toBe(1);

    watcher.stop(); // safe to call after self-stop
  });

  it('stop() cancels a pending tick before it fires', async () => {
    const path = join(dataDir, 'never-here.sqlite');
    let granted = 0;
    const watcher = startFdaWatcher({
      chatDbPath: path,
      intervalMs: 30,
      onGrant: () => {
        granted += 1;
      },
    });
    watcher.stop();
    await new Promise((r) => setTimeout(r, 100));
    expect(granted).toBe(0);
  });
});
