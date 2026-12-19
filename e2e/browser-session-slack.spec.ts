/**
 * Slack through the browser session (add-browser-session-sources task 8.8), end to end with fixtures: the test
 * Chromium, the fixture sign-in page and the fixture Slack web client on loopback hosts. No Slack, no helper and no
 * pasted session.
 *
 *   - BRIEF_SLACK_FIXTURE=1 selects fixture mode: main starts the test Chromium and the fixture page server.
 *
 * 2 workspaces sign in through the visible window and import side by side. A send and a reaction in 1 workspace are
 * confirmed from Slack's state. Disconnect of 1 workspace states that Slack can still list the session and links to
 * Slack's own page; the other workspace keeps Slack's site data and keeps importing. The test plays the user through
 * `globalThis.__briefBrowserFixture` in main. Spec: slack-workspace "Slack Disconnect releases the workspace's session
 * durably", scenario "One of two workspaces".
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { expectFeaturePages, signInInWindow } from './helpers/browserSessionWindow';
import { openSettings } from './helpers/settings';
import { SLACK_WEB_METHODS } from '../src/connectors/slack/browser/workspaceSource';
import { SLACK_WRITE_METHODS } from '../src/connectors/slack/browser/writeClient';

const ACME = { team: 'T0001', user: 'U0001', name: 'Acme' };
const OTHER = { team: 'T0002', user: 'U0009', name: 'Other' };
const keyOf = (who: { team: string; user: string }) => `slack:${who.team}:${who.user}`;
const CHECK_MS = 120_000;

interface FixtureControl {
  complete(provider: string, who: { team: string; user: string; name: string }): void;
  signInPagesServed(provider: string): number;
  requests(): Array<{ provider: string | null; app: string | null; method: string; path: string }>;
  slack: {
    methodsOf(team: string): string[];
    stateChanges(): number;
    posts(team: string): Array<{ ts: string; text: string }>;
    reactions(team: string, conversation: string, ts: string): Array<{ name: string; users: string[] }>;
    add(team: string, conversation: string, message: { ts: string; user: string; text: string }): void;
  };
}
declare global {
  // eslint-disable-next-line no-var -- the dev-only fixture control that main installs in fixture mode
  var __briefBrowserFixture: FixtureControl | undefined;
}

async function launch(profileDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1600, height: 1000 });
  return { app, page };
}

const rows = (page: Page) =>
  page.evaluate(async () =>
    ((await window.brief.listConnectorStatus()).find((s) => s.id === 'slack')?.accounts ?? []).map((a) => ({
      id: a.id,
      key: a.key,
      state: a.state,
    })),
  );
const rowOf = async (page: Page, who: { team: string; user: string }) =>
  (await rows(page)).find((row) => row.key === keyOf(who));

/**
 * Add Slack workspace as `who`. The user signs in in the visible window after it opened, then
 * closes the window: the visible Chrome has no DevTools endpoint.
 */
async function addWorkspace(app: ElectronApplication, page: Page, who: typeof ACME, profileDir: string) {
  const complete = () => app.evaluate((_electron, w) => globalThis.__briefBrowserFixture!.complete('slack', w), who);
  const connected = page.evaluate(() => window.brief.connectConnector('slack'));
  void connected.catch(() => undefined);
  const takeover = page.getByTestId('browser-sign-in-takeover');
  await expect(takeover.getByRole('heading')).toHaveText('Finish signing in', { timeout: 60_000 });
  await expect(takeover).toContainText('Sign in to Slack in Chrome.');
  // The user signs in in the visible window, then closes it.
  await signInInWindow(profileDir, complete);
  const state = await connected;
  await expect(takeover).toHaveCount(0);
  expect(state.error).toBeUndefined();
}

