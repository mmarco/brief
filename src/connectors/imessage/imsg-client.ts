/**
 * ImsgClient — JSON-RPC 2.0 wrapper around the `imsg` helper binary.
 *
 *   spawn(imsg rpc)
 *        │
 *        ├── stdin  ◀── line-delimited JSON requests   ──── ImsgClient.request()
 *        │
 *        └── stdout ──▶ line-delimited JSON responses ─────▶ pending[id].resolve()
 *                       │
 *                       └── notifications (no id) ────────▶ subscribers[method](params)
 *
 * Capability gate is the load-bearing safety boundary, not the method
 * whitelist. The whitelist is per-capability. A future increment that
 * needs writes (`send`, `react`, `edit`) constructs the client with
 * `capabilities: ['read', 'write']` AFTER landing a user-facing consent
 * flow + updating CLAUDE.md core rule documentation. The runtime
 * `CapabilityError` and the type system both block unauthorized methods.
 *
 * Inc 9 constructs `new ImsgClient({ capabilities: ['read'] })` only.
 * Mirrors the apple-contacts native binding §3 "reserved for writers"
 * posture: the seam is named and tested; the policy decision is gated
 * separately.
 *
 * The exact request/response payload shapes are imsg's responsibility
 * to document. This client is intentionally schema-agnostic at the
 * transport layer (any JSON params in, any JSON result out); the
 * connector layer above this owns the shape-mapping to ConnectorBatch.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { onLines } from '../../shared/node/lines.js';
import { minimalHelperEnv } from '../../shared/node/helperEnv.js';

export type ImsgCapability = 'read' | 'write' | 'send';

/**
 * Method whitelist per capability. Adding writes is exactly:
 *   1. Move methods from "deferred — see CLAUDE.md core rule #1" to `write`.
 *   2. Construct the client with `capabilities: ['read', 'write']`.
 *   3. Land the user-facing consent flow first.
 *
 * Adding a method to `read` does NOT require any policy change beyond
 * verifying imsg actually exposes it.
 */
export const ALLOWED_METHODS: Record<ImsgCapability, readonly string[]> = {
  read: ['chats.list', 'messages.history', 'messages.after', 'watch.subscribe', 'watch.unsubscribe', 'search'],
  write: ['send', 'react', 'edit', 'unsend', 'chat.create'],
  send: ['send'],
} as const;

export class CapabilityError extends Error {
  constructor(method: string, capabilities: readonly ImsgCapability[]) {
    super(
      `imsg method "${method}" not allowed under capabilities=[${capabilities.join(',')}]. ` +
        `If you need write access, construct ImsgClient with capabilities: ['read','write'] AFTER landing a user-facing consent flow.`,
    );
    this.name = 'CapabilityError';
  }
}

export class ImsgProcessError extends Error {
  constructor(
    message: string,
    public readonly exitCode: number | null,
  ) {
    super(message);
    this.name = 'ImsgProcessError';
  }
}

/**
 * A request outlived its deadline; the child was killed. Its code is the `source` code of a helper that does not
 * answer. The source connector turns a deadline of 1 chat's history into an item failure of that chat.
 */
export class ImsgTimeoutError extends Error {
  readonly code = 'imessage-unavailable';
  constructor(method: string, ms: number) {
    super(`imsg ${method} did not answer within ${ms}ms`);
    this.name = 'ImsgTimeoutError';
  }
}

/**
 * The helper answered a request with a JSON-RPC error. The message keeps only the code and imsg's fixed message;
 * `rpcData` (imsg's detail text, which can name a file or echo source text) stays off the message and is
 * non-enumerable, so logging or inspecting the error never prints it. Only a classifier reads it
 * (`classifySendFailure`). `rpcData` is typed through interface merging rather than a class field: a field would be
 * emitted (enumerable) or, as `declare`, refused by Playwright's Babel transform.
 */
export interface ImsgRpcError {
  readonly rpcData: unknown;
}
export class ImsgRpcError extends Error {
  constructor(
    public readonly rpcCode: number,
    rpcMessage: string,
    rpcData: unknown,
  ) {
    super(`imsg error ${rpcCode}: ${rpcMessage}`);
    this.name = 'ImsgRpcError';
    Object.defineProperty(this, 'rpcData', { value: rpcData, enumerable: false });
  }
}

