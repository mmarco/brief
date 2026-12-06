/** The dev bundle's rotated main.log (app-resilience), over an in-memory file system. */
import { describe, expect, it } from 'vitest';
import {
  DEV_LOG_CHECK_EVERY,
  DEV_LOG_KEEP,
  DEV_LOG_MAX_BYTES,
  createDevLog,
  rotatedName,
  type DevLogFs,
} from './devLog.js';

const FILE = '/logs/main.log';

/** Files as strings; `failRename` makes every rename throw, as a full or read-only disk would. */
function memoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const state = { failRename: false, removed: [] as string[] };
  const enoent = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  const fs: DevLogFs = {
    appendFileSync: ((path: string, data: string) => {
      files.set(path, (files.get(path) ?? '') + data);
    }) as DevLogFs['appendFileSync'],
    statSync: (path) => {
      const text = files.get(path);
      if (text === undefined) throw enoent(path);
      return { size: Buffer.byteLength(text) };
    },
    renameSync: ((from: string, to: string) => {
      if (state.failRename) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      const text = files.get(from);
      if (text === undefined) throw enoent(from);
      files.set(to, text);
      files.delete(from);
    }) as DevLogFs['renameSync'],
    rmSync: ((path: string) => {
      if (files.delete(path)) state.removed.push(path);
    }) as DevLogFs['rmSync'],
  };
  return { fs, files, state };
}

describe('the dev log', () => {
  it('uses the agreed limits: 20 MB, five kept files, a size check every 256 lines', () => {
    expect([DEV_LOG_MAX_BYTES, DEV_LOG_KEEP, DEV_LOG_CHECK_EVERY]).toEqual([20 * 1024 * 1024, 5, 256]);
    expect(rotatedName(FILE, 3)).toBe('/logs/main.3.log');
  });

  it('shifts main.log into main.1.log … main.5.log past the limit, deleting the sixth', () => {
    const { fs, files, state } = memoryFs({
      [FILE]: 'current\n',
      '/logs/main.1.log': 'one\n',
      '/logs/main.2.log': 'two\n',
      '/logs/main.3.log': 'three\n',
      '/logs/main.4.log': 'four\n',
      '/logs/main.5.log': 'five\n',
    });
    const log = createDevLog(FILE, fs, { maxBytes: 90, checkEvery: 4 });
    log.markSession('BOOT pid=42\n');
    // 'current\n' plus three 30-byte lines is 98 bytes, past 90 at the fourth line's check.
    for (let i = 0; i < 4; i++) expect(log.write(`${String(i).padStart(29, 'x')}\n`)).toBe(true);
    expect(state.removed).toEqual(['/logs/main.5.log']);
    expect(files.get('/logs/main.5.log')).toBe('four\n');
    expect(files.get('/logs/main.4.log')).toBe('three\n');
    expect(files.get('/logs/main.2.log')).toBe('one\n');
    expect(files.get('/logs/main.1.log')!.startsWith('current\n')).toBe(true);
    // The new main.log starts with the session's boot line, then the line that triggered the check.
    expect(files.get(FILE)).toBe(`BOOT pid=42\n${'3'.padStart(29, 'x')}\n`);
    expect([...files.keys()].filter((name) => name.startsWith('/logs/main.')).sort()).toHaveLength(6);
  });

  it('checks the size only every N lines, and rotates an oversized file left by an earlier session at once', () => {
    const { fs, files } = memoryFs({ [FILE]: 'x'.repeat(500) });
    const log = createDevLog(FILE, fs, { maxBytes: 100, checkEvery: 10 });
    expect(files.get('/logs/main.1.log')).toHaveLength(500);
    expect(files.has(FILE)).toBe(false);
    for (let i = 0; i < 9; i++) log.write('y'.repeat(50) + '\n');
    expect(files.has('/logs/main.2.log')).toBe(false); // 459 bytes, but not checked yet
    log.write('z\n');
    expect(files.get('/logs/main.2.log')).toHaveLength(500);
    expect(files.get('/logs/main.1.log')).toHaveLength(9 * 51);
  });

  it("keeps the session's [boot] line findable across the kept files however often it rotates", () => {
    const { fs, files } = memoryFs();
    const log = createDevLog(FILE, fs, { maxBytes: 200, checkEvery: 1 });
    const boot = '2026-10-10T00:00:00.000Z [LOG] [boot] pid=4242 cwd=/ argv=[]\n';
    log.markSession(boot);
    log.write(boot);
    for (let i = 0; i < 200; i++) log.write(`line ${i} ${'.'.repeat(40)}\n`);
    const kept = [FILE, ...[1, 2, 3, 4, 5].map((n) => rotatedName(FILE, n))];
    expect(kept.every((name) => files.has(name))).toBe(true);
    expect([...files.keys()].every((name) => kept.includes(name))).toBe(true);
    // Every kept file still names this session's start.
    for (const name of kept) expect(files.get(name)).toContain('[boot] pid=4242');
  });

  it('a failed rename turns the file off: later lines reach the console only, and nothing throws', () => {
    const { fs, files, state } = memoryFs({ [FILE]: 'x'.repeat(150) });
    const log = createDevLog(FILE, fs, { maxBytes: 1_000, checkEvery: 2 });
    expect(log.write('a\n')).toBe(true);
    files.set(FILE, 'x'.repeat(2_000));
    state.failRename = true;
    expect(log.write('b\n')).toBe(false);
    expect(log.write('c\n')).toBe(false);
    expect(files.get(FILE)).toHaveLength(2_000);
  });

  // Value: protects=a failed append (disk full, read-only) drops only that line, never throws into the console override devBoot installs, and the file resumes afterwards; fails_when=the append's try/catch is removed (every console.log in main would then throw) or an append failure turns the file off for the session like a failed rotation; why_new=the existing failure test makes only rename fail; seam=none (the injected fs)
  it('a failed append drops that line only: nothing throws, and later lines are written again', () => {
    const { fs, files } = memoryFs();
    let fail = false;
    const append = fs.appendFileSync;
    fs.appendFileSync = ((path: string, data: string) => {
      if (fail) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      append(path, data);
    }) as DevLogFs['appendFileSync'];
    const log = createDevLog(FILE, fs, { maxBytes: 1_000, checkEvery: 1 });
    expect(log.write('a\n')).toBe(true);
    fail = true;
    expect(() => log.write('b\n')).not.toThrow();
    expect(log.write('c\n')).toBe(false);
    fail = false;
    expect(log.write('d\n')).toBe(true);
    expect(files.get(FILE)).toBe('a\nd\n');
  });
});
