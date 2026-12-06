/**
 * The original email view (native-email-rendering): a designed Gmail message shows as its sender designed it in the
 * Content reader, with its images from a local fixture image server. Nothing requests an image before the email is
 * opened in a full reader; the declared pixel, the `/pub/as` tracker and the dark-mode logo copy are never requested;
 * the hidden preheader does not show; a link opens only through main's openExternal.
 */
import { openContent } from './helpers/settings';
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('a designed email shows its original layout and images, and never requests trackers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-email-original-'));
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    requests.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_GMAIL_FIXTURE_CORPUS: 'designed',
        BRIEF_EMAIL_IMAGE_FIXTURE_ORIGIN: origin,
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
      timeout: 30000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const s = (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail');
            return { count: s?.count, phase: s?.phase };
          }),
        { timeout: 30000 },
      )
      .toEqual({ count: 7, phase: 'complete' });

    // Imported, listed and searchable: no image request yet.
    await openContent(page);
    await expect(page.getByRole('link').filter({ hasText: 'Your online statement is ready' }).first()).toBeVisible();
    expect(requests).toEqual([]);

    await page.getByRole('link').filter({ hasText: 'Your online statement is ready' }).first().click();
    const frame = page.frameLocator('iframe.email-original__frame');
    await expect(page.locator('iframe.email-original__frame')).toHaveAttribute('sandbox', 'allow-same-origin');
    await expect(frame.getByRole('heading', { name: 'Your statement is now online.' })).toBeVisible();
    await expect(frame.getByText('Hidden preheader for the statement')).toBeHidden();
    await expect
      .poll(() => frame.locator('img.logo-light').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    expect(requests).toContain('/logo-light.png');
    for (const never of ['/pixel.gif', '/pub/as?_ri_=fixture', '/logo-dark.png']) expect(requests).not.toContain(never);
    // The renderer never sees a remote image URL: every image is a brief-email-image slot.
    const sources = await frame
      .locator('img[src]')
      .evaluateAll((imgs) => imgs.map((img) => img.getAttribute('src') ?? ''));
    expect(sources.every((src) => src.startsWith('brief-email-image://'))).toBe(true);

    // A link opens only through main's openExternal; the reader stays on the email.
    await app.evaluate(({ shell }) => {
      (globalThis as { opened?: string[] }).opened = [];
      shell.openExternal = async (url) => {
        (globalThis as { opened: string[] }).opened.push(url);
      };
    });
    await frame.getByRole('link', { name: 'Check It Out' }).click();
    await expect
      .poll(() => app!.evaluate(() => (globalThis as { opened: string[] }).opened))
      .toEqual(['https://bank.example/statements']);
    await expect(frame.getByRole('heading', { name: 'Your statement is now online.' })).toBeVisible();

    // The Inbox reading pane shows the same original view; in the dark theme the email keeps its white page and its
    // dark-mode logo copy is still never requested.
    await page.emulateMedia({ colorScheme: 'dark' });
    const accountId = await page.evaluate(
      async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')!.accountId!,
    );
    const inboxRecord = decodeURIComponent(new URL(page.url()).hash.replace(/^#\/content\//, '').split(/[?#]/)[0]!);
    await page.evaluate(
      ({ account, id }) => {
        location.hash = `/inbox?source=gmail&account=${encodeURIComponent(account)}&record=${encodeURIComponent(id)}`;
      },
      { account: accountId, id: inboxRecord },
    );
    await expect(page.getByTestId('inbox-close-reader')).toBeVisible();
    const inboxFrame = page.frameLocator('iframe.email-original__frame');
    await expect(inboxFrame.getByRole('heading', { name: 'Your statement is now online.' })).toBeVisible();
    expect(
      await inboxFrame.locator('table[bgcolor="#ffffff"]').evaluate((t) => getComputedStyle(t).backgroundColor),
    ).toBe('rgb(255, 255, 255)');
    expect(await inboxFrame.locator('html').evaluate((h) => getComputedStyle(h).backgroundColor)).toBe(
      'rgb(255, 255, 255)',
    );
    expect(requests).not.toContain('/logo-dark.png');
    await page.emulateMedia({ colorScheme: 'light' });

    // The sanitized text Search and Ask use has no hidden preheader.
    const text = await page.evaluate(async (id) => (await window.brief.inspectContent(id))?.bodyMd ?? '', inboxRecord);
    expect(text).toContain('Your statement is now online.');
    expect(text).not.toContain('Hidden preheader');
  } finally {
    await app?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
