/**
 * mcp-tool-ask real-profile check (opt-in: BRIEF_REAL_TOOL_ASK_QA=1, needs the
 * user's go-ahead). Read-only for the normal profile: a consistent backup of
 * its brief.db goes into an OWNED temp profile, launched through the shared
 * Brief-Dev bundle, where migration 031 applies. One question goes to Claude
 * (the key comes from .env, which main loads) and one to the user's own
 * Ollama at the standard address, on its newest installed model that can use
 * tools (simplify-ai-provider-settings D4); the test skips when Ollama does
 * not answer. Only aggregates are printed: no
 * questions' answers, names, identifiers or record text.
 *
 * A second test (add-llmapi-ask-backend) asks one question through LLM API
 * (the user's Settings selection, read from their preferences.json; the
 * shipped default when none is saved) over the same kind of copy, taken with
 * VACUUM INTO so a running Brief-Dev cannot stall it; it needs no
 * Ollama. Real records go to llmapi.ai and the model's upstream: the
 * user authorized this on 2026-09-25 (CLAUDE.md, "Real-cloud test
 * authorization").
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { REAL_PROFILE_DB, vacuumCopyOfRealProfile } from './helpers/realProfileCopy';
import { livePrefsPath, llmapiSelection } from '../scripts/lib/askBench';
import { cleanUpSpec, removeTempDir } from './helpers/specCleanup';

async function ask(page: Page, backend: 'anthropic' | 'llmapi' | 'ollama', question: string, timeoutMs: number) {
  const started = Date.now();
  return page.evaluate(
    async ({ backend, question, timeoutMs, started }) => {
      await window.brief.setLlmSettings({ ask: { backend } });
      const sent = await window.brief.askSend({ chatId: null, parentMessageId: null, question });
      for (;;) {
        const view = await window.brief.getChat(sent.chatId);
        const m = view?.messages.find((x) => x.id === sent.assistantMessageId);
        if ((m && m.status !== 'streaming') || Date.now() - started > timeoutMs) {
          const copies = (view?.items ?? []).filter((i) => i.messageId === sent.assistantMessageId);
          const contexts: Record<string, number> = {};
          const sources: Record<string, number> = {};
          for (const c of copies) {
            contexts[c.entry.context] = (contexts[c.entry.context] ?? 0) + 1;
            sources[c.entry.source] = (sources[c.entry.source] ?? 0) + 1;
          }
          const cited = [...(m?.content ?? '').matchAll(/\{\{cite:content:([^}]+)\}\}/g)].map((x) => x[1]!);
          const calls = (view?.toolCalls ?? []).filter((c) => c.messageId === sent.assistantMessageId);
          return {
            status: m?.status ?? 'missing',
            provider: m?.provider ?? null,
            modelId: m?.modelId ?? null,
            tier: m?.tier ?? null,
            downgrade: m?.downgradeReason ?? null,
            error: m?.status === 'error' ? (m.error ?? '').slice(0, 160) : null,
            notice: m?.notice ?? null,
            citationsRemoved: m?.citationsRemoved ?? false,
            tools: calls.map((c) => `${c.name}:${c.status}`),
            copies: copies.length,
            whole: copies.filter((c) => c.sentAs === 'whole').length,
            contexts,
            sources,
            cited: new Set(cited).size,
            citedReceived: cited.every(
              (id) => copies.some((c) => c.contentId === id) || (view?.items ?? []).some((i) => i.contentId === id),
            ),
            answerChars: (m?.content ?? '').length,
            inputTokens: m?.inputTokens ?? null,
            outputTokens: m?.outputTokens ?? null,
            ms: Date.now() - started,
          };
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    },
    { backend, question, timeoutMs, started },
  );
}

/** The standard address of the user's own Ollama (src/main/localOllama.ts OLLAMA_ORIGIN); Brief never starts it. */
const OLLAMA_URL = 'http://127.0.0.1:11434';
async function ollamaUp(): Promise<boolean> {
  try {
    return (await fetch(`${OLLAMA_URL}/api/version`, { signal: AbortSignal.timeout(2_000) })).status === 200;
  } catch {
    return false;
  }
}

