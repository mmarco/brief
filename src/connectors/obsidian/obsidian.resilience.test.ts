/**
 * Obsidian in the item resilience suite (make-source-imports-resilient 15.5, D13). The real driver
 * (`runObsidianSource`), the real connector and the real ingestion read a vault in a temporary folder, with the suite's
 * clock. The faults are real faults of the disk: a file and a folder that the user cannot read (mode 000).
 *
 * The vault holds 5 notes. The faults:
 * - `bad-item`: 1 note larger than Brief reads. It is set aside as 1 file.
 * - `dead-item`: 1 note that the disk does not let Brief read.
 * - `dead-container`: 1 folder that the disk does not let Brief list. It is set aside as 1 folder.
 * - `bad-page`: a folder walk has no page of its own form. The 1 answer of another form is a vault root that is no
 *   longer a folder: the source stops as "vault unavailable" (Obsidian has no browser account), after a first good
 *   check, and every held note stays.
 * - `item-returns`: the note of `dead-item`, made readable before the second check.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db';
import { bindObsidianVault } from '../../db/obsidian/obsidian';
import { ensureSourceAccount, setSourceEnabled } from '../../db/source/sourceAccounts';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
} from '../../index/testing/sourceItemResilience';
import { runObsidianSource } from '../../main/obsidianSourceDriver';
import { safeSyncError } from '../../main/sourceSyncErrors';
import { NOTE_ENVELOPE_LIMIT } from './read';

const NOTES = ['a.md', 'b.md', 'Sub/c.md', 'Sub/d.md', 'e.md'];
const START = Date.UTC(2026, 0, 1);

interface Vault {
  dir: string;
  vault: string;
  db: Db;
  accountId: string;
  write(rel: string, text: string | Buffer): void;
  run(): Promise<{ state: 'completed' | 'yielded' | 'failed'; errorCode?: string }>;
  close(): void;
}

/** A vault of 5 notes, bound to an account, with the suite's clock. */
function obsidianVault(clock: ResilienceClock): Vault {
  const dir = mkdtempSync(join(tmpdir(), 'brief-obsidian-resilience-'));
  const vault = join(dir, 'vault');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  const write = (rel: string, text: string | Buffer): void => {
    mkdirSync(join(vault, rel, '..'), { recursive: true });
    writeFileSync(join(vault, rel), text);
  };
  for (const note of NOTES) write(note, `# ${note}`);
  const db = open(join(dir, 'db'));
  const real = realpathSync(vault);
  const st = statSync(real, { bigint: true });
  const accountId = ensureSourceAccount(db, 'obsidian', `obsidian:${real}`).id;
  setSourceEnabled(db, accountId, true);
  bindObsidianVault(db, accountId, { path: real, device: String(st.dev), inode: String(st.ino), name: 'vault' }, 1);
  return {
    dir,
    vault,
    db,
    accountId,
    write,
    async run() {
      try {
        const result = await runObsidianSource(db, {
          accountId,
          signal: new AbortController().signal,
          timeZone: 'UTC',
          now: () => clock.now(),
        });
        return { state: result.yielded ? 'yielded' : 'completed' };
      } catch (error) {
        return { state: 'failed', errorCode: safeSyncError(error).code };
      }
    },
    close() {
      db.close();
      unlock(dir);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Gives the user back every right on the paths a test locked, so that the folder can be removed. */
const locked: string[] = [];
function lock(path: string): void {
  chmodSync(path, 0o000);
  locked.push(path);
}
function unlock(under: string): void {
  for (const path of locked.filter((p) => p.startsWith(under))) {
    try {
      chmodSync(path, statSync(path).isDirectory() ? 0o755 : 0o644);
    } catch {
      // Gone already.
    }
  }
}

function setAsideRows(db: Db): Array<{ kind: string; key: string; code: string }> {
  return (
    db.prepare('SELECT kind,item_key,reason_code FROM source_set_aside_items ORDER BY kind,item_key').all() as Array<{
      kind: string;
      item_key: string;
      reason_code: string;
    }>
  ).map((r) => ({ kind: r.kind, key: r.item_key, code: r.reason_code }));
}
const liveRecords = (db: Db): number =>
  db.prepare("SELECT count(*) FROM source_records WHERE state='live'").pluck().get() as number;
const removedNotes = (db: Db): number =>
  db.prepare('SELECT count(*) FROM obsidian_notes WHERE removed_at IS NOT NULL').pluck().get() as number;

// A user that can read every file (root) cannot make the disk refuse a read.
const asRoot = process.getuid?.() === 0;

describe.skipIf(asRoot)('obsidian', () => {
  sourceItemResilienceSuite({
    source: 'obsidian',
    containers: true,
    pageStop: { scope: 'source', reason: 'Obsidian has no browser account: its account is the 1 vault' },
    optional: {
      // The note stays locked: its due read by path fails again.
      'item-still-fails': {
        async setup(clock) {
          const s = obsidianVault(clock);
          s.write('locked.md', '# locked');
          lock(join(s.vault, 'locked.md'));
          return {
            db: s.db,
            accountId: s.accountId,
            run: () => s.run(),
            close: () => s.close(),
            expected: { stored: NOTES.length, kind: 'file' },
          };
        },
      },
      'held-refresh-fails': {
        async setup(clock) {
          const s = obsidianVault(clock);
          return {
            db: s.db,
            accountId: s.accountId,
            run: () => s.run(),
            // A held note changes, so the check reads it again, and the disk refuses the read.
            refreshFails: () => {
              s.write('a.md', '# a.md changed');
              lock(join(s.vault, 'a.md'));
              return s.db.prepare("SELECT native_key FROM obsidian_notes WHERE path='a.md'").pluck().get() as string;
            },
            close: () => s.close(),
            expected: { stored: NOTES.length, kind: 'file' },
          };
        },
      },
    },
    async setup(fault: ResilienceFault, clock: ResilienceClock) {
      const s = obsidianVault(clock);
      let heal: (() => void) | undefined;
      if (fault === 'bad-item') s.write('big.md', Buffer.alloc(NOTE_ENVELOPE_LIMIT + 1, 'a'));
      else if (fault === 'dead-item' || fault === 'item-returns') {
        s.write('locked.md', '# locked');
        lock(join(s.vault, 'locked.md'));
        heal = () => chmodSync(join(s.vault, 'locked.md'), 0o644);
      } else if (fault === 'dead-container') {
        s.write('Locked/x.md', '# x');
        lock(join(s.vault, 'Locked'));
      } else {
        // A first good check holds every note; then the vault root is a file.
        expect(await s.run()).toEqual({ state: 'completed' });
        rmSync(s.vault, { recursive: true, force: true });
        writeFileSync(s.vault, 'not a folder');
      }
      return {
        db: s.db,
        accountId: s.accountId,
        run: () => s.run(),
        ...(heal ? { heal } : {}),
        close: () => s.close(),
        expected: { stored: NOTES.length, kind: 'file', containerKind: 'folder' },
      };
    },
  });

  describe('Obsidian item faults (make-source-imports-resilient 15.5)', () => {
    let time = START;
    const clock: ResilienceClock = { now: () => time };
    const open: Vault[] = [];
    const setup = (): Vault => {
      time = START;
      const s = obsidianVault(clock);
      open.push(s);
      return s;
    };
    afterEach(() => {
      for (const s of open.splice(0)) s.close();
    });

    it('keeps a held note as it is when the disk no longer lets Brief read it', async () => {
      const s = setup();
      expect(await s.run()).toEqual({ state: 'completed' });
      const body = () => s.db.prepare("SELECT body FROM obsidian_notes WHERE path='a.md'").pluck().get();
      expect(body()).toBe('# a.md');
      s.write('a.md', '# a.md changed');
      lock(join(s.vault, 'a.md'));
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(body()).toBe('# a.md');
      expect(setAsideRows(s.db)).toEqual([{ kind: 'file', key: 'a.md', code: 'obsidian-file-unreadable' }]);
      expect(removedNotes(s.db)).toBe(0);
    });

    it('does not read a set-aside note before it is due, and restores it when a due read passes', async () => {
      const s = setup();
      s.write('locked.md', '# locked');
      lock(join(s.vault, 'locked.md'));
      expect(await s.run()).toEqual({ state: 'completed' });
      chmodSync(join(s.vault, 'locked.md'), 0o644);
      // Not due: the note is not read, and its row keeps its first try.
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(liveRecords(s.db)).toBe(NOTES.length);
      expect(setAsideRows(s.db)).toHaveLength(1);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(liveRecords(s.db)).toBe(NOTES.length + 1);
      expect(setAsideRows(s.db)).toEqual([]);
    });

    it('lets a due note that is gone leave the list, by the deletion rule of the vault', async () => {
      const s = setup();
      s.write('locked.md', '# locked');
      lock(join(s.vault, 'locked.md'));
      expect(await s.run()).toEqual({ state: 'completed' });
      rmSync(join(s.vault, 'locked.md'), { force: true });
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s.db)).toEqual([]);
      expect(liveRecords(s.db)).toBe(NOTES.length);
    });

    it('keeps the notes of a set-aside folder, marks nothing removed, and lists the folder again when it is due', async () => {
      const s = setup();
      expect(await s.run()).toEqual({ state: 'completed' });
      lock(join(s.vault, 'Sub'));
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s.db)).toEqual([{ kind: 'folder', key: 'Sub', code: 'obsidian-folder-unreadable' }]);
      // A folder that could not be listed is no evidence that its notes went.
      expect(removedNotes(s.db)).toBe(0);
      expect(liveRecords(s.db)).toBe(NOTES.length);
      chmodSync(join(s.vault, 'Sub'), 0o755);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s.db)).toEqual([]);
    });

    // Value: protects=a held note under a folder that the disk does not list keeps its identity; fails_when=a new note
    // with the same bytes, or a reused inode, reads as its move and takes its record; why_new=review S10;
    // seam=ObsidianSourceConnector.backfill
    it('never matches a new note with a held note under a failed or skipped folder', async () => {
      const s = setup();
      expect(await s.run()).toEqual({ state: 'completed' });
      const paths = () => s.db.prepare('SELECT path FROM obsidian_notes ORDER BY path').pluck().all() as string[];
      // The folder fails in this check, and a new note has the bytes of a note under it.
      lock(join(s.vault, 'Sub'));
      s.write('copy-c.md', '# Sub/c.md');
      expect(await s.run()).toEqual({ state: 'completed' });
      // The folder is set aside and not due in this check, and a new note has the bytes of the other note under it.
      s.write('copy-d.md', '# Sub/d.md');
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(paths()).toEqual(['Sub/c.md', 'Sub/d.md', 'a.md', 'b.md', 'copy-c.md', 'copy-d.md', 'e.md']);
      expect(liveRecords(s.db)).toBe(NOTES.length + 2);
    });

    it('sets nothing aside for a note that went between the walk and the read', async () => {
      const s = setup();
      expect(await s.run()).toEqual({ state: 'completed' });
      // The walk lists the note; it is gone when the connector reads it.
      s.write('a.md', '# a.md changed');
      const fs = await import('node:fs');
      const vanishing = {
        ...fs,
        openSync: (path: string, flags: number) => {
          if (path.endsWith('a.md')) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
          return fs.openSync(path, flags);
        },
      };
      const result = await runObsidianSource(s.db, {
        accountId: s.accountId,
        signal: new AbortController().signal,
        timeZone: 'UTC',
        now: () => time,
        fs: vanishing as never,
      });
      expect(result.yielded).toBeFalsy();
      expect(setAsideRows(s.db)).toEqual([]);
      expect(removedNotes(s.db)).toBe(0);
    });
  });
});
