/**
 * The one loopback transport to the local Ollama runtime (increment 12).
 *
 * Embeddings (localEmbedding.ts) and model downloads go through here, so the
 * guard has one owner:
 * a 127.0.0.1 http origin only, no redirects, no credentials, a deadline (or,
 * with `deadlineMs: null`, only the caller's signal), and a
 * response whose final origin must still be that loopback one. Nothing here
 * can reach a remote host, which is why no caller is routed through the
 * LLM router.
 *
 * Which loopback port answers is resolved (self-contained-mac-install D4): the
 * user's own Ollama at OLLAMA_ORIGIN, or Brief's bundled runtime on a free
 * port (embeddingRuntime.ts). A request uses its `origin` option, else this
 * process's current origin (setOllamaOrigin: main's runtime, or the value main
 * passes the retrieval worker). With neither, it fails as unavailable.
 */
import { devSwitchesCompiled } from './devSwitches.js';

/** The standard address of the user's own Ollama, which Brief prefers and never manages. */
export const OLLAMA_ORIGIN = 'http://127.0.0.1:11434';
const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/;
export function isLoopbackOllamaOrigin(origin: string): boolean {
  const port = LOOPBACK_ORIGIN.exec(origin)?.[1];
  return port !== undefined && Number(port) <= 65535;
}

/**
 * The address of the user's own Ollama as the AI vendor (Ask, the catalog, matching): OLLAMA_ORIGIN. A bundle built
 * with development switches (the Electron specs' build) reads `BRIEF_OLLAMA_ORIGIN` first, so a spec can point Brief at
 * its loopback stub (e2e/helpers/ollamaStub.cjs). Only a `http://127.0.0.1:<port>` value is accepted; any other value
 * throws `invalid-ollama-origin`, so a test never falls back to a real Ollama. Every other build ignores the name, and
 * its start removes it (src/main/devSwitches.ts). Brief's own embedding runtime does not use this.
 */
export function userOllamaOrigin(env: NodeJS.ProcessEnv = process.env, compiled = devSwitchesCompiled()): string {
  const override = compiled ? env.BRIEF_OLLAMA_ORIGIN?.trim() : undefined;
  if (!override) return OLLAMA_ORIGIN;
  if (!isLoopbackOllamaOrigin(override)) throw new Error('invalid-ollama-origin');
  return override;
}
let currentOrigin: string | null = null;
/** This process's current runtime origin; null until a runtime is resolved. */
export function ollamaOrigin(): string | null {
  return currentOrigin;
}
export function setOllamaOrigin(origin: string | null): void {
  if (origin !== null && !isLoopbackOllamaOrigin(origin)) throw new Error('invalid-ollama-origin');
  currentOrigin = origin;
}
export type OllamaTransport = typeof fetch;
export interface OllamaResponse {
  status: number;
  ok: boolean;
  payload: Record<string, unknown>;
}
export interface OllamaRequestOptions {
  readonly transport: OllamaTransport;
  /** null sets no timer: the call ends only by answering or by the caller's signal. */
  readonly deadlineMs: number | null;
  readonly signal?: AbortSignal | undefined;
  /** The runtime to call; ollamaOrigin() when omitted. Only a 127.0.0.1 http origin is accepted. */
  readonly origin?: string | null | undefined;
  /** Builds the caller's own error type from a stable code. */
  readonly fail: (
    code: 'local-model-redirect' | 'local-model-timeout' | 'invalid-model-response' | 'local-model-unavailable',
  ) => Error;
}
function deadlineSignal(
  signal: AbortSignal | undefined,
  deadlineMs: number | null,
  timeout: () => Error,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = deadlineMs === null ? undefined : setTimeout(() => controller.abort(timeout()), deadlineMs);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}
export async function localOllamaRequest(
  path: string,
  init: RequestInit,
  options: OllamaRequestOptions,
): Promise<OllamaResponse> {
  const { signal, fail } = options;
  signal?.throwIfAborted();
  const origin = options.origin === undefined ? currentOrigin : options.origin;
  if (origin === null || !isLoopbackOllamaOrigin(origin)) throw fail('local-model-unavailable');
  const bounded = deadlineSignal(signal, options.deadlineMs, () => fail('local-model-timeout'));
  const known = new Set<Error>();
  const raise = (code: Parameters<OllamaRequestOptions['fail']>[0]): never => {
    const e = fail(code);
    known.add(e);
    throw e;
  };
  try {
    const response = await options.transport(`${origin}${path}`, {
      ...init,
      signal: bounded.signal,
      redirect: 'error',
      credentials: 'omit',
    });
    if (response.redirected || new URL(response.url).origin !== origin) raise('local-model-redirect');
    const body = await response.json().catch(() => ({}));
    if (!body || typeof body !== 'object' || Array.isArray(body)) raise('invalid-model-response');
    return { status: response.status, ok: response.ok, payload: body as Record<string, unknown> };
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (error instanceof Error && known.has(error)) throw error;
    if (bounded.signal.aborted && bounded.signal.reason instanceof Error) throw bounded.signal.reason;
    throw fail('local-model-unavailable');
  } finally {
    bounded.dispose();
  }
}
