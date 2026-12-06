import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';

test('Windows Search retains lexical results across restart and removes deleted account evidence', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(120000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = () =>
    launchServices(profile.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
    });
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.connectConnector('gmail'))).status).toBe('connected');
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const status = await window.brief.sourceSearchStatus();
            return !status.indexing && status.accounts.reduce((n, a) => n + a.documents, 0) > 0;
          }),
        { timeout: 60000 },
      )
      .toBe(true);
    // The fixture intentionally includes a subjectless message; UUID order is random.
    const query = 'launch';
    const search = () => page.evaluate((query) => window.brief.sourceSearch({ query, mode: 'lexical', k: 50 }), query);
    await expect.poll(async () => (await search()).hits.length).toBeGreaterThan(0);
    const before = (await search()).hits.map((h) => h.recordId).sort();
    expect((await search()).hits.every((h) => h.source === 'gmail')).toBe(true);
    const hybrid = await page.evaluate((query) => window.brief.sourceSearch({ query, mode: 'hybrid', k: 50 }), query);
    expect(hybrid.modeUsed).toBe('lexical');
    expect(hybrid.hits.map((h) => h.recordId).sort()).toEqual(before);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect.poll(async () => (await search()).hits.map((h) => h.recordId).sort()).toEqual(before);
    const accounts = await page.evaluate(() => window.brief.inspectionSummaries());
    for (const account of accounts.filter((a) => a.source === 'gmail' && a.accountId)) {
      await page.evaluate(
        (accountId) => window.brief.disconnectConnector('gmail', { retention: 'delete', accountId }),
        account.accountId!,
      );
    }
    await expect.poll(async () => (await search()).hits.length).toBe(0);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
