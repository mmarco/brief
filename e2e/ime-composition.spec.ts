/**
 * complete-uat-ws10-navigation-recovery N03-c to N03-g (task 2.4): real IME composition through CDP
 * (`Input.imeSetComposition`, then `Input.insertText` to commit), with Enter, ⌘↵ and ⌘←/⌘→ pressed while the
 * composition is open. Nothing is sent, handed to Ask, picked or traversed, and the committed text is exactly what
 * was composed. Every send path is a fixture: Ask's backend is Bonsai at the scripted loopback model (requests are
 * counted there), Gmail writes go only to its in-process fake, and Slack posts only to the slacrawl stub.
 */
import {
  _electron as electron,
  expect,
  test,
  type CDPSession,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import Database from 'better-sqlite3';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { conversationHref } from '../src/shared/web/chat';
import { addRecipient } from './helpers/emailComposeFixture';
import { createTestProfile } from './helpers/profileOwnership';
import { ScriptedModel, text } from './helpers/scriptedModel';
import { openContent, openSettings } from './helpers/settings';

function rows<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

const slackPosts = (profile: string): number => {
  const root = join(profile, 'slack', 'stores');
  if (!existsSync(root)) return 0;
  return readdirSync(root).reduce((sum, name) => {
    const file = join(root, name, '.fixture-state.json');
    return sum + (existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { posts?: number }).posts ?? 0) : 0);
  }, 0);
};

const gmailSendCalls = (profile: string): number => {
  const file = join(profile, 'gog-home', 'gmail-fixture-drafts.json');
  return existsSync(file)
    ? ((JSON.parse(readFileSync(file, 'utf8')) as { seq: { sendCalls?: number } }).seq.sendCalls ?? 0)
    : 0;
};

const KEY_CODES = { Enter: 13, ArrowLeft: 37, ArrowRight: 39 } as const;

/** One IME session on the focused field, driven through the browser's input pipeline. */
function ime(cdp: CDPSession) {
  return {
    compose: (text: string) =>
      cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }),
    /**
     * Ends the composition with `text`, as the IME's confirming key does: Chromium may already have ended it when a
     * key arrived during the composition (keeping the composed text), otherwise the text is committed here.
     */
    commit: async (page: Page, text: string) => {
      const open = await page.evaluate(() => (window as typeof window & { __imeOpen?: boolean }).__imeOpen === true);
      if (open) await cdp.send('Input.insertText', { text });
    },
    /** A key pressed while the composition is open: keydown and keyup, no character. */
    press: async (key: keyof typeof KEY_CODES, meta = false) => {
      const base = {
        key,
        code: key,
        windowsVirtualKeyCode: KEY_CODES[key],
        nativeVirtualKeyCode: KEY_CODES[key],
        modifiers: meta ? 4 : 0,
      };
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    },
  };
}

/** Records every keydown the window sees, so the test can show the keys arrived while composing. */
async function recordKeys(page: Page): Promise<void> {
  await page.evaluate(() => {
    const owner = window as typeof window & { __imeKeys?: { key: string; composing: boolean; meta: boolean }[] };
    if (owner.__imeKeys) return;
    owner.__imeKeys = [];
    const composing = window as typeof window & { __imeOpen?: boolean };
    window.addEventListener('compositionstart', () => (composing.__imeOpen = true), true);
    window.addEventListener('compositionend', () => (composing.__imeOpen = false), true);
    window.addEventListener(
      'keydown',
      (event) => owner.__imeKeys!.push({ key: event.key, composing: event.isComposing, meta: event.metaKey }),
      true,
    );
  });
}
const takeKeys = (page: Page) =>
  page.evaluate(() => {
    const owner = window as typeof window & { __imeKeys?: { key: string; composing: boolean; meta: boolean }[] };
    return (owner.__imeKeys ?? []).splice(0);
  });

const go = (page: Page, href: string): Promise<void> =>
  page.evaluate((next) => {
    location.hash = next;
  }, href);
const hash = (page: Page): Promise<string> => page.evaluate(() => location.hash);

