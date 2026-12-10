/**
 * complete-uat-ws10-navigation-recovery task 3.5, rows F01-a to F01-f (design D8): navigation timings over an owned
 * fixture profile, from a built `out/` (run `npm run build:test` first), so no dev rebuild is counted. Skipped unless
 * BRIEF_PERF_QA=1.
 *
 *   BRIEF_PERF_QA=1 npx playwright test e2e/perf-navigation.spec.ts --workers=1
 *
 * Corpus: the fixture Gmail web app through the browser session (add-browser-session-sources task 17.1), with 400 more
 * messages added before the Google sign-in, so the first import lasts long enough to browse during it (F01-c), and the
 * iMessage stub. The removed gog fixture also slowed each read; the browser path reads through Gmail's page, which is
 * slower than the gog fake was. Later launches run over the imported records: a new start has no signed-in fixture
 * session, which the navigation rows do not need. Ask uses the UAT scripted model (scripts/uat/scripted-model.ts) as
 * the selected Bonsai backend's llama-server: `slow-stream` for F01-e, `tool-scope` (count_records, then list_threads) for F01-f.
 * Nothing reaches a provider.
 *
 * Each timing starts in the renderer when the address changes (or a button is clicked) and ends when a
 * MutationObserver sees the destination's first row, so it includes React's render but not Playwright's polling.
 * Launch timings start before `electron.launch` in the test process (process cold, OS file cache warm; labelled so).
 * Report: median and nearest-rank p95 of 5 runs per row, as the `navigation-performance` JSON attachment and one
 * `[perf] …` stdout line, plus the counts of slow-read (`[reader] … took`) and slow-IPC (`[ipc] … held the main
 * thread`) lines by name. The test asserts invariants only: held rows stay visible, no false zero, selection
 * preserved. It never asserts a time bound; a regression against docs/validation/navigation-performance.md is a
 * finding for a person to read.
 *
 * F01-i (the launch cost of PR1's location check) needs PR1; until then F01-b is its "before" number.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startRunner, type Runner, type Scenario } from '../scripts/uat/scripted-model';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, type FixtureGmailMessage } from './helpers/gmailFixtureMail';
import {
  ROWS,
  countSlowLines,
  startZeroWatch,
  stopZeroWatch,
  summarizeRows,
  timeNextPage,
  timeTo,
} from './helpers/navigationTiming';

const RUNS = 5;
/**
 * The Standard Inbox. The corpus senders are Unknown: since v1.103 Prioritized holds only active priorities and
 * Always, so its Needs your attention has no row of theirs, and Standard lists every conversation.
 */
const INBOX = '/inbox?mode=standard';
/** People's All contacts tab: since people-three-tabs, People opens on Review, which has no contact list. */
const PEOPLE = '/contacts?view=all';
const PERF = process.env.BRIEF_PERF_QA === '1';

test.skip(!PERF, 'Measurement only: set BRIEF_PERF_QA=1 (task 3.5)');
test.skip(process.platform !== 'darwin', 'This timing corpus requires native macOS iMessage acquisition');

interface Launched {
  app: ElectronApplication;
  page: Page;
  log: string[];
  launchedMs: number;
}

const summaries = (page: Page) =>
  page.evaluate(async () => (await window.brief.inspectionSummaries()).map((s) => ({ source: s.source, n: s.count })));
const gmailCount = async (page: Page): Promise<number> =>
  (await summaries(page)).find((s) => s.source === 'gmail')?.n ?? 0;

/** 400 messages, 1 thread each, in the 2 days before now: the corpus that keeps the first import busy. */
const walkMessages = (): FixtureGmailMessage[] =>
  Array.from({ length: 400 }, (_, i) => ({
    id: `18c0000000${(0x10000 + i).toString(16).padStart(6, '0')}`,
    from: `"Walk Sender ${i % 40}" <walk${i % 40}@example.com>`,
    subject: `Walk message ${i + 1}`,
    text: `Walk message ${i + 1}: owned synthetic mail.`,
    minutesAgo: 10 + i * 7,
  }));

