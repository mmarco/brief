import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

// Use the installed Windows browser. No gallery-only browser download is necessary.
if (process.platform === 'win32') test.use({ channel: 'msedge' });

const output = resolve(process.cwd(), 'out', 'component-gallery');
let server: Server;
let origin: string;

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    const file = resolve(output, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (file !== output && !file.startsWith(`${output}${sep}`)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      const type =
        {
          '.html': 'text/html',
          '.js': 'text/javascript',
          '.css': 'text/css',
          '.woff2': 'font/woff2',
          '.svg': 'image/svg+xml',
        }[extname(file)] ?? 'application/octet-stream';
      response.writeHead(200, { 'Content-Type': type }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing gallery server port');
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});

test('actual components render both themes and widths without external requests or horizontal overflow', async ({
  page,
}, testInfo) => {
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(origin)) externalRequests.push(request.url());
  });
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.goto(origin);
  await page.locator('[data-testid="dark-narrow"] h1').waitFor();
  await expect(page.locator('.gallery-panel')).toHaveCount(4);
  await expect(
    page.getByText('quarterly-planning-notes-and-follow-up-actions-for-the-entire-regional-team-2026-11-01.pdf'),
  ).toHaveCount(4);
  await expect(page.getByText('Reconnect to download')).toHaveCount(4);
  await expect(page.getByText('Staff · Imported')).toHaveCount(4);
  await expect(page.locator('.avatar--glyph')).toHaveCount(4);
  await expect(page.locator('.avatar--monogram')).toHaveCount(8);
  await expect(page.locator('.record-row').getByText('Gmail', { exact: true })).toHaveCount(4);
  await expect(page.locator('.record-row').getByText('Slack', { exact: true })).toHaveCount(4);
  await expect.poll(() => page.evaluate(() => document.fonts.status)).toBe('loaded');
  expect(
    await page
      .locator('.gallery-panel')
      .first()
      .evaluate((element) => getComputedStyle(element).fontFamily),
  ).toContain('Lato');
  expect(externalRequests).toEqual([]);

  for (const [theme, width] of [
    ['light', 'wide'],
    ['dark', 'wide'],
    ['light', 'narrow'],
    ['dark', 'narrow'],
  ] as const) {
    await page.setViewportSize({ width: width === 'wide' ? 1500 : 760, height: 1000 });
    const panel = page.getByTestId(`${theme}-${width}`);
    await expect(panel).toHaveAttribute('data-theme', theme);
    const dimensions = await panel.evaluate((element) => ({
      scroll: element.scrollWidth,
      client: element.clientWidth,
      width: element.getBoundingClientRect().width,
    }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1);
    expect(dimensions.width).toBeLessThanOrEqual(width === 'wide' ? 1440 : 736);
    const screenshot = testInfo.outputPath(`${theme}-${width}.png`);
    await panel.screenshot({ path: screenshot });
    await testInfo.attach(`${theme}-${width}.png`, { path: screenshot, contentType: 'image/png' });
  }
});

test('native labels and action states keep their keyboard behavior', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 1000 });
  await page.goto(origin);
  const panel = page.getByTestId('light-narrow');
  const name = panel.getByRole('textbox', { name: 'Contact name' });
  await expect(name).toHaveAttribute('aria-required', 'true');
  await expect(panel.getByRole('textbox', { name: 'Email or phone' })).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByRole('textbox', { name: 'Note' })).toHaveValue('Ask about the November planning review.');
  await expect(panel.getByRole('combobox', { name: 'Native select' })).toHaveValue('gmail');
  await expect(panel.getByRole('status').filter({ hasText: 'Downloading…' })).toBeVisible();
  await panel.getByText('Contact name', { exact: true }).click();
  await expect(name).toBeFocused();

  const create = panel.getByRole('button', { name: 'Create contact' });
  await create.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(create).toBeFocused();
  const outline = await create.evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(outline).not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(panel.getByTestId('light-narrow-activation-count')).toHaveText('Activations: 1');
  await expect(panel.getByRole('button', { name: 'Saving…' })).toBeEnabled();
  await expect(panel.getByRole('button', { name: 'Disabled' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Unavailable' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'field-photo.jpg' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: /quarterly-planning-notes/ })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Retry' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Save copy' })).toHaveAttribute('aria-describedby', /.+/);

  const beforeHover = await create.evaluate((element) => getComputedStyle(element).backgroundColor);
  await create.hover();
  await expect
    .poll(() => create.evaluate((element) => getComputedStyle(element).backgroundColor))
    .not.toBe(beforeHover);
  const dimensions = await panel.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client + 1);
});

test('the emoji picker searches offline, chooses with the keyboard and shows a custom section only when given', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(origin)) externalRequests.push(request.url());
  });
  await page.setViewportSize({ width: 760, height: 1000 });
  await page.goto(origin);
  const panel = page.getByTestId('light-narrow');
  const trigger = panel.getByRole('button', { name: 'Emoji', exact: true });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Emoji' });
  const search = picker.getByRole('searchbox', { name: 'Search emoji' });
  await expect(search).toBeFocused();
  await expect(picker.getByRole('button', { name: 'grinning face', exact: true })).toBeVisible();
  await expect(picker.getByRole('tab', { name: 'Custom emoji' })).toHaveCount(0);
  await expect(picker.getByRole('group', { name: 'Recent' }).getByRole('button')).toHaveText(['🙏']);
  await search.fill('party');
  await expect(picker.getByRole('button', { name: 'party popper' })).toHaveText('🎉');
  await search.fill('zzqxj');
  await expect(picker.getByText('No emoji matches.')).toBeVisible();
  await expect(picker.getByRole('button')).toHaveCount(0);
  await search.fill('');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);
  await expect(panel.getByTestId('light-narrow-emoji')).toHaveText('Chosen: 😀');
  await expect(trigger).toBeFocused();

  await panel.getByRole('button', { name: 'Emoji with custom emoji' }).click();
  await picker.getByRole('tab', { name: 'Custom emoji' }).click();
  await expect(picker.getByRole('tab', { name: 'Custom emoji' })).toHaveAttribute('aria-selected', 'true');
  await expect(picker.getByRole('tab', { name: 'Smileys & emotion' })).toHaveAttribute('aria-selected', 'false');
  const customGrid = picker.getByRole('group', { name: 'Custom emoji' });
  await expect(customGrid.getByRole('button', { name: 'yay' })).toHaveText('🎉');
  const shipit = customGrid.getByRole('button', { name: 'shipit' });
  await expect(shipit.locator('.emoji-picker__placeholder')).toHaveCount(1);
  // A custom emoji with no saved image shows its name, and the preview line names the focused cell.
  await expect(shipit.locator('.emoji-picker__placeholder')).toBeVisible();
  await expect(shipit).toContainText('shipit');
  await shipit.focus();
  await expect(picker.locator('.emoji-picker__preview')).toHaveText(':shipit:');
  // A recent custom emoji of this workspace shows in its own picker.
  await expect(picker.getByRole('group', { name: 'Recent' }).getByRole('button')).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('emoji-picker-custom.png') });
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  expect(externalRequests).toEqual([]);
});