test('tool-driven Ask answers over a copy of the real profile on Claude and on the local Ollama', async () => {
  test.skip(process.env.BRIEF_REAL_TOOL_ASK_QA !== '1', 'opt-in real-data check');
  test.skip(!(await ollamaUp()), `Ollama is not answering at ${OLLAMA_URL}`);
  // A local model on an M1 Pro took up to ~18 min for one answer (replace-ollama-ask-with-bonsai).
  test.setTimeout(2_100_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-tool-ask-'));
  const original = new Database(join(homedir(), 'Library', 'Application Support', 'Brief', 'brief.db'), {
    readonly: true,
    fileMustExist: true,
  });
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let failed = false;
  try {
    const copyStarted = Date.now();
    await original.backup(join(dir, 'brief.db'));
    original.close();
    const copyMs = Date.now() - copyStarted;
    app = await launchServices(dir, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief, null, { timeout: 300_000 });
    const migrated = new Database(join(dir, 'brief.db'), { readonly: true });
    const version = (migrated.prepare('SELECT max(version) v FROM schema_migrations').get() as { v: number }).v;
    const live = (migrated.prepare("SELECT count(*) n FROM source_records WHERE state='live'").get() as { n: number })
      .n;
    migrated.close();
    expect(version).toBeGreaterThanOrEqual(31); // 031 (Ask tool storage) or any later schema
    const status = await page.evaluate(() => window.brief.sourceSearchStatus());

    const claude = await ask(
      page,
      'anthropic',
      'What were the main topics in my email and messages over the last two weeks? Cite the records you used.',
      300_000,
    );
    console.log('[qa-real-tool-ask claude]', JSON.stringify(claude));
    const local = await ask(page, 'ollama', 'What meetings are on my calendar this week? Cite them.', 1_500_000);
    console.log('[qa-real-tool-ask local]', JSON.stringify(local));
    console.log(
      '[qa-real-tool-ask profile]',
      JSON.stringify({
        copyMs,
        version,
        live,
        indexing: status.indexing,
        semantic: status.semantic,
        documents: status.accounts.reduce((n, a) => n + a.documents, 0),
        chunks: status.accounts.reduce((n, a) => n + a.chunks, 0),
        embedded: status.accounts.reduce((n, a) => n + a.embedded, 0),
      }),
    );

    for (const [label, a] of [
      ['claude', claude],
      ['local', local],
    ] as const) {
      expect(a.status, `${label}: ${a.error ?? ''}`).toBe('complete');
      expect(a.tools.length, `${label} called no tool`).toBeGreaterThan(0);
      expect(a.citedReceived, `${label} kept a citation it never received`).toBe(true);
    }
    expect(claude).toMatchObject({ provider: 'anthropic', tier: 1, downgrade: null });
    expect(local).toMatchObject({ provider: 'local', tier: 0 });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await cleanUpSpec(
      failed,
      () => app?.close(),
      () => removeTempDir(dir),
    );
  }
});

test('tool-driven Ask answers over a copy of the real profile through LLM API', async () => {
  test.skip(process.env.BRIEF_REAL_TOOL_ASK_QA !== '1', 'opt-in real-data check');
  test.setTimeout(900_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-tool-ask-llmapi-'));
  const source = REAL_PROFILE_DB;
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let failed = false;
  try {
    // VACUUM INTO reads one snapshot, so the live app's writes cannot restart it (unlike backup()).
    const { copyMs } = vacuumCopyOfRealProfile(dir, source);
    // The app loads LLMAPI_API_KEY from .env itself; the question picks the backend.
    app = await launchServices(dir, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief, null, { timeout: 300_000 });
    const live = new Database(source, { readonly: true, fileMustExist: true });
    const sourceRows = (live.prepare('SELECT count(*) n FROM source_records').get() as { n: number }).n;
    live.close();

    // The user's own LLM API model and effort (benchmark-fast-ask-models), never a hard-coded id.
    const selection = llmapiSelection(livePrefsPath(homedir()));
    await page.evaluate(
      (s) =>
        window.brief.setLlmSettings({
          ask: { backend: 'llmapi', models: { llmapi: s.model }, efforts: { llmapi: s.effort as never } },
        }),
      { model: selection.savedModel, effort: selection.savedEffort },
    );
    const gateway = await ask(
      page,
      'llmapi',
      'What were the main topics in my email and messages over the last two weeks? Cite the records you used.',
      600_000,
    );
    console.log('[qa-real-tool-ask llmapi]', JSON.stringify(gateway));
    console.log('[qa-real-tool-ask llmapi profile]', JSON.stringify({ copyMs, sourceRows }));

    expect(gateway.status, gateway.error ?? '').toBe('complete');
    expect(gateway.tools.length, 'llmapi called no tool').toBeGreaterThan(0);
    expect(gateway.citedReceived, 'llmapi kept a citation it never received').toBe(true);
    expect(gateway).toMatchObject({ provider: 'llmapi', tier: 1, downgrade: null, modelId: selection.modelId });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await cleanUpSpec(
      failed,
      () => app?.close(),
      () => removeTempDir(dir),
    );
  }
});