test('navigation timings over the fixture corpus (F01-a to F01-f)', async ({}, testInfo) => {
  test.setTimeout(30 * 60_000);
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'brief-e2e-perf-')));
  const profile = join(root, 'profile');
  const dbPath = join(profile, 'brief.db');
  const slowRead: Record<string, number> = {};
  const slowIpc: Record<string, number> = {};
  const samples: Record<string, number[]> = {};
  const notes: Record<string, string> = {};
  const record = (row: string, ms: number) => (samples[row] ??= []).push(ms);
  let current: Launched | undefined;
  const runners: Runner[] = [];
  let modelRequests = 0;

  const startModel = async (scenario: Scenario): Promise<Runner> => {
    const runner = await startRunner({
      scenario,
      host: '127.0.0.1',
      port: 0,
      // One line per tool-carrying request; counts only.
      log: (line) => {
        if (line.startsWith('requests:')) modelRequests++;
      },
    });
    runners.push(runner);
    return runner;
  };

  const launch = async (env: Record<string, string>): Promise<Launched> => {
    const log: string[] = [];
    const started = performance.now();
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      timeout: 60_000,
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: '',
        LLMAPI_API_KEY: '',
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
        ...env,
      },
    });
    let rest = '';
    const collect = (chunk: Buffer) => {
      const lines = (rest + chunk.toString('utf8')).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        log.push(line);
        countSlowLines(line, slowRead, slowIpc);
      }
    };
    app.process().stdout?.on('data', collect);
    app.process().stderr?.on('data', collect);
    const page = await app.firstWindow();
    await page.waitForSelector(ROWS.priorities, { state: 'attached', timeout: 60_000 });
    await page.waitForFunction(() => !!window.brief);
    const launchedMs = performance.now() - started;
    // An occluded window must not throttle the renderer's timers while it is measured.
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.setBackgroundThrottling(false);
    });
    await page.setViewportSize({ width: 1280, height: 860 });
    current = { app, page, log, launchedMs };
    return current;
  };
  const close = async () => {
    // A launch restores the window's last address (complete-uat-ws10-navigation-recovery): end on Priorities, so the
    // next launch opens it and F01-b measures launch to Priorities.
    if (current) await timeTo(current.page, '/', ROWS.priorities);
    await current?.app.close();
    current = undefined;
  };
  const latestChat = (): string =>
    (() => {
      const db = new Database(dbPath, { readonly: true });
      try {
        return (
          db.prepare('SELECT id FROM chats ORDER BY last_active_at DESC, rowid DESC LIMIT 1').get() as { id: string }
        ).id;
      } finally {
        db.close();
      }
    })();
  const answerStatus = (id: string): string => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return (
        (db.prepare('SELECT status FROM chat_messages WHERE id=?').get(id) as { status: string } | undefined)?.status ??
        'missing'
      );
    } finally {
      db.close();
    }
  };
  const toolCalls = (id: string): number => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return (db.prepare('SELECT count(*) n FROM chat_tool_calls WHERE message_id=?').get(id) as { n: number }).n;
    } finally {
      db.close();
    }
  };

  try {
    await test.step('F01-c: browse and page while the first import runs', async () => {
      const { app, page } = await launch({});
      const imessage = await page.evaluate(() => window.brief.connectConnector('imessage'));
      expect(imessage.status).toBe('connected');
      // The fixture user signs in to Google; the first import that follows is what the browsing must coexist with.
      await connectGoogleFixture(app, page, profile, undefined, {
        beforeSignIn: () => addGmailMessages(app, walkMessages()),
      });
      await expect.poll(() => gmailCount(page), { timeout: 60_000 }).toBeGreaterThan(0);
      await timeTo(page, '/content', ROWS.content);
      for (let i = 0; i < RUNS; i++) {
        record('F01-c inbox', await timeTo(page, INBOX, ROWS.inbox));
        const head = (await page.getByTestId('inbox-list-head').textContent()) ?? '';
        expect(head, 'no false zero during the import').not.toMatch(/(^|[^\d])0 conversations/);
        record('F01-c content', await timeTo(page, '/content', ROWS.content));
        if (await page.getByTestId('page-next').isEnabled())
          record('F01-c content next page', await timeNextPage(page, ROWS.content));
        record('F01-c people', await timeTo(page, PEOPLE, ROWS.people).catch(() => Number.NaN));
      }
      const during = await gmailCount(page);
      // The import has to finish before the warm runs; a check that never ends would fail here.
      await expect
        .poll(() => gmailCount(page), { timeout: 10 * 60_000, intervals: [2_000] })
        .toBeGreaterThanOrEqual(400);
      notes['F01-c'] = `browsed while the Gmail import held ${during} of ${await gmailCount(page)} records`;
      await expect
        .poll(
          () => page.evaluate(async () => (await window.brief.listContactsPage({ limit: 50, filter: 'all' })).total),
          { timeout: 60_000 },
        )
        .toBeGreaterThan(0);
      await close();
    });

    const slow = await startModel('slow-stream');
    for (let run = 1; run <= RUNS; run++) {
      await test.step(`run ${run}: launch, warm switches, paging, quiet refresh, during an Ask stream`, async () => {
        const { page, launchedMs } = await launch({ BRIEF_LLM_LLAMACPP_URL: slow.url });
        record('F01-b launch to Priorities', launchedMs);
        record('F01-b Priorities to first Inbox row', await timeTo(page, INBOX, ROWS.inbox));
        await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'llamacpp' } }));

        // F01-e: an Ask answer streams (4 chunks, 1.5 s apart) while the window navigates.
        const before = modelRequests;
        const sent = await page.evaluate(() =>
          window.brief.askSend({ chatId: null, parentMessageId: null, question: 'Scripted perf question' }),
        );
        // The window is on the Inbox (F01-b), so the cycle starts elsewhere.
        record('F01-e content', await timeTo(page, '/content', ROWS.content));
        record('F01-e people', await timeTo(page, PEOPLE, ROWS.people));
        record('F01-e inbox', await timeTo(page, INBOX, ROWS.inbox));
        await expect.poll(() => answerStatus(sent.assistantMessageId), { timeout: 30_000 }).toBe('complete');
        expect(modelRequests - before, 'one model request for the streamed answer').toBe(1);

        // F01-a: warm switches between Inbox, Content, People and a saved Ask.
        const chat = latestChat();
        // The window is on the Inbox (F01-e), so the cycle ends there.
        record('F01-a content', await timeTo(page, '/content', ROWS.content));
        record('F01-a people', await timeTo(page, PEOPLE, ROWS.people));
        record('F01-a saved Ask', await timeTo(page, `/ask/${encodeURIComponent(chat)}`, ROWS.ask));
        record('F01-a inbox', await timeTo(page, INBOX, ROWS.inbox));

        // Paging: Content (50 a page) and Inbox (25 a page).
        await timeTo(page, '/content', ROWS.content);
        record('F01-a content next page', await timeNextPage(page, ROWS.content));
        await timeTo(page, INBOX, ROWS.inbox);
        record('F01-a inbox next page', await timeNextPage(page, ROWS.inbox));

        // Selection preserved: a chosen conversation comes back with Back.
        await timeTo(page, INBOX, ROWS.inbox);
        await page.locator(ROWS.inbox).first().click();
        await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/[?&](group|record)=/);
        const chosen = await page.evaluate(() => location.hash);
        await timeTo(page, '/content', ROWS.content);
        await page.goBack();
        await expect.poll(() => page.evaluate(() => location.hash)).toBe(chosen);
        await expect(page.locator(ROWS.inbox).first()).toBeVisible();

        // F01-d: a quiet refresh (an iMessage check) while the Inbox is shown keeps its rows and counts.
        await startZeroWatch(page);
        const refreshStarted = performance.now();
        await page.evaluate(() => window.brief.connectConnector('imessage'));
        record('F01-d quiet refresh (check to settled)', performance.now() - refreshStarted);
        await page.waitForTimeout(2_000);
        const watched = await stopZeroWatch(page);
        expect(watched.minRows, 'held rows stay during a quiet refresh').toBeGreaterThan(0);
        expect(watched.zeroHead, 'no false zero during a quiet refresh').toBe(false);
        await close();
      });
    }

    const scoped = await startModel('tool-scope');
    await test.step('F01-f: Ask scope reads (count_records, then list_threads) during navigation', async () => {
      const { page } = await launch({ BRIEF_LLM_LLAMACPP_URL: scoped.url });
      await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'llamacpp' } }));
      await timeTo(page, INBOX, ROWS.inbox);
      for (let i = 0; i < RUNS; i++) {
        const before = modelRequests;
        const sent = await page.evaluate(() =>
          window.brief.askSend({ chatId: null, parentMessageId: null, question: 'Scripted scope question' }),
        );
        record('F01-f content', await timeTo(page, '/content', ROWS.content));
        record('F01-f people', await timeTo(page, PEOPLE, ROWS.people));
        record('F01-f inbox', await timeTo(page, INBOX, ROWS.inbox));
        await expect.poll(() => answerStatus(sent.assistantMessageId), { timeout: 30_000 }).toBe('complete');
        expect(toolCalls(sent.assistantMessageId), 'count_records and list_threads ran').toBe(2);
        expect(modelRequests - before, 'two tool rounds and the answer').toBe(3);
      }
      await close();
    });

    const rows = summarizeRows(samples);
    const report = {
      method:
        'renderer-side, address change to first destination row (MutationObserver); launch from before electron.launch to Priorities attached; built out/, stock Electron, owned fixture profile',
      rows,
      notes: {
        ...notes,
        'F01-i': 'not measured: needs PR1 (launch location); F01-b is the before number',
      },
      slowReadLines: slowRead,
      slowIpcLines: slowIpc,
    };
    const body = JSON.stringify(report, null, 2);
    await testInfo.attach('navigation-performance', { body, contentType: 'application/json' });
    if (process.env.BRIEF_PERF_OUT) writeFileSync(process.env.BRIEF_PERF_OUT, body);
    console.log(`[perf] ${JSON.stringify(report)}`);
  } finally {
    await current?.app.close().catch(() => undefined);
    for (const runner of runners) await runner.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