/**
 * Stderr line sink. Production wires this to the main-process logger
 * with an `[imsg]` prefix. Tests inject a capturing array.
 */
export type StderrSink = (line: string) => void;

/**
 * Spawn shape used for DI in tests. Real implementation calls
 * `child_process.spawn(binary, args)`. Tests pass a factory returning a
 * fake ChildProcess-like object so we never spawn real binaries.
 */
export interface SpawnFn {
  (binary: string, args: readonly string[]): ChildProcessWithoutNullStreams;
}

export interface ImsgClientOptions<C extends ImsgCapability> {
  binaryPath: string;
  capabilities: readonly C[];
  /** stderr lines from the child are forwarded here. Default: console.error with [imsg] prefix. */
  stderr?: StderrSink;
  /**
   * Maximum consecutive crash-and-restart attempts before giving up.
   * After this many failures the client surfaces an `ImsgProcessError`
   * to the next pending request and refuses further requests.
   */
  maxRestarts?: number;
  /** DI hook for tests. */
  spawnFn?: SpawnFn;
  /** Initial backoff in ms. Doubles each consecutive failure, capped at 30s. */
  initialBackoffMs?: number;
  /**
   * The chat.db the helper reads (`imsg rpc --db`). The source path passes the
   * store it probed, so the probe, the account key and the data agree.
   */
  dbPath?: string;
  /**
   * Per-request deadline. On expiry the request rejects with ImsgTimeoutError
   * and the child is killed, so a stalled helper cannot hang an import.
   */
  requestTimeoutMs?: number;
  /**
   * False: an unexpected exit fails in-flight requests and the client stops,
   * instead of respawning mid-operation. The next run builds a fresh client.
   */
  respawn?: boolean;
  /**
   * True: a request that outlived its deadline stops its child, and the next request starts a new child. The stopped
   * child's exit and late lines settle nothing. The source path reads 1 chat at a time, so a chat that the helper does
   * not answer for can be tried again and set aside, and the other chats are read.
   */
  restartAfterTimeout?: boolean;
  /** Spawn in a process group for a send-only child and its osascript descendants. */
  processGroup?: boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
}

type NotificationHandler = (params: unknown) => void;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
  method?: string;
  params?: unknown;
}

const DEFAULT_MAX_RESTARTS = 5;
const DEFAULT_INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
const SHUTDOWN_GRACE_MS = 2000;

export class ImsgClient<C extends ImsgCapability = 'read'> {
  private readonly binaryPath: string;
  private readonly capabilities: readonly C[];
  private readonly stderr: StderrSink;
  private readonly maxRestarts: number;
  private readonly spawnFn: SpawnFn;
  private readonly initialBackoffMs: number;
  private readonly args: readonly string[];
  private readonly requestTimeoutMs: number | undefined;
  private readonly respawn: boolean;
  private readonly restartAfterTimeout: boolean;
  private readonly processGroup: boolean;

  private child: ChildProcessWithoutNullStreams | null = null;
  /** Children stopped after a deadline: their exit and errors settle nothing. */
  private readonly stopped = new WeakSet<ChildProcessWithoutNullStreams>();
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly subscribers = new Map<string, Set<NotificationHandler>>();
  private restartCount = 0;
  private shuttingDown = false;
  /** kill() owns flushing; an exit it caused must not report a crash. */
  private killing = false;
  private readonly allowed: ReadonlySet<string>;

