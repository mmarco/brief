/**
 * Which runtime child an earlier Brief run left behind (self-contained-mac-install D4, D5): when Brief spawns the
 * bundled Ollama it writes `<userData>/run/<name>.json` = `{ pid, binaryPath, startedAt }`, and removes
 * it when that child exits. A record still there at the next spawn means Brief crashed or was force-quit with its
 * child running.
 *
 *   reap() ─▶ no record ─────────────────────────────────▶ 'none'
 *             record names this run's own child ─────────▶ 'none' (left alone)
 *             pid alive AND its executable is binaryPath ─▶ SIGTERM, SIGKILL after the grace period ─▶ 'killed'
 *             otherwise (dead, reused pid, other binary) ─▶ remove the record only ─▶ 'cleared'
 *
 * A pid whose command does not match is never signalled, so the user's own Ollama or any reused pid is safe.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface OwnedChildRecordDeps {
  userData: string;
  /** The record's file name under `<userData>/run/`, e.g. `ollama`. An old `llama-server` record is not read. */
  name: string;
  /** The executable Brief spawns; an orphan must be running exactly this file. */
  binaryPath: string;
  isAlive?: (pid: number) => boolean;
  /** The executable path the pid runs (`ps -o comm=`), or null when it cannot be read. */
  commandOf?: (pid: number) => string | null;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  now?: () => number;
  /** How long an orphan gets after SIGTERM before SIGKILL. */
  graceMs?: number;
  pollMs?: number;
  log?: (line: string) => void;
}

/** The part of a spawned child the record needs. */
export interface TrackedChild {
  readonly pid?: number | undefined;
  on(event: 'exit', listener: () => void): unknown;
}

export interface OwnedChildRecord {
  /** Ends an orphan an earlier run of Brief left, or clears a stale record. Call before spawning. */
  reap(): Promise<'none' | 'cleared' | 'killed'>;
  /** Records a child just spawned; the record goes when it exits. */
  track(child: TrackedChild): void;
}

interface RecordFile {
  pid: number;
  binaryPath: string;
  startedAt: number;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive but not ours to signal; the command check then decides, and it will not match.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function executableOf(pid: number): string | null {
  const ps = spawnSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8' });
  if (ps.status !== 0) return null;
  const command = ps.stdout.trim();
  return command === '' ? null : command;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function createOwnedChildRecord(deps: OwnedChildRecordDeps): OwnedChildRecord {
  const dir = join(deps.userData, 'run');
  const path = join(dir, `${deps.name}.json`);
  const isAlive = deps.isAlive ?? processAlive;
  const commandOf = deps.commandOf ?? executableOf;
  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
  const now = deps.now ?? Date.now;
  const graceMs = deps.graceMs ?? 3000;
  const pollMs = deps.pollMs ?? 100;
  const log = deps.log ?? (() => {});
  /** Children spawned by this run: never reaped, whatever the record says. */
  const ours = new Set<number>();

  function read(): RecordFile | 'unreadable' | null {
    let raw: string;
    try {
      raw = readFileSync(path, 'utf8');
    } catch {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<RecordFile>;
      if (
        typeof parsed.pid === 'number' &&
        Number.isSafeInteger(parsed.pid) &&
        parsed.pid > 1 &&
        typeof parsed.binaryPath === 'string'
      )
        return { pid: parsed.pid, binaryPath: parsed.binaryPath, startedAt: Number(parsed.startedAt) || 0 };
    } catch {
      // Fall through: a torn or foreign file is removed, never acted on.
    }
    return 'unreadable';
  }
  function remove(pid: number | null): void {
    if (pid !== null) {
      const current = read();
      if (current !== null && current !== 'unreadable' && current.pid !== pid) return;
    }
    try {
      unlinkSync(path);
    } catch {
      // Already gone.
    }
  }

  async function end(pid: number): Promise<void> {
    kill(pid, 'SIGTERM');
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline) {
      if (!isAlive(pid)) return;
      await sleep(pollMs);
    }
    // Still running past the grace period: check it is still the same binary before the hard kill.
    if (isAlive(pid) && commandOf(pid) === deps.binaryPath) kill(pid, 'SIGKILL');
  }

  return {
    async reap() {
      const record = read();
      if (record === null) return 'none';
      if (record === 'unreadable') {
        remove(null);
        return 'cleared';
      }
      if (ours.has(record.pid)) return 'none';
      const orphan =
        record.binaryPath === deps.binaryPath && isAlive(record.pid) && commandOf(record.pid) === deps.binaryPath;
      if (!orphan) {
        remove(null);
        return 'cleared';
      }
      log(`[owned-child] ${deps.name}: ending pid ${record.pid} left by an earlier Brief run`);
      try {
        await end(record.pid);
      } catch {
        // It exited between the check and the signal.
      }
      remove(null);
      return 'killed';
    },
    track(child) {
      const pid = child.pid;
      if (typeof pid !== 'number') return;
      ours.add(pid);
      try {
        mkdirSync(dir, { recursive: true });
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify({ pid, binaryPath: deps.binaryPath, startedAt: now() } satisfies RecordFile));
        renameSync(tmp, path);
      } catch {
        // Best effort: without a record a crash leaves this child for the OS, as before.
      }
      child.on('exit', () => {
        if (!ours.has(pid)) return;
        ours.delete(pid);
        remove(pid);
      });
    },
  };
}
