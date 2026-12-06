/**
 * Opt-in real-workspace check for the Slack source (add-slack-source task
 * 11.3). Runs only with BRIEF_SLACK_QA=1. It signs in one of two ways:
 *
 *   - Brief's own sign-in window (the default): a person at the Mac signs in.
 *       npm run install:slacrawl && npm run build:test
 *       BRIEF_SLACK_QA=1 npx playwright test e2e/qa-real-slack.spec.ts
 *   - The dev session from `.env` (BRIEF_SLACK_QA_SESSION=dev), for a workspace
 *     whose identity provider refuses the window: the dialog's "Use the Slack
 *     session from .env (dev)" button, a pasted session (D116). The button
 *     exists only in a main bundle compiled for development, launched as a dev
 *     build (src/main/sources/slack/devSession.ts), so build with:
 *       npm run install:slacrawl && npm run build:test -- --mode development
 *       BRIEF_SLACK_QA=1 BRIEF_SLACK_QA_SESSION=dev npx playwright test e2e/qa-real-slack.spec.ts
 *     `.env` (this checkout's, else the main checkout's: src/main/dotenv.ts)
 *     must hold SLACK_USER_TOKEN and SLACK_USER_COOKIE. No person is needed.
 *
 * Optional:
 *   BRIEF_SLACK_QA_CHANNELS="name-a,name-b"  one or two channels to import beside the DMs
 *   BRIEF_SLACK_QA_DMS=20                   test-only: keep only the 20 most recent DMs and group DMs
 *                                            (names as Slack shows them, `#` optional); without it,
 *                                            the picker's top suggestion only
 *   BRIEF_SLACK_QA_QUERY="word"              a word known to occur in an imported Slack message;
 *                                            without it, the Search check is skipped
 *   BRIEF_SLACK_QA_RESULT=/path/result.json  also write the aggregates there
 *   BRIEF_SOURCE_OBSERVATION_DIR=/path/empty-dir  after import and checks, pause
 *     at changed.ready; star and mute an already imported Slack conversation,
 *     then create changed. Restore both native preferences and create restored
 *     when restored.ready appears. Each marker resumes one read-only check.
 *
 * Launched through LaunchServices on the unchanged shared Brief-Dev.app with
 * this checkout's code and an owned, isolated profile (the qa-real-gmail
 * precedent), not on stock Electron as the WhatsApp check is: slacrawl needs
 * no TCC grant, but the Slack session is kept through safeStorage, whose
 * Keychain identity is the bundle's (stock Electron may prompt for the
 * Keychain), and only the wrapped launch writes main.log, which this check
 * scans for the session. The bundle's CDHash is compared before and after: it
 * must not be re-signed.
 *
 * Flow: Settings › Slack, a 3-month window, Add Slack workspace, the person
 * signs in (or pastes Slack's "Sign in on mobile" link) or the dev session
 * signs in, the picker keeps every DM and group DM and exactly the chosen
 * channels, the first import runs to the end, then aggregates, the pace, the
 * session's absence from the log and the profile, and a keep-Disconnect that
 * must remove the helper store and the credential. A window sign-in is signed
 * out of Slack at Disconnect; a pasted (dev) session is the user's own browser
 * session, so Brief must leave it signed in (D121) and say so. The profile is
 * deleted at the end.
 *
 * Nothing here prints message text, names, emails, channel names, Slack IDs,
 * the workspace or tokens: only counts, timings, states and booleans.
 */
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { openSettings } from './helpers/settings';
import { observeSourceChanges } from './helpers/sourceChangeObservation';
import { slackPreferenceObservation } from './helpers/providerPreferenceObservation';
import { SLACK_SIGN_IN_MESSAGES } from '../src/shared/web/slack';
import { SLACK_SESSION_LEFT_SIGNED_IN, SLACK_SIGNOUT_UNCONFIRMED } from '../src/main/sources/slack/status';