test('2 Slack workspaces import side by side; send and react in 1; Disconnect of 1 keeps the other importing', async () => {
  test.setTimeout(420_000);
  const profile = createTestProfile();
  const count = (sql: string, ...args: unknown[]): number => {
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
    try {
      return db
        .prepare(sql)
        .pluck()
        .get(...args) as number;
    } finally {
      db.close();
    }
  };
  let app: ElectronApplication | undefined;
  const output: string[] = [];
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;
    // Main's and the worker's log lines carry codes only; a failure prints the last of them.
    running.process().stdout?.on('data', (b: Buffer) => output.push(b.toString()));
    running.process().stderr?.on('data', (b: Buffer) => output.push(b.toString()));

    // 1. Connect: 2 workspaces sign in through the visible window, each identified by its team and user.
    await addWorkspace(running, page, ACME, profile.profileDir);
    await addWorkspace(running, page, OTHER, profile.profileDir);
    const acme = (await rowOf(page, ACME))!;
    const other = (await rowOf(page, OTHER))!;
    // Each workspace waits for its picker: neither needs a sign-in.
    for (const row of [acme, other]) expect(['importing', 'connected']).toContain(row.state);
    // The picker opened before any history was read: the sign-ins read the catalog only.
    for (const team of [ACME.team, OTHER.team])
      expect(
        await running.evaluate((_e, t) => globalThis.__briefBrowserFixture!.slack.methodsOf(t), team),
      ).not.toContain('conversations.history');

    // 2. Import: each workspace's picker is saved, and both import side by side.
    await page.evaluate(
      ([a, o]) =>
        Promise.all([
          window.brief.setSlackSelection(a, [
            { conversationId: 'C1001', selected: true },
            { conversationId: 'D1001', selected: true },
          ]),
          window.brief.setSlackSelection(o, [{ conversationId: 'C2001', selected: true }]),
        ]),
      [acme.id, other.id],
    );
    const messages = (accountId: string) => count('SELECT count(*) FROM slack_messages WHERE account_id=?', accountId);
    await expect.poll(async () => [messages(acme.id), messages(other.id)], { timeout: CHECK_MS }).toEqual([6, 1]);
    // Only reviewed read methods; nothing changed at Slack; every request went to the fixture Slack hosts.
    const reads = await running.evaluate(() => ({
      methods: [
        ...globalThis.__briefBrowserFixture!.slack.methodsOf('T0001'),
        ...globalThis.__briefBrowserFixture!.slack.methodsOf('T0002'),
      ],
      changes: globalThis.__briefBrowserFixture!.slack.stateChanges(),
      providers: [...new Set(globalThis.__briefBrowserFixture!.requests().map((r) => r.provider))],
    }));
    for (const method of reads.methods) expect(SLACK_WEB_METHODS as readonly string[]).toContain(method);
    expect(reads.changes).toBe(0);
    await expectFeaturePages(profile.profileDir, 10);
    expect(reads.providers).toEqual(['slack']);

    // 3. Send in Acme's DM: dispatched once and confirmed from the conversation.
    const draft = await page.evaluate(
      (accountId) =>
        window.brief.saveChatDraft({
          target: { source: 'slack', accountId, nativeConversationId: 'D1001', parentId: null, recipients: [] },
          body: 'On my way',
          revision: 0,
        }),
      acme.id,
    );
    await page.evaluate(
      (o) =>
        window.brief.slackSendAction({ action: 'send', draftId: o.id, revision: o.revision, requestId: o.request }),
      { id: draft.id, revision: draft.revision, request: randomUUID() },
    );
    await expect
      .poll(
        async () =>
          (
            await page.evaluate((accountId) => window.brief.slackSendAttempts({ accountId, limit: 10 }), acme.id)
          ).items.map((a) => `${a.state}:${a.error ?? ''}`),
        { timeout: CHECK_MS },
      )
      .toEqual(['acknowledged:']);
    const posts = await running.evaluate(() => ({
      acme: globalThis.__briefBrowserFixture!.slack.posts('T0001').map((p) => p.text),
      other: globalThis.__briefBrowserFixture!.slack.posts('T0002').length,
    }));
    expect(posts).toEqual({ acme: ['On my way'], other: 0 });

    // 4. React in Acme: the user's own reaction, confirmed from the message's reactions.
    const target = (() => {
      const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
      try {
        return db
          .prepare(
            "SELECT record_id id, ts FROM slack_messages WHERE account_id=? AND conversation_id='D1001' AND direction='incoming' ORDER BY ts LIMIT 1",
          )
          .get(acme.id) as { id: string; ts: string };
      } finally {
        db.close();
      }
    })();
    const reacted = await page.evaluate(
      (o) =>
        window.brief.messageReactionAction({
          requestId: o.request,
          recordId: o.id,
          emoji: { slackName: '+1' },
          action: 'add',
        }),
      { id: target.id, request: randomUUID() },
    );
    expect(reacted).toEqual({ ok: true });
    await expect
      .poll(
        () =>
          running.evaluate(
            (_e, ts) => globalThis.__briefBrowserFixture!.slack.reactions('T0001', 'D1001', ts),
            target.ts,
          ),
        { timeout: CHECK_MS },
      )
      .toEqual([{ name: '+1', users: ['U0001'] }]);
    const writes = await running.evaluate(() => globalThis.__briefBrowserFixture!.slack.methodsOf('T0001'));
    for (const method of writes)
      expect([...SLACK_WEB_METHODS, ...SLACK_WRITE_METHODS] as readonly string[]).toContain(method);
    expect(writes.filter((m) => m === 'chat.postMessage')).toHaveLength(1);

    // 5. Disconnect Acme: the dialog says that Slack can still list the session and links to Slack's own page.
    await openSettings(page, 'slack');
    await page.getByTestId(`account-slack-${acme.key}-menu`).click();
    await page.getByTestId(`disconnect-slack-${acme.key}`).click();
    const dialog = page.getByTestId('disconnect-dialog-slack');
    await expect(dialog).toContainText('Brief does not sign you out of Slack.');
    await expect(dialog.getByTestId('browser-provider-page')).toHaveText('Open Slack’s account settings');
    await dialog.getByTestId('confirm-disconnect').click();
    await expect.poll(async () => (await rowOf(page, ACME))?.state, { timeout: CHECK_MS }).not.toBe('connected');
    expect(messages(acme.id)).toBe(7);

    // 6. The other workspace keeps Slack's site data and keeps importing.
    const late = `${Math.floor(Date.now() / 1000)}.000700`;
    await running.evaluate(
      (_e, ts) =>
        globalThis.__briefBrowserFixture!.slack.add('T0002', 'C2001', { ts, user: 'U0010', text: 'Second deploy' }),
      late,
    );
    await expect.poll(() => messages(other.id), { timeout: CHECK_MS }).toBe(2);
    expect((await rowOf(page, OTHER))?.state).toBe('connected');
  } catch (error) {
    console.log(`--- Brief output ---\n${output.join('').split('\n').slice(-80).join('\n')}`);
    throw error;
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
