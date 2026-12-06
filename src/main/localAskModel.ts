/**
 * The Brief-managed local Ask model (self-contained-mac-install D5, ask-backends "Brief manages the local model"): main
 * owns the Bonsai file, its verification and the bundled llama-server process.
 *
 * - **Locating.** A llama-server Brief did not start that answers `/health` at the configured address is `external`:
 *   Brief uses it, offers no download and never stops it. Otherwise a verified file in `<userData>/models/bonsai/`, or
 *   the documented hand-downloaded file the user chose with "Use found file" (used in place, never copied).
 * - **Verification.** sha256 on a worker thread, cached by (path, size, mtime) in `<modelDir>/model-state.json`, so a
 *   7 GB file is hashed once. An unverified file is never loaded.
 * - **Download.** Only on explicit action: to `<file>.partial` with Range resume, Hugging Face hosts only (every
 *   redirect is checked before it is followed), a free-space check first, then verify and an atomic rename.
 * - **Lifecycle.** llama-server on 127.0.0.1 at a free port, with a minimal environment (no keys, no BRIEF_*). One
 *   retry on a new port when the port was taken; no restart after a crash until Start. Brief kills only its own child.
 *   stop() also cancels a start in flight (during the hash or between port attempts) and waits for it to settle.
 *
 * Windows keeps today's behavior: no download and no spawn; the status comes from the health check alone.
 */
import { minimalHelperEnv } from '../shared/node/helperEnv.js';
import { spawnOwned } from '../shared/node/ownedProcess.js';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import {
  formatGigabytes,
  type LocalAskModelStatus,
  type LocalAskState,
  type LocalModelRecipe,
} from '../shared/web/localAskModels.js';
import { hashFileInWorker } from './localAskModelHash.js';

export type { LocalAskModelStatus, LocalAskState } from '../shared/web/localAskModels.js';

export type ServerHealth = 'ready' | 'loading' | 'not-running';

