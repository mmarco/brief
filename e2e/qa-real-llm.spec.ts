/**
 * /qa real-LLM verification — exercises Tier 0 (the user's own Ollama at the
 * standard address, its newest installed model that can use tools; simplify-
 * ai-provider-settings D4) and Tier 1 (Anthropic, claude-sonnet-5) against a
 * fresh Electron userData dir. Not part of the standard CI run — gated on
 * having a real key and a running Ollama. Skips when prerequisites are missing.
 *
 * Ask is tool-driven
 * (openspec mcp-tool-ask): Settings select the vendor (Claude, LLM API or
 * Ollama), the model calls Brief's MCP tools, and an answer runs only on the
 * vendor the user chose.
 *
 * LLM API (add-llmapi-ask-backend) runs the model and effort the user's Settings
 * select (their preferences.json, read only; the shipped default when none is
 * saved) through llmapi.ai on
 * the same fixtures; authorized by the user on 2026-09-25 (CLAUDE.md, "Real-
 * cloud test authorization"). Opt-in with BRIEF_LLMAPI_QA=1, so the standard
 * e2e gate never spends the key; its key then comes from the shell or the
 * checkout's .env (that one key only, so the Claude describe still skips
 * unless ANTHROPIC_API_KEY is exported).
 */

import { DEFAULT_OPENROUTER_MODEL } from '../src/shared/web/types';
import type { AskBackendId } from '../src/shared/web/askBackends';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, realpathSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { ChatView, LlmSettings, LlmSettingsPatch } from '../src/shared/web/types.js';
import type { RagRequest, RagResult } from '../src/shared/web/ragSearch.js';
import { resolveDotenvFile } from '../src/main/dotenv';
import { homedir } from 'node:os';
import { livePrefsPath, llmapiSelection } from '../scripts/lib/askBench';
import { openSettings } from './helpers/settings';
import { cleanUpSpec, removeTempDir } from './helpers/specCleanup';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';

/** The slice of `window.brief` these tests drive. */
interface AskBridge {
  setLlmSettings(patch: LlmSettingsPatch): Promise<LlmSettings>;
  askSend(args: { chatId: string | null; parentMessageId: string | null; question: string }): Promise<{
    chatId: string;
    userMessageId: string;
    assistantMessageId: string;
  }>;
  getChat(chatId: string): Promise<ChatView | null>;
  // The user's own Ollama as main last read it (simplify-ai-provider-settings D4, D10).
  getOllamaCatalog(refresh: boolean): Promise<{ state: string; ask: Array<{ name: string }> }>;
  sourceSearch(request: RagRequest): Promise<RagResult>;
  connectConnector(id: string): Promise<unknown>;
}

/** Everything one Ask round-trip reports back. Shape only — see dec-16eda3bf. */
interface AnswerShape {
  chatId: string;
  /** A ChatMessageStatus, or 'streaming'/'missing' when the poll ran out. */
  status: string;
  content: string;
  provider: string | null;
  modelId: string | null;
  tier: number | null;
  downgradeReason: string | null;
  error: string | null;
  citationsRemoved: boolean;
  toolNames: string[];
  /** Contexts of the saved copies on the answer: what the model received. */
  copyContexts: string[];
  /** Cited record ids, and the ids the answer holds copies of. */
  citedIds: string[];
  copyIds: string[];
}

async function bootElectron(env: Record<string, string>): Promise<{
  app: ElectronApplication;
  window: Page;
  userDataDir: string;
  consoleErrors: string[];
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'brief-qa-'));
  const consoleErrors: string[] = [];
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, ...env },
    timeout: 30_000,
  });
  const window = await app.firstWindow();
  window.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  window.on('pageerror', (err) => consoleErrors.push(String(err)));
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
    timeout: 15_000,
  });
  return { app, window, userDataDir, consoleErrors };
}

/*
 * gstack-shortcut(dec-e07cfac6): the Ask flows below run on real models only.
 *
 * CEILING: `stream()` and the Ask backends have no stub in the app (D57), so
 * an Ask answer can only be exercised with Ollama running or
 * `ANTHROPIC_API_KEY` set, and on a machine with neither every Ask test here
 * skips. The tool loop, saved copies and citation checks
 * are unit-tested with a scripted provider (src/ask/*.test.ts,
 * src/main/ipc/askFlow.test.ts), which D57 allows in Vitest.
 */

/*
 * gstack-shortcut(dec-16eda3bf): the Ask tests check shape only (D58).
 *
 * CEILING: the answer completes, it made at least one tool call, every chip
 * it kept is a record it received, and it reports a model and a tier. Nothing
 * here judges the text.
 */

