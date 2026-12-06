/**
 * Where the slacrawl helper lives (add-slack-source D115, the D90 pattern).
 * Precedence:
 *
 *   1. BRIEF_SLACRAWL_BINARY (explicit override; dev switches only).
 *   2. BRIEF_SLACK_FIXTURE=1 with dev switches → seeds/slacrawl-fixture/slacrawl-stub.sh.
 *   3. A real packaged build → <resourcesPath>/slacrawl/slacrawl (electron-builder
 *      extraResources; re-signed with Brief's identity).
 *   4. Dev → <project>/resources/slacrawl/slacrawl, Brief's ad-hoc-signed fork
 *      as scripts/install-helper.cjs installed it.
 *
 * slacrawl needs no TCC grant, so it is NOT embedded in the shared dev bundle
 * (embedding would re-sign Brief-Dev.app and orphan every grant). The dev
 * branch is chosen by isDevBuild, never app.isPackaged, which is TRUE for the
 * dev bundle. PATH lookup is deliberately unsupported.
 *
 * The override and the fixture (which also picks the identity cipher, so a
 * session would be stored unencrypted) are dev switches: they would hand a
 * workspace's session to another binary, or keep it in plain text, so
 * `slackDevSwitches` honours them only where no shipped Brief can run.
 */
import { app } from 'electron';
import { join, resolve } from 'node:path';
import { isDevBuild } from '../../env.js';
import { compiledForDev } from './devSession.js';

/**
 * Whether Slack's dev switches (BRIEF_SLACRAWL_BINARY, BRIEF_SLACK_FIXTURE)
 * apply. `isDevBuild()` alone is not enough: it trusts BRIEF_DEV_PROJECT_DIR
 * from the launch environment, which anyone could set on a packaged Brief.app.
 * Two launches qualify, and a shipped app is neither:
 *
 *   - stock, unpackaged Electron (`app.isPackaged` false): Playwright's
 *     `_electron`, as `e2e/slack.spec.ts` runs it over `npm run build`'s
 *     bundle. A shipped Brief.app is always packaged;
 *   - a main bundle compiled for development (`electron-vite dev`, i.e.
 *     `npm run dev` in Brief-Dev.app, packaged by its renamed executable)
 *     together with `isDevBuild()`, the gate the `.env` session uses
 *     (devSession.ts). `npm run build` compiles that flag to false.
 */
export function slackDevSwitches(): boolean {
  return !app.isPackaged || (compiledForDev() && isDevBuild());
}

export interface SlacrawlBinaryFacts {
  platform?: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Not a real packaged production build (isDevBuild): the checkout's copy, not the app's. */
  devBuild: boolean;
  /** Whether the dev switches apply (slackDevSwitches). */
  devSwitches: boolean;
  /** The checkout the dev launcher ran from (BRIEF_DEV_PROJECT_DIR) or app.getAppPath(). */
  projectDir: string;
  resourcesPath: string;
}

/** `BRIEF_SLACK_FIXTURE=1`, honoured only with the dev switches (slackDevSwitches). */
export function slackFixtureOn(
  env: NodeJS.ProcessEnv = process.env,
  devSwitches: boolean = slackDevSwitches(),
): boolean {
  return devSwitches && env.BRIEF_SLACK_FIXTURE === '1';
}

export function slacrawlBinaryPathFor(facts: SlacrawlBinaryFacts): string {
  const override = facts.env.BRIEF_SLACRAWL_BINARY;
  if (override && facts.devSwitches) return override;
  if (slackFixtureOn(facts.env, facts.devSwitches))
    return resolve(facts.projectDir, 'seeds', 'slacrawl-fixture', 'slacrawl-stub.sh');
  const executable = (facts.platform ?? process.platform) === 'win32' ? 'slacrawl.exe' : 'slacrawl';
  if (!facts.devBuild) return join(facts.resourcesPath, 'slacrawl', executable);
  return resolve(facts.projectDir, 'resources', 'slacrawl', executable);
}

export function resolveSlacrawlBinaryPath(): string {
  return slacrawlBinaryPathFor({
    env: process.env,
    devBuild: isDevBuild(),
    devSwitches: slackDevSwitches(),
    projectDir: process.env.BRIEF_DEV_PROJECT_DIR ?? app.getAppPath(),
    resourcesPath: process.resourcesPath,
  });
}
