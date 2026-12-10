/**
 * Conversations that a spec puts in the fixture Slack web client (add-browser-session-sources task 17.5), in place of
 * the removed Slack helper fixture corpora. Call `addSlackConversation` before the sign-in or before the picker saves the
 * conversation, so the first walk reads it. Fixture mode only (`BRIEF_SLACK_FIXTURE=1`).
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { AddedSlackConversation } from '../../src/connectors/slack/browser/__fixtures__/slackWeb';
import { signInInWindow } from './browserSessionWindow';
import { SLACK_ACME, type SlackFixtureWho } from './slackBrowserFixture';

export type FixtureSlackConversation = AddedSlackConversation;
type FixtureApp = Pick<ElectronApplication, 'evaluate'>;

/** Adds `added` to the fixture workspace `team` (`__briefBrowserFixture.slack.addConversation`). */
export function addSlackConversation(app: FixtureApp, team: string, added: FixtureSlackConversation): Promise<void> {
  return app.evaluate(
    (_electron, o) =>
      (
        globalThis as unknown as {
          __briefBrowserFixture: { slack: { addConversation(team: string, added: unknown): void } };
        }
      ).__briefBrowserFixture.slack.addConversation(o.team, o.added),
    { team, added },
  );
}

/**
 * Add Slack workspace as `who`, as `connectSlackFixture` does, with `beforeSignIn` run while the sign-in window is open:
 * the fixture control in main exists from then on, and the first walk has not started (a spec adds conversations
 * there). Returns after Connect returns.
 */
export async function connectSlackFixtureWith(
  app: ElectronApplication,
  page: Page,
  profileDir: string,
  beforeSignIn: () => Promise<unknown>,
  who: SlackFixtureWho = SLACK_ACME,
): Promise<void> {
  const connected = page.evaluate(() => window.brief.connectConnector('slack', {}));
  // Brief starts Chrome on the resolved profile path (on macOS the temporary folder is behind a link).
  await signInInWindow(realpathSync(profileDir), async () => {
    await beforeSignIn();
    await app.evaluate(
      (_electron, w) =>
        (
          globalThis as unknown as {
            __briefBrowserFixture: { complete(provider: string, who: SlackFixtureWho): void };
          }
        ).__briefBrowserFixture.complete('slack', w),
      who,
    );
  });
  await connected;
}

/** A Slack message time `secondsAgo` before `nowMs`, with `micros` as its fraction (unique within a second). */
export function slackTs(nowMs: number, secondsAgo: number, micros = 100): string {
  return `${Math.floor(nowMs / 1000) - Math.round(secondsAgo)}.${String(micros).padStart(6, '0')}`;
}

/** Adds each conversation of `corpus` to the fixture workspace `team`. */
export async function addSlackCorpus(
  app: FixtureApp,
  team: string,
  corpus: readonly FixtureSlackConversation[],
): Promise<void> {
  for (const added of corpus) await addSlackConversation(app, team, added);
}

const DAY = 86_400;
/** The DMs with Ana of `inboxConversationsCorpus`. */
const INBOX_DMS = 30;
/** Users of the removed Slack helper corpus. Ana is the fixture workspace Acme's own Ana Costa (`U0002`). */
export const SLACK_CORPUS_USERS = { ana: 'U0002', dev: 'U2DEV', priya: 'U3PRI' } as const;
/** The corpus users that Acme lacks. */
export const SLACK_CORPUS_EXTRA_USERS: NonNullable<FixtureSlackConversation['users']> = [
  {
    id: SLACK_CORPUS_USERS.dev,
    name: 'dev',
    real_name: 'Dev Patel',
    display_name: 'devp',
    email: 'dev@fixture.example',
    title: 'Engineer',
  },
  {
    id: SLACK_CORPUS_USERS.priya,
    name: 'priya',
    real_name: 'Priya Rao',
    display_name: 'priya',
    email: 'priya@fixture.example',
    title: 'VP Product',
  },
];

/**
 * The removed Slack helper `inbox-conversations` scenario, for the fixture workspace Acme (the user `U0001`): the group DM
 * G1TRIO, #design (C1DESIGN) with 3 short threads (2, 2 and 3 replies) and one of 120 replies, and 30 DMs with Ana
 * (DINBOX1 to DINBOX30; the removed scenario had 55), so the Slack Inbox has 2 pages of 25. The browser path paces
 * its first walk at 40 history reads a minute, so fewer DMs keep the walk near 1 minute. Choose `INBOX_CONVERSATIONS_IDS`.
 */
