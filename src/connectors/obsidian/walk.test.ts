import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { nodeObsidianFs, type ObsidianFs } from './fs';
import { walkVault, type WalkEntry } from './walk';
import { compareWalk, type StoredFile } from './compare';
import { NOTE_ENVELOPE_LIMIT, readNote } from './read';

let dir: string, vault: string, outside: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-obsidian-walk-'));
  vault = join(dir, 'vault');
  outside = join(dir, 'outside');
  for (const d of [
    vault,
    outside,
    join(vault, '.obsidian'),
    join(vault, '.trash'),
    join(vault, 'Projects'),
    join(vault, 'Projects', '.hidden'),
  ])
    mkdirSync(d, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const write = (rel: string, text: string): void => writeFileSync(join(vault, rel), text);

/** A spy over the real fs that records every call's name, and can doctor stats. */
function spyFs(patch: Partial<ObsidianFs> = {}): ObsidianFs & { calls: string[] } {
  const calls: string[] = [];
  const base = { ...nodeObsidianFs, ...patch };
  return new Proxy(base, {
    get(target, key: string) {
      const f = target[key as keyof ObsidianFs];
      return typeof f === 'function'
        ? (...a: unknown[]) => {
            calls.push(key);
            return (f as (...x: unknown[]) => unknown)(...a);
          }
        : key === 'calls'
          ? calls
          : f;
    },
  }) as ObsidianFs & { calls: string[] };
}

describe('walk', () => {
  it('lists files sorted, skips dot-entries and never follows a symbolic link', () => {
    write('b.md', 'b');
    write('a.md', 'a');
    write('Projects/Plan.md', 'p');
    write('Projects/diagram.png', 'x');
    write('.obsidian/app.json', '{}');
    write('.trash/old.md', 'old');
    write('Projects/.hidden/secret.md', 's');
    write('.dotfile.md', 'd');
    writeFileSync(join(outside, 'escape.md'), 'outside');
    symlinkSync(outside, join(vault, 'Linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = walkVault(vault, nodeObsidianFs);
    expect(result.entries.map((e) => e.path)).toEqual(['Projects/Plan.md', 'Projects/diagram.png', 'a.md', 'b.md']);
    expect(result).toMatchObject({ complete: true, blocked: false });
    expect(result.entries[0]).toMatchObject({ size: 1, dataless: false });
    expect(result.entries[0]!.mtimeNs).toMatch(/^\d+$/);
  });
  it('excludes a file symlink when the OS permits creating it', (ctx) => {
    writeFileSync(join(outside, 'escape.md'), 'outside');
    try {
      symlinkSync(join(outside, 'escape.md'), join(vault, 'linked-note.md'));
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        ctx.skip();
        return;
      }
      throw error;
    }
    expect(walkVault(vault, nodeObsidianFs).entries).toEqual([]);
  });
  it('normalizes NFD file names to NFC but keeps the on-disk spelling to open', () => {
    const nfd = 'Café notes.md';
    write(nfd, 'x');
    const [entry] = walkVault(vault, nodeObsidianFs).entries;
    expect(entry!.path).toBe('Café notes.md'.normalize('NFC'));
    expect(entry!.path).not.toBe(nfd);
    expect(readNote(vault, entry!, nodeObsidianFs)).toMatchObject({ state: 'ok', text: 'x' });
  });
  it('flags a file with bytes but no allocated blocks as a cloud placeholder', () => {
    write('evicted.md', 'x'.repeat(100));
    const fs = spyFs({
      isDataless: (_p, stat) => stat.size > 0n && stat.blocks === 0n,
      lstatSync: (p, o) => {
        const s = nodeObsidianFs.lstatSync(p, o);
        return p.endsWith('evicted.md') ? Object.assign(Object.create(Object.getPrototypeOf(s)), s, { blocks: 0n }) : s;
      },
    });
    const [entry] = walkVault(vault, fs).entries;
    expect(entry!.dataless).toBe(true);
    fs.calls.length = 0;
    expect(readNote(vault, entry!, fs)).toEqual({ state: 'not-downloaded' });
    expect(fs.calls).toEqual([]);
  });
  it('marks a walk partial and blocked when a folder is refused, and throws for the vault itself', () => {
    write('a.md', 'a');
    write('Projects/b.md', 'b');
    const refused = Object.assign(new Error('denied'), { code: 'EPERM' });
    const fs = spyFs({
      readdirSync: (p) => {
        if (p.endsWith('Projects')) throw refused;
        return nodeObsidianFs.readdirSync(p);
      },
    });
    expect(walkVault(vault, fs)).toMatchObject({ complete: false, blocked: true, entries: [{ path: 'a.md' }] });
    expect(() => walkVault(join(dir, 'missing'), nodeObsidianFs)).toThrow(/ENOENT/);
  });
});

describe('compare', () => {
  const stored = (e: WalkEntry, over: Partial<StoredFile> = {}): StoredFile => ({
    path: e.path,
    kind: 'note',
    inode: e.inode,
    size: e.size,
    mtimeNs: e.mtimeNs,
    ctimeNs: e.ctimeNs,
    sha256: 'h',
    state: 'ok',
    excluded: false,
    nativeKey: 'note:x',
    ...over,
  });
  it('skips unchanged files and finds a ctime-only change', () => {
    write('a.md', 'a');
    write('b.md', 'b');
    const [a, b] = walkVault(vault, nodeObsidianFs).entries;
    const list = new Map([
      [a!.path, stored(a!)],
      [b!.path, stored(b!, { ctimeNs: '1' })],
    ]);
    const result = compareWalk([a!, b!], list);
    expect(result.unchanged.map((u) => u.entry.path)).toEqual(['a.md']);
    expect(result.changed.map((c) => c.entry.path)).toEqual(['b.md']);
    expect(result.added).toEqual([]);
    expect(result.missing).toEqual([]);
  });
  it('sees an edit that restores the modification time through its change time', () => {
    write('a.md', 'aaaa');
    const [before] = walkVault(vault, nodeObsidianFs).entries;
    const when = new Date(before!.mtimeMs);
    write('a.md', 'bbbb');
    utimesSync(join(vault, 'a.md'), when, when);
    const [after] = walkVault(vault, nodeObsidianFs).entries;
    // Same inode, size and (restored) modification time: only the change time moved.
    expect(after!.ctimeNs).not.toBe(before!.ctimeNs);
    expect(
      compareWalk([after!], new Map([[before!.path, stored(before!, { mtimeNs: after!.mtimeNs })]])).changed,
    ).toHaveLength(1);
  });
  it('reports a rename as one missing path and one new path', () => {
    write('Draft.md', 'text');
    const [draft] = walkVault(vault, nodeObsidianFs).entries;
    rmSync(join(vault, 'Draft.md'));
    write('Final.md', 'text');
    const result = compareWalk(walkVault(vault, nodeObsidianFs).entries, new Map([[draft!.path, stored(draft!)]]));
    expect(result.added.map((e) => e.path)).toEqual(['Final.md']);
    expect(result.missing.map((m) => m.path)).toEqual(['Draft.md']);
  });
});

describe('read', () => {
  it('reads and hashes a stable note, read-only and without following links', () => {
    write('a.md', '# Hello');
    const fs = spyFs();
    const [entry] = walkVault(vault, fs).entries;
    expect(readNote(vault, entry!, fs)).toEqual({
      state: 'ok',
      text: '# Hello',
      sha256: createHash('sha256').update('# Hello').digest('hex'),
    });
    expect(new Set(fs.calls)).toEqual(
      new Set(['readdirSync', 'lstatSync', 'openSync', 'fstatSync', 'readSync', 'closeSync']),
    );
  });
  it('skips a file that changes between its stats', () => {
    write('a.md', 'first');
    const fs = spyFs({
      readSync: (fd, buffer, offset, length, position) => {
        const n = nodeObsidianFs.readSync(fd, buffer, offset, length, position);
        appendFileSync(join(vault, 'a.md'), ' more');
        return n;
      },
    });
    const [entry] = walkVault(vault, nodeObsidianFs).entries;
    expect(readNote(vault, entry!, fs)).toEqual({ state: 'changed' });
    // And one replaced after the walk.
    write('a.md', 'replaced entirely');
    expect(readNote(vault, entry!, nodeObsidianFs)).toEqual({ state: 'changed' });
  });
  it('never opens a note over the envelope budget', () => {
    write('big.md', 'x');
    const fs = spyFs();
    const [entry] = walkVault(vault, nodeObsidianFs).entries;
    expect(readNote(vault, { ...entry!, size: NOTE_ENVELOPE_LIMIT + 1 }, fs)).toEqual({ state: 'over-limit' });
    expect(fs.calls).toEqual([]);
  });
  it('reports an unreadable file without throwing', () => {
    write('a.md', 'x');
    const [entry] = walkVault(vault, nodeObsidianFs).entries;
    const fs = spyFs({
      openSync: () => {
        throw Object.assign(new Error('no'), { code: 'EACCES' });
      },
    });
    expect(readNote(vault, entry!, fs)).toEqual({ state: 'unreadable', code: 'EACCES' });
  });
});