const ENABLED = process.env.BRIEF_SLACK_QA === '1';
const CHANNELS = (process.env.BRIEF_SLACK_QA_CHANNELS ?? '')
  .split(',')
  .map((s) => s.trim().replace(/^#/, '').toLowerCase())
  .filter(Boolean);
const QUERY = process.env.BRIEF_SLACK_QA_QUERY?.trim() || null;
/**
 * Test-only: keep only this many of the most recently active DMs and group DMs
 * (a representative run). Unset keeps every one, as the product does.
 */
const DMS_LIMIT = process.env.BRIEF_SLACK_QA_DMS ? Number(process.env.BRIEF_SLACK_QA_DMS) : null;
/** How the run signs in: `dev` = the `.env` session through the dialog's dev button; unset = Brief's window and a person. */
const SESSION = process.env.BRIEF_SLACK_QA_SESSION;
const SIGN_IN_PATH: 'dev-session' | 'window' = SESSION === 'dev' ? 'dev-session' : 'window';
const BUNDLE = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
const MAIN_LOG = join(homedir(), 'Library', 'Logs', 'Brief-Dev', 'main.log');
/** SLACK_PACE.firstImport.history in src/main/slackSourceDriver.ts (D119): history and replies per minute. */
const FIRST_IMPORT_HISTORY_RPM = 40;
/** conversations.history and conversations.replies page size in the pinned fork (internal/slackapi/history.go). */
const SLACK_PAGE = 200;
/** The two session prefixes: the xoxc token and the d cookie. */
const SESSION_PREFIXES = ['xoxc-', 'xoxd-'];
/** Files under the profile that hold message text or bytes, so a message quoting a token could match: not scanned. */
const UNSCANNED = [/^brief\.db(-wal|-shm)?$/, /^slack\/stores(\/|$)/, /^source-files(\/|$)/];
const SCAN_MAX_BYTES = 256 * 1024 * 1024;

const cdhash = (): string =>
  execFileSync('sh', ['-c', `codesign -dvvv "${BUNDLE}" 2>&1 | grep '^CDHash='`], { encoding: 'utf8' }).trim();
const logSize = (): number => (existsSync(MAIN_LOG) ? statSync(MAIN_LOG).size : 0);
/** main.log written since `from`; read and searched, never printed. */
function logSince(from: number): string {
  if (!existsSync(MAIN_LOG)) return '';
  const size = statSync(MAIN_LOG).size;
  if (size <= from) return '';
  const fd = openSync(MAIN_LOG, 'r');
  try {
    const buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}
/** Every regular file of the profile outside UNSCANNED that contains a session prefix: counts only. */
function scanProfile(root: string): { scanned: number; skippedLarge: number; hits: number } {
  const out = { scanned: 0, skippedLarge: 0, hits: 0 };
  const needles = SESSION_PREFIXES.map((p) => Buffer.from(p));
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(root, rel))) {
      const r = rel ? `${rel}/${name}` : name;
      if (UNSCANNED.some((re) => re.test(r))) continue;
      const s = lstatSync(join(root, r));
      if (s.isDirectory()) walk(r);
      else if (s.isFile()) {
        if (s.size > SCAN_MAX_BYTES) {
          out.skippedLarge++;
          continue;
        }
        out.scanned++;
        const bytes = readFileSync(join(root, r));
        if (needles.some((n) => bytes.includes(n))) out.hits++;
      }
    }
  };
  walk('');
  return out;
}

