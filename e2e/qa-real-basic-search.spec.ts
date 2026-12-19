/**
 * basic-rag-search real-profile acceptance (opt-in: BRIEF_REAL_BASIC_SEARCH_QA=1,
 * needs the user's go-ahead). Read-only for the normal profile: a consistent
 * backup of its brief.db goes into an OWNED temp profile, which is migrated to
 * 030 and re-indexed there. With Nomic already installed in Ollama, the copy
 * enables it through Settings' "Use downloaded model" (no download), embeds
 * every chunk, and records timings and counts. Optional judgments
 * (BRIEF_REAL_SEARCH_JUDGMENTS: {cases:[{source,recordId,query}]}) are checked
 * for a top-5 hybrid hit. Only aggregates are printed: no names, queries,
 * identifiers or text.
 */
import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { cleanUpSpec, removeTempDir } from './helpers/specCleanup';

interface Judgment {
  source: string;
  recordId: string;
  query: string;
}

test('the basic engine indexes, embeds and searches a copy of the real profile', async () => {
  test.skip(process.env.BRIEF_REAL_BASIC_SEARCH_QA !== '1', 'opt-in real-data check');
  test.setTimeout(3_600_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-basic-search-'));
  const original = new Database(join(homedir(), 'Library', 'Application Support', 'Brief', 'brief.db'), {
    readonly: true,
    fileMustExist: true,
  });
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let failed = false;
  try {
    await original.backup(join(dir, 'brief.db'));
    original.close();
    const started = Date.now();
    app = await launchServices(dir, { BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.sourceSearchStatus()).accounts.reduce((n, a) => n + a.documents, 0),
          ),
        { timeout: 1_800_000, intervals: [5000] },
      )
      .toBeGreaterThan(0);
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const s = await window.brief.sourceSearchStatus();
            return s.indexing && s.semantic !== 'ready';
          }),
        { timeout: 1_800_000, intervals: [5000] },
      )
      .toBe(false);
    const lexicalIndexedMs = Date.now() - started;
    const snapshot = await page.evaluate(() => window.brief.useInstalledSourceEmbedding());
    test.skip(!snapshot.enabled, `Nomic is not installed or not verified: ${snapshot.error ?? snapshot.phase}`);
    const embedStarted = Date.now();
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const s = await window.brief.sourceSearchStatus();
            return s.semantic === 'ready' && s.accounts.every((a) => a.embedded === a.chunks);
          }),
        { timeout: 3_000_000, intervals: [10_000] },
      )
      .toBe(true);
    const embeddedMs = Date.now() - embedStarted;
    const status = await page.evaluate(() => window.brief.sourceSearchStatus());
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const live = (db.prepare("SELECT count(*) n FROM source_records WHERE state='live'").get() as { n: number }).n;
    db.close();
    expect(status.accounts.reduce((n, a) => n + a.documents, 0)).toBe(live);

    const timeQuery = async (query: string) => {
      const at = performance.now();
      const r = await page.evaluate((q) => window.brief.search(q), query);
      return { ms: performance.now() - at, hits: r.sourceHits ?? [], warning: r.warning };
    };
    const cold = await timeQuery('meeting next week');
    const warm = await timeQuery('meeting next week');
    expect(cold.warning).toBeUndefined();
    const judged = { total: 0, top5: 0 };
    if (process.env.BRIEF_REAL_SEARCH_JUDGMENTS) {
      const cases = (JSON.parse(readFileSync(process.env.BRIEF_REAL_SEARCH_JUDGMENTS, 'utf8')) as { cases: Judgment[] })
        .cases;
      for (const item of cases) {
        judged.total++;
        const r = await page.evaluate(
          (q) => window.brief.sourceSearch({ query: q, mode: 'hybrid', k: 50 }),
          item.query,
        );
        if (r.hits.slice(0, 5).some((h) => h.recordId === item.recordId)) judged.top5++;
      }
    }
    console.log(
      '[qa-real-basic-search]',
      JSON.stringify({
        records: live,
        chunks: status.accounts.reduce((n, a) => n + a.chunks, 0),
        lexicalIndexedMs,
        embeddedMs,
        searchColdMs: Math.round(cold.ms),
        searchWarmMs: Math.round(warm.ms),
        judged,
      }),
    );
    if (judged.total) expect(judged.top5).toBe(judged.total);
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
