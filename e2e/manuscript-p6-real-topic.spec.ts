/** P6 Topic acceptance against a disposable copy of the owned real snapshot. */
import { test, expect, _electron as electron } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
const fixtureFlags = [
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_IMESSAGE_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  'BRIEF_APPLE_NOTES_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
];
const bundle = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');

function cdhash(): string {
  const result = spawnSync('codesign', ['-dvvv', bundle], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]+)/.exec(result.stdout + result.stderr)?.[1] ?? '';
}

test('P6 Topic uses saved evidence on an isolated real profile', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to an owned real-data snapshot');
  test.setTimeout(300_000);
  for (const flag of fixtureFlags) expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!;
  const meta = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8')) as {
    createdAt: string;
    schema: number;
  };
  const evidence = join(prepared, 'evidence');
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p6-run-'));
  const originalHash = cdhash();
  expect(originalHash).not.toBe('');
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let zoomApp: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    cpSync(join(prepared, 'brief.db'), join(run, 'brief.db'));
    if (existsSync(join(prepared, 'preferences.json')))
      cpSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
    if (existsSync(join(prepared, 'source-files')))
      cpSync(join(prepared, 'source-files'), join(run, 'source-files'), { recursive: true });
    app = await launchServices(run, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.evaluate(() => document.fonts.ready);
    const chatsBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByRole('heading', { name: 'Ask a question' })).toBeVisible();
    await page.screenshot({ path: join(evidence, 'p6-topic-empty-1440x900.png') });
    const saved = await page.evaluate(async () => {
      const list = await window.brief.listChats({ cursor: null });
      for (const row of list.rows) {
        const chat = await window.brief.getChat(row.id);
        if (
          chat &&
          chat.items.length > 5 &&
          chat.messages.some((message) => message.role === 'assistant' && message.status === 'complete')
        )
          return chat;
      }
      return null;
    });
    expect(saved, 'P6 needs an existing real saved chat with paged frozen sources').not.toBeNull();
    const firstQuestion = saved!.messages.find((message) => message.role === 'user')!.content;
    await page.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, saved!.chat.id);
    await expect(page.getByTestId('ask-page')).toBeVisible();
    await expect(page.locator('.brief-ask__header h1')).toHaveText(firstQuestion);
    const railWidth = await page.evaluate(
      () => document.querySelector('.brief-ask__rail')?.getBoundingClientRect().width ?? 0,
    );
    const titleSize = await page
      .locator('.brief-ask__header h1')
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(railWidth).toBe(0);
    expect(titleSize).toBe(40); // Display, 30pt (tighten-manuscript-design)
    await expect(page.getByRole('region', { name: 'Saved sources' })).toHaveCount(0);
    await page.screenshot({ path: join(evidence, 'p6-topic-saved-1440x900.png') });
    const activity = page.getByTestId('ask-tools').first().getByRole('button', { name: 'Tool activity' });
    await expect(activity).toHaveAttribute('aria-expanded', 'false');
    await activity.click();
    await expect(activity).toHaveAttribute('aria-expanded', 'true');
    await activity.click();

    await page.locator('a.citation-chip').first().click();
    await page.getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.getByTestId('saved-source-sent-as')).toBeVisible();
    await expect(page.locator('.saved-source__body')).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Navigation history' })
      .getByRole('button', { name: /^Back to / })
      .click();
    await page.getByTestId('inbox-close-reader').click();
    await expect(page.locator('.brief-ask__header h1')).toHaveText(firstQuestion);
    await expect(page.getByRole('button', { name: 'Next sources' })).toHaveCount(0);
    await page.locator('.brief-ask__answer-details summary').click();
    await expect(page.locator('.brief-ask__answer-details')).toHaveAttribute('open', '');
    await expect(page.getByRole('region', { name: 'Reply drafts' })).toHaveCount(0);
    expect(await page.evaluate(() => window.brief.listChats({ cursor: null }))).toEqual(chatsBefore);
    await page.screenshot({ path: join(evidence, 'p6-topic-expanded-1440x900.png') });
    await page.evaluate(() => {
      location.hash = '/search';
    });
    await expect(page.getByText('Type at least 2 characters to search')).toBeVisible();
    expect(await page.evaluate(() => window.brief.listChats({ cursor: null }))).toEqual(chatsBefore);
    await page.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, saved!.chat.id);
    await expect(page.locator('.brief-ask__header h1')).toHaveText(firstQuestion);

    for (const [width, height] of [
      [1280, 800],
      [1024, 720],
    ] as const) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.getByTestId('ask-question').scrollIntoViewIfNeeded();
      await expect(page.getByTestId('ask-question')).toBeInViewport();
      await page.screenshot({ path: join(evidence, `p6-topic-${width}x${height}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'system');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await page.screenshot({ path: join(evidence, 'p6-topic-dark-1024.png') });

    await app.close();
    app = undefined;

    zoomApp = await electron.launch({ args: ['.', `--user-data-dir=${run}`], env: { ...process.env } });
    const zoomPage = await zoomApp.firstWindow();
    await zoomPage.waitForFunction(() => Boolean(window.brief));
    await zoomApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => zoomPage.evaluate(() => innerWidth)).toBe(720);
    await zoomPage.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, saved!.chat.id);
    await expect(zoomPage.getByTestId('ask-page')).toBeVisible();
    // The route transition may restore Electron's per-origin zoom setting.
    await zoomApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2);
    });
    await expect.poll(() => zoomPage.evaluate(() => innerWidth)).toBe(720);
    await expect(zoomPage.getByTestId('app-shell')).toHaveClass(/shell--compact/);
    await expect(zoomPage.getByTestId('shell-nav-toggle')).toBeVisible();
    expect(await zoomPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await zoomPage.getByTestId('ask-question').scrollIntoViewIfNeeded();
    await expect(zoomPage.getByTestId('ask-question')).toBeInViewport();
    await zoomApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2);
    });
    await expect.poll(() => zoomPage.evaluate(() => innerWidth)).toBe(720);
    await zoomPage.screenshot({ path: join(evidence, 'p6-topic-native-zoom.png') });

    // Renderer state captures use the existing real chat on the disposable
    // profile. Only the returned assistant status is changed inside this
    // test process; no provider or source is contacted.
    const assistant = saved!.messages.find((message) => message.role === 'assistant')!;
    const streaming = {
      ...saved!,
      chat: { ...saved!.chat, streaming: true },
      messages: saved!.messages.map((message) =>
        message.id === assistant.id
          ? { ...message, status: 'streaming' as const, content: message.content.slice(0, 90) }
          : message,
      ),
    };
    await zoomApp.evaluate(({ BrowserWindow, ipcMain }, view) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.webContents.setZoomFactor(1);
      window.setContentSize(1440, 900);
      ipcMain.removeHandler('brief:getChat');
      ipcMain.handle('brief:getChat', () => view);
    }, streaming);
    await zoomPage.evaluate(() => {
      location.hash = '/ask';
    });
    await zoomPage.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, saved!.chat.id);
    await expect(zoomPage.getByTestId(`ask-answer-${assistant.id}`)).toHaveAttribute('data-status', 'streaming');
    await expect(zoomPage.getByTestId('ask-stop')).toBeVisible();
    await zoomPage.screenshot({ path: join(evidence, 'p6-topic-simulated-streaming-1440x900.png') });

    const errored = {
      ...saved!,
      chat: { ...saved!.chat, streaming: false },
      messages: saved!.messages.map((message) =>
        message.id === assistant.id
          ? { ...message, status: 'error' as const, error: 'Test-only answer unavailable', content: '' }
          : message,
      ),
    };
    await zoomApp.evaluate(({ ipcMain }, view) => {
      ipcMain.removeHandler('brief:getChat');
      ipcMain.handle('brief:getChat', () => view);
    }, errored);
    await zoomPage.evaluate(() => {
      location.hash = '/ask';
    });
    await zoomPage.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, saved!.chat.id);
    await expect(zoomPage.getByTestId(`ask-answer-${assistant.id}`)).toHaveAttribute('data-status', 'error');
    await expect(zoomPage.getByTestId('ask-answer-error')).toBeVisible();
    await zoomPage.screenshot({ path: join(evidence, 'p6-topic-simulated-error-1440x900.png') });
    await zoomApp.close();
    zoomApp = undefined;
    expect(cdhash()).toBe(originalHash);
    writeFileSync(
      join(evidence, 'p6-topic-summary.json'),
      JSON.stringify(
        {
          snapshotAt: meta.createdAt,
          schema: meta.schema,
          existingSavedChats: chatsBefore.rows.length,
          savedCopiesOnSelectedChat: saved!.items.length,
          railWidth,
          titleSize,
          sourcePaging: true,
          frozenSourceReturn: true,
          localDraftDisclosure: true,
          noModelSubmission: true,
          capturedStates: ['empty', 'complete', 'simulated-streaming', 'simulated-error'],
          compact: [1280, 1024],
          nativeZoom: 2,
          bundleHashUnchanged: true,
        },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
  } finally {
    await zoomApp?.close();
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});
