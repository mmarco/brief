/**
 * self-contained-mac-install D4: when Brief's own search-model runtime cannot start, Settings › Search shows the
 * engine unavailable with Retry, no other model is tried, and Search keeps returning lexical results.
 * BRIEF_OLLAMA_BINARY (dev only) points the runtime at a missing file and skips the standard address, so the
 * owner's own Ollama, if running, is neither used nor touched.
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { createTestProfile } from './helpers/profileOwnership';

test("a runtime that can't start shows unavailable with Retry, and Search stays lexical", async () => {
  test.skip(process.platform !== 'darwin', 'Brief bundles the search-model runtime on macOS only');
  test.setTimeout(120_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(dir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_OLLAMA_BINARY: join(dir, 'missing', 'ollama'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, dir);

    await page.evaluate(() => {
      location.hash = '/settings/search';
    });
    const section = page.getByRole('region', { name: 'Semantic search model' });
    await section.getByRole('button', { name: 'Download and use', exact: true }).click();
    await expect(section.getByRole('alert')).toHaveText(
      "The search model's runtime couldn't start. Retry, and keyword search keeps working meanwhile.",
    );
    await expect(section.getByRole('button', { name: 'Retry download and use' })).toBeEnabled();
    // The model line lost its "Model:" prefix in the Settings reorganization (#314).
    await expect(section).toContainText('Nomic Embed Text v1.5 · off.');
    const snapshot = await page.evaluate(() => window.brief.getSourceEmbeddings());
    expect(snapshot).toMatchObject({ phase: 'unavailable', error: 'runtime-start-failed', enabled: false });

    // Search answers lexically from the fixture mail.
    await expect
      .poll(
        async () => {
          const result = await page.evaluate(() => window.brief.sourceSearch({ query: 'Q3 launch sync', k: 20 }));
          return result.modeUsed === 'lexical' && result.hits.some((hit) => hit.source === 'gmail');
        },
        { timeout: 45_000 },
      )
      .toBe(true);
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});
