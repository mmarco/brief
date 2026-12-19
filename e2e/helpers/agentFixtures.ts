/**
 * The `page` that the Playwright test agents work on (https://playwright.dev/docs/test-agents): Brief's first window,
 * from stock Electron. The profile is a clone for this run of the frozen personal fixture when the setup routine has
 * built one (add-personal-test-profiles design D10, `cloneFrozenFixture`), else a new empty temporary test profile.
 * Never the real profile: `launchStockElectron` refuses any other directory. The agents' seed test
 * (`e2e/qa-real-agent-seed.spec.ts`) imports `test` from here.
 *
 * EXPERIMENT (2026-12-16): Playwright's test server works only with the context of its built-in `context` fixture
 * ("Only tests that use default Playwright context or page fixture support test_debug"). This file gives it Brief's
 * Electron context through the same private hook that the built-in fixture uses. The hook is not a public API.
 */
import { test as base, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NO_CLOUD_ASK_KEYS } from '../../scripts/personal-profiles/fileIndexOff';
import { cloneFrozenFixture, hasFrozenFixture } from './personalProfiles';
import { launchStockElectron } from './stockElectronLaunch';

type Backend = {
  createCustomMessageHandler(testInfo: TestInfo, context: BrowserContext): unknown;
  runDaemonForContext(testInfo: TestInfo, context: BrowserContext): Promise<void>;
};
const require = createRequire(import.meta.url);
const backend = (): Backend =>
  require(join(dirname(require.resolve('playwright/package.json')), 'lib/mcp/test/browserBackend.js')) as Backend;

/**
 * The run's profile and how to remove it: a fixture clone, or an empty temporary profile with the fixture switch.
 *
 * Neither run sends a file page or an Ask request to a cloud vendor by itself. Each cloud Ask key gets an empty value
 * (`NO_CLOUD_ASK_KEYS`: no key from the shell or the checkout's `.env` file), and neither profile has a saved key. The
 * fixture clone stores the file index policy "off" (`cloneFrozenFixture`). The empty profile has no database before the
 * app starts, so it has no stored policy; there the fixture switch keeps the file runtime of a build with development
 * switches away from cloud vendors (src/main/ipc/compose.ts `isolated`).
 */
async function runProfile(): Promise<{ dir: string; env: NodeJS.ProcessEnv; remove: () => void }> {
  if (hasFrozenFixture()) {
    // A damaged fixture stops here: the message names the setup routine.
    const clone = await cloneFrozenFixture();
    return { dir: clone.dir, env: { ...process.env, ...NO_CLOUD_ASK_KEYS }, remove: clone.remove };
  }
  const dir = mkdtempSync(join(tmpdir(), 'brief-agent-seed-'));
  return {
    dir,
    env: { ...process.env, ...NO_CLOUD_ASK_KEYS, BRIEF_WHATSAPP_FIXTURE: '1' },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export const test = base.extend<{ context: BrowserContext; page: Page }>({
  context: async ({}, use, testInfo) => {
    const profile = await runProfile();
    try {
      const app = await launchStockElectron(profile.dir, profile.env);
      try {
        const context = app.electronApp!.context();
        const hook = backend();
        (testInfo as unknown as { _onCustomMessageCallback: unknown })._onCustomMessageCallback =
          hook.createCustomMessageHandler(testInfo, context);
        await hook.runDaemonForContext(testInfo, context);
        await use(context);
      } finally {
        await app.close();
      }
    } finally {
      profile.remove();
    }
  },
  page: async ({ context }, use) => {
    const page = context.pages()[0] ?? (await context.waitForEvent('page'));
    await page.waitForFunction(() => !!(window as unknown as { brief?: unknown }).brief);
    await use(page);
  },
});
export { expect };