  constructor(opts: ImsgClientOptions<C>) {
    this.binaryPath = opts.binaryPath;
    this.capabilities = opts.capabilities;
    this.stderr = opts.stderr ?? defaultStderrSink;
    this.maxRestarts = opts.maxRestarts ?? DEFAULT_MAX_RESTARTS;
    this.spawnFn = opts.spawnFn ?? defaultSpawn;
    this.initialBackoffMs = opts.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
    this.args = opts.dbPath === undefined ? ['rpc'] : ['rpc', '--db', opts.dbPath];
    this.requestTimeoutMs = opts.requestTimeoutMs;
    this.respawn = opts.respawn ?? true;
    this.restartAfterTimeout = opts.restartAfterTimeout ?? false;
    this.processGroup = opts.processGroup ?? false;

    // Flatten the capability-keyed whitelist into a single Set scoped to
    // this client's capabilities. Done once at construction so the
    // request() hot path is O(1).
    const allowed = new Set<string>();
    for (const cap of this.capabilities) {
      for (const m of ALLOWED_METHODS[cap]) allowed.add(m);
    }
    this.allowed = allowed;
  }

  /**
   * Spawn the subprocess and start reading. Idempotent — calling twice
   * is a no-op as long as the child is alive.
   */
  start(): void {
    if (this.shuttingDown) {
      throw new Error('ImsgClient is shutting down; refusing to start');
    }
    if (this.child) return;
    this.spawnChild();
  }

  /**
   * True if the method is allowed under this client's capabilities.
   * Exposed for tests; production code should rely on request() throwing.
   */
  methodAllowed(method: string): boolean {
    return this.allowed.has(method);
  }

  /** The send owner records this PID before handing over a request. */
  get childPid(): number | undefined {
    return this.child?.pid;
  }

