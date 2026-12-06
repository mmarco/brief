/** Opt-in consumer check over an owned copy of the user's source imports. */
import { test, expect } from '@playwright/test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

interface Judgment {
  source: string;
  recordId: string;
  candidateQuery: string;
}
interface ExtraJudgments {
  senderNegative: { source: 'gmail'; recordId: string; query: string; sender: string; wrongSender: string };
  sharedPhone: { source: 'apple-contacts'; recordIds: string[]; query: string };
  dateOnly: { source: 'google-calendar'; recordId: string; startDate: string; endDate: string; query: string };
  partialBody: { source: 'apple-notes'; recordId: string; query: string; bodyStatus: 'partial' };
}
const calendar = new Set(['apple-calendar', 'google-calendar']);

test('real source imports support Search, Ask and the calendar surfaces in an isolated profile', async () => {
  test.skip(process.env.BRIEF_REAL_CONSUMER_QA !== '1', 'opt-in real-data consumer check');
  test.setTimeout(180_000);
  const manifest = JSON.parse(readFileSync(process.env.BRIEF_REAL_SOURCE_JUDGMENTS!, 'utf8')) as {
    cases: Judgment[];
    additionalChecks: ExtraJudgments;
  };
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-consumer-'));
  const original = new Database(join(homedir(), 'Library', 'Application Support', 'Brief', 'brief.db'), {
    readonly: true,
    fileMustExist: true,
  });
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    await original.backup(join(dir, 'brief.db'));
    execFileSync(
      process.execPath,
      [resolve('node_modules/vitest/vitest.mjs'), 'run', 'src/db/contacts/contactProjection.realCopy.test.ts'],
      {
        cwd: resolve('.'),
        env: { ...process.env, BRIEF_REAL_CONTACT_COPY_QA: '1', BRIEF_REAL_CONTACT_COPY: join(dir, 'brief.db') },
        timeout: 180_000,
      },
    );
    app = await launchServices(dir, { BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const copied = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      const series = (source: string, id: string) => {
        const table = source === 'apple-calendar' ? 'apple_calendar_events' : 'google_calendar_events';
        return copied.prepare(`SELECT account_id,calendar_id,series_id FROM ${table} WHERE record_id=?`).get(id) as
          { account_id: string; calendar_id: string; series_id: string | null } | undefined;
      };
      // basic-rag-search: the copied profile is re-indexed from its source tables first.
      await expect
        .poll(() => page.evaluate(async () => (await window.brief.sourceSearchStatus()).indexing), {
          timeout: 170_000,
          intervals: [2_000],
        })
        .toBe(false);
      const lexical = (query: string, source: string) =>
        page.evaluate(
          async ({ query, source }) => {
            const r = await window.brief.sourceSearch({ query, mode: 'lexical', k: 50 });
            return { hits: r.hits.filter((h) => h.source === source) };
          },
          { query, source },
        );
      const results: Record<string, { judged: number; found: number }> = {};
      for (const item of manifest.cases) {
        const result = await lexical(item.candidateQuery, item.source);
        const stat = (results[item.source] ??= { judged: 0, found: 0 });
        stat.judged++;
        let found = result.hits.some((hit) => hit.recordId === item.recordId);
        if (!found && calendar.has(item.source)) {
          const expected = series(item.source, item.recordId);
          found =
            !!expected?.series_id &&
            result.hits.some((hit) => {
              const actual = series(item.source, hit.recordId);
              return (
                actual?.account_id === expected.account_id &&
                actual.calendar_id === expected.calendar_id &&
                actual.series_id === expected.series_id
              );
            });
        }
        if (found) stat.found++;
      }
      expect(Object.values(results).every((stat) => stat.found === stat.judged)).toBe(true);
      const extra = manifest.additionalChecks;
      // Sender filters and exact phone lookup were removed with basic-rag-search (the engine takes no constraints).
      const dateOnly = await lexical(extra.dateOnly.query, 'google-calendar');
      const expectedDateSeries = series('google-calendar', extra.dateOnly.recordId);
      expect(
        dateOnly.hits.some(
          (hit) =>
            hit.recordId === extra.dateOnly.recordId ||
            (() => {
              const actual = series('google-calendar', hit.recordId);
              return (
                !!expectedDateSeries?.series_id &&
                actual?.account_id === expectedDateSeries.account_id &&
                actual.calendar_id === expectedDateSeries.calendar_id &&
                actual.series_id === expectedDateSeries.series_id
              );
            })(),
        ),
      ).toBe(true);
      const partial = await page.evaluate((id) => window.brief.inspectContent(id), extra.partialBody.recordId);
      expect(partial && 'bodyStatus' in partial ? partial.bodyStatus : null).toBe('partial');
      const status = await page.evaluate(() => window.brief.sourceSearchStatus());
      const live = (copied.prepare("SELECT count(*) n FROM source_records WHERE state='live'").get() as { n: number })
        .n;
      expect(status.accounts.reduce((sum, row) => sum + row.documents, 0)).toBe(live);
      // Calendar accounts and their held events, as Settings and Content read them (add-inbox-priorities D12
      // removed Today and its two reads).
      const accounts = (await page.evaluate(() => window.brief.listConnectorStatus()))
        .filter((row) => calendar.has(row.id))
        .flatMap((row) => (row.accounts ?? []).map((account) => ({ source: row.id, state: account.state })));
      expect(accounts.some((a) => a.source === 'apple-calendar')).toBe(true);
      expect(accounts.some((a) => a.source === 'google-calendar')).toBe(true);
      const heldEvents = (await page.evaluate(() => window.brief.inspectionSummaries())).filter((row) =>
        calendar.has(row.source),
      );
      expect(heldEvents.some((row) => row.source === 'apple-calendar' && row.count > 0)).toBe(true);
      // A party belongs to the Contact holding its identity (read-contacts-through-identities).
      const partyOfContact = `FROM source_participant_identifiers p JOIN contact_identities i
     ON i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value WHERE p.self=0 AND p.resource=0`;
      const relationCount = (
        copied.prepare(`SELECT count(DISTINCT p.record_id) n ${partyOfContact}`).get() as { n: number }
      ).n;
      expect(relationCount).toBeGreaterThan(0);
      const relation = copied.prepare(`SELECT i.contact_id ${partyOfContact} LIMIT 1`).get() as { contact_id: string };
      const interactions = await page.evaluate(
        (id) => window.brief.listContactInteractions(id, { limit: 20 }),
        relation.contact_id,
      );
      expect(interactions.items.length).toBeGreaterThan(0);
      const pendingContactJobs = (
        copied.prepare("SELECT count(*) n FROM source_projection_work WHERE target_id='canonical-contacts'").get() as {
          n: number;
        }
      ).n;
      console.log('[real consumer aggregate]', {
        sources: Object.fromEntries(
          Object.entries(results).map(([source, stat]) => [source, `${stat.found}/${stat.judged}`]),
        ),
        extraChecks: ['date-only', 'partial-body'],
        heldEvents: {
          apple: heldEvents.filter((row) => row.source === 'apple-calendar').reduce((n, row) => n + row.count, 0),
          google: heldEvents.filter((row) => row.source === 'google-calendar').reduce((n, row) => n + row.count, 0),
        },
        accounts: accounts.length,
        contactRelations: relationCount,
        pendingContactJobs,
      });

      // Tool-driven Ask (mcp-tool-ask) with its local backend unreachable: the
      // question is saved and the answer fails plainly, before any tool runs.
      // Real-model Ask evidence is e2e/qa-real-llm.spec.ts.
      await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'llamacpp' } }));
      const question = manifest.cases.find((item) => item.source === 'gmail')!.candidateQuery;
      const sent = await page.evaluate(
        (question) => window.brief.askSend({ chatId: null, parentMessageId: null, question }),
        question,
      );
      await expect
        .poll(
          async () => (await page.evaluate((id) => window.brief.getChat(id), sent.chatId))?.messages.at(-1)?.status,
          { timeout: 30_000 },
        )
        .toBe('error');
      const saved = await page.evaluate((id) => window.brief.getChat(id), sent.chatId);
      expect(saved?.messages.at(-1)?.error).toMatch(
        /llama-server is not running on this Mac|Could not reach llama-server/,
      );
      expect(saved?.toolCalls).toEqual([]);
      console.log('[real consumer Ask]', {
        status: saved?.messages.at(-1)?.status,
        toolCalls: saved?.toolCalls.length ?? 0,
      });
    } finally {
      copied.close();
    }
  } finally {
    await app?.close();
    original.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