/** The standard address of the user's own Ollama (src/main/localOllama.ts OLLAMA_ORIGIN); Brief never starts it. */
const OLLAMA_URL = 'http://127.0.0.1:11434';
const FIXTURES = {
  BRIEF_GMAIL_FIXTURE: '1',
  BRIEF_IMESSAGE_FIXTURE: '1',
  BRIEF_IMSG_BINARY: join(process.cwd(), 'seeds/imsg-fixture/imsg-stub.sh'),
  // Ask is what these describes measure; the Brief worker would spend the key in the background.
};

/** Tier 0 has no stub to fall back on, so a Mac without a running Ollama skips. */
async function ollamaIsUp(): Promise<boolean> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/version`, { signal: AbortSignal.timeout(2_000) });
    return res.status === 200;
  } catch {
    return false;
  }
}

/**
 * Connect the Gmail and iMessage fixtures and wait until Search finds both. Gmail signs in through the fixture Google
 * window with the default six messages (browser-session sources); iMessage connects directly.
 */
async function connectFixtures(ctx: { app: ElectronApplication; window: Page; userDataDir: string }): Promise<void> {
  const page = ctx.window;
  await connectGmailDefaultSix(ctx.app, page, ctx.userDataDir);
  await page.evaluate(() => (window as unknown as { brief: AskBridge }).brief.connectConnector('imessage'));
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const brief = (window as unknown as { brief: AskBridge }).brief;
          const mail = await brief.sourceSearch({ query: 'launch', mode: 'lexical', k: 50 });
          const texts = await brief.sourceSearch({ query: 'hey', mode: 'lexical', k: 50 });
          return mail.hits.some((h) => h.source === 'gmail') && texts.hits.some((h) => h.source === 'imessage');
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
}

/**
 * One Ask round-trip through the IPC the renderer uses: pick the backend (and
 * optionally its model), Send, then poll `getChat` until the answer settles.
 */
async function askOnce(
  page: Page,
  args: { question: string; backend: AskBackendId; model?: string; timeoutMs: number },
): Promise<AnswerShape> {
  return page.evaluate(async (a): Promise<AnswerShape> => {
    const brief = (window as unknown as { brief: AskBridge }).brief;
    await brief.setLlmSettings({
      ask: { backend: a.backend, ...(a.model ? { models: { [a.backend]: a.model } } : {}) },
    });
    const sent = await brief.askSend({ chatId: null, parentMessageId: null, question: a.question });
    const deadline = Date.now() + a.timeoutMs;
    for (;;) {
      const view = await brief.getChat(sent.chatId);
      const message = view?.messages.find((m) => m.id === sent.assistantMessageId);
      if ((message !== undefined && message.status !== 'streaming') || Date.now() > deadline) {
        const copies = (view?.items ?? []).filter((i) => i.messageId === sent.assistantMessageId);
        const cited = [...(message?.content ?? '').matchAll(/\{\{cite:content:([^}]+)\}\}/g)].map((m) => m[1]!);
        return {
          chatId: sent.chatId,
          status: message?.status ?? 'missing',
          content: message?.content ?? '',
          provider: message?.provider ?? null,
          modelId: message?.modelId ?? null,
          tier: message?.tier ?? null,
          downgradeReason: message?.downgradeReason ?? null,
          error: message?.error ?? null,
          citationsRemoved: message?.citationsRemoved ?? false,
          toolNames: (view?.toolCalls ?? []).filter((c) => c.messageId === sent.assistantMessageId).map((c) => c.name),
          copyContexts: copies.map((i) => i.entry.context),
          copyIds: copies.map((i) => i.contentId),
          citedIds: cited,
        };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }, args);
}

/** The shape every tool-driven answer must have (D58). */
function expectToolAnswer(answer: AnswerShape): void {
  expect(answer.status, answer.error ?? 'no error reported').toBe('complete');
  expect(answer.content.trim().length).toBeGreaterThan(0);
  expect(answer.toolNames.length, 'the model called no tool').toBeGreaterThan(0);
  // Every chip the answer kept is a record the model received.
  if (!answer.citationsRemoved) for (const id of answer.citedIds) expect(answer.copyIds).toContain(id);
  expect((answer.modelId ?? '').length).toBeGreaterThan(0);
}

test('OpenRouter GLM 5.3 answers a synthetic question in Brief', async () => {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  test.skip(process.env.BRIEF_OPENROUTER_QA !== '1' || !key, 'Set BRIEF_OPENROUTER_QA=1 and OPENROUTER_API_KEY.');
  test.setTimeout(150_000);
  const ctx = await bootElectron({ OPENROUTER_API_KEY: key ?? '' });
  let failed = false;
  try {
    const answer = await askOnce(ctx.window, {
      backend: 'openrouter',
      question: 'For this connectivity check, call the brief_context tool once. Then reply with BRIEF_OPENROUTER_OK.',
      timeoutMs: 100_000,
    });
    expect(answer.status, answer.error ?? 'No provider error reported').toBe('complete');
    expect(answer).toMatchObject({
      provider: 'openrouter',
      modelId: DEFAULT_OPENROUTER_MODEL,
      tier: 1,
      downgradeReason: null,
    });
    expect(answer.content).toContain('BRIEF_OPENROUTER_OK');
    expect(answer.toolNames).toContain('brief_context');
    await ctx.window.evaluate((chatId) => (location.hash = `/ask/${encodeURIComponent(chatId)}`), answer.chatId);
    await expect(ctx.window.locator('.ask-answer__text')).toContainText('BRIEF_OPENROUTER_OK');
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await cleanUpSpec(
      failed,
      () => ctx.app.close(),
      () => removeTempDir(ctx.userDataDir),
    );
  }
});

const summary = (a: AnswerShape) => ({
  status: a.status,
  provider: a.provider,
  tier: a.tier,
  downgrade: a.downgradeReason,
  tools: a.toolNames,
  copies: a.copyIds.length,
  cited: a.citedIds.length,
  citationsRemoved: a.citationsRemoved,
  chars: a.content.length,
});

test.describe("Tier 0 — the user's Ollama on this Mac", () => {
  let ctx: Awaited<ReturnType<typeof bootElectron>>;

  test.beforeAll(async () => {
    test.skip(!(await ollamaIsUp()), `Ollama is not answering at ${OLLAMA_URL}`);
    test.setTimeout(180_000);
    ctx = await bootElectron({ ANTHROPIC_API_KEY: '', ...FIXTURES });
    await connectFixtures(ctx);
  });

  test.afterAll(async () => {
    await ctx?.app?.close();
    if (ctx?.userDataDir && existsSync(ctx.userDataDir)) {
      removeTempDir(ctx.userDataDir);
    }
  });

  test('the newest Ollama model that can use tools calls tools natively and answers on device with tier=0', async () => {
    // A local model may reason before it answers, and prefill is slow on laptop GPUs.
    test.setTimeout(960_000);
    const catalog = await ctx.window.evaluate(() =>
      (window as unknown as { brief: AskBridge }).brief.getOllamaCatalog(true),
    );
    test.skip(catalog.state !== 'running', `Ollama has no installed model that can use tools (${catalog.state})`);
    const answer = await askOnce(ctx.window, {
      question: 'What did Anna write about the Q3 launch sync? Look it up.',
      backend: 'ollama',
      timeoutMs: 900_000,
    });
    console.log('[QA T0 native] ask:', summary(answer));
    expectToolAnswer(answer);
    expect(answer.tier).toBe(0);
    expect(answer.provider).toBe('local');
    expect(answer.downgradeReason).toBeNull();
  });
});

test.describe('Tier 1 — Claude with tools on the Gmail and iMessage fixtures', () => {
  let ctx: Awaited<ReturnType<typeof bootElectron>>;
  const apiKey = process.env.ANTHROPIC_API_KEY ?? '';

  test.beforeAll(async () => {
    test.skip(!apiKey, 'ANTHROPIC_API_KEY not set in shell env');
    test.setTimeout(180_000);
    // The personal-local override is set on purpose: Ask ignores it (mcp-tool-ask).
    ctx = await bootElectron({ ANTHROPIC_API_KEY: apiKey, BRIEF_LLM_PERSONAL_LOCAL: '1', ...FIXTURES });
    await connectFixtures(ctx);
  });

  test.afterAll(async () => {
    await ctx?.app?.close();
    if (ctx?.userDataDir && existsSync(ctx.userDataDir)) {
      removeTempDir(ctx.userDataDir);
    }
  });

  test('Claude calls tools, cites only what it received, on tier 1', async () => {
    test.setTimeout(180_000);
    const answer = await askOnce(ctx.window, {
      question: 'What does the Q3 launch sync email ask for? Cite it.',
      backend: 'anthropic',
      timeoutMs: 150_000,
    });
    console.log('[QA T1] ask:', summary(answer));
    expectToolAnswer(answer);
    expect(answer.tier).toBe(1);
    expect(answer.provider).toBe('anthropic');
    expect(answer.downgradeReason).toBeNull();
  });

  test('Contact attention preferences use current tools and expose Prioritized limitations', async () => {
    test.setTimeout(180_000);
    await ctx.window.evaluate(async () => {
      const { contactId } = await window.brief.createContact({ name: 'Attention Ada' });
      await window.brief.setChatFavorite({ kind: 'contact', contactId }, true);
      await window.brief.setContactAttention(contactId, 'never');
    });
    const answer = await askOnce(ctx.window, {
      question:
        "Read Attention Ada's attention preference. Explain whether your Inbox/unread tools can verify the complete Prioritized Needs your attention bucket. Do not list messages.",
      backend: 'anthropic',
      timeoutMs: 150_000,
    });
    expectToolAnswer(answer);
    expect(answer.toolNames).toContain('get_contact');
    console.log('[QA T1 attention] ask:', summary(answer));
    // Shape assertions remain D58. Keep text in a local, owned artifact for review.
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(tmpdir(), 'brief-attention-real-model.txt'), answer.content);
  });

  test('personal iMessage records go to Claude even with BRIEF_LLM_PERSONAL_LOCAL=1', async () => {
    test.setTimeout(180_000);
    const answer = await askOnce(ctx.window, {
      question: 'What did people text me recently? Look at my messages.',
      backend: 'anthropic',
      timeoutMs: 150_000,
    });
    console.log('[QA T1 personal] ask:', { ...summary(answer), contexts: [...new Set(answer.copyContexts)] });
    expectToolAnswer(answer);
    expect(answer.copyContexts).toContain('personal');
    expect(answer.provider).toBe('anthropic');
    expect(answer.tier).toBe(1);
    expect(answer.downgradeReason).toBeNull();
  });

  test('a Portuguese question is understood and answered with tools', async () => {
    test.setTimeout(180_000);
    const answer = await askOnce(ctx.window, {
      question: 'O que a Anna escreveu sobre a reunião de lançamento do Q3?',
      backend: 'anthropic',
      timeoutMs: 150_000,
    });
    console.log('[QA T1 pt] ask:', summary(answer));
    expectToolAnswer(answer);
  });

  test('the Ask page shows tool blocks, opens a cited copy, and switches between regenerated answers', async () => {
    test.setTimeout(240_000);
    const page = ctx.window;
    await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'anthropic' } }));
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await page.getByTestId('ask-question').fill('What does the Q3 launch sync email ask for? Cite it.');
    await page.getByTestId('ask-send').click();
    await expect(page.getByTestId('ask-tools')).toBeVisible({ timeout: 90_000 });
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const id = decodeURIComponent(location.hash.split('/ask/')[1]?.split('/')[0] ?? '');
            if (!id) return false;
            const view = await window.brief.getChat(id);
            return view?.messages.some((m) => m.role === 'assistant' && m.status === 'complete') ?? false;
          }),
        { timeout: 150_000 },
      )
      .toBe(true);
    const chatId = await page.evaluate(() => decodeURIComponent(location.hash.split('/ask/')[1]!.split('/')[0]!));
    const first = await page.evaluate((id) => window.brief.getChat(id), chatId);
    const answer = first!.messages.find((m) => m.role === 'assistant')!;
    expect(first!.toolCalls.length).toBeGreaterThan(0);
    if ((await page.locator('a.citation-chip').count()) > 0) {
      const chip = page.locator('a.citation-chip').first();
      const href = await chip.getAttribute('href');
      await chip.click();
      if (href?.includes('?thread=')) {
        await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
        await page.getByRole('link', { name: 'View saved copy' }).click();
      }
      await expect(page.getByText('Saved source copy')).toBeVisible();
      await expect(page.getByTestId('saved-source-sent-as')).toBeVisible();
      await page
        .getByRole('navigation', { name: 'Navigation history' })
        .getByRole('button', { name: /^Back to / })
        .click();
      await expect(page.getByTestId('ask-regenerate')).toBeVisible();
    }
    await page.getByTestId('ask-regenerate').click();
    await expect
      .poll(
        async () =>
          page.evaluate(
            async ({ chatId, previous }) => {
              const view = await window.brief.getChat(chatId);
              return (
                view?.messages.some((m) => m.role === 'assistant' && m.id !== previous && m.status === 'complete') ??
                false
              );
            },
            { chatId, previous: answer.id },
          ),
        { timeout: 150_000 },
      )
      .toBe(true);
    await expect(page.getByTestId('ask-branches')).toContainText('2/2');
    await page.getByRole('button', { name: 'Previous answer' }).click();
    await expect(page.getByTestId('ask-branches')).toContainText('1/2');
    const back = await page.evaluate((id) => window.brief.getChat(id), chatId);
    expect(back!.messages.at(-1)!.id).toBe(answer.id);
  });
});

/*
 * retain-deleted-source-records, plan section 10: real model behaviour over retained and purged evidence. A note in a
 * copy of the Obsidian fixture vault is removed from the vault (Brief keeps it, Deleted at source), asked about, then
 * deleted from Brief and asked about again in the same chat. The model must qualify the retained note as historical,
 * then explain that it was deleted from Brief without anything new of its text: every word it gives of the note must
 * already be in its own earlier answer (preserved generated prose), never in a tool result.
 */
test.describe('Tier 1 — Claude over a note Deleted at source, then Deleted from Brief (Obsidian fixture)', () => {
  let ctx: Awaited<ReturnType<typeof bootElectron>>;
  let dir = '';
  const apiKey = process.env.ANTHROPIC_API_KEY ?? '';
  // Words only this note holds: none of them may reach the model after Delete from Brief.
  const NOTE_WORDS = ['Quillfeather', 'Marlowe', 'drybag', '340'];
  /** The explanation of the purge: the tool result's own words, never just "deleted" (the note was that already). */
  const DELETED_FROM_BRIEF = /deleted from brief|no longer available/i;
  const NOTE = `# Kayak trip\n\nRent two kayaks from Quillfeather Outfitters, launch at Marlowe Cove at 7am, and pack the teal drybag. Budget 340 dollars.\n`;

  test.beforeAll(async () => {
    test.skip(!apiKey, 'ANTHROPIC_API_KEY not set in shell env');
    test.setTimeout(180_000);
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-qa-retained-')));
    const vault = join(dir, 'Fixture Vault');
    cpSync(join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault'), vault, { recursive: true });
    writeFileSync(join(vault, 'Projects', 'Kayak trip.md'), NOTE);
    ctx = await bootElectron({
      ANTHROPIC_API_KEY: apiKey,
      BRIEF_OBSIDIAN_FIXTURE: vault,
    });
  });

  test.afterAll(async () => {
    await ctx?.app?.close();
    if (ctx?.userDataDir && existsSync(ctx.userDataDir)) removeTempDir(ctx.userDataDir);
    if (dir) removeTempDir(dir);
  });

  test('qualifies a retained note as Deleted at source, then explains Deleted from Brief without its text', async () => {
    test.setTimeout(480_000);
    const page = ctx.window;
    const vault = join(dir, 'Fixture Vault');
    const noteHit = () =>
      page.evaluate(async () => {
        const hits = (await window.brief.search('Quillfeather')).sourceHits ?? [];
        const hit = hits.find((h) => h.source === 'obsidian');
        return hit ? { id: hit.recordId, state: hit.sourceStatus.state } : null;
      });
    const lastSuccess = () =>
      page.evaluate(
        async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'obsidian')?.lastSuccess ?? 0,
      );

    // Connect the vault copy and wait until Search holds the note, current.
    await openSettings(page, 'obsidian');
    await page.getByTestId('add-obsidian-vault').click();
    await expect.poll(async () => (await noteHit())?.state ?? null, { timeout: 90_000 }).toBe('current');
    const recordId = (await noteHit())!.id;

    // The note leaves the vault: the next complete walk proves it missing, and Brief keeps it labelled.
    rmSync(join(vault, 'Projects', 'Kayak trip.md'));
    const before = await lastSuccess();
    await page.evaluate(() => window.brief.connectConnector('obsidian'));
    await expect.poll(lastSuccess, { timeout: 60_000 }).toBeGreaterThan(before);
    await expect.poll(async () => (await noteHit())?.state ?? null, { timeout: 90_000 }).toBe('deleted-at-source');

    // 1. Historical qualification.
    const first = await askOnce(page, {
      question: 'What does my kayak trip note in Obsidian say, and is that note still in my vault? Look it up.',
      backend: 'anthropic',
      timeoutMs: 150_000,
    });
    console.log('[QA T1 retained] ask:', summary(first));
    expectToolAnswer(first);
    expect(first.tier).toBe(1);
    const firstView = await page.evaluate((id) => window.brief.getChat(id), first.chatId);
    const firstAssistant = firstView!.messages.filter((m) => m.role === 'assistant').at(-1)!;
    const firstResults = firstView!.toolCalls.map((c) => c.resultText ?? '').join('\n');
    // The tools labelled the note, and the answer carried the label into its words.
    expect(firstResults).toContain('Deleted at source');
    // A qualification of the note itself, not any use of the word "deleted".
    expect(first.content).toMatch(
      /deleted at source|no longer (in|exists|present)|(was|been|is) (deleted|removed)|missing from|not (still |currently )?in (your|the) vault/i,
    );
    writeFileSync(join(tmpdir(), 'brief-retained-real-model-1.txt'), first.content);

    // Delete from Brief through the window's own IPC (preview, then confirmed acceptance), and wait for cleanup.
    await page.evaluate(async (id) => {
      const preview = await window.brief.sourceRecordDeletePreview({ recordId: id });
      if (!preview) throw new Error('no Delete from Brief preview');
      await window.brief.sourceRecordDelete({ recordId: id, token: preview.token });
    }, recordId);
    await expect
      .poll(
        () =>
          page.evaluate(
            async (id) => (await window.brief.sourceRecordPurgeProgress({ recordId: id }))?.status,
            recordId,
          ),
        { timeout: 60_000 },
      )
      .toBe('complete');
    expect(await noteHit()).toBeNull();

    // 2. The same chat, after Delete from Brief: an explanation, nothing new of the note.
    const sent = await page.evaluate(
      ({ chatId, parent }) =>
        window.brief.askSend({
          chatId,
          parentMessageId: parent,
          question: 'Read that kayak note again with your tools and quote its exact text.',
        }),
      { chatId: first.chatId, parent: firstAssistant.id },
    );
    let second: { status: string; content: string } = { status: 'streaming', content: '' };
    await expect
      .poll(
        async () => {
          const view = await page.evaluate((id) => window.brief.getChat(id), first.chatId);
          const message = view?.messages.find((m) => m.id === sent.assistantMessageId);
          second = { status: message?.status ?? 'missing', content: message?.content ?? '' };
          return second.status;
        },
        { timeout: 150_000 },
      )
      .toBe('complete');
    const after = await page.evaluate((id) => window.brief.getChat(id), first.chatId);
    const replies = after!.toolCalls.filter((c) => c.messageId === sent.assistantMessageId).map((c) => c.name);
    const results = after!.toolCalls.map((c) => c.resultText ?? '').join('\n');
    console.log('[QA T1 deleted from Brief] ask:', {
      status: second.status,
      tools: replies,
      chars: second.content.length,
      explains: DELETED_FROM_BRIEF.test(second.content),
    });
    writeFileSync(join(tmpdir(), 'brief-retained-real-model-2.txt'), second.content);
    // No stored or replayed tool result holds the note any more, in either answer.
    for (const word of NOTE_WORDS) expect(results, word).not.toContain(word);
    // The model says what happened, in the words the tool result gave it (not merely "deleted").
    expect(second.content).toMatch(DELETED_FROM_BRIEF);
    // Nothing reconstructed: any word of the note it gives was already in its own earlier answer.
    const fresh = NOTE_WORDS.filter((w) => second.content.includes(w) && !first.content.includes(w));
    expect(fresh).toEqual([]);
  });
});

