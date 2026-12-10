/** Real records, private evidence, one authorized app-wide Ask; the normal profile is never opened. */
import { test, expect, _electron as electron } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { openInboxFilter } from './helpers/inbox';
import { conversationHref } from '../src/shared/web/chat';
import { llmapiSelection } from '../scripts/lib/askBench';
const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
/**
 * Stock Electron on macOS and Linux; the Windows launcher on Windows. launchServices opens the shared Brief-Dev.app on
 * macOS, which a test never launches (add-browser-session-sources task 17).
 */
const launch = (dir: string, env: Record<string, string>) =>
  process.platform === 'win32'
    ? launchServices(dir, env)
    : electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        env: Object.fromEntries(
          Object.entries({ ...process.env, ...env }).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        ),
        timeout: 30_000,
      });
const question =
  'Which source kinds have imported records in Brief? Use count_records grouped by source and report totals only. Do not read individual messages.';
const hash = (): string => {
  const result = spawnSync(
    'codesign',
    ['-dvvv', join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app')],
    { encoding: 'utf8' },
  );
  return /CDHash=([0-9a-f]+)/.exec(result.stdout + result.stderr)?.[1] ?? '';
};
test('Option C reads populated real messaging sources and retains main Search and app-wide Brief Ask', async () => {
  test.skip(
    !snapshot || process.env.BRIEF_REAL_TOOL_ASK_QA !== '1',
    'Owned snapshot and authorized real-model opt-in required',
  );
  test.setTimeout(720000);
  for (const flag of [
    'BRIEF_GMAIL_FIXTURE',
    'BRIEF_IMESSAGE_FIXTURE',
    'BRIEF_APPLE_MAIL_FIXTURE',
    'BRIEF_APPLE_NOTES_FIXTURE',
    'BRIEF_CONTACTS_FIXTURE',
    'BRIEF_WHATSAPP_FIXTURE',
    'BRIEF_OBSIDIAN_FIXTURE',
    'BRIEF_SLACK_FIXTURE',
  ])
    expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!,
    meta = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8'));
  expect(meta.sourceStatsUnchanged).toBe(true);
  expect(meta.quickCheck).toBe('ok');
  const run = mkdtempSync(join(tmpdir(), 'brief-chat-real-run-')),
    evidence = join(prepared, 'evidence'),
    beforeHash = hash();
  expect(beforeHash).not.toBe('');
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    copyFileSync(join(prepared, 'brief.db'), join(run, 'brief.db'), constants.COPYFILE_FICLONE);
    cpSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
    if (existsSync(join(prepared, 'source-files')))
      cpSync(join(prepared, 'source-files'), join(run, 'source-files'), { recursive: true });
    // Retained real data is sufficient here. Acquisition stays off in this owned copy;
    // no copied account triggers a helper, consent prompt or remote Drive query.
    const db = new Database(join(run, 'brief.db'));
    try {
      db.prepare('UPDATE source_connections SET enabled=0').run();
    } finally {
      db.close();
    }
    const selection = llmapiSelection(join(run, 'preferences.json'));
    app = await launch(run, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief, null, { timeout: 180000 });
    await page.setViewportSize({ width: 1440, height: 900 });
    const settings = await page.evaluate(() => window.brief.getLlmSettings());
    expect(settings.ask.backend).toBe('llmapi');
    const facts: Record<string, { conversations: number; messages: number; rendered: number }> = {};
    for (const source of ['slack', 'whatsapp', 'imessage'] as const) {
      const catalog = await page.evaluate(
        (source) => window.brief.chatConversations({ scope: { sources: [source], accountIds: [] } }),
        source,
      );
      expect(catalog.total).toBeGreaterThan(0);
      const conversation = catalog.items.find((c) => c.count > 0)!;
      expect(conversation).toBeTruthy();
      await page.evaluate((href) => {
        location.hash = href;
      }, conversationHref(conversation));
      await expect(page.getByTestId('chat-history')).toBeVisible({ timeout: 30000 });
      await expect(page.locator('[data-chat-record]').first()).toBeVisible();
      const rendered = await page.locator('[data-chat-record]').count();
      expect(rendered).toBeLessThanOrEqual(50);
      facts[source] = { conversations: catalog.total, messages: conversation.count, rendered };
      await page.screenshot({ path: join(evidence, `chat-real-${source}-1440x900.png`) });
    }
    await page.evaluate(() => window.brief.setChatNavigation({ mode: 'chat', sources: [], hiddenAccountIds: [] }));
    await page.keyboard.press('Meta+k');
    const search = page.getByRole('combobox', { name: 'Search', exact: true });
    await expect(search).toBeFocused();
    await search.fill('meeting');
    await expect(page.locator('.search-bar__dropdown')).toBeVisible({ timeout: 30000 });
    const searchResult = await page.evaluate(() => window.brief.search('meeting', { perGroupLimit: 10 }));
    expect((searchResult.sourceHits ?? []).length).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await page.locator('.chat-mode-tabs').getByRole('link', { name: 'Brief', exact: true }).click();
    await expect(page.getByRole('link', { name: 'New brief', exact: true })).toBeVisible();
    await expect(page.getByTestId('ask-question')).toBeVisible();
    const chatsBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    await page.getByTestId('ask-question').fill(question);
    expect(await page.evaluate(() => window.brief.listChats({ cursor: null }))).toEqual(chatsBefore);
    await page.getByTestId('ask-send').click();
    await expect.poll(() => page.evaluate(() => location.hash), { timeout: 30000 }).toMatch(/^#\/ask\/[^/]+$/);
    const chatId = decodeURIComponent((await page.evaluate(() => location.hash)).slice('#/ask/'.length));
    await expect
      .poll(
        async () => {
          const view = await page.evaluate((id) => window.brief.getChat(id), chatId);
          return view?.messages.find((m) => m.role === 'assistant')?.status;
        },
        { timeout: 30000 },
      )
      .toBe('streaming');
    // The Chat switch changes the lower rail only; Unread is a filter of All in the Filters row
    // (move-unread-starred-to-filters).
    await page.locator('.chat-mode-tabs').getByRole('button', { name: 'Chat', exact: true }).click();
    await page.locator('a.sidebar__inbox-link').click();
    await openInboxFilter(page, 'Unread');
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await expect(
      page.getByTestId('inbox-list-title-line').getByRole('heading', { name: 'Inbox', exact: true }),
    ).toBeVisible();
    await page.locator('.chat-mode-tabs').getByRole('link', { name: 'Brief', exact: true }).click();
    await page.locator(`.chats a[href="#/ask/${chatId}"]`).click();
    await expect
      .poll(
        async () => {
          const view = await page.evaluate((id) => window.brief.getChat(id), chatId);
          return view?.messages.find((m) => m.role === 'assistant')?.status;
        },
        { timeout: 600000, intervals: [1000, 2000, 5000] },
      )
      .not.toBe('streaming');
    const view = (await page.evaluate((id) => window.brief.getChat(id), chatId))!,
      answer = view.messages.find((m) => m.role === 'assistant')!;
    const result = {
      status: answer.status,
      provider: answer.provider,
      modelId: answer.modelId,
      downgrade: answer.downgradeReason,
      answerChars: answer.content.length,
      tools: view.toolCalls.map((c) => ({ name: c.name, status: c.status })),
      settingsPreserved:
        JSON.stringify(await page.evaluate(() => window.brief.getLlmSettings())) === JSON.stringify(settings),
      sharedBundleHashUnchanged: hash() === beforeHash,
    };
    writeFileSync(
      join(evidence, 'chat-real-acceptance.json'),
      JSON.stringify(
        {
          facts,
          mainSearchResults: (searchResult.sourceHits ?? []).length,
          emptyChatSelection: true,
          switchedRailsWhileStreaming: true,
          ask: result,
        },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
    await page.screenshot({ path: join(evidence, 'chat-real-app-wide-brief-answer.png') });
    expect(result).toMatchObject({
      status: 'complete',
      provider: 'llmapi',
      modelId: selection.modelId,
      downgrade: null,
      settingsPreserved: true,
      sharedBundleHashUnchanged: true,
    });
    expect(result.answerChars).toBeGreaterThan(0);
    expect(result.tools.some((t) => t.name === 'count_records' && t.status === 'ok')).toBe(true);
    // A disabled Chat selector cannot scope Ask: the counted corpus includes non-chat sources.
    expect(/gmail|mail|calendar|obsidian|notes/i.test(answer.content)).toBe(true);
    console.log(
      'Real Option C acceptance passed: three populated messaging sources, existing main Search and app-wide Ask; private evidence saved.',
    );
  } finally {
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});
