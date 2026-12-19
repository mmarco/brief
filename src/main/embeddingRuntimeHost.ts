/**
 * Where the bundled Ollama lives and how main builds its embedding runtime (self-contained-mac-install D4).
 * Precedence for the binary on macOS and Windows ARM64:
 *
 *   1. BRIEF_OLLAMA_BINARY in a dev build (dev/test only). It also skips the user's Ollama at the standard address,
 *      so a fixture pointed at a missing file shows the unavailable state even while the owner's Ollama runs.
 *   2. A real packaged build → <resourcesPath>/ollama/ollama (electron-builder extraResources).
 *   3. Dev → <project>/resources/ollama/ollama, put there by `npm run install:ollama`. It is not embedded in
 *      the shared dev bundle (that would re-sign Brief-Dev.app), so the dev branch is chosen by isDevBuild, never
 *      app.isPackaged, which is TRUE for the dev bundle.
 *
 * Windows uses ollama.exe. Other targets require a user-run Ollama at the standard address.
 * The bundled runtime keeps its models in <userData>/models/ollama.
 */
import { app } from 'electron';
import { join, resolve } from 'node:path';
import { helperBinaryOverride, isDevBuild } from './env.js';
import { createEmbeddingRuntime, spawnProcess, type EmbeddingRuntime } from './embeddingRuntime.js';
import { freeLoopbackPort } from './freeLoopbackPort.js';
import { localOllamaRequest, OLLAMA_ORIGIN } from './localOllama.js';
import { createOwnedChildRecord } from './ownedChildRecord.js';

export interface OllamaRuntimeFacts {
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  env: NodeJS.ProcessEnv;
  devBuild: boolean;
  /** The checkout the dev launcher ran from (BRIEF_DEV_PROJECT_DIR) or app.getAppPath(). */
  projectDir: string;
  resourcesPath: string;
  userData: string;
}
export type OllamaRuntimePlan =
  { kind: 'bundled'; binaryPath: string; modelsDir: string; probeExternal: boolean } | { kind: 'external' };

export function ollamaRuntimePlan(facts: OllamaRuntimeFacts): OllamaRuntimePlan {
  const platform = facts.platform ?? process.platform;
  const windows = platform === 'win32' && (facts.arch ?? process.arch) === 'arm64';
  if (platform !== 'darwin' && !windows) return { kind: 'external' };
  const executable = windows ? 'ollama.exe' : 'ollama';
  const modelsDir = join(facts.userData, 'models', 'ollama');
  const override = helperBinaryOverride('BRIEF_OLLAMA_BINARY', { env: facts.env, devBuild: facts.devBuild });
  if (override) return { kind: 'bundled', binaryPath: override, modelsDir, probeExternal: false };
  const binaryPath = facts.devBuild
    ? resolve(facts.projectDir, 'resources', 'ollama', executable)
    : join(facts.resourcesPath, 'ollama', executable);
  return { kind: 'bundled', binaryPath, modelsDir, probeExternal: true };
}

const READY_DEADLINE_MS = 20_000;
const PROBE_DEADLINE_MS = 1500;

async function probe(origin: string): Promise<{ version: string } | null> {
  const answer = await localOllamaRequest(
    '/api/version',
    { method: 'GET' },
    { transport: fetch, deadlineMs: PROBE_DEADLINE_MS, origin, fail: (code) => new Error(code) },
  );
  return answer.ok && typeof answer.payload.version === 'string' ? { version: answer.payload.version } : null;
}

/** The user-run Ollama only, at the standard address: never spawns, never signals anything. */
function externalOnly(): EmbeddingRuntime {
  return {
    ensure: async () => ({ origin: OLLAMA_ORIGIN, owner: 'external' }),
    current: () => OLLAMA_ORIGIN,
    stop: async () => {},
    onChange: () => () => {},
  };
}

/**
 * `userData` names where the spawned child is recorded (`<userData>/run/ollama.json`), so the next launch can end one a
 * crashed or force-quit Brief left running (ownedChildRecord). Without it nothing is recorded.
 */
export function createMainEmbeddingRuntime(
  plan: OllamaRuntimePlan,
  log?: (line: string) => void,
  userData?: string,
): EmbeddingRuntime {
  if (plan.kind === 'external') return externalOnly();
  // The Windows job owns the server and its inference runners. Its PID belongs to the host.
  const record =
    userData && process.platform !== 'win32'
      ? createOwnedChildRecord({ userData, name: 'ollama', binaryPath: plan.binaryPath, ...(log ? { log } : {}) })
      : null;
  return createEmbeddingRuntime({
    probe,
    spawn: record
      ? (command, args, options) => {
          const child = spawnProcess(command, args, options);
          record.track(child);
          return child;
        }
      : spawnProcess,
    ...(record ? { beforeSpawn: () => record.reap() } : {}),
    freePort: freeLoopbackPort,
    binaryPath: plan.binaryPath,
    modelsDir: plan.modelsDir,
    readyDeadlineMs: READY_DEADLINE_MS,
    probeExternal: plan.probeExternal,
    ...(log ? { log } : {}),
  });
}

export function resolveOllamaRuntimePlan(userData: string): OllamaRuntimePlan {
  return ollamaRuntimePlan({
    env: process.env,
    devBuild: isDevBuild(),
    projectDir: process.env.BRIEF_DEV_PROJECT_DIR ?? app.getAppPath(),
    resourcesPath: process.resourcesPath,
    userData,
  });
}