test('IME composition never sends, hands off, picks or traverses, and commits exactly', async () => {
  test.skip(process.platform !== 'darwin', 'Uses macOS ⌘ shortcuts and the macOS helper stubs');
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  const model = new ScriptedModel();
  await model.start();
  model.script(() => text('Scripted answer.'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: '',
        LLMAPI_API_KEY: '',
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_NOW: String(Date.now() - 3_600_000),
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
        BRIEF_LLM_LLAMACPP_URL: model.url,
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Ask (and the Search ⌘↵ handoff) answers only from the scripted loopback model.
    await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'llamacpp' } }));
    const askSends = async (): Promise<number> => model.requests.length;
    const chats = (): number => rows<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chats')[0]!.n;
    const cdp = await page.context().newCDPSession(page);
    const input = ime(cdp);
    await recordKeys(page);
    /** Every key pressed during the composition reached the page marked as composing. */
    const expectComposingKeys = async (expected: { key: string; meta: boolean }[]) => {
      expect(await takeKeys(page)).toEqual(expected.map((k) => ({ ...k, composing: true })));
    };

    expect((await page.evaluate(() => window.brief.connectConnector('gmail'))).status).toBe('connected');
    await expect
      .poll(
        () =>
          page.evaluate(
            async () =>
              (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail' && r.accountId)?.phase,
          ),
        { timeout: 60_000 },
      )
      .toBe('complete');

    // N03-c: the Ask composer. Enter confirms the composition, never sends.
    await go(page, '/ask');
    const question = page.getByTestId('ask-question');
    await question.click();
    await question.pressSequentially('Ask about ');
    const askAddress = await hash(page);
    await takeKeys(page);
    await input.compose('にほん');
    await input.compose('日本');
    await input.press('Enter');
    await input.press('Enter', true);
    await expectComposingKeys([
      { key: 'Enter', meta: false },
      { key: 'Enter', meta: true },
    ]);
    await input.commit(page, '日本');
    await expect(question).toHaveValue('Ask about 日本');
    await page.waitForTimeout(500);
    expect(await askSends()).toBe(0);
    expect(chats()).toBe(0);
    expect(await hash(page)).toBe(askAddress);
    // The counter is live: the same Enter without a composition sends the question once.
    await question.press('Enter');
    await expect.poll(askSends, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(chats).toBe(1);
    await expect(page.locator('.ask-answer__text')).toContainText('Scripted answer.', { timeout: 30_000 });
    const sentOnce = await askSends();

    // N03-f: the Search field. Enter does not search, ⌘↵ does not hand off to Ask.
    await go(page, '/');
    const search = page.getByRole('combobox', { name: 'Search' });
    await search.click();
    await search.fill('');
    await search.pressSequentially('launch ');
    const searchAddress = await hash(page);
    await takeKeys(page);
    await input.compose('けいかく');
    await input.compose('計画');
    await input.press('Enter');
    await input.press('Enter', true);
    await expectComposingKeys([
      { key: 'Enter', meta: false },
      { key: 'Enter', meta: true },
    ]);
    await input.commit(page, '計画');
    await expect(search).toHaveValue('launch 計画');
    await page.waitForTimeout(500);
    expect(await hash(page)).toBe(searchAddress);
    expect(await askSends()).toBe(sentOnce);
    expect(chats()).toBe(1);
    await search.press('Escape');

    // N03-g: ⌘← / ⌘→ during a composition do not traverse, even with Back and Forward available.
    await openContent(page);
    await page.locator('[data-testid="content-list"] > li a').first().click();
    await expect(page.getByTestId('content-detail')).toBeVisible();
    const back = page.getByTestId('navigation-history').getByRole('button', { name: /^Back/ });
    await expect(back).toBeEnabled();
    const detailAddress = await hash(page);
    await search.click();
    await search.fill('');
    await takeKeys(page);
    await input.compose('もどる');
    await input.compose('戻る');
    await input.press('ArrowLeft', true);
    await input.press('ArrowRight', true);
    await expectComposingKeys([
      { key: 'ArrowLeft', meta: true },
      { key: 'ArrowRight', meta: true },
    ]);
    await input.commit(page, '戻る');
    await expect(search).toHaveValue('戻る');
    await page.waitForTimeout(500);
    expect(await hash(page)).toBe(detailAddress);
    await expect(page.getByTestId('content-detail')).toBeVisible();
    await search.fill('');
    await search.press('Escape');

    // N03-e: the Gmail composer's subject and body. Enter and ⌘↵ never send; text saves only to the fake.
    const account = (await page.evaluate(() => window.brief.composeAccounts())).find((a) => a.provider === 'gmail')!;
    await go(page, `/inbox/compose?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    const composer = page.getByRole('region', { name: 'New message', exact: true });
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', 'ana@example.test');
    const subject = composer.getByLabel('Subject', { exact: true });
    await subject.click();
    await subject.pressSequentially('Plan ');
    await takeKeys(page);
    await input.compose('かいぎ');
    await input.compose('会議');
    await input.press('Enter');
    await input.press('Enter', true);
    await expectComposingKeys([
      { key: 'Enter', meta: false },
      { key: 'Enter', meta: true },
    ]);
    await input.commit(page, '会議');
    await expect(subject).toHaveValue('Plan 会議');
    const body: Locator = composer.getByRole('textbox', { name: 'editable markdown' });
    await body.click();
    await body.pressSequentially('Notes ');
    await takeKeys(page);
    await input.compose('しりょう');
    await input.compose('資料');
    await input.press('Enter', true);
    await expectComposingKeys([{ key: 'Enter', meta: true }]);
    await input.commit(page, '資料');
    await expect(body).toHaveText('Notes 資料');
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved to Gmail', {
      timeout: 30_000,
    });
    await page.waitForTimeout(6_000);
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    expect(gmailSendCalls(profile)).toBe(0);
    expect(rows<{ n: number }>(profile, 'SELECT COUNT(*) n FROM email_compose_attempts')[0]!.n).toBe(0);
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('.mail-composer')).toHaveCount(0);

    // N03-d: the Slack composer (⌘↵) and its mention picker (Enter).
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        () =>
          rows<{ id: string }>(
            profile,
            'SELECT account_id id FROM slack_accounts WHERE first_import_done_at IS NOT NULL',
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    const slackAccount = rows<{ id: string }>(profile, 'SELECT account_id id FROM slack_accounts')[0]!.id;
    await go(page, conversationHref({ source: 'slack', accountId: slackAccount, nativeConversationId: 'D1ANA' }));
    const message = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(message).toBeVisible();
    await message.click();
    await message.pressSequentially('Hello ');
    await takeKeys(page);
    await input.compose('ありがとう');
    await input.compose('有難う');
    await input.press('Enter', true);
    await input.press('Enter');
    await expectComposingKeys([
      { key: 'Enter', meta: true },
      { key: 'Enter', meta: false },
    ]);
    await input.commit(page, '有難う');
    await expect(message).toHaveValue('Hello 有難う');
    // The mention picker: it is open on "@", and Enter during a composition picks nobody.
    await message.pressSequentially(' @');
    const picker = page.getByRole('listbox', { name: 'Slack people' });
    await expect(picker).toBeVisible();
    await takeKeys(page);
    await input.compose('あな');
    await input.compose('アナ');
    await input.press('Enter');
    await expectComposingKeys([{ key: 'Enter', meta: false }]);
    await input.commit(page, 'アナ');
    await expect(message).toHaveValue('Hello 有難う @アナ');
    await page.waitForTimeout(1_000);
    await expect(message).toHaveValue('Hello 有難う @アナ');
    expect(slackPosts(profile)).toBe(0);
    expect(rows<{ n: number }>(profile, 'SELECT COUNT(*) n FROM slack_send_attempts')[0]!.n).toBe(0);
    expect(await askSends()).toBe(sentOnce);
    expect(chats()).toBe(1);
  } finally {
    await app?.close();
    await model.stop();
    owned.cleanup();
  }
});