test.describe('Slack against a real workspace', () => {
  test.skip(!ENABLED, "Opt-in: set BRIEF_SLACK_QA=1 and be ready to sign in to Slack in Brief's window");
  test.skip(process.platform !== 'darwin', 'macOS only');

  test('sign in, DMs plus chosen channels, 3-month first import, aggregates and pace, keep-Disconnect', async () => {
    test.setTimeout(150 * 60_000);
    expect(CHANNELS.length, 'BRIEF_SLACK_QA_CHANNELS names at most two channels').toBeLessThanOrEqual(2);
    expect(SESSION === undefined || SESSION === '' || SESSION === 'dev', 'BRIEF_SLACK_QA_SESSION is unset or dev').toBe(
      true,
    );
    const hashBefore = cdhash();
    const logFrom = logSize();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-slack-qa-')));
    const started = Date.now();
    const result: Record<string, unknown> = {
      signInPath: SIGN_IN_PATH,
      channelsNamed: CHANNELS.length,
      queryGiven: QUERY !== null,
    };
    // The profile Brief runs on; the session check scans it, so nothing else lives in it.
    const profile = join(dir, 'profile');
    const q = <T>(sql: string, ...args: unknown[]): T[] => {
      const db = new Database(join(profile, 'brief.db'), { readonly: true });
      try {
        return db.prepare(sql).all(...args) as T[];
      } finally {
        db.close();
      }
    };
    const count = (sql: string, ...args: unknown[]): number => q<{ n: number }>(sql, ...args)[0]?.n ?? 0;
    const groups = (sql: string, ...args: unknown[]): Record<string, number> =>
      Object.fromEntries(q<{ k: string; n: number }>(sql, ...args).map((r) => [r.k, r.n]));
    const stores = (): string[] => {
      const root = join(profile, 'slack', 'stores');
      return existsSync(root) ? readdirSync(root).filter((x) => !x.startsWith('.')) : [];
    };
    const creds = (): string[] => {
      const root = join(profile, 'connector-state', 'slack-accounts');
      return existsSync(root) ? readdirSync(root) : [];
    };
    const report = (): void => {
      console.log('[qa-slack] result', JSON.stringify(result));
      if (process.env.BRIEF_SLACK_QA_RESULT)
        writeFileSync(process.env.BRIEF_SLACK_QA_RESULT, JSON.stringify(result, null, 2));
    };
    let app: Awaited<ReturnType<typeof launchServices>> | undefined;
    try {
      app = await launchServices(profile);
      const page: Page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);

      // ── Sign in: a 3-month window for the new workspace, the disclosure, then Slack's window ──
      await openSettings(page, 'slack');
      await page.getByTestId('slack-backfill-days').selectOption('90');
      await page.getByTestId('add-slack-workspace').click();
      const dialog = page.getByTestId('slack-sign-in-dialog');
      await expect(dialog.getByTestId('slack-disclosure')).toContainText('signs in as you');
      let signInStarted: number;
      if (SIGN_IN_PATH === 'dev-session') {
        // The session choices sit under "Sign in with a session token" before Continue (Continue opens
        // Slack's window, which this workspace's identity provider refuses). The dev button shows only when
        // main is a dev bundle running as a dev build and `.env` holds a session.
        await dialog.getByTestId('slack-sign-in-session').locator('summary').click();
        const devButton = dialog.getByTestId('slack-sign-in-dev-session');
        try {
          await expect(devButton).toBeVisible({ timeout: 15_000 });
        } catch {
          throw new Error(
            'The "Use the Slack session from .env (dev)" button is missing. Build with `npm run build:test -- --mode development` ' +
              '(a build without --mode development compiles it out), launch as a dev build (this spec does, through scripts/dev-launch.cjs), and put SLACK_USER_TOKEN ' +
              "and SLACK_USER_COOKIE in .env (this checkout's, else the main checkout's).",
          );
        }
        signInStarted = Date.now();
        await devButton.click();
      } else {
        await dialog.getByTestId('slack-sign-in-start').click();
        await expect(dialog.getByTestId('slack-sign-in-open')).toBeVisible({ timeout: 60_000 });
        signInStarted = Date.now();
        console.log(
          [
            "[qa-slack] SIGN IN NOW: Brief opened Slack's sign-in in a window of its own. Sign in to the sanctioned workspace there with your usual steps, single sign-on included.",
            '[qa-slack] If the sign-in will not finish in that window: in a browser already signed in to the workspace, open Slack\'s "Sign in on mobile", copy the sign-in link,',
            '[qa-slack] paste it into "Paste a sign-in link" in Brief\'s Slack dialog and press Load link. If macOS asks about the Keychain for Brief-Dev, choose Allow.',
            "[qa-slack] Note for the validation doc, by eye: did Slack call the browser unsupported? Did the identity provider complete inside the window? (Brief's sign-in gives up after 15 minutes.)",
          ].join('\n'),
        );
      }
      // Brief's own sign-in times out at 15 minutes; wait a little longer for its answer.
      let pastedLink = false;
      let outcome: 'done' | 'failed' | 'cancelled' | null = null;
      await expect
        .poll(
          async () => {
            if (
              !pastedLink &&
              (await dialog.getByTestId('slack-sign-in-link-note').filter({ hasText: 'Loaded in Slack' }).count())
            )
              pastedLink = true;
            if (
              (await page.getByTestId('slack-picker').count()) ||
              (await dialog.getByTestId('slack-sign-in-done').count())
            )
              outcome = 'done';
            else if (await dialog.getByTestId('slack-sign-in-error').count()) outcome = 'failed';
            else if (await dialog.getByTestId('slack-sign-in-cancelled').count()) outcome = 'cancelled';
            return outcome;
          },
          { timeout: 16 * 60_000, intervals: [1_000] },
        )
        .not.toBeNull();
      result.signInMs = Date.now() - signInStarted;
      result.signInOutcome = outcome;
      result.pastedSignInLink = pastedLink;
      if (outcome === 'failed') {
        // A fixed sentence from SLACK_SIGN_IN_MESSAGES: report its code, never free text.
        const text = (await dialog.getByTestId('slack-sign-in-error').textContent()) ?? '';
        result.signInError =
          Object.entries(SLACK_SIGN_IN_MESSAGES).find(([, m]) => text.startsWith(m))?.[0] ?? 'unknown';
      }
      if (outcome !== 'done') report();
      expect(outcome, 'the sign-in finished').toBe('done');

      const account = q<{ id: string }>("SELECT id FROM source_accounts WHERE source='slack'");
      expect(account).toHaveLength(1);
      const accountId = account[0]!.id;
      const slackRow = (): {
        window_days: number;
        first_import_done_at: number | null;
        selection_confirmed_at: number | null;
        paused_until: number | null;
        session_lost_at: number | null;
        team_id: string;
        user_id: string;
      } =>
        q<{
          window_days: number;
          first_import_done_at: number | null;
          selection_confirmed_at: number | null;
          paused_until: number | null;
          session_lost_at: number | null;
          team_id: string;
          user_id: string;
        }>(
          'SELECT window_days, first_import_done_at, selection_confirmed_at, paused_until, session_lost_at, team_id, user_id FROM slack_accounts WHERE account_id=?',
          accountId,
        )[0]!;
      expect(slackRow().window_days).toBe(90);
      // No message history is read before the picker is saved.
      expect(count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId)).toBe(0);
      expect(stores()).toHaveLength(1);
      expect(creds()).toHaveLength(1);

      // ── The picker: every DM and group DM, plus exactly the chosen channels ──
      const picker = page.getByTestId('slack-picker');
      // The picker opens when the user chooses it (show-import-progress D7).
      if (!(await picker.count())) await dialog.getByTestId('slack-sign-in-choose').click({ timeout: 60_000 });
      await expect(picker).toBeVisible({ timeout: 60_000 });
      type Row = { conversationId: string; kind: string; name: string; suggested: boolean };
      let rows: Row[] = [];
      await expect
        .poll(
          async () => {
            const p = await page.evaluate((id) => window.brief.getSlackPicker(id), accountId);
            rows = p.rows.map((r) => ({
              conversationId: r.conversationId,
              kind: r.kind,
              name: r.name,
              suggested: r.suggested,
            }));
            return p.catalog.state === 'ready' && p.suggestions.state !== 'loading';
          },
          { timeout: 5 * 60_000, intervals: [2_000] },
        )
        .toBe(true);
      const channels = rows.filter((r) => r.kind === 'channel' || r.kind === 'private');
      result.catalog = {
        channels: channels.length,
        dms: rows.filter((r) => r.kind === 'im').length,
        groupDms: rows.filter((r) => r.kind === 'mpim').length,
        preChecked: channels.filter((r) => r.suggested).length,
      };
      const chosen: Row[] = CHANNELS.length
        ? CHANNELS.map((name, i) => {
            const row = channels.find((r) => r.name.toLowerCase() === name);
            expect(row, `channel ${i + 1} of BRIEF_SLACK_QA_CHANNELS is in the picker`).toBeTruthy();
            return row!;
          })
        : channels.slice(0, 1); // The picker lists the most relevant first.
      expect(chosen.length, 'at least one channel to import').toBeGreaterThan(0);
      const want = new Set(chosen.map((r) => r.conversationId));
      // The filter shows only when there are more than 8 channels; a long list virtualizes, so each box is reached through it.
      const filter = picker.getByTestId('slack-picker-filter');
      for (const [i, row] of channels.entries()) {
        const on = want.has(row.conversationId);
        if (!on && !row.suggested) continue;
        // A locator error would name the box's test id, a Slack id: replace it with the row's position.
        try {
          if (await filter.count()) await filter.fill(row.name);
          await picker.getByTestId(`slack-picker-${row.conversationId}`).setChecked(on, { timeout: 30_000 });
        } catch {
          throw new Error(`could not ${on ? 'check' : 'uncheck'} channel ${i + 1} of ${channels.length} in the picker`);
        }
      }
      if (await filter.count()) await filter.fill('');
      await expect(picker.getByTestId('slack-picker-count')).toContainText(`${want.size.toLocaleString('en-US')} of`);
      if (DMS_LIMIT === null) {
        await picker.getByTestId('slack-picker-save').click();
      } else {
        // A representative run: the chosen channels plus the most recently active DMs and group DMs,
        // saved through the picker's own request; the picker's checkboxes were exercised above.
        expect(Number.isInteger(DMS_LIMIT) && DMS_LIMIT >= 0, 'BRIEF_SLACK_QA_DMS is a whole number').toBe(true);
        const recent = new Set(
          q<{ conversation_id: string }>(
            "SELECT conversation_id FROM slack_conversations WHERE account_id=? AND kind IN ('im','mpim') ORDER BY CAST(coalesce(latest,'0') AS REAL) DESC LIMIT ?",
            accountId,
            DMS_LIMIT,
          ).map((r) => r.conversation_id),
        );
        const selection = rows.map((r) => ({
          conversationId: r.conversationId,
          selected: r.kind === 'im' || r.kind === 'mpim' ? recent.has(r.conversationId) : want.has(r.conversationId),
        }));
        await page.evaluate(([id, sel]) => window.brief.setSlackSelection(id, sel), [accountId, selection] as const);
        await picker.getByTestId('slack-picker-close').click();
        result.dmsLimit = DMS_LIMIT;
      }
      await expect(picker).toHaveCount(0, { timeout: 60_000 });
      const selected = q<{ conversation_id: string; kind: string }>(
        'SELECT conversation_id, kind FROM slack_conversations WHERE account_id=? AND selected=1',
        accountId,
      );
      // Compared as a boolean, so a failure never prints a Slack id.
      const savedChannels = selected
        .filter((r) => r.kind === 'channel' || r.kind === 'private')
        .map((r) => r.conversation_id);
      expect(
        savedChannels.length === want.size && savedChannels.every((id) => want.has(id)),
        'the saved channels are exactly the chosen ones',
      ).toBe(true);
      if (DMS_LIMIT === null)
        expect(
          count(
            "SELECT count(*) n FROM slack_conversations WHERE account_id=? AND kind IN ('im','mpim') AND selected=0",
            accountId,
          ),
        ).toBe(0);
      else
        expect(
          count(
            "SELECT count(*) n FROM slack_conversations WHERE account_id=? AND kind IN ('im','mpim') AND selected=1",
            accountId,
          ),
        ).toBeLessThanOrEqual(DMS_LIMIT);
      result.selected = groups(
        'SELECT kind k, count(*) n FROM slack_conversations WHERE account_id=? AND selected=1 GROUP BY kind',
        accountId,
      );

      // ── The first import, to the end ───────────────────────────────────────
      console.log(
        '[qa-slack] Signed in and saved. The first import runs at the first-import pace; this can take a while. Progress follows as counts.',
      );
      let lastNote = 0;
      await expect
        .poll(
          () => {
            const r = slackRow();
            if (Date.now() - lastNote > 120_000) {
              lastNote = Date.now();
              console.log(
                '[qa-slack] importing',
                JSON.stringify({
                  minutes: Math.round((Date.now() - started) / 60_000),
                  messages: count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId),
                  reached: count(
                    'SELECT count(*) n FROM slack_conversations WHERE account_id=? AND selected=1 AND reached_window=1',
                    accountId,
                  ),
                  of: selected.length,
                  paused: r.paused_until !== null && r.paused_until > Date.now(),
                  sessionLost: r.session_lost_at !== null,
                }),
              );
            }
            // A lost session ends the wait at once; the assertion below says why.
            return r.session_lost_at !== null ? 'session-lost' : r.first_import_done_at;
          },
          { timeout: 120 * 60_000, intervals: [15_000] },
        )
        .not.toBeNull();
      const done = slackRow();
      if (done.session_lost_at !== null) {
        result.sessionLostDuringImport = true;
        report();
      }
      expect(done.session_lost_at, 'Slack kept the session during the import').toBeNull();
      result.firstImportMs = done.first_import_done_at! - done.selection_confirmed_at!;

      // ── Aggregates ─────────────────────────────────────────────────────────
      const messages = count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId);
      Object.assign(result, {
        messages,
        messagesByKind: groups(
          'SELECT conversation_kind k, count(*) n FROM slack_messages WHERE account_id=? GROUP BY 1',
          accountId,
        ),
        incoming: count("SELECT count(*) n FROM slack_messages WHERE account_id=? AND direction='incoming'", accountId),
        system: count('SELECT count(*) n FROM slack_messages WHERE account_id=? AND system=1', accountId),
        edited: count('SELECT count(*) n FROM slack_messages WHERE account_id=? AND edited_at IS NOT NULL', accountId),
        mentionsSelf: count('SELECT count(*) n FROM slack_messages WHERE account_id=? AND mentions_self=1', accountId),
        fromBots: count('SELECT count(*) n FROM slack_messages WHERE account_id=? AND sender_bot=1', accountId),
        bodyStatus: groups(
          'SELECT body_status k, count(*) n FROM slack_messages WHERE account_id=? GROUP BY 1',
          accountId,
        ),
        conversations: {
          withMessages: count(
            'SELECT count(DISTINCT conversation_id) n FROM slack_messages WHERE account_id=?',
            accountId,
          ),
          reachedWindow: count(
            'SELECT count(*) n FROM slack_conversations WHERE account_id=? AND selected=1 AND reached_window=1',
            accountId,
          ),
          unavailable: count(
            'SELECT count(*) n FROM slack_conversations WHERE account_id=? AND selected=1 AND unavailable_at IS NOT NULL',
            accountId,
          ),
          catalog: count('SELECT count(*) n FROM slack_conversations WHERE account_id=?', accountId),
        },
        threads: count('SELECT count(*) n FROM slack_threads WHERE account_id=?', accountId),
        profiles: {
          total: count('SELECT count(*) n FROM slack_profiles WHERE account_id=?', accountId),
          self: count('SELECT count(*) n FROM slack_profiles WHERE account_id=? AND is_self=1', accountId),
          bots: count('SELECT count(*) n FROM slack_profiles WHERE account_id=? AND bot=1', accountId),
          deactivated: count('SELECT count(*) n FROM slack_profiles WHERE account_id=? AND deactivated=1', accountId),
          external: count('SELECT count(*) n FROM slack_profiles WHERE account_id=? AND external=1', accountId),
          withEmail: count(
            "SELECT count(*) n FROM slack_profiles WHERE account_id=? AND coalesce(email,'')<>''",
            accountId,
          ),
          withPhone: count(
            "SELECT count(*) n FROM slack_profiles WHERE account_id=? AND coalesce(phone,'')<>''",
            accountId,
          ),
        },
      });
      expect(messages).toBeGreaterThan(0);
      expect(count('SELECT count(*) n FROM slack_profiles WHERE account_id=? AND is_self=1', accountId)).toBe(1);
      // Every selected conversation reached the window, or Slack no longer shows it to the user.
      expect(
        count(
          'SELECT count(*) n FROM slack_conversations WHERE account_id=? AND selected=1 AND reached_window=0 AND unavailable_at IS NULL',
          accountId,
        ),
      ).toBe(0);
      // Nothing outside the selection was imported.
      expect(
        count(
          'SELECT count(*) n FROM slack_messages m WHERE account_id=? AND NOT EXISTS (SELECT 1 FROM slack_conversations c WHERE c.account_id=m.account_id AND c.conversation_id=m.conversation_id AND c.selected=1)',
          accountId,
        ),
      ).toBe(0);
      expect(
        count(
          'SELECT count(*) n FROM (SELECT conversation_id, ts FROM slack_messages WHERE account_id=? GROUP BY 1,2 HAVING count(*)>1)',
          accountId,
        ),
      ).toBe(0);

      // ── The pace (D119) ────────────────────────────────────────────────────
      // Neither slacrawl's events (start, progress, rate_limited, done, error) nor
      // Brief count helper requests, so the request count is not measured. What is
      // measured: a LOWER BOUND on the history-class requests the first import
      // needed, from what it stored: per selected conversation, its top-level
      // messages in pages of 200 (at least one call per conversation), plus per
      // thread with stored replies its replies in pages of 200 (parent included).
      // The fork spaces history-class requests at least 60/40 s apart within one
      // process and starts each process without a wait, and a workspace runs one
      // helper at a time, so a first import that kept the pace lasted at least
      // (lowerBound - selected conversations) × 1.5 s. A shorter import means the
      // history pace was exceeded. Not measured: meta (conversations.info,
      // users.info, client.counts at 30/min), files, search, the true count, and a
      // single 429 (only the pause after two in a row is visible, below). Only
      // messages posted before the import ended count: later checks may add more.
      const pages = (k: number): number => Math.max(1, Math.ceil(k / SLACK_PAGE));
      const topLevel = q<{ k: number }>(
        `SELECT count(*) k FROM slack_messages WHERE account_id=? AND timestamp<=?
        AND (thread_ts IS NULL OR thread_ts=ts OR subtype='thread_broadcast') GROUP BY conversation_id`,
        accountId,
        done.first_import_done_at,
      );
      const replies = q<{ k: number }>(
        `SELECT count(*) k FROM slack_messages WHERE account_id=? AND timestamp<=?
        AND thread_ts IS NOT NULL AND thread_ts<>ts AND coalesce(subtype,'')<>'thread_broadcast' GROUP BY conversation_id, thread_ts`,
        accountId,
        done.first_import_done_at,
      );
      const historyLowerBound =
        topLevel.reduce((s, r) => s + pages(r.k), 0) + replies.reduce((s, r) => s + pages(r.k + 1), 0);
      const minMs = Math.max(0, historyLowerBound - selected.length) * (60_000 / FIRST_IMPORT_HISTORY_RPM);
      result.pace = {
        historyRequestsAtLeast: historyLowerBound,
        threadsWithReplies: replies.length,
        selectedConversations: selected.length,
        firstImportMs: result.firstImportMs,
        minMsAtPace: minMs,
        impliedHistoryRpmAtMost:
          Math.round((historyLowerBound / Math.max(1, (result.firstImportMs as number) / 60_000)) * 10) / 10,
        pausedBySlack: done.paused_until !== null,
      };
      // 5% for timer and clock granularity across many requests.
      expect(result.firstImportMs as number, 'the first import kept the history pace (D119)').toBeGreaterThanOrEqual(
        minMs * 0.95,
      );
      // Two 429s in a row would pause the workspace: at this pace that should not happen.
      expect.soft(done.paused_until, 'Slack did not pause the workspace during the first import').toBeNull();

      // ── Files ──────────────────────────────────────────────────────────────
      // Recent files download on their own beside the import; stop at the FIRST one (or none pending):
      // this run proves downloading works, it must not fetch the workspace's whole file history.
      await expect
        .poll(
          () =>
            count(
              "SELECT count(*) n FROM slack_attachment_downloads WHERE account_id=? AND state='downloaded'",
              accountId,
            ) > 0 ||
            count(
              "SELECT count(*) n FROM slack_attachment_downloads WHERE account_id=? AND state IN ('pending','downloading')",
              accountId,
            ) === 0,
          { timeout: 10 * 60_000, intervals: [5_000] },
        )
        .toBe(true);
      result.files = {
        attachments: count(
          'SELECT count(*) n FROM slack_attachments a JOIN slack_messages m ON m.record_id=a.record_id WHERE m.account_id=?',
          accountId,
        ),
        linked: count(
          'SELECT count(*) n FROM slack_attachments a JOIN slack_messages m ON m.record_id=a.record_id WHERE m.account_id=? AND a.external_url IS NOT NULL',
          accountId,
        ),
        byState: groups(
          'SELECT state k, count(*) n FROM slack_attachment_downloads WHERE account_id=? GROUP BY 1',
          accountId,
        ),
      };

      // ── Inbox ──────────────────────────────────────────────────────────────
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.brief.inboxAccountCounts())).find((c) => c.accountId === accountId)
              ?.count ?? -1,
          { timeout: 60_000 },
        )
        .toBeGreaterThanOrEqual(0);
      result.inbox =
        (await page.evaluate(() => window.brief.inboxAccountCounts())).find((c) => c.accountId === accountId)?.count ??
        null;

      // ── Search under Messages ──────────────────────────────────────────────
      if (QUERY) {
        await expect
          .poll(async () => (await page.evaluate((w) => window.brief.searchCounts(w), QUERY)).counts.messages ?? 0, {
            timeout: 15 * 60_000,
            intervals: [5_000],
          })
          .toBeGreaterThan(0);
        result.searchMessagesCount = (await page.evaluate((w) => window.brief.searchCounts(w), QUERY)).counts.messages;
        await page.evaluate((w) => {
          location.hash = `/search?q=${encodeURIComponent(w)}&in=messages`;
        }, QUERY);
        await expect(page.getByTestId('search-tab-messages')).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('.search-panel--full .search-row[data-source="slack"]').first()).toBeVisible({
          timeout: 60_000,
        });
        result.searchSlackRows = await page.locator('.search-panel--full .search-row[data-source="slack"]').count();
      } else {
        console.log('[qa-slack] BRIEF_SLACK_QA_QUERY not set: the Search check is skipped.');
      }

      // ── Contacts: Slack handles become Contacts; the user's own never does ──
      await expect
        .poll(
          () =>
            count(
              "SELECT count(DISTINCT contact_id) n FROM contact_identities WHERE identity_kind='handle' AND identity_value LIKE 'slack:%'",
            ),
          { timeout: 15 * 60_000, intervals: [5_000] },
        )
        .toBeGreaterThan(0);
      const own = `slack:${done.team_id}:${done.user_id}`.toLowerCase();
      expect(
        count('SELECT count(*) n FROM contact_identities WHERE identity_value=?', own),
        "the user's own Slack profile is not a Contact",
      ).toBe(0);
      result.contacts = {
        withSlackHandle: count(
          "SELECT count(DISTINCT contact_id) n FROM contact_identities WHERE identity_kind='handle' AND identity_value LIKE 'slack:%'",
        ),
        withSlackHandleAndEmail:
          count(`SELECT count(DISTINCT h.contact_id) n FROM contact_identities h JOIN contact_identities e ON e.contact_id=h.contact_id
          WHERE h.identity_kind='handle' AND h.identity_value LIKE 'slack:%' AND e.identity_kind='email'`),
      };

      // Opt-in live preference observation: the user changes then restores a
      // native Slack star and mute. A saved unchanged selection starts each
      // read-only source check without changing which conversations are held.
      if (process.env.BRIEF_SOURCE_OBSERVATION_DIR) {
        const read = slackPreferenceObservation(join(profile, 'brief.db'), accountId);
        const lastCheck = (): number =>
          q<{ at: number | null }>('SELECT last_success_at at FROM slack_accounts WHERE account_id=?', accountId)[0]
            ?.at ?? 0;
        await observeSourceChanges(read, async () => {
          const lastSuccess = lastCheck();
          expect((await page.evaluate((id) => window.brief.setSlackSelection(id, []), accountId)).status).toBe(
            'connected',
          );
          await expect.poll(lastCheck, { timeout: 20 * 60_000, intervals: [5_000] }).toBeGreaterThan(lastSuccess);
        });
        result.preferenceChangeRestored = true;
      }

      // ── The session never reached the log or a plain file of the profile ───
      const log = logSince(logFrom);
      result.logBytesScanned = log.length;
      result.logCarriesSession = SESSION_PREFIXES.some((p) => log.includes(p));
      result.logImportPaused = log.includes('[slack] import paused');
      const scan = scanProfile(profile);
      result.profileScan = scan;
      expect(result.logCarriesSession, 'main.log carries no Slack session').toBe(false);
      expect(scan.hits, 'no plain profile file carries the Slack session').toBe(0);

      // ── Disconnect, keeping the messages: the session, the store and the credential go ──
      await page.evaluate(
        (id) => window.brief.disconnectConnector('slack', { retention: 'keep', accountId: id }),
        accountId,
      );
      await expect.poll(() => stores().length + creds().length, { timeout: 2 * 60_000, intervals: [1_000] }).toBe(0);
      expect(count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId)).toBe(messages);
      const status = (await page.evaluate(() => window.brief.listConnectorStatus()))
        .find((s) => s.id === 'slack')
        ?.accounts?.find((a) => a.id === accountId);
      result.afterDisconnect = {
        state: status?.state ?? null,
        leftSignedIn: status?.message === SLACK_SESSION_LEFT_SIGNED_IN,
        signOutUnconfirmed: status?.message === SLACK_SIGNOUT_UNCONFIRMED,
      };
      expect(status?.state).toBe('disconnected-retained');
      if (SIGN_IN_PATH === 'dev-session') {
        // A pasted session is the user's browser session: Brief runs no auth-signout and says it left it signed in (D121).
        expect(status?.message, 'a pasted session is left signed in, and the row says so').toBe(
          SLACK_SESSION_LEFT_SIGNED_IN,
        );
      } else {
        // Brief's own window session is signed out; an unconfirmed sign-out is reported, not failed.
        expect(status?.message, 'a window session is never reported as left signed in').not.toBe(
          SLACK_SESSION_LEFT_SIGNED_IN,
        );
      }
      result.totalMs = Date.now() - started;
      report();
      if (SIGN_IN_PATH === 'window')
        console.log("[qa-slack] Optional: Slack's account settings should no longer list Brief's session.");
      else
        console.log("[qa-slack] The .env session was left signed in, as designed: your browser's Slack keeps working.");
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
      const hashAfter = cdhash();
      console.log('[qa-slack] bundle CDHash unchanged', hashBefore === hashAfter);
      expect(hashAfter).toBe(hashBefore);
    }
  });
});
