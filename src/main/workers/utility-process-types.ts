/** Shared utility-process boundary. Runtime owners depend on this without importing each other. */
export interface WorkerHandle {
  postMessage(msg: unknown): void;
  on(event: 'message', cb: (msg: unknown) => void): void;
  on(event: 'exit', cb: (code: number) => void): void;
  kill(): boolean;
  /** Electron's pid, set once the process has spawned; a test fake or the Windows owner may omit it. */
  pid?: number | undefined;
  /** Electron's one-shot listener; only 'spawn' is used. */
  once?(event: 'spawn', cb: () => void): void;
  /** The worker's piped output (`stdio: 'pipe'`); a test fake may omit them. */
  stdout?: NodeJS.ReadableStream | null | undefined;
  stderr?: NodeJS.ReadableStream | null | undefined;
}

export interface ForkOptions {
  serviceName: string;
  /**
   * The child's COMPLETE environment. Omit to inherit main's `process.env`.
   *
   * Exists because some workers must see variables before their first import
   * runs (qmd reads `XDG_CACHE_HOME` at import time, and llama.cpp needs
   * `GGML_METAL_NO_RESIDENCY` before its native binding loads). ESM hoists
   * static imports above any top-of-module `process.env[…] =` line, so setting
   * them inside the worker is too late. Callers merge `process.env` themselves.
   */
  env?: Record<string, string> | undefined;
}

export type ForkFn = (workerPath: string, options: ForkOptions) => WorkerHandle;
