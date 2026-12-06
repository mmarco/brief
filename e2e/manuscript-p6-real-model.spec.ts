/** One explicitly authorized Ask on an isolated copy of the owned snapshot. */
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
const question = process.env.BRIEF_MANUSCRIPT_REAL_ASK_QUESTION?.trim();
const bundle = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
const fixtureFlags = [
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_IMESSAGE_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  'BRIEF_APPLE_NOTES_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
];

function cdhash(): string {
  const result = spawnSync('codesign', ['-dvvv', bundle], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]+)/.exec(result.stdout + result.stderr)?.[1] ?? '';
}

test('P6 explicitly submits the chosen question through the real Ask UI', async () => {
  test.skip(
    process.env.BRIEF_MANUSCRIPT_REAL_ASK !== '1' || !snapshot || !question,
    'Opt-in authorized real-model check on an owned snapshot with an explicit question',
  );
  test.setTimeout(420_000);
  expect(Boolean(process.env.ANTHROPIC_API_KEY), 'Anthropic key must be configured before the explicit send').toBe(
    true,
  );
  for (const flag of fixtureFlags) expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!;
  const evidence = join(prepared, 'evidence');
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p6-model-'));
  const originalHash = cdhash();
  expect(originalHash).not.toBe('');
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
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
    const selected = await page.evaluate(() => window.brief.getLlmSettings());
    expect(selected.ask.backend, 'Use the backend already selected in the copied Settings').toBe('anthropic');
    const chatsBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByRole('heading', { name: 'Ask a question' })).toBeVisible();
    await page.getByTestId('ask-question').fill(question!);
    expect(await page.evaluate(() => window.brief.listChats({ cursor: null }))).toEqual(chatsBefore);
    await page.getByTestId('ask-send').click(); // The sole authorized model submission.
    await expect.poll(() => page.evaluate(() => location.hash), { timeout: 30_000 }).toMatch(/^#\/ask\/[^/]+$/);
    const chatId = decodeURIComponent((await page.evaluate(() => location.hash)).slice('#/ask/'.length));
    const started = Date.now();
    let result: { answerChars: number; toolCalls: number; [key: string]: unknown } | null = null;
    while (Date.now() - started < 360_000) {
      const view = await page.evaluate((id) => window.brief.getChat(id), chatId);
      const user = view?.messages.find((message) => message.role === 'user' && message.content === question);
      const answer = view?.messages.find((message) => message.role === 'assistant' && message.parentId === user?.id);
      if (view && user && answer && answer.status !== 'streaming') {
        const copies = view.items.filter((item) => item.messageId === answer.id);
        const calls = view.toolCalls.filter((call) => call.messageId === answer.id);
        const cited = [...answer.content.matchAll(/\{\{cite:content:([^}]+)\}\}/g)].map((match) => match[1]!);
        const summary = {
          status: answer.status,
          provider: answer.provider,
          modelId: answer.modelId,
          tier: answer.tier,
          downgradeReason: answer.downgradeReason,
          answerChars: answer.content.length,
          toolCalls: calls.length,
          savedCopies: copies.length,
          cited: new Set(cited).size,
          citedReceived: cited.every((id) => copies.some((item) => item.contentId === id)),
          elapsedMs: Date.now() - started,
          bundleHashUnchanged: cdhash() === originalHash,
        };
        writeFileSync(join(evidence, 'p6-real-model-summary.json'), JSON.stringify(summary, null, 2) + '\n', {
          mode: 0o600,
        });
        writeFileSync(join(evidence, 'p6-real-answer.md'), `${question}\n\n${answer.content}\n`, { mode: 0o600 });
        await expect(page.locator('.brief-ask__header h1')).toHaveText(question!);
        await page.screenshot({ path: join(evidence, 'p6-real-model-answer-1440x900.png') });
        result = summary;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    expect(result, 'The submitted Ask must reach a terminal state').not.toBeNull();
    expect(result).toMatchObject({
      status: 'complete',
      provider: 'anthropic',
      tier: 1,
      downgradeReason: null,
      citedReceived: true,
      bundleHashUnchanged: true,
    });
    expect(result!.answerChars).toBeGreaterThan(0);
    expect(result!.toolCalls).toBeGreaterThan(0);
    expect((result as { savedCopies: number }).savedCopies).toBeGreaterThan(0);
  } finally {
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});
