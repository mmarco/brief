import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { sampleQuestions, selectSampleAnswer } from './ask';
import { createWorkspace } from './workspace';
import { expect, test } from '@playwright/test';

const root = resolve('out/browser-sandbox');
const prefix = '/demos/product/';
let server: Server, base: string;
const mime: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.woff': 'font/woff',
};
test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const file = resolve(root, decodeURIComponent(path.slice(prefix.length)) || 'index.html');
    if (!path.startsWith(prefix) || !file.startsWith(root + sep) || req.method !== 'GET') {
      res.writeHead(404).end();
      return;
    }
    try {
      if (!(await stat(file)).isFile()) throw Error('Missing file');
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing sandbox host');
  base = 'http://127.0.0.1:' + address.port + prefix;
});
test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

test('reopens a cited pricing conversation after reload', async ({ page }) => {
  const errors: string[] = [],
    bad: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.url().startsWith(base) && r.status() >= 400) errors.push(r.status() + ' ' + r.url());
  });
  page.on('request', (r) => {
    if (r.url().startsWith('http') && (!r.url().startsWith(base) || r.method() !== 'GET'))
      bad.push(r.method() + ' ' + r.url());
  });
  await page.goto(base);
  await expect(
    page.getByText('Decide which features belong in the Q3 paid tier', { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sample Ask questions' }).click();
  const question = page.getByRole('dialog').getByRole('button', { name: /latest with Anna on Q3/i });
  await question.click();
  await expect(page).toHaveURL(/#\/ask\//);
  await expect(page.getByText(/\$18/).filter({ visible: true }).first()).toBeVisible();
  const cite = page.locator('a.citation-chip').first();
  await expect(cite).toBeVisible();
  await cite.click();
  await expect(page.getByText(/Q3 pricing tiers|#q3-pricing/).last()).toBeVisible();
  await page.reload();
  await expect(page.getByText(/\$18/).filter({ visible: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
  expect(bad).toEqual([]);
});

test('opens each product area in a compact viewport without an unanswered bridge read', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => {
    if (r.url().startsWith(base) && r.status() >= 400) errors.push(r.status() + ' ' + r.url());
  });
  await page.setViewportSize({ width: 800, height: 850 });
  for (const path of [
    '/',
    '/inbox',
    '/contacts?view=all',
    '/contact/sandbox-contact-anna',
    '/content',
    '/knowledge',
    '/search',
    '/ask',
    '/settings/general',
    '/setup',
  ]) {
    await page.goto(base + '#' + path);
    await expect(page.locator('.shell')).toBeVisible();
    await expect(page.locator('#sandbox-status')).not.toContainText('action is unavailable');
  }
  expect(errors).toEqual([]);
});

const workspace = createWorkspace();
for (const question of sampleQuestions) {
  test('opens each cited source and its saved copy for ' + question, async ({ page }) => {
    await page.goto(base);
    await page.getByRole('button', { name: 'Sample Ask questions' }).click();
    await page.getByRole('dialog').getByRole('button', { name: question, exact: true }).click();
    const answer = selectSampleAnswer(workspace, question)!;
    const chips = page.locator('a.citation-chip');
    await expect(chips).toHaveCount(answer.recordIds.length);
    const chatUrl = page.url();
    for (const [i, id] of answer.recordIds.entries()) {
      const record = workspace.records.find((r) => r.id === id)!;
      await chips.nth(i).click();
      const reader = page.getByTestId('conversation-reader-frame');
      await expect(reader).toBeVisible();
      await expect(reader.getByRole('alert')).toHaveCount(0);
      await reader.getByRole('link', { name: 'View saved copy' }).click();
      const saved = page.locator('main.page--saved-source');
      await expect(saved).toContainText(record.title ?? record.label ?? '');
      await expect(saved).toContainText(workspace.bodies[id]!.slice(0, 27));
      await page.goto(chatUrl);
    }
  });
}
test('keeps a Contact question across reload and resets only that tab', async ({ page, context }) => {
  await page.goto(base + '#/contact/sandbox-contact-anna');
  await page.getByRole('button', { name: 'Sample Ask questions' }).click();
  const picker = page.getByRole('dialog', { name: 'Sample questions about Anna Lopez' });
  await picker.getByRole('button', { name: /latest with Anna Lopez on Q3 pricing/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('a.citation-chip')).toHaveCount(3);
  const saved = page.url();
  const second = await context.newPage();
  await second.goto(base);
  const count = (p: typeof page) => p.evaluate(async () => (await window.brief.listChats()).rows.length);
  expect(await count(second)).toBe(0);
  await page.reload();
  await expect(page.locator('a.citation-chip')).toHaveCount(3);
  expect(page.url()).toBe(saved);
  await page.getByRole('button', { name: 'Sandbox options' }).click();
  await page.getByRole('button', { name: 'Reset this workspace' }).click();
  await page.getByRole('button', { name: 'Reset workspace', exact: true }).click();
  await expect(
    page.getByText('Decide which features belong in the Q3 paid tier', { exact: true }).first(),
  ).toBeVisible();
  expect(await count(page)).toBe(0);
  await second.close();
});

test('adds a priority with the keyboard and reopens it after reload', async ({ page }) => {
  await page.goto(base);
  const input = page.getByRole('textbox', { name: /New priority in/ }).first();
  await input.fill('Review the renewal forecast with Finance');
  await input.press('Enter');
  await expect
    .poll(() =>
      page
        .getByRole('textbox', { name: /^Priority in/ })
        .evaluateAll((items) => items.map((item) => (item as HTMLTextAreaElement).value)),
    )
    .toContain('Review the renewal forecast with Finance');
  await page.reload();
  await expect
    .poll(() =>
      page
        .getByRole('textbox', { name: /^Priority in/ })
        .evaluateAll((items) => items.map((item) => (item as HTMLTextAreaElement).value)),
    )
    .toContain('Review the renewal forecast with Finance');
});
test('opens the PDF and adds the release diagram through Knowledge', async ({ page }) => {
  await page.goto(base + '#/knowledge');
  await page.getByRole('button', { name: /^Q3 pricing decision.pdf/ }).click();
  await expect(page.locator('iframe[title="Pricing decision PDF"]')).toBeVisible();
  await page.getByRole('button', { name: 'Add files' }).click();
  await expect(page.getByRole('button', { name: /^Migration release gate.svg/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: /^Migration release gate.svg/ })).toBeVisible();
});

test('traces a Contact question from Messages and WhatsApp to the calendar', async ({ page }) => {
  await page.goto(base + '#/contact/sandbox-contact-sam');
  await page.getByRole('button', { name: 'Sample Ask questions' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'What did Sam and I agree about Sunday?' }).click();
  const chips = page.locator('a.citation-chip');
  await expect(chips).toHaveCount(3);
  const url = page.url();
  for (const [index, id] of [
    'sandbox-weekend-imessage',
    'sandbox-weekend-whatsapp',
    'sandbox-weekend-event',
  ].entries()) {
    await chips.nth(index).click();
    await page.getByTestId('conversation-reader-frame').getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.locator('main.page--saved-source')).toContainText(workspace.bodies[id]!.slice(0, 30));
    await page.goto(url);
  }
});