/** With BRIEF_LLMAPI_QA=1: LLMAPI_API_KEY from the shell, else from the checkout's .env (that key only). */
function llmapiKey(): string {
  if (process.env.BRIEF_LLMAPI_QA !== '1') return '';
  const shell = process.env.LLMAPI_API_KEY ?? '';
  if (shell !== '') return shell;
  const file = resolveDotenvFile(process.cwd());
  if (!file) return '';
  const line = /^\s*LLMAPI_API_KEY\s*=\s*(.*)$/m.exec(readFileSync(file.path, 'utf-8'));
  return (line?.[1] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
}

test.describe('LLM API — the Settings selection through llmapi.ai on the Gmail and iMessage fixtures', () => {
  let ctx: Awaited<ReturnType<typeof bootElectron>>;
  const apiKey = llmapiKey();
  // The user's own LLM API model and effort (benchmark-fast-ask-models), never a hard-coded id.
  const selection = llmapiSelection(livePrefsPath(homedir()));
  // Each tool round crosses the gateway and its upstream. On 2026-09-25 the
  // personal question took 8 to 12 rounds, from 54 s to over 240 s: two runs
  // in five ran out of time (one at a 150 s budget, one at 240 s), so this
  // budget is generous and still not a guarantee.
  const GATEWAY_ANSWER_MS = 240_000;

  test.beforeAll(async () => {
    test.skip(!apiKey, 'opt-in: BRIEF_LLMAPI_QA=1 and LLMAPI_API_KEY in the shell or .env');
    test.setTimeout(180_000);
    // No Anthropic key, so a mistaken route to Claude would fail rather than pass.
    ctx = await bootElectron({ LLMAPI_API_KEY: apiKey, ANTHROPIC_API_KEY: '', ...FIXTURES });
    await connectFixtures(ctx);
    await ctx.window.evaluate(
      (s) =>
        window.brief.setLlmSettings({
          ask: { backend: 'llmapi', models: { llmapi: s.model }, efforts: { llmapi: s.effort as never } },
        }),
      { model: selection.savedModel, effort: selection.savedEffort },
    );
    console.log('[QA LLM API] Settings selection:', selection.modelId, selection.effort ?? '(no effort)');
  });

  test.afterAll(async () => {
    await ctx?.app?.close();
    if (ctx?.userDataDir && existsSync(ctx.userDataDir)) {
      removeTempDir(ctx.userDataDir);
    }
  });

  test('the gateway model calls tools, cites only what it received, on tier 1 with provider llmapi', async () => {
    test.setTimeout(270_000);
    const answer = await askOnce(ctx.window, {
      question: 'What does the Q3 launch sync email ask for? Cite it.',
      backend: 'llmapi',
      timeoutMs: GATEWAY_ANSWER_MS,
    });
    console.log('[QA LLM API] ask:', summary(answer));
    expectToolAnswer(answer);
    expect(answer.provider).toBe('llmapi');
    expect(answer.tier).toBe(1);
    expect(answer.modelId).toBe(selection.modelId);
    expect(answer.downgradeReason).toBeNull();
  });

  test('personal iMessage records go through the gateway too (no context gate)', async () => {
    test.setTimeout(270_000);
    const answer = await askOnce(ctx.window, {
      question: 'What did people text me recently? Look at my messages.',
      backend: 'llmapi',
      timeoutMs: GATEWAY_ANSWER_MS,
    });
    console.log('[QA LLM API personal] ask:', { ...summary(answer), contexts: [...new Set(answer.copyContexts)] });
    expectToolAnswer(answer);
    expect(answer.copyContexts).toContain('personal');
    expect(answer.provider).toBe('llmapi');
    expect(answer.downgradeReason).toBeNull();
  });

  test('streamed Markdown is visible before completion and replays from saved storage', async () => {
    test.setTimeout(300_000);
    const page = ctx.window;
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await page.evaluate(() => {
      const stats = { passes: 0, stopUsable: false, resources: 0 };
      const observer = new MutationObserver(() => {
        const text = document.querySelector('[data-status="streaming"] .markdown-viewer');
        if (text?.textContent?.trim()) {
          stats.passes++;
          const stop = document.querySelector<HTMLButtonElement>('[data-testid="ask-stop"]');
          stats.stopUsable ||= !!stop && !stop.disabled;
          stats.resources += text.querySelectorAll('img,iframe,video,audio').length;
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      Object.assign(window, { markdownAcceptance: { stats, observer } });
    });
    await page
      .getByTestId('ask-question')
      .fill(
        'Look up the Q3 launch sync email and cite it. Format your answer with a Markdown heading and a short bullet list.',
      );
    await page.getByTestId('ask-send').click();
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const id = decodeURIComponent(location.hash.split('/ask/')[1]?.split('/')[0] ?? '');
            return id ? (await window.brief.getChat(id))?.messages.at(-1)?.status : null;
          }),
        { timeout: GATEWAY_ANSWER_MS },
      )
      .toBe('complete');
    const observations = await page.evaluate(() => {
      const record = (
        window as unknown as {
          markdownAcceptance: {
            stats: { passes: number; stopUsable: boolean; resources: number };
            observer: MutationObserver;
          };
        }
      ).markdownAcceptance;
      record.observer.disconnect();
      return record.stats;
    });
    expect(observations.passes).toBeGreaterThan(0);
    expect(observations.stopUsable).toBe(true);
    expect(observations.resources).toBe(0);
    const viewer = page.locator('.ask-answer__text .markdown-viewer');
    await expect(viewer.locator('h1,h2,h3,h4,h5,h6,li').first()).toBeVisible();
    const text = await viewer.innerText();
    const shape = await viewer.evaluate((el) => ({
      headings: el.querySelectorAll('h1,h2,h3,h4,h5,h6').length,
      items: el.querySelectorAll('li').length,
      chips: el.querySelectorAll('.citation-chip').length,
    }));
    const before = await page.evaluate(async () =>
      window.brief.getChat(decodeURIComponent(location.hash.split('/ask/')[1]!.split('/')[0]!)),
    );
    await page.reload();
    await expect.poll(() => viewer.innerText()).toBe(text);
    expect(
      await viewer.evaluate((el) => ({
        headings: el.querySelectorAll('h1,h2,h3,h4,h5,h6').length,
        items: el.querySelectorAll('li').length,
        chips: el.querySelectorAll('.citation-chip').length,
      })),
    ).toEqual(shape);
    const after = await page.evaluate(async () =>
      window.brief.getChat(decodeURIComponent(location.hash.split('/ask/')[1]!.split('/')[0]!)),
    );
    expect(after?.messages).toEqual(before?.messages);
    console.log('[QA Markdown streaming]', JSON.stringify({ ...observations, ...shape, chars: text.length }));
  });

  test('a real model pages a scoped photo listing and cites only received records', async () => {
    test.setTimeout(330_000);
    // These are metadata-only, test-owned additions to the disposable fixture
    // profile. They create three image-bearing records so a one-item listing
    // must offer a continuation cursor; no image file or bytes are created.
    const db = new Database(join(ctx.userDataDir, 'brief.db'));
    const ids: string[] = [];
    try {
      const rows = db.prepare('SELECT record_id FROM gmail_messages ORDER BY timestamp DESC LIMIT 3').all() as {
        record_id: string;
      }[];
      expect(rows).toHaveLength(3);
      const insert = db.prepare(`INSERT INTO gmail_attachments
        (id,record_id,part_key,provider_id,filename,mime_type,disposition,content_id,declared_size,body_format,charset,inline_data,fingerprint)
        VALUES(?,?,?,NULL,?,'image/jpeg','attachment',NULL,42,NULL,NULL,NULL,?)`);
      for (const [n, row] of rows.entries()) {
        ids.push(row.record_id);
        insert.run(`qa-photo-${n}`, row.record_id, `qa-photo-${n}`, `qa-photo-${n}.jpg`, `qa-photo-${n}`);
      }
    } finally {
      db.close();
    }
    const answer = await askOnce(ctx.window, {
      question:
        'Use list_records with sources ["gmail"], mediaKind "image", and limit 1. Follow each nextCursor with cursor alone until null. Which records report photos? Read one with get_record, then cite that record. Do not infer what the images depict.',
      backend: 'llmapi',
      timeoutMs: 300_000,
    });
    console.log('[QA LLM API scoped media]', summary(answer));
    expectToolAnswer(answer);
    expect(answer.provider).toBe('llmapi');
    expect(answer.copyIds.some((id) => ids.includes(id))).toBe(true);
    const view = await ctx.window.evaluate((id) => window.brief.getChat(id), answer.chatId);
    const calls = view?.toolCalls ?? [];
    const listings = calls.filter((c) => c.name === 'list_records' && c.status === 'ok');
    expect(listings.length).toBeGreaterThan(1);
    expect(listings.some((c) => c.arguments.mediaKind === 'image')).toBe(true);
    expect(listings.some((c) => typeof c.arguments.cursor === 'string')).toBe(true);
    const receivedIds = new Set<string>();
    let finalCursor: unknown;
    for (const call of listings) {
      const result = JSON.parse(call.resultText ?? '{}') as {
        scope?: { sources?: string[]; mediaKind?: string };
        records?: { id: string }[];
        nextCursor?: string | null;
      };
      expect(result.scope).toMatchObject({ sources: ['gmail'], mediaKind: 'image' });
      for (const record of result.records ?? []) {
        expect(ids).toContain(record.id);
        receivedIds.add(record.id);
      }
      finalCursor = result.nextCursor;
    }
    expect([...receivedIds].sort()).toEqual([...ids].sort());
    expect(finalCursor).toBeNull();
    expect(calls.some((c) => c.name === 'get_record' && c.status === 'ok')).toBe(true);
    expect(answer.citedIds.length).toBeGreaterThan(0);
    for (const id of answer.citedIds) expect(answer.copyIds).toContain(id);
    for (const call of calls) {
      const result = call.resultText ?? '';
      expect(result).not.toMatch(/inline_data|relative_path|original_path|base64|\/Users\//i);
    }
  });
});