/** The part of a ChildProcess the manager uses; tests pass a fake. */
export interface LocalServerChild {
  readonly pid?: number | undefined;
  readonly stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface FileWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface LocalAskModelDeps {
  platform: NodeJS.Platform;
  recipe: LocalModelRecipe;
  /** `<userData>/models/bonsai`: the downloaded file, its `.partial` and the hash cache. */
  modelDir: string;
  /** Expands the recipe's `~/` documented path. */
  homeDir: string;
  /** The bundled llama-server. */
  binaryPath: string;
  /** Where a server the user runs would answer: `BRIEF_LLM_LLAMACPP_URL`, else the default. */
  externalUrl: () => string;
  /**
   * `BRIEF_LLM_LLAMACPP_URL` names a server the user runs: Brief only reads its health, as on Windows, and never
   * offers a download or starts a server of its own in its place.
   */
  userManaged?: boolean | undefined;
  /** Whether Bonsai is the selected Ask backend: a finished download or Use found file then starts the server. */
  selected: () => boolean;
  probe: (baseUrl: string) => Promise<ServerHealth>;
  spawn: (file: string, args: readonly string[], opts: { env: NodeJS.ProcessEnv }) => LocalServerChild;
  freePort: () => Promise<number>;
  fetchImpl?: typeof fetch | undefined;
  /** Dev fixtures and tests only: a loopback http download URL is accepted. Never true in a packaged build. */
  allowLoopbackDownload?: boolean | undefined;
  freeBytes?: ((dir: string) => Promise<number>) | undefined;
  hashFile?: ((path: string, onProgress: (done: number) => void, signal?: AbortSignal) => Promise<string>) | undefined;
  openWriter?: ((path: string, append: boolean) => Promise<FileWriter>) | undefined;
  /** The environment the server's minimal one is drawn from (minimalServerEnv). */
  env?: (() => NodeJS.ProcessEnv) | undefined;
  /** How long Brief's server may take to answer `/health` 200 (a 7 GB model loads in about a minute). */
  readyDeadlineMs?: number | undefined;
  pollMs?: number | undefined;
  /** Runs before Brief spawns llama-server: ends what an earlier, crashed run left (ownedChildRecord). */
  beforeSpawn?: (() => Promise<unknown>) | undefined;
  log?: ((message: string) => void) | undefined;
}

export interface LocalAskModel {
  status(): LocalAskModelStatus;
  /** Re-reads the health check and the files (no hashing), then returns status(). */
  refresh(): Promise<LocalAskModelStatus>;
  download(): Promise<void>;
  cancel(): void;
  useFound(): Promise<void>;
  start(): Promise<void>;
  /** Ends Brief's own server and cancels a start in flight; resolves once nothing of Brief's can still launch. */
  stop(): Promise<void>;
  /** Brief's own running server, else the external one that answered, else null (the provider's own resolution). */
  baseUrl(): string | null;
}

export const DISK_FULL_TEXT = 'Not enough disk space to finish the download. Free some space, then Retry.';
export const DOWNLOAD_INTERRUPTED_TEXT =
  'The download stopped before it finished. Retry continues from where it stopped.';
export const REDIRECT_REFUSED_TEXT = 'The download was sent somewhere other than Hugging Face, so Brief stopped it.';
export const START_FAILED_TEXT = "Brief's local server didn't start. Start tries again.";
export const CRASHED_TEXT = "Brief's local server stopped unexpectedly. Start runs it again.";
const verifyFailedText = (recipe: LocalModelRecipe, found: boolean): string =>
  found
    ? `The file at ${recipe.documentedPath} didn't match ${recipe.name}, so Brief won't use it.`
    : `The downloaded file didn't match ${recipe.name}, so Brief removed it. Retry downloads it again.`;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const BIND_FAILURE = /couldn't bind|address already in use|EADDRINUSE/i;
const KILL_GRACE_MS = 5_000;

/** Hugging Face only: https on huggingface.co, a *.huggingface.co host (its LFS CDN) or a *.hf.co host (CDN, Xet). */
export function isAllowedModelUrl(raw: string, opts: { allowLoopback?: boolean } = {}): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (opts.allowLoopback && url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return true;
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false;
  return (
    url.hostname === 'huggingface.co' || url.hostname.endsWith('.huggingface.co') || url.hostname.endsWith('.hf.co')
  );
}

/** The spawned server's environment: process basics only, so no key or BRIEF_* setting reaches it. */
export function minimalServerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // The server runs on macOS only; the fixed platform keeps this list the same wherever the tests run.
  return minimalHelperEnv(env, { platform: 'darwin' });
}

/** Appends to (or truncates) a file through one handle. */
export async function fileWriter(path: string, append: boolean): Promise<FileWriter> {
  const handle = await open(path, append ? 'a' : 'w');
  return {
    write: async (chunk) => {
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
        offset += bytesWritten;
      }
    },
    close: () => handle.close(),
  };
}