export function inboxConversationsCorpus(nowMs: number, self = 'U0001'): FixtureSlackConversation[] {
  const U = SLACK_CORPUS_USERS;
  const ts = (ago: number) => slackTs(nowMs, ago);
  const onboarding = ts(3 * DAY);
  const design: NonNullable<FixtureSlackConversation['messages']> = [
    { ts: onboarding, user: U.ana, text: 'New onboarding flow, thoughts?', thread_ts: onboarding },
    { ts: ts(3 * DAY - 120), user: self, text: 'Love the second screen', thread_ts: onboarding },
    { ts: ts(3 * DAY - 240), user: U.dev, text: 'Agreed, ship it', thread_ts: onboarding },
    { ts: ts(2 * DAY), user: U.ana, text: 'Mockup attached' },
  ];
  for (let i = 0; i < 3; i++) {
    const ago = 8000 + i * 300;
    const parent = ts(ago);
    design.push({ ts: parent, user: U.ana, text: `Inbox original ${i + 1}`, thread_ts: parent });
    for (let j = 1; j <= [2, 2, 3][i]!; j++)
      design.push({ ts: ts(ago - j * 20), user: U.dev, text: `Inbox reply ${i + 1}.${j}`, thread_ts: parent });
  }
  const long = ts(12000);
  design.push({ ts: long, user: U.ana, text: 'Inbox long original', thread_ts: long });
  for (let i = 1; i <= 120; i++)
    design.push({ ts: ts(12000 - i), user: U.dev, text: `Inbox long reply ${i}`, thread_ts: long });
  design.sort((a, b) => Number(a.ts) - Number(b.ts));
  return [
    {
      conversation: {
        id: 'G1TRIO',
        name: 'mpdm-me--anna--dev-1',
        kind: 'mpim',
        member: true,
        members: [self, U.ana, U.dev],
      },
      users: SLACK_CORPUS_EXTRA_USERS,
      messages: [
        { ts: ts(DAY + 900), user: U.dev, text: 'Shipping the beta tomorrow' },
        { ts: ts(DAY + 600), user: U.ana, text: 'Mockups are in <#C1DESIGN|design>' },
      ],
    },
    {
      conversation: { id: 'C1DESIGN', name: 'design', kind: 'channel', member: true, starred: true },
      messages: design,
    },
    ...Array.from({ length: INBOX_DMS }, (_, i) => ({
      conversation: {
        id: `DINBOX${i + 1}`,
        name: '',
        kind: 'im' as const,
        member: true,
        user: U.ana,
        members: [self, U.ana],
      },
      messages: [{ ts: ts(1000 + i + 1), user: U.ana, text: `Inbox DM ${i + 1}` }],
    })),
  ];
}

/** The conversations to choose for `inboxConversationsCorpus`, with Acme's #general and its DM with Ana (D1001). */
export const INBOX_CONVERSATIONS_IDS = [
  'C1001',
  'D1001',
  'G1TRIO',
  'C1DESIGN',
  ...Array.from({ length: INBOX_DMS }, (_, i) => `DINBOX${i + 1}`),
];

/**
 * #eng (C3ENG) of the removed Slack helper corpus, shortened: Dev's mention of the user, the followed thread "Migration plan
 * for v2" with 3 replies, and `logs` build logs, 10 minutes apart from 7 days back, so its history has several pages of
 * 50.
 */
export function engCorpus(nowMs: number, logs = 120, self = 'U0001'): FixtureSlackConversation {
  const U = SLACK_CORPUS_USERS;
  const ts = (ago: number, micros = 100) => slackTs(nowMs, ago, micros);
  const thread = ts(5 * DAY);
  const messages: NonNullable<FixtureSlackConversation['messages']> = [
    { ts: ts(6 * DAY), user: U.dev, text: `<@${self}> can you review the migration?` },
    { ts: thread, user: U.dev, text: 'Migration plan for v2', thread_ts: thread },
    { ts: ts(5 * DAY - 60), user: U.ana, text: 'Index the new column first', thread_ts: thread },
    { ts: ts(5 * DAY - 120), user: U.dev, text: 'Good call, adding it', thread_ts: thread },
    { ts: ts(5 * DAY - 180), user: U.priya, text: 'Partner API is ready for it', thread_ts: thread },
  ];
  for (let i = 0; i < logs; i++)
    messages.push({ ts: ts(7 * DAY + i * 600, 200 + i), user: U.dev, text: `Build log ${i}` });
  messages.sort((a, b) => Number(a.ts) - Number(b.ts));
  return {
    conversation: { id: 'C3ENG', name: 'eng', kind: 'private', member: true },
    users: SLACK_CORPUS_EXTRA_USERS,
    messages,
    followed: [thread],
  };
}

/**
 * The group DM G1TRIO of the removed Slack helper `source-timelines` scenario: Dev asks who takes the pilot status update,
 * and Ana's answer opens a thread with the user's and Dev's replies.
 */
export function sourceTimelinesTrio(nowMs: number, self = 'U0001'): FixtureSlackConversation {
  const U = SLACK_CORPUS_USERS;
  const ts = (ago: number) => slackTs(nowMs, ago);
  const parent = ts(DAY - 15 * 3600 - 18 * 60);
  return {
    conversation: {
      id: 'G1TRIO',
      name: 'mpdm-me--anna--dev-1',
      kind: 'mpim',
      member: true,
      members: [self, U.ana, U.dev],
    },
    users: SLACK_CORPUS_EXTRA_USERS,
    messages: [
      { ts: parent, user: U.ana, text: 'I can take the status update for the pilot.', thread_ts: parent },
      { ts: ts(DAY - 15 * 3600 - 14 * 60), user: U.dev, text: 'Can someone take the pilot status update on Monday?' },
      {
        ts: ts(DAY - 15 * 3600 - 22 * 60),
        user: self,
        text: 'Thanks. I’ll cover the rollout checklist right after.',
        thread_ts: parent,
      },
      {
        ts: ts(DAY - 15 * 3600 - 28 * 60),
        user: U.dev,
        text: 'Great. I’ll leave time for questions at the end.',
        thread_ts: parent,
      },
    ].sort((a, b) => Number(a.ts) - Number(b.ts)),
  };
}

/**
 * Waits until every Slack account of the profile has finished its first walk. The browser path paces the first walk
 * at 40 history reads a minute, so a corpus of 35 conversations takes about 1 minute, past the removed stub's instant
 * import.
 */
export async function slackFirstImportDone(profileDir: string, timeout = 300_000): Promise<void> {
  await expect
    .poll(
      () => {
        const db = new Database(join(profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
        try {
          return db
            .prepare('SELECT count(*) > 0 AND count(*) = sum(first_import_done_at IS NOT NULL) FROM slack_accounts')
            .pluck()
            .get();
        } finally {
          db.close();
        }
      },
      { timeout, intervals: [1_000] },
    )
    .toBe(1);
}
