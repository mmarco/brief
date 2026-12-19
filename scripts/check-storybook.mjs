/** Render each story from the static catalog with Brief's installed Chromium. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { catalogSources, missingVisualOwners, screenCatalogErrors } from './storybook-catalog.mjs';

const index = JSON.parse(await readFile('storybook-static/index.json', 'utf8'));
const entries = Object.values(index.entries).filter((entry) => entry.type === 'story');
assert.ok(entries.length, 'No stories found in the build.');
const catalog = catalogSources();
const missing = missingVisualOwners(catalog);
assert.deepEqual(missing, [], 'Add a colocated story for each visual owner.');
assert.deepEqual(screenCatalogErrors(entries), [], 'Map each routed screen to its story and visible owner.');
const builtFiles = new Set(entries.map((entry) => entry.importPath.replace(/^\.\//, '')));
for (const source of Object.keys(catalog.stories))
  assert.ok(builtFiles.has(source), 'Rebuild the catalog to include ' + source);
const browser = await chromium.launch().catch((error) => {
  if (
    !(error instanceof Error) ||
    !error.message.includes("Executable doesn't exist") ||
    !error.message.includes('chromium_headless_shell')
  )
    throw error;
  // A local Playwright install can have full Chromium without the separate headless shell.
  return chromium.launch({ channel: 'chromium' });
});
const server = await preview({
  configFile: false,
  build: { outDir: 'storybook-static' },
  preview: { host: '127.0.0.1', port: 0 },
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const failures = [];
const interactionFailures = [];
try {
  const pending = [...entries];
  async function checkStories() {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    let errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (message) => {
      if (message.text().includes('[preview] no preview data')) errors.push(message.text());
    });
    await page.route(/^https?:\/\//, (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    for (let entry; (entry = pending.shift());) {
      errors = [];
      try {
        await page.goto(origin + '/iframe.html?viewMode=story&id=' + encodeURIComponent(entry.id), {
          waitUntil: 'domcontentloaded',
        });
        await page.waitForFunction(() => document.body.matches('.sb-show-main, .sb-show-errordisplay'), undefined, {
          timeout: 8000,
        });
        const screen = catalog.screens[entry.id];
        if (screen) {
          await page
            .locator('#storybook-root ' + screen.observe)
            .first()
            .waitFor({ state: 'attached', timeout: 10000 });
          if (screen.heading)
            await page
              .getByRole('heading', { name: screen.heading, exact: true })
              .first()
              .waitFor({ state: 'visible', timeout: 10000 });
          if (screen.listText)
            await page
              .locator('#storybook-root ' + screen.observe)
              .getByText(screen.listText, { exact: true })
              .first()
              .waitFor({ state: 'visible', timeout: 10000 });
          if (screen.rejectText) {
            await page.waitForFunction(
              (text) => !document.querySelector('#storybook-root')?.textContent?.includes(text),
              screen.rejectText,
              { timeout: 10000 },
            );
          }
        } else {
          await page.waitForFunction(
            () => {
              const frame = document.querySelector('#storybook-root > .brief-theme');
              if (!frame) return false;
              return Boolean(
                frame.children.length ||
                frame.textContent?.trim() ||
                document.querySelector('[role="dialog"], [role="alertdialog"]'),
              );
            },
            undefined,
            { timeout: 10000 },
          );
        }
        await page.waitForTimeout(100);
        const expectedFallback = entry.id === 'components-error-boundary--fallback';
        const error = await page
          .locator('.sb-errordisplay:visible, #storybook-root .error-page, [data-testid="story-route-error"]')
          .allTextContents();
        const fallback = await page.locator('[data-testid="error-boundary"]').count();
        if (Boolean(fallback) !== expectedFallback) errors.push('Unexpected error boundary state');
        if (error.length) errors.push(error.join(' '));
        if (!screen) {
          const mounted = await page.evaluate(() => {
            const frame = document.querySelector('#storybook-root > .brief-theme');
            return Boolean(
              frame &&
              (frame.children.length ||
                frame.textContent?.trim() ||
                document.querySelector('[role="dialog"], [role="alertdialog"]')),
            );
          });
          if (!mounted) errors.push('Story content did not mount');
        }
      } catch (error) {
        errors.push(error.message);
      }
      if (errors.length) failures.push(entry.id + ': ' + [...new Set(errors)].join(' | '));
    }
    await page.close();
  }
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, checkStories));
  for (const message of failures) console.error(message);
  const page = await browser.newPage();
  for (const theme of ['light', 'dark']) {
    try {
      const open = async (id) => {
        assert.ok(index.entries[id], 'Missing interaction example ' + id);
        await page.goto(origin + '/iframe.html?viewMode=story&id=' + id + '&globals=appearance:' + theme);
        await page.locator('body.brief-theme[data-theme="' + theme + '"]').waitFor();
      };
      await open('shared-controls-dialog--confirmation');
      await page.getByRole('button', { name: 'Open dialog' }).click();
      await page.getByRole('dialog').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await open('components-inbox-inbox-row--unread-mail');
      const row = page.getByTestId('inbox-row');
      await row.click();
      assert.equal(await row.getAttribute('aria-pressed'), 'true');
      await open('components-compose-mail-composer--new-message');
      const subject = page.getByRole('textbox', { name: 'Subject', exact: true });
      await subject.fill('Roadmap review');
      assert.equal(await subject.inputValue(), 'Roadmap review');
      await open('screens-inbox--inbox');
      await page.getByTestId('inbox-row').first().waitFor();
      await page.getByTestId('inbox-row').first().click();
      assert.ok(await page.locator('#storybook-root [data-theme="' + theme + '"]').count());
    } catch (error) {
      interactionFailures.push(theme + ' interactions: ' + error.message);
    }
  }
  await page.close();

  // Check the manager panel because its source claim is part of the catalog contract.
  const manager = await browser.newPage();
  try {
    await manager.goto(origin + '/?path=/story/screens-content--apple-cards');
    await manager.getByRole('tab', { name: 'Renderer source' }).click();
    await manager.getByText(catalog.screens['screens-content--apple-cards'].owner, { exact: true }).waitFor();
    await manager.getByText(catalog.screens['screens-content--apple-cards'].nestedOwner, { exact: true }).waitFor();
    await manager.goto(origin + '/?path=/story/components-inbox-inbox-row--unread-mail');
    await manager.getByRole('tab', { name: 'Renderer source' }).click();
    await manager.getByText('src/renderer/src/components/inbox/InboxRow.tsx', { exact: true }).waitFor();
    await manager.goto(origin + '/?path=/story/components-inbox-list-controls--date-range-filter');
    await manager.getByRole('tab', { name: 'Renderer source' }).click();
    await manager.getByText('src/renderer/src/components/inbox/InboxDateRangeFilter.tsx', { exact: true }).waitFor();
    assert.equal(
      await manager.getByText('src/renderer/src/components/inbox/InboxPager.tsx', { exact: true }).count(),
      0,
    );
  } catch (error) {
    interactionFailures.push('Renderer source panel: ' + error.message);
  } finally {
    await manager.close();
  }
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}
for (const message of interactionFailures) console.error(message);
console.log(
  entries.length +
    ' stories checked, ' +
    failures.length +
    ' render failures, ' +
    interactionFailures.length +
    ' interaction failures.',
);
process.exitCode = failures.length || interactionFailures.length ? 1 : 0;
