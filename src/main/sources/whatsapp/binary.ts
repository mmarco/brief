/**
 * Where the wacli helper lives (add-whatsapp-source D90). Precedence:
 *
 *   1. BRIEF_WACLI_BINARY (explicit override; dev/debug only).
 *   2. BRIEF_WHATSAPP_FIXTURE=1 in a dev build → seeds/wacli-fixture/wacli-stub.sh.
 *   3. A real packaged build → <resourcesPath>/wacli/wacli (electron-builder
 *      extraResources; re-signed with Brief's identity).
 *   4. Dev → <project>/resources/wacli/wacli, run with its upstream notarized
 *      signature. scripts/install-helper.cjs puts it there on npm install.
 *
 * Unlike imsg and gog, wacli is NOT embedded in the shared dev bundle: it
 * needs no TCC grant, and embedding it would re-sign Brief-Dev.app and orphan
 * every grant. So the dev branch is chosen by isDevBuild (the wrapper's
 * BRIEF_DEV_PROJECT_DIR), never app.isPackaged, which is TRUE for the dev
 * bundle. PATH lookup is deliberately unsupported.
 */
import { app } from 'electron';
import { join, resolve } from 'node:path';
import { helperBinaryOverride, isDevBuild } from '../../env.js';

export interface WacliBinaryFacts {
  platform?: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  devBuild: boolean;
  /** The checkout the dev launcher ran from (BRIEF_DEV_PROJECT_DIR) or app.getAppPath(). */
  projectDir: string;
  resourcesPath: string;
}

/** `BRIEF_WHATSAPP_FIXTURE=1`, honoured only in a dev build. */
export function whatsappFixtureOn(env: NodeJS.ProcessEnv = process.env, devBuild: boolean = isDevBuild()): boolean {
  return devBuild && env.BRIEF_WHATSAPP_FIXTURE === '1';
}

/**
 * The fixture helper's knobs, with the fixture on: every `WACLI_STUB_*` key, and Brief's
 * `BRIEF_WHATSAPP_FIXTURE_REACT` as `WACLI_STUB_REACT` (add-emoji-reactions-and-picker 6.5), because the client
 * passes only `WACLI_STUB_*` keys to the child. An explicit `WACLI_STUB_REACT` wins. Undefined with the fixture off.
 */
export function wacliFixtureEnv(
  env: NodeJS.ProcessEnv = process.env,
  devBuild: boolean = isDevBuild(),
): Record<string, string> | undefined {
  if (!whatsappFixtureOn(env, devBuild)) return undefined;
  const knobs = Object.fromEntries(
    Object.entries(env).filter((e): e is [string, string] => /^WACLI_STUB_/.test(e[0]) && typeof e[1] === 'string'),
  );
  if (env.BRIEF_WHATSAPP_FIXTURE_REACT && knobs.WACLI_STUB_REACT === undefined)
    knobs.WACLI_STUB_REACT = env.BRIEF_WHATSAPP_FIXTURE_REACT;
  return knobs;
}

export function wacliBinaryPathFor(facts: WacliBinaryFacts): string {
  // A packaged build runs only the pinned helper: the override is for dev builds.
  const override = helperBinaryOverride('BRIEF_WACLI_BINARY', { env: facts.env, devBuild: facts.devBuild });
  if (override) return override;
  if (whatsappFixtureOn(facts.env, facts.devBuild))
    return resolve(facts.projectDir, 'seeds', 'wacli-fixture', 'wacli-stub.sh');
  const executable = (facts.platform ?? process.platform) === 'win32' ? 'wacli.exe' : 'wacli';
  if (!facts.devBuild) return join(facts.resourcesPath, 'wacli', executable);
  return resolve(facts.projectDir, 'resources', 'wacli', executable);
}

export function resolveWacliBinaryPath(): string {
  return wacliBinaryPathFor({
    env: process.env,
    devBuild: isDevBuild(),
    projectDir: process.env.BRIEF_DEV_PROJECT_DIR ?? app.getAppPath(),
    resourcesPath: process.resourcesPath,
  });
}
