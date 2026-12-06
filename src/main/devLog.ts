import { posix, win32 } from 'node:path';
/**
 * The dev bundle's `main.log`, rotated (app-resilience, refactoring-roadmap-2026-10
 * D9). devBoot.ts mirrors every console line into it; before this it grew
 * without bound (70 MB on the owner's Mac).
 *
 *   main.log ── past 20 MB ──▶ main.1.log ─▶ main.2.log ─▶ … ─▶ main.5.log ─▶ deleted
 *
 * The size is checked every 256 lines (and once when the log opens), so a
 * line costs one append. A new `main.log` starts with this session's `[boot]`
 * line again, so the session's start can be found across the kept files
 * however often it rotates. Any failure to rotate turns the file off for the
 * rest of the session: lines then go to the console only, and nothing ever
 * waits on disk space.
 *
 * Imports node:* only (devBoot.ts's rule: nothing it loads may read the
 * environment early); the file system is passed in, so tests use a fake.
 */
import type { appendFileSync, renameSync, rmSync } from 'node:fs';

/** Rotate past this size. */
export const DEV_LOG_MAX_BYTES = 20 * 1024 * 1024;
/** Earlier files kept beside main.log: main.1.log (newest) to main.5.log (oldest). */
export const DEV_LOG_KEEP = 5;
/** Lines between size checks. */
export const DEV_LOG_CHECK_EVERY = 256;

export interface DevLogFs {
  appendFileSync: typeof appendFileSync;
  statSync: (path: string) => { size: number };
  renameSync: typeof renameSync;
  rmSync: typeof rmSync;
}

export interface DevLog {
  /** Append one line (with its newline); false once the file is off. */
  write(line: string): boolean;
  /** The session's `[boot]` line, repeated at the top of every new file. */
  markSession(line: string): void;
}

/** `main.log` → `main.1.log`; the numbered name of `file` for generation `n`. */
export function rotatedName(file: string, n: number): string {
  return file.replace(/\.log$/, '') + `.${n}.log`;
}

export function createDevLog(
  file: string,
  fs: DevLogFs,
  options: { maxBytes?: number; keep?: number; checkEvery?: number } = {},
): DevLog {
  const maxBytes = options.maxBytes ?? DEV_LOG_MAX_BYTES;
  const keep = options.keep ?? DEV_LOG_KEEP;
  const checkEvery = options.checkEvery ?? DEV_LOG_CHECK_EVERY;
  let off = false;
  let lines = 0;
  let session: string | null = null;

  const size = (): number => {
    try {
      return fs.statSync(file).size;
    } catch {
      return 0; // no file yet
    }
  };

  /** Shift every kept file up one, dropping the oldest, and start a new main.log. */
  const rotate = (): void => {
    fs.rmSync(rotatedName(file, keep), { force: true });
    for (let n = keep - 1; n >= 1; n--) {
      try {
        fs.renameSync(rotatedName(file, n), rotatedName(file, n + 1));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    fs.renameSync(file, rotatedName(file, 1));
    if (session !== null) fs.appendFileSync(file, session);
  };

  const check = (): void => {
    if (size() <= maxBytes) return;
    try {
      rotate();
    } catch {
      // A rename that failed (disk, permissions): console only from here on.
      off = true;
    }
  };

  check();
  return {
    write(line) {
      if (off) return false;
      if (++lines % checkEvery === 0) check();
      if (off) return false;
      try {
        fs.appendFileSync(file, line);
        return true;
      } catch {
        return false; // disk full or read-only: this line is dropped
      }
    },
    markSession(line) {
      session = line;
    },
  };
}

/** Early bootstrap cannot import Electron. Its explicit profile is the same path passed to Electron. */
export function resolveDevLogFile({
  platform,
  home,
  userDataDir,
  localAppData,
}: {
  platform: NodeJS.Platform;
  home: string;
  userDataDir?: string;
  localAppData?: string;
}): string {
  if (platform === 'darwin') return posix.join(home, 'Library', 'Logs', 'Brief-Dev', 'main.log');
  if (platform !== 'win32') throw new Error('Unsupported development log platform');
  if (userDataDir) {
    if (!win32.isAbsolute(userDataDir)) throw new Error('Development profile must be absolute');
    return win32.join(userDataDir, 'logs', 'main.log');
  }
  const base = localAppData ?? win32.join(home, 'AppData', 'Local');
  if (!win32.isAbsolute(base)) throw new Error('Development log root must be absolute');
  return win32.join(base, 'Brief-Dev', 'logs', 'main.log');
}
/** D88 forwarding still reaches the environment; its values never enter the boot log. */
export function sanitizedBootArgs(args: readonly string[]): string[] {
  return args.map((arg) => {
    if (!arg.startsWith('--brief-env=')) return arg;
    const equals = arg.indexOf('=', '--brief-env='.length);
    return equals < 0 ? '--brief-env=<redacted>' : arg.slice(0, equals + 1) + '<redacted>';
  });
}
