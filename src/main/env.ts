/**
 * Main-process environment and paths shared by index.ts and the source
 * modules (src/main/sources/). Everything here is a function, read when
 * called: src/main/devBoot.ts, index.ts's first import, copies the dev
 * launcher's `--brief-env` flags and `.env` into process.env, but the shared
 * chunks the bundle loads (code the workers also use) evaluate before it, so
 * a value computed at import time could miss them.
 */
import { app } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseWorkDomains } from '../index/classify-context.js';
import { compactMinBytesOverride } from './storage/storageMaintenance.js';
import { devSwitchesCompiled } from './devSwitches.js';

export interface DevBuildFacts {
  /** Whether the bundle was built with development switches (devSwitchesCompiled). */
  compiled: boolean;
  /** BRIEF_DEV_PROJECT_DIR, which the dev launcher forwards. */
  projectDir: string | undefined;
  /** app.isPackaged: true for a package and for Brief-Dev.app, false for stock Electron. */
  packaged: boolean;
}

/**
 * Whether these facts describe a development build. The build decides first
 * (gate-dev-switches-at-build-time): a bundle built without development
 * switches is never one, whatever its launch environment says. Among bundles
 * built with them, two launch shapes qualify: Brief-Dev.app, whose renamed
 * executable makes `app.isPackaged` TRUE, so the launcher's
 * BRIEF_DEV_PROJECT_DIR decides; and stock Electron (`app.isPackaged` FALSE),
 * which is how Playwright `_electron` starts the specs' bundle.
 */
export function devBuildFrom(facts: DevBuildFacts): boolean {
  return facts.compiled && (!!facts.projectDir || !facts.packaged);
}

/** True when this is NOT a real packaged production build (devBuildFrom). */
export function isDevBuild(): boolean {
  return devBuildFrom({
    compiled: devSwitchesCompiled(),
    projectDir: process.env.BRIEF_DEV_PROJECT_DIR,
    packaged: app.isPackaged,
  });
}

/** The environment names that point a helper at another binary. Slack's has its own, stricter rule. */
export type HelperBinaryOverrideName =
  'BRIEF_GOG_BINARY' | 'BRIEF_IMSG_BINARY' | 'BRIEF_WACLI_BINARY' | 'BRIEF_OLLAMA_BINARY';

/**
 * The one gate for a helper binary override: its value in a development build,
 * else undefined, so every other build starts only the helper it contains. A
 * blank value is no override.
 */
export function helperBinaryOverride(
  name: HelperBinaryOverrideName,
  facts: { env: NodeJS.ProcessEnv; devBuild: boolean } = { env: process.env, devBuild: isDevBuild() },
): string | undefined {
  if (!facts.devBuild) return undefined;
  return facts.env[name]?.trim() ? facts.env[name] : undefined;
}

/** The renamed development bundle, as distinct from a stock Electron test launch. */
export function isDevBundle(dev = isDevBuild()): boolean {
  return dev && app.isPackaged;
}

export function prefsPath(): string {
  return join(app.getPath('userData'), 'preferences.json');
}

/**
 * The Mac's region for phone numbers written in a local format
 * (src/shared/node/phone.ts). Main only: a utilityProcess has no `app`, so every
 * backfill request carries it. Empty when macOS cannot tell, which parses only
 * numbers that start with `+`.
 */
export function phoneRegion(): string {
  return app.getLocaleCountryCode();
}

/** Private, account-scoped attachment files of a source on the new model. */
export function sourceFilesRoot(source: string): string {
  return join(app.getPath('userData'), 'source-files', source);
}

/** The single definition of where the index lives. Both the main-process
 *  open and the worker's own connection resolve through this. */
export function dbPath(): string {
  return join(app.getPath('userData'), 'brief.db');
}

export function connectorStateDir(): string {
  const d = join(app.getPath('userData'), 'connector-state');
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
  return d;
}

/** A dev build's lowered compaction threshold (src/main/storage/storageMaintenance.ts); undefined otherwise. */
export function storageCompactMinBytes(): number | undefined {
  return compactMinBytesOverride(process.env, isDevBuild());
}

/** `BRIEF_WORK_DOMAINS`, parsed once per call site. Shared by Apple Mail + Gmail. */
export function workDomainsFromEnv(): string[] {
  return parseWorkDomains(process.env.BRIEF_WORK_DOMAINS);
}