  /**
   * Send a JSON-RPC request and resolve with the result. Throws
   * `CapabilityError` synchronously if the method is not in the
   * capability set.
   */
  request(method: string, params?: unknown): Promise<unknown> {
    if (!this.allowed.has(method)) {
      return Promise.reject(new CapabilityError(method, this.capabilities));
    }
    if (this.shuttingDown) {
      return Promise.reject(new Error('ImsgClient is shutting down'));
    }
    this.start();
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const pending: PendingRequest = { resolve, reject };
      if (this.requestTimeoutMs !== undefined) {
        const ms = this.requestTimeoutMs;
        pending.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new ImsgTimeoutError(method, ms));
          // A helper that stopped answering cannot be trusted with the next
          // request either. Kill and reap it; callers see the failure.
          this.stopChild();
        }, ms);
        pending.timer.unref();
      }
      this.pending.set(id, pending);
      const req: JsonRpcRequest = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };
      const line = JSON.stringify(req) + '\n';
      try {
        this.child!.stdin.write(line);
      } catch (err) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  /**
   * Register a handler for notifications on `method`. imsg emits
   * `watch.subscribe` events without an `id` field — those fan out to
   * every handler registered here. Returns an unsubscribe function.
   */
  subscribe(method: string, handler: NotificationHandler): () => void {
    let set = this.subscribers.get(method);
    if (!set) {
      set = new Set();
      this.subscribers.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) this.subscribers.delete(method);
    };
  }

  /**
   * SIGTERM the child, wait up to SHUTDOWN_GRACE_MS, SIGKILL on timeout.
   * After this resolves, all pending requests are rejected and no new
   * requests are accepted.
   */
  async kill(): Promise<void> {
    if (this.killing) return;
    this.killing = true;
    this.shuttingDown = true;
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.flushPending(new Error('ImsgClient stopped'));
      return;
    }
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, SHUTDOWN_GRACE_MS);
      child.once('exit', () => {
        clearTimeout(timer);
        this.flushPending(new Error('ImsgClient stopped'));
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  // ─────────────────────────────────────────────────────────────────────
  // Internals
  // ─────────────────────────────────────────────────────────────────────

  /** Kill the current child without respawning; used after a deadline. */
  private stopChild(): void {
    const child = this.child;
    if (this.restartAfterTimeout && child) {
      // The next request starts a new child. Requests sent to this one get no answer: they fail now.
      this.stopped.add(child);
      this.child = null;
      this.flushPending(new ImsgProcessError('imsg stopped after a request deadline', null));
    } else if (!this.respawn) this.shuttingDown = true;
    if (!child || child.exitCode !== null) return;
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, SHUTDOWN_GRACE_MS);
    timer.unref();
    child.once('exit', () => clearTimeout(timer));
    child.kill('SIGTERM');
  }

  private spawnChild(): void {
    const child = this.processGroup
      ? spawn(this.binaryPath, [...this.args], imsgSpawnOptions(true))
      : this.spawnFn(this.binaryPath, this.args);
    this.child = child;

    // A line from a child we already replaced settles nothing: its pending
    // requests were flushed when it exited.
    onLines(child.stdout, (line) => {
      if (this.child === child) this.handleLine(line);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (line.length > 0) this.stderr(line);
      }
    });
    child.once('exit', (code) => {
      if (!this.stopped.has(child)) this.handleExit(code);
    });
    child.once('error', (err) => {
      if (!this.stopped.has(child)) this.handleSpawnError(err);
    });
  }

  private handleLine(line: string): void {
    if (line.length === 0) return;
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(line) as JsonRpcResponse;
    } catch (err) {
      // Length only: the line is message content, which diagnostics never carry.
      this.stderr(`malformed JSON from imsg (${line.length} chars)`);
      return;
    }
    // Response to a prior request.
    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) {
        this.stderr(`orphaned response id=${msg.id}`);
        return;
      }
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new ImsgRpcError(msg.error.code, msg.error.message, msg.error.data));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }
    // Notification — fan out to subscribers.
    if (typeof msg.method === 'string') {
      const set = this.subscribers.get(msg.method);
      if (set) {
        for (const handler of set) {
          try {
            handler(msg.params);
          } catch (err) {
            this.stderr(`subscriber handler threw: ${(err as Error).message}`);
          }
        }
      }
    }
  }

  private handleExit(code: number | null): void {
    this.child = null;
    if (this.shuttingDown) {
      if (!this.killing) this.flushPending(new ImsgProcessError(`imsg exited (exit=${code ?? 'null'})`, code));
      return;
    }
    if (!this.respawn) {
      this.shuttingDown = true;
      this.flushPending(new ImsgProcessError(`imsg exited mid-operation (exit=${code ?? 'null'})`, code));
      return;
    }
    if (this.restartCount >= this.maxRestarts) {
      const err = new ImsgProcessError(`imsg crashed ${this.restartCount} times; giving up`, code);
      this.flushPending(err);
      this.shuttingDown = true;
      return;
    }
    const delay = Math.min(this.initialBackoffMs * 2 ** this.restartCount, MAX_BACKOFF_MS);
    this.restartCount++;
    this.stderr(`exited with code=${code ?? 'null'}; restart #${this.restartCount} in ${delay}ms`);
    // Fail in-flight requests; they'll be re-issued by callers if they
    // want retry semantics. Auto-retrying transparently risks duplicated
    // side effects once writes ship.
    this.flushPending(new ImsgProcessError(`imsg restarted (exit=${code ?? 'null'})`, code));
    setTimeout(() => {
      if (!this.shuttingDown) this.spawnChild();
    }, delay).unref();
  }

  private handleSpawnError(err: Error): void {
    this.stderr(`spawn error: ${err.message}`);
    this.flushPending(err);
  }

  private flushPending(err: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }
}

/**
 * How Brief starts imsg: piped, in its own process group when it sends, and with a minimal environment
 * (gate-dev-switches-at-build-time decision 6). imsg runs under Full Disk Access, so it gets no API key from the
 * launching shell and no BRIEF_* name; the fixture stub still gets its `IMSG_STUB_*` knobs.
 */
export function imsgSpawnOptions(
  detached: boolean,
  env: NodeJS.ProcessEnv = process.env,
): { stdio: ['pipe', 'pipe', 'pipe']; env: NodeJS.ProcessEnv; detached?: true } {
  return {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: minimalHelperEnv(env, { passPrefixes: ['IMSG_STUB_'] }),
    ...(detached ? { detached: true as const } : {}),
  };
}

function defaultSpawn(binary: string, args: readonly string[]): ChildProcessWithoutNullStreams {
  return spawn(binary, [...args], imsgSpawnOptions(false));
}

function defaultStderrSink(line: string): void {
  // eslint-disable-next-line no-console
  console.error(`[imsg] ${line}`);
}
