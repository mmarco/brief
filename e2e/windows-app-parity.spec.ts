import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';

test('Windows foreground and background readers recover independently after an owned worker crash', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(120000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile.profileDir, { BRIEF_NOTESTORE_PATH: join(profile.root, 'absent') });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const read = (lane: 'foreground' | 'background') =>
      page.evaluate(
        (lane) =>
          lane === 'foreground'
            ? window.brief.getContact('owned-missing-contact')
            : window.brief.backgroundReads.getContact('owned-missing-contact'),
        lane,
      );
    expect(await read('foreground')).toBeNull();
    expect(await read('background')).toBeNull();
    const workers = () =>
      app!.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .filter((metric) => metric.name === 'Brief reader-foreground' || metric.name === 'Brief reader-background')
          .map((metric) => ({ pid: metric.pid, name: metric.name })),
      );
    await expect.poll(async () => (await workers()).length).toBe(2);
    const first = await workers();
    const foreground = first.find((w) => w.name === 'Brief reader-foreground')!.pid;
    const background = first.find((w) => w.name === 'Brief reader-background')!.pid;
    expect(foreground).not.toBe(background);
    const crash = async (name: string, pid: number) => {
      await app!.evaluate(
        ({ app }, expected) => {
          const metric = app.getAppMetrics().find((m) => m.pid === expected.pid && m.name === expected.name);
          if (!metric || metric.pid === process.pid) throw Error('owned reader identity missing');
          process.kill(metric.pid, 'SIGKILL');
        },
        { name, pid },
      );
      await expect.poll(async () => (await workers()).some((w) => w.pid === pid)).toBe(false);
    };
    await crash('Brief reader-background', background);
    expect(await read('foreground')).toBeNull();
    expect((await workers()).find((w) => w.name === 'Brief reader-foreground')!.pid).toBe(foreground);
    await expect
      .poll(async () => {
        try {
          return (await read('background')) === null;
        } catch {
          return false;
        }
      })
      .toBe(true);
    const replacement = (await workers()).find((w) => w.name === 'Brief reader-background')!.pid;
    expect(replacement).not.toBe(background);
    await crash('Brief reader-foreground', foreground);
    expect(await read('background')).toBeNull();
    expect((await workers()).find((w) => w.name === 'Brief reader-background')!.pid).toBe(replacement);
    await expect
      .poll(async () => {
        try {
          return (await read('foreground')) === null;
        } catch {
          return false;
        }
      })
      .toBe(true);
    expect((await workers()).find((w) => w.name === 'Brief reader-foreground')!.pid).not.toBe(foreground);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('Windows reading navigation restores the selected record and respects editing shortcuts', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(120000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.inspectionSummaries()).some(
              (s) => s.source === 'gmail' && s.phase === 'complete' && s.count > 0,
            ),
          ),
        { timeout: 60000 },
      )
      .toBe(true);
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    const list = page.getByTestId('content-list');
    await expect(list).toBeVisible();
    await list.getByRole('link').first().click();
    await expect(page.getByTestId('content-detail')).toBeVisible();
    const detail = page.url();
    const history = page.getByTestId('navigation-history');
    await expect(history.getByRole('button', { name: /Back.*Alt\+Left/ })).toBeEnabled();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(list).toBeVisible();
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page).toHaveURL(detail);
    await expect(page.getByTestId('content-detail')).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('combobox', { name: 'Search', exact: true })).toBeFocused();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page).toHaveURL(detail);
    await page.keyboard.press('Escape');
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
