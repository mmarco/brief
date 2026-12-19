/**
 * Slack through the browser session in fixture mode (add-browser-session-sources task 17.5). `BRIEF_SLACK_FIXTURE=1`
 * starts the test Chromium, the fixture sign-in page and the fixture Slack web client on loopback hosts
 * (src/connectors/slack/browser/__fixtures__/slackWeb.ts). The fixture has 2 workspaces: Acme (`T0001`, the user
 * `U0001`) and Other (`T0002`, the user `U0009`).
 *
 * The visible sign-in window has no DevTools endpoint, so the spec plays the user through
 * `globalThis.__briefBrowserFixture` in main: it completes the sign-in, then it closes the window. The fixture keeps
 * its sessions and its Slack state in main's memory: a relaunch starts with no signed-in workspace.
 */
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { signInInWindow } from './browserSessionWindow';

export interface SlackFixtureWho {
  team: string;
  user: string;
  name: string;
}

export const SLACK_ACME: SlackFixtureWho = { team: 'T0001', user: 'U0001', name: 'Acme' };
export const SLACK_OTHER: SlackFixtureWho = { team: 'T0002', user: 'U0009', name: 'Other' };
export const slackKeyOf = (who: { team: string; user: string }): string => `slack:${who.team}:${who.user}`;

/** What a spec reads and drives of the fixture in main. */
export interface SlackFixtureControl {
  complete(provider: string, who: { team: string; user: string; name: string }): void;
  signOut(provider: string, account?: string): void;
  slack: {
    calls(): string[];
    methodsOf(team: string): string[];
    apiCalls(): Array<{ team: string; method: string; channel?: string; ts?: string }>;
    stateChanges(): number;
    posts(team: string): Array<{ ts: string; text: string; thread_ts?: string; client_msg_id?: string }>;
    reactions(team: string, conversation: string, ts: string): Array<{ name: string; users: string[] }>;
    add(
      team: string,
      conversation: string,
      message: {
        ts: string;
        user: string;
        text: string;
        blocks?: unknown[];
        thread_ts?: string;
        files?: Array<{ id: string; name: string; title: string; mimetype: string; size: number }>;
      },
    ): void;
    setPostOutcome(outcome: 'lost' | 'hidden' | 'lost-hidden' | 'refused' | 'ratelimited' | null): void;
  };
}

type InMain = { __briefBrowserFixture: SlackFixtureControl };
type SlackFixtureMessage = Parameters<SlackFixtureControl['slack']['add']>[2];
type SlackPostOutcome = Parameters<SlackFixtureControl['slack']['setPostOutcome']>[0];

/** The fixture in main of `app`, read and driven from the spec. */
export function slackFixture(app: ElectronApplication) {
  return {
    methodsOf: (team: string) =>
      app.evaluate((_e, t) => (globalThis as unknown as InMain).__briefBrowserFixture.slack.methodsOf(t), team),
    apiCalls: () => app.evaluate(() => (globalThis as unknown as InMain).__briefBrowserFixture.slack.apiCalls()),
    posts: (team: string) =>
      app.evaluate((_e, t) => (globalThis as unknown as InMain).__briefBrowserFixture.slack.posts(t), team),
    reactions: (team: string, conversation: string, ts: string) =>
      app.evaluate(
        (_e, a) =>
          (globalThis as unknown as InMain).__briefBrowserFixture.slack.reactions(a.team, a.conversation, a.ts),
        { team, conversation, ts },
      ),
    add: (team: string, conversation: string, message: SlackFixtureMessage) =>
      app.evaluate(
        (_e, a) => (globalThis as unknown as InMain).__briefBrowserFixture.slack.add(a.team, a.conversation, a.message),
        { team, conversation, message },
      ),
    setPostOutcome: (outcome: SlackPostOutcome) =>
      app.evaluate((_e, o) => (globalThis as unknown as InMain).__briefBrowserFixture.slack.setPostOutcome(o), outcome),
    /** Slack ends the session of the workspace `team`. */
    signOut: (team: string) =>
      app.evaluate((_e, t) => (globalThis as unknown as InMain).__briefBrowserFixture.signOut('slack', t), team),
  };
}

/** Launches Brief on `profileDir` in Slack fixture mode; main's output goes to `output`. */
export async function launchSlackFixture(
  profileDir: string,
  output: string[] = [],
  env: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      ...env,
    },
  });
  app.process().stdout?.on('data', (b: Buffer) => output.push(b.toString()));
  app.process().stderr?.on('data', (b: Buffer) => output.push(b.toString()));
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}

/**
 * The user signs in to `who` in the visible window after `start` opened it, then closes the window. Returns what
 * `start` returns.
 */
export async function signInSlackFixture<T>(
  app: ElectronApplication,
  profileDir: string,
  who: SlackFixtureWho,
  start: () => Promise<T>,
): Promise<T> {
  // Brief starts Chrome on the resolved profile path (on macOS the temporary folder is behind a link).
  const [result] = await Promise.all([
    start(),
    signInInWindow(realpathSync(profileDir), () =>
      app.evaluate((_electron, w) => {
        (globalThis as unknown as InMain).__briefBrowserFixture.complete('slack', w);
      }, who),
    ),
  ]);
  return result;
}

/** Add Slack workspace as `who` through main's Connect; returns after Connect returns. */
export async function connectSlackFixture(
  app: ElectronApplication,
  page: Page,
  profileDir: string,
  who: SlackFixtureWho = SLACK_ACME,
  options: { backfillDays?: number; accountKey?: string } = {},
): Promise<void> {
  await signInSlackFixture(app, profileDir, who, () =>
    page.evaluate((o) => window.brief.connectConnector('slack', o), options),
  );
}

/** The source account id of `who`, from the profile's database. */
export function slackAccountId(profileDir: string, who: { team: string; user: string }): string {
  const db = new Database(join(profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return (db.prepare('SELECT id FROM source_accounts WHERE account_key=?').get(slackKeyOf(who)) as { id: string }).id;
  } finally {
    db.close();
  }
}

/** Saves the picker of `accountId` with `conversations` chosen. */
export async function chooseSlackConversations(page: Page, accountId: string, conversations: string[]): Promise<void> {
  await page.evaluate(
    (o) =>
      window.brief.setSlackSelection(
        o.accountId,
        o.conversations.map((conversationId) => ({ conversationId, selected: true })),
      ),
    { accountId, conversations },
  );
}
