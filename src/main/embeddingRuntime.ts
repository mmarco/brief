/**
 * The owner of which Ollama the search model talks to (self-contained-mac-install D4).
 *
 *   ensure() ─▶ the user's own Ollama answers 127.0.0.1:11434 with a compatible version?
 *                 yes ─▶ { owner: 'external' }   Brief never starts, stops or signals it
 *                 no  ─▶ spawn the bundled `ollama serve` on a free loopback port
 *                        (OLLAMA_HOST=127.0.0.1:<port>, OLLAMA_MODELS=<userData>/models/ollama,
 *                        system paths and a private Windows home, without provider keys or BRIEF_* settings),
 *                        wait for /api/version up to the deadline ─▶ { owner: 'brief' }
 *
 * A port taken between choosing and binding gets one retry on a new port. Anything else that stops the start
 * (missing binary, early exit, no answer by the deadline) rejects with `runtime-start-failed`, which Settings shows as
 * unavailable with Retry. A crash after start clears current() and nothing respawns until the next ensure(): no
 * restart loop. stop() (on quit) kills only a child this runtime spawned. While Brief's own child serves, each ensure()
 * asks 11434 again: a compatible user Ollama that came up later (Ollama.app opened after Brief) takes over, and Brief's
 * child stops. Before spawning, `beforeSpawn` ends a child an earlier, crashed run left (ownedChildRecord).
 *
 * The recipe's manifest and layer digests are identical under either runtime, so verification, the stored model
 * identity and existing vectors do not depend on which one answers.
 */
import { spawnOwned } from '../shared/node/ownedProcess';
import { DEFAULT_EMBEDDING_MODEL, EMBEDDING_MODELS } from '../shared/web/embeddingModels';
import { versionAtLeast } from './localEmbedding';
import { OLLAMA_ORIGIN } from './localOllama';

export const RUNTIME_START_FAILED = 'runtime-start-failed';

/** The slice of a ChildProcess the runtime uses, so tests can inject a fake. */
export interface RuntimeChild {
  readonly pid?: number | undefined;
  readonly stderr?: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { env: Record<string, string>; stdio: ['ignore', 'ignore', 'pipe'] },
) => RuntimeChild;
export interface EmbeddingRuntimeDeps {
  /** GET <origin>/api/version through the loopback guard; null when nothing answers. */
  probe: (origin: string) => Promise<{ version: string } | null>;
  spawn: SpawnFn;
  freePort: () => Promise<number>;
  binaryPath: string;
  modelsDir: string;
  readyDeadlineMs: number;
  /** How often readiness is polled; 200 ms by default. */
  pollMs?: number;
  /** false: never use the standard address, only Brief's own runtime (a dev-only binary override). */
  probeExternal?: boolean;
  /** Supply only the system paths the helper needs. Keep provider keys out of its environment. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Runs before Brief spawns its own runtime: ends what an earlier, crashed run left (ownedChildRecord). */
  beforeSpawn?: () => Promise<unknown>;
  log?: (line: string) => void;
}
export interface EmbeddingRuntime {
  ensure(): Promise<{ origin: string; owner: 'external' | 'brief' }>;
  current(): string | null;
  stop(): Promise<void>;
  /** Called whenever current() changes (start, crash, stop). Returns an unsubscribe. */
  onChange(listener: (origin: string | null) => void): () => void;
}

const STOP_GRACE_MS = 3000;
const STDERR_TAIL = 4096;

export const spawnProcess: SpawnFn = (command, args, options) =>
  spawnOwned(command, args, { env: options.env, stdio: options.stdio, detached: false });

type LaunchOutcome =
  { kind: 'ready'; child: RuntimeChild } | { kind: 'port-taken' } | { kind: 'failed'; reason: string };

interface Launched {
  readonly child: RuntimeChild;
  readonly exited: Promise<void>;
  alive: boolean;
}