async function freeBytesOf(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

/** The spawner a real launch uses: Brief's owned-process helper, stdout ignored, stderr kept for the bind check. */
export function spawnLlamaServer(
  file: string,
  args: readonly string[],
  opts: { env: NodeJS.ProcessEnv },
): LocalServerChild {
  return spawnOwned(file, args, { env: opts.env, stdio: ['ignore', 'ignore', 'pipe'] });
}

/**
 * Where the bundled Prism llama-server lives (the helper pattern of slack/binary.ts): a real packaged build reads
 * `<resourcesPath>/llama-prism/llama-server` (electron-builder extraResources), a dev build the checkout's
 * `resources/llama-prism/llama-server` (`npm run install:llama-prism`). The branch follows isDevBuild, never
 * app.isPackaged, which is true for the dev bundle. Windows bundles none.
 */
export function llamaServerPathFor(facts: {
  platform: NodeJS.Platform;
  devBuild: boolean;
  projectDir: string;
  resourcesPath: string;
}): string | null {
  if (facts.platform === 'win32') return null;
  return facts.devBuild
    ? join(facts.projectDir, 'resources', 'llama-prism', 'llama-server')
    : join(facts.resourcesPath, 'llama-prism', 'llama-server');
}

/**
 * BRIEF_LOCAL_ASK_MODEL_FIXTURE (dev builds only, through the dev fixture port): a small file served from loopback in
 * place of the Hugging Face recipe, a stub in place of llama-server, and a documented path the test owns.
 */
export interface LocalAskModelFixture {
  url: string;
  sha256: string;
  bytes: number;
  binaryPath: string;
  documentedPath: string;
  /** Where nothing answers, standing in for the default address without naming a server the user runs. */
  externalUrl?: string;
}

class DownloadError extends Error {}

interface HashEntry {
  size: number;
  mtimeMs: number;
  sha256: string;
}
interface ModelStateFile {
  version: 1;
  /** The user chose the documented hand-downloaded file. */
  useFound: boolean;
  hashes: Record<string, HashEntry>;
}

interface OwnChild {
  proc: LocalServerChild;
  port: number;
  exited: boolean;
  ready: boolean;
  stopping: boolean;
  stderrTail: string;
  exit: Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errnoOf(err: unknown): string | null {
  for (let e: unknown = err, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return null;
}

export function createLocalAskModel(deps: LocalAskModelDeps): LocalAskModel {
  const { recipe } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const hashFile = deps.hashFile ?? hashFileInWorker;
  const openWriter = deps.openWriter ?? fileWriter;
  const freeBytes = deps.freeBytes ?? freeBytesOf;
  const readyDeadlineMs = deps.readyDeadlineMs ?? 10 * 60_000;
  const pollMs = deps.pollMs ?? 500;
  const log = deps.log ?? ((message: string) => console.log(`[local-ask] ${message}`));
  /** Windows, or a server the user configured: Brief only reads the health check and never downloads or spawns. */
  const healthOnly = deps.platform === 'win32' || deps.userManaged === true;
  const downloadedPath = join(deps.modelDir, recipe.fileName);
  const partialPath = `${downloadedPath}.partial`;
  const statePath = join(deps.modelDir, 'model-state.json');
  const foundPathOf = (): string =>
    recipe.documentedPath.startsWith('~/') ? join(deps.homeDir, recipe.documentedPath.slice(2)) : recipe.documentedPath;

  let phase: LocalAskState = healthOnly ? 'not-running' : 'not-downloaded';
  let externalAnswering = false;
  let progress: { done: number; total: number } | null = null;
  let foundPath: string | null = null;
  let error: string | null = null;
  let child: OwnChild | null = null;
  let downloadAbort: AbortController | null = null;
  let downloading: Promise<void> | null = null;
  let starting: Promise<void> | null = null;
  /** Bumped by stop(): a start begun under an older generation gives up before its next launch. */
  let generation = 0;
  let startingGeneration = -1;
  /** Aborts the model hash of the start in flight, so stop() and quit never wait out a 7 GB hash. */
  let startHash: AbortController | null = null;

  // --- the hash cache --------------------------------------------------------------------------------------------
  function readState(): ModelStateFile {
    try {
      const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<ModelStateFile>;
      if (parsed.version === 1 && typeof parsed.hashes === 'object' && parsed.hashes !== null)
        return { version: 1, useFound: parsed.useFound === true, hashes: parsed.hashes };
    } catch {
      // Missing or unreadable: nothing is known, so files are verified again.
    }
    return { version: 1, useFound: false, hashes: {} };
  }
  function writeState(next: ModelStateFile): void {
    mkdirSync(deps.modelDir, { recursive: true });
    const tmp = `${statePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, statePath);
  }
  function factsOf(path: string): { size: number; mtimeMs: number } | null {
    try {
      const s = statSync(path);
      return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
    } catch {
      return null;
    }
  }
  /** The cached digest for this exact (path, size, mtime), or null when it must be computed. */
  function cachedDigest(path: string, facts: { size: number; mtimeMs: number }): string | null {
    const entry = readState().hashes[path];
    return entry && entry.size === facts.size && entry.mtimeMs === facts.mtimeMs ? entry.sha256 : null;
  }
  function recordDigest(path: string, sha256: string): void {
    const facts = factsOf(path);
    if (!facts) return;
    const state = readState();
    state.hashes[path] = { ...facts, sha256 };
    writeState(state);
  }
  /** Whether the file is the recipe's: the cache answers for an unchanged file, otherwise it is hashed once. */
  async function verify(path: string, signal?: AbortSignal): Promise<boolean> {
    const facts = factsOf(path);
    if (!facts || facts.size !== recipe.bytes) return false;
    const cached = cachedDigest(path, facts);
    if (cached !== null) return cached === recipe.sha256;
    phase = 'verifying';
    progress = { done: 0, total: facts.size };
    const digest = await hashFile(
      path,
      (done) => {
        progress = { done, total: facts.size };
      },
      signal,
    );
    progress = null;
    recordDigest(path, digest);
    return digest === recipe.sha256;
  }

  // --- locating --------------------------------------------------------------------------------------------------
  /** The model Brief would run, and whether the cache already vouches for it. No hashing. */
  function locate(): { path: string; verified: boolean; found: boolean } | null {
    const downloaded = factsOf(downloadedPath);
    if (downloaded)
      return {
        path: downloadedPath,
        verified: cachedDigest(downloadedPath, downloaded) === recipe.sha256,
        found: false,
      };
    if (readState().useFound) {
      const path = foundPathOf();
      const facts = factsOf(path);
      if (facts) return { path, verified: cachedDigest(path, facts) === recipe.sha256, found: true };
    }
    return null;
  }
  /** The documented file, when it has the right size and is not already known not to match. */
  function foundCandidate(): string | null {
    const path = foundPathOf();
    const facts = factsOf(path);
    if (!facts || facts.size !== recipe.bytes) return null;
    const cached = cachedDigest(path, facts);
    return cached === null || cached === recipe.sha256 ? path : null;
  }
  function partialProgress(): { done: number; total: number } | null {
    const facts = factsOf(partialPath);
    return facts && facts.size > 0 ? { done: facts.size, total: recipe.bytes } : null;
  }
  /** Asks the configured address; a server Brief did not start that answers wins and is never managed. */
  async function checkExternal(): Promise<boolean> {
    const health = await deps.probe(deps.externalUrl());
    const was = externalAnswering;
    externalAnswering = health !== 'not-running';
    if (externalAnswering) {
      phase = health === 'ready' ? 'external' : 'loading';
      foundPath = null;
      progress = null;
      if (!was) log('owner: external (a llama-server Brief did not start answers)');
    }
    return externalAnswering;
  }
  const busy = (): boolean =>
    downloading !== null || starting !== null || phase === 'downloading' || phase === 'verifying' || child !== null;

  function settleIdle(): void {
    const model = locate();
    if (phase !== 'verify-failed' || model?.verified) phase = model ? 'not-running' : 'not-downloaded';
    progress = phase === 'not-downloaded' ? partialProgress() : null;
    foundPath = phase === 'not-downloaded' || phase === 'verify-failed' ? foundCandidate() : null;
  }

  async function refresh(): Promise<LocalAskModelStatus> {
    if (healthOnly) {
      const health = await deps.probe(deps.externalUrl());
      externalAnswering = health !== 'not-running';
      phase = health === 'ready' ? 'external' : health;
      return status();
    }
    if (busy()) return status();
    if (await checkExternal()) return status();
    if (busy()) return status();
    settleIdle();
    return status();
  }

  function status(): LocalAskModelStatus {
    return {
      state: phase,
      managed: !healthOnly && !(externalAnswering && child === null),
      progress: progress ? { ...progress } : null,
      foundPath,
      error,
    };
  }

  // --- download --------------------------------------------------------------------------------------------------
  async function fetchFromHuggingFace(have: number, signal: AbortSignal): Promise<Response> {
    let current = recipe.url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isAllowedModelUrl(current, { allowLoopback: deps.allowLoopbackDownload === true }))
        throw new DownloadError(REDIRECT_REFUSED_TEXT);
      const res = await fetchImpl(current, {
        redirect: 'manual',
        signal,
        headers: have > 0 ? { range: `bytes=${have}-` } : {},
      });
      if (!REDIRECTS.has(res.status)) return res;
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      if (!location) throw new DownloadError(`The download failed (HTTP ${res.status}). Retry to try again.`);
      current = new URL(location, current).toString();
    }
    throw new DownloadError(REDIRECT_REFUSED_TEXT);
  }

  /** True when a verified file was just put in place. */
  async function runDownload(controller: AbortController): Promise<boolean> {
    const { signal } = controller;
    try {
      if (await checkExternal()) return false;
      if (locate()?.verified) {
        settleIdle();
        return false;
      }
      error = null;
      mkdirSync(deps.modelDir, { recursive: true });
      let have = factsOf(partialPath)?.size ?? 0;
      if (have > recipe.bytes) {
        unlinkSync(partialPath);
        have = 0;
      }
      const needed = recipe.bytes - have;
      if ((await freeBytes(deps.modelDir)) < needed) {
        phase = 'not-downloaded';
        progress = partialProgress();
        error = `Not enough disk space: ${recipe.name} needs ${formatGigabytes(needed)} free to download.`;
        return false;
      }
      if (signal.aborted) throw signal.reason;
      phase = 'downloading';
      progress = { done: have, total: recipe.bytes };
      log(`download: starting at ${have} of ${recipe.bytes} bytes`);
      const res = await fetchFromHuggingFace(have, signal);
      let append: boolean;
      if (res.status === 416 && have === recipe.bytes) {
        await res.body?.cancel().catch(() => undefined);
        append = true;
      } else if (res.status === 206 && have > 0) {
        const start = /^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '')?.[1];
        if (start === undefined || Number(start) !== have) {
          await res.body?.cancel().catch(() => undefined);
          unlinkSync(partialPath);
          throw new DownloadError(DOWNLOAD_INTERRUPTED_TEXT);
        }
        append = true;
      } else if (res.status === 200) {
        have = 0;
        append = false;
      } else {
        await res.body?.cancel().catch(() => undefined);
        throw new DownloadError(`The download failed (HTTP ${res.status}). Retry continues from where it stopped.`);
      }
      if (res.status !== 416) {
        progress = { done: have, total: recipe.bytes };
        const writer = await openWriter(partialPath, append);
        try {
          if (res.body === null) throw new DownloadError(DOWNLOAD_INTERRUPTED_TEXT);
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            if (have + chunk.length > recipe.bytes) throw new DownloadError(DOWNLOAD_INTERRUPTED_TEXT);
            await writer.write(chunk);
            have += chunk.length;
            progress = { done: have, total: recipe.bytes };
          }
        } finally {
          await writer.close().catch(() => undefined);
        }
      }
      if (have !== recipe.bytes) throw new DownloadError(DOWNLOAD_INTERRUPTED_TEXT);
    } catch (err) {
      phase = 'not-downloaded';
      progress = partialProgress();
      if (signal.aborted) {
        error = null;
        log('download: cancelled; the partial file is kept');
      } else if (errnoOf(err) === 'ENOSPC') {
        error = DISK_FULL_TEXT;
      } else {
        error = err instanceof DownloadError ? err.message : DOWNLOAD_INTERRUPTED_TEXT;
      }
      if (error !== null) log(`download: stopped (${error})`);
      return false;
    }

    phase = 'verifying';
    progress = { done: 0, total: recipe.bytes };
    let digest: string;
    try {
      digest = await hashFile(partialPath, (done) => {
        progress = { done, total: recipe.bytes };
      });
    } catch {
      phase = 'not-downloaded';
      progress = partialProgress();
      error = DOWNLOAD_INTERRUPTED_TEXT;
      return false;
    }
    if (digest !== recipe.sha256) {
      unlinkSync(partialPath);
      phase = 'verify-failed';
      progress = null;
      error = verifyFailedText(recipe, false);
      log('download: verification failed; the file was removed');
      return false;
    }
    renameSync(partialPath, downloadedPath);
    recordDigest(downloadedPath, digest);
    phase = 'not-running';
    progress = null;
    error = null;
    log('download: verified');
    return true;
  }

  function download(): Promise<void> {
    if (healthOnly) return Promise.resolve();
    if (downloading) return downloading;
    const controller = new AbortController();
    downloadAbort = controller;
    downloading = runDownload(controller)
      .finally(() => {
        downloading = null;
        if (downloadAbort === controller) downloadAbort = null;
      })
      // Once verified, the server starts while Bonsai is selected (outside the download, which it would wait for).
      .then((verified) => (verified && deps.selected() ? startNow() : undefined));
    return downloading;
  }

  // --- found file ------------------------------------------------------------------------------------------------
  async function useFound(): Promise<void> {
    if (healthOnly || busy()) return;
    const path = foundPathOf();
    if (!factsOf(path)) {
      error = `There is no file at ${recipe.documentedPath}.`;
      foundPath = null;
      return;
    }
    error = null;
    const ok = await verify(path).catch(() => false);
    if (!ok) {
      phase = 'verify-failed';
      progress = null;
      foundPath = null;
      error = verifyFailedText(recipe, true);
      return;
    }
    writeState({ ...readState(), useFound: true });
    phase = 'not-running';
    foundPath = path;
    log('using the found model file in place');
    if (deps.selected()) await startNow();
  }

  // --- lifecycle -------------------------------------------------------------------------------------------------
  const childUrl = (port: number): string => `http://127.0.0.1:${port}`;

  async function killChild(entry: OwnChild): Promise<void> {
    entry.stopping = true;
    if (entry.exited) return;
    entry.proc.kill('SIGTERM');
    const exited = await Promise.race([entry.exit.then(() => true), sleep(KILL_GRACE_MS).then(() => false)]);
    if (!exited) {
      entry.proc.kill('SIGKILL');
      await Promise.race([entry.exit, sleep(KILL_GRACE_MS)]);
    }
  }

  /** One spawn on one port: ready, a bind failure (the port was taken meanwhile), or any other failure. */
  async function launch(
    modelPath: string,
    port: number,
    cancelled: () => boolean,
  ): Promise<'ready' | 'bind-failed' | 'failed' | 'stopped'> {
    if (cancelled()) return 'stopped';
    phase = 'starting';
    const args = [
      '-m',
      modelPath,
      '-ngl',
      '99',
      '-fa',
      'on',
      '-c',
      '65536',
      '--jinja',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
    ];
    let markExited: () => void = () => undefined;
    const entry: OwnChild = {
      proc: undefined as unknown as LocalServerChild,
      port,
      exited: false,
      ready: false,
      stopping: false,
      stderrTail: '',
      exit: new Promise<void>((resolve) => {
        markExited = resolve;
      }),
    };
    const onGone = (): void => {
      if (entry.exited) return;
      entry.exited = true;
      markExited();
      if (child === entry) child = null;
      if (entry.ready && !entry.stopping) {
        phase = 'not-running';
        error = CRASHED_TEXT;
        log('owner: brief; llama-server exited unexpectedly; not restarting');
      }
    };
    try {
      entry.proc = deps.spawn(deps.binaryPath, args, { env: minimalServerEnv((deps.env ?? (() => process.env))()) });
    } catch {
      return 'failed';
    }
    child = entry;
    if (cancelled()) {
      // A stop came in while the port was chosen: the child just spawned is ours, so it ends here.
      await killChild(entry);
      return 'stopped';
    }
    entry.proc.stderr?.on('data', (data: Buffer | string) => {
      entry.stderrTail = (entry.stderrTail + String(data)).slice(-4096);
    });
    entry.proc.on('exit', onGone);
    entry.proc.on('error', onGone);
    log(`owner: brief; llama-server starting on 127.0.0.1:${port}`);

    const deadline = Date.now() + readyDeadlineMs;
    while (!entry.exited && Date.now() < deadline) {
      const health = await deps.probe(childUrl(port));
      if (entry.exited) break;
      if (health === 'ready') {
        entry.ready = true;
        phase = 'ready';
        log('owner: brief; llama-server ready');
        return 'ready';
      }
      if (health === 'loading') phase = 'loading';
      await sleep(pollMs);
    }
    if (entry.stopping) return 'stopped';
    if (entry.exited) {
      // Let a final stderr chunk land before reading why it exited.
      await sleep(5);
      return BIND_FAILURE.test(entry.stderrTail) ? 'bind-failed' : 'failed';
    }
    log('llama-server did not become ready in time; stopping it');
    await killChild(entry);
    return 'failed';
  }

  async function runStart(gen: number): Promise<void> {
    const cancelled = (): boolean => gen !== generation;
    if (child !== null || downloading !== null) return;
    if (await checkExternal()) return;
    if (cancelled()) return;
    const model = locate();
    if (!model) {
      settleIdle();
      return;
    }
    if (!model.verified) {
      const abort = new AbortController();
      startHash = abort;
      const ok = await verify(model.path, abort.signal)
        .catch(() => false)
        .finally(() => {
          if (startHash === abort) startHash = null;
        });
      // A stop aborted the hash: the file is unjudged, never deleted or reported as failing verification.
      if (cancelled()) {
        progress = null;
        settleIdle();
        return;
      }
      if (!ok) {
        if (!model.found && existsSync(model.path)) unlinkSync(model.path);
        phase = 'verify-failed';
        progress = null;
        error = verifyFailedText(recipe, model.found);
        foundPath = model.found ? null : foundCandidate();
        return;
      }
    }
    error = null;
    foundPath = null;
    progress = null;
    await deps.beforeSpawn?.().catch(() => undefined);
    for (let attempt = 0; attempt < 2; attempt++) {
      const port = await deps.freePort();
      const outcome = await launch(model.path, port, cancelled);
      if (outcome === 'ready' && cancelled() && child !== null) {
        // Ready just as a stop came in: stop() may already have looked for a child, so this one ends here.
        await killChild(child);
        child = null;
        phase = 'not-running';
        return;
      }
      if (outcome === 'ready') return;
      if (outcome === 'stopped') {
        phase = 'not-running';
        return;
      }
      if (outcome === 'bind-failed' && attempt === 0) {
        log('the chosen port was taken; trying once on another');
        continue;
      }
      break;
    }
    phase = 'not-running';
    error = START_FAILED_TEXT;
  }

  function startNow(): Promise<void> {
    if (healthOnly) return Promise.resolve();
    if (starting !== null && startingGeneration === generation) return starting;
    // A start a stop cancelled settles first, so two starts never race for the child.
    const gen = generation;
    const run: Promise<void> = (starting ?? Promise.resolve())
      .then(() => runStart(gen))
      .finally(() => {
        if (starting === run) starting = null;
      });
    starting = run;
    startingGeneration = gen;
    return run;
  }

  /**
   * Ends Brief's own server and cancels a start in flight: it launches nothing more, and one that just spawned kills
   * its child. Resolves once that start has settled, so quit never leaves a child behind.
   */
  async function stop(): Promise<void> {
    generation++;
    startHash?.abort();
    const pending = starting;
    const entry = child;
    if (entry !== null) await killChild(entry);
    if (pending !== null) await pending.catch(() => undefined);
    if (entry === null && pending === null) return;
    if (child === entry) child = null;
    if (child !== null) await killChild(child);
    child = null;
    if (!externalAnswering) {
      if (phase !== 'verify-failed') phase = locate() ? 'not-running' : 'not-downloaded';
      error = null;
    }
    log('owner: brief; llama-server stopped');
  }

  return {
    status,
    refresh,
    download,
    cancel: () => downloadAbort?.abort(),
    useFound,
    start: startNow,
    stop,
    baseUrl: () => {
      if (child !== null && !child.exited) return childUrl(child.port);
      return externalAnswering ? deps.externalUrl() : null;
    },
  };
}