export function createEmbeddingRuntime(deps: EmbeddingRuntimeDeps): EmbeddingRuntime {
  const minimum = EMBEDDING_MODELS[DEFAULT_EMBEDDING_MODEL].verifiedOllamaVersion;
  const pollMs = deps.pollMs ?? 200;
  const log = deps.log ?? (() => {});
  const listeners = new Set<(origin: string | null) => void>();
  let origin: string | null = null;
  let owner: 'external' | 'brief' | null = null;
  /** The one child this runtime spawned and has not seen exit: starting or serving. */
  let launched: Launched | null = null;
  let starting: Promise<{ origin: string; owner: 'external' | 'brief' }> | null = null;
  let stopped = false;

  function set(next: string | null, nextOwner: 'external' | 'brief' | null): void {
    const changed = next !== origin;
    origin = next;
    owner = nextOwner;
    if (changed) for (const listener of listeners) listener(next);
  }
  async function answers(at: string): Promise<{ version: string } | null> {
    try {
      return await deps.probe(at);
    } catch {
      return null;
    }
  }
  function childEnv(port: number): Record<string, string> {
    const base = deps.baseEnv ?? process.env;
    return {
      PATH: base.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin',
      ...(base.SystemRoot
        ? {
            SystemRoot: base.SystemRoot,
            USERPROFILE: deps.modelsDir,
            HOME: deps.modelsDir,
            LOCALAPPDATA: deps.modelsDir,
            ...(base.TEMP ? { TEMP: base.TEMP, TMP: base.TEMP } : {}),
          }
        : base.HOME
          ? { HOME: base.HOME }
          : {}),
      OLLAMA_HOST: `127.0.0.1:${port}`,
      OLLAMA_MODELS: deps.modelsDir,
    };
  }

  function launch(port: number): Promise<LaunchOutcome> {
    const at = `http://127.0.0.1:${port}`;
    return new Promise<LaunchOutcome>((resolve) => {
      let settled = false,
        ready = false,
        tail = '';
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let poll: ReturnType<typeof setTimeout> | undefined;
      const settle = (outcome: LaunchOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(poll);
        resolve(outcome);
      };
      let child: RuntimeChild;
      try {
        child = deps.spawn(deps.binaryPath, ['serve'], { env: childEnv(port), stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (error) {
        settle({ kind: 'failed', reason: `spawn ${(error as NodeJS.ErrnoException).code ?? 'error'}` });
        return;
      }
      let markExited!: () => void;
      const entry: Launched = { child, exited: new Promise<void>((done) => (markExited = done)), alive: true };
      launched = entry;
      // Ollama logs to stderr: drained so the pipe never blocks the child, and only a short tail kept to tell a
      // taken port from other early exits.
      child.stderr?.on('data', (chunk) => {
        tail = (tail + chunk.toString()).slice(-STDERR_TAIL);
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        entry.alive = false;
        if (launched === entry) launched = null;
        markExited();
        settle({ kind: 'failed', reason: `spawn ${error.code ?? 'error'}` });
      });
      child.on('exit', (code, signal) => {
        entry.alive = false;
        markExited();
        if (launched === entry) launched = null;
        if (ready) {
          // A crash after start: no respawn here; the next ensure() starts it again.
          if (owner === 'brief') {
            log(`[embedding-runtime] exited (${signal ?? `code ${code}`}); unavailable until Retry`);
            set(null, null);
          }
          return;
        }
        settle(
          /address already in use|EADDRINUSE/i.test(tail)
            ? { kind: 'port-taken' }
            : { kind: 'failed', reason: `exited at startup (${signal ?? `code ${code}`})` },
        );
      });
      deadline = setTimeout(() => {
        child.kill('SIGKILL');
        settle({ kind: 'failed', reason: 'not ready by the deadline' });
      }, deps.readyDeadlineMs);
      const check = async () => {
        if (settled) return;
        if (stopped) {
          child.kill('SIGKILL');
          settle({ kind: 'failed', reason: 'stopped' });
          return;
        }
        const answer = await answers(at);
        if (settled) return;
        if (answer && entry.alive) {
          ready = true;
          settle({ kind: 'ready', child });
          return;
        }
        poll = setTimeout(() => void check(), pollMs);
      };
      void check();
    });
  }

  /** SIGTERM, then SIGKILL after the grace period: only ever called with a child this runtime spawned. */
  async function terminate(own: Launched): Promise<void> {
    if (!own.alive) return;
    own.child.kill('SIGTERM');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const forced = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), STOP_GRACE_MS)));
    if ((await Promise.race([own.exited, forced])) === 'timeout') own.child.kill('SIGKILL');
    clearTimeout(timer);
  }

  /** The user's own compatible Ollama at the standard address, when it answers (and is wanted). */
  async function compatibleExternal(): Promise<boolean> {
    if (deps.probeExternal === false) return false;
    const external = await answers(OLLAMA_ORIGIN);
    return external !== null && versionAtLeast(external.version, minimum);
  }

  function useExternal(): { origin: string; owner: 'external' } {
    if (owner !== 'external') log(`[embedding-runtime] owner: external origin=${OLLAMA_ORIGIN}`);
    set(OLLAMA_ORIGIN, 'external');
    return { origin: OLLAMA_ORIGIN, owner: 'external' };
  }

  /**
   * Brief's own runtime is serving: a user Ollama that came up since (Ollama.app opened after Brief) takes over, and
   * Brief's child stops. Otherwise the same origin, with no restart.
   */
  async function recheck(at: string, own: Launched): Promise<{ origin: string; owner: 'external' | 'brief' }> {
    if (!(await compatibleExternal()) || stopped || launched !== own || origin !== at) {
      if (stopped) throw new Error(RUNTIME_START_FAILED);
      return origin !== null && owner !== null ? { origin, owner } : start();
    }
    // Switch first, so the exit of Brief's child is not read as a crash.
    const switched = useExternal();
    log('[embedding-runtime] stopping its own runtime: the user Ollama answers now');
    await terminate(own);
    return switched;
  }

  async function start(): Promise<{ origin: string; owner: 'external' | 'brief' }> {
    if (await compatibleExternal()) {
      if (stopped) throw new Error(RUNTIME_START_FAILED);
      return useExternal();
    }
    await deps.beforeSpawn?.().catch(() => undefined);
    for (let attempt = 0; attempt < 2 && !stopped; attempt++) {
      const port = await deps.freePort();
      const outcome = await launch(port);
      if (outcome.kind === 'ready') {
        const at = `http://127.0.0.1:${port}`;
        log(`[embedding-runtime] owner: brief origin=${at}`);
        set(at, 'brief');
        return { origin: at, owner: 'brief' };
      }
      if (outcome.kind === 'failed') {
        log(`[embedding-runtime] start failed: ${outcome.reason}`);
        break;
      }
      log(`[embedding-runtime] port ${port} taken; retrying once on another`);
    }
    set(null, null);
    throw new Error(RUNTIME_START_FAILED);
  }

  return {
    ensure() {
      if (stopped) return Promise.reject(new Error(RUNTIME_START_FAILED));
      const own = launched;
      if (owner === 'brief' && origin && own?.alive) {
        if (deps.probeExternal === false) return Promise.resolve({ origin, owner: 'brief' });
        const at = origin;
        starting ??= recheck(at, own).finally(() => {
          starting = null;
        });
        return starting;
      }
      starting ??= start().finally(() => {
        starting = null;
      });
      return starting;
    },
    current: () => origin,
    async stop() {
      stopped = true;
      const own = launched;
      set(null, null);
      if (own) await terminate(own);
      await starting?.catch(() => undefined);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
