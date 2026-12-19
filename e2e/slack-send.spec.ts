/**
 * Slack text sends on the browser path with fixture pages (add-browser-session-sources task 17.5): each send goes to
 * the fixture Slack web client of its own workspace (e2e/helpers/slackBrowserFixture.ts), and the spec counts the posts
 * that reached the fixture.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { conversationHref } from '../src/shared/web/chat';
import {
  SLACK_ACME,
  SLACK_OTHER,
  chooseSlackConversations,
  connectSlackFixture,
  slackFixture,
  launchSlackFixture,
  slackAccountId,
  type SlackFixtureWho,
} from './helpers/slackBrowserFixture';

const CHECK_MS = 120_000;

function rows<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

/** The posts that reached the fixture Slack of `team`. */
const postCount = async (app: ElectronApplication, team = 'T0001'): Promise<number> =>
  (await slackFixture(app).posts(team)).length;

/** Connects `who`, saves its picker with `selected`, and waits for its first import. Returns the account id. */
async function signIn(
  app: ElectronApplication,
  page: Page,
  profile: string,
  who: SlackFixtureWho,
  selected: string[],
): Promise<string> {
  await connectSlackFixture(app, page, profile, who);
  const id = slackAccountId(profile, who);
  await chooseSlackConversations(page, id, selected);
  await expect
    .poll(
      () =>
        rows<{ id: string }>(
          profile,
          'SELECT account_id id FROM slack_accounts WHERE account_id=? AND first_import_done_at IS NOT NULL',
          id,
        ).length,
      { timeout: CHECK_MS },
    )
    .toBe(1);
  return id;
}

async function openConversation(
  page: Page,
  accountId: string,
  nativeConversationId: string,
  parentId?: string,
): Promise<void> {
  await page.evaluate(
    (href) => {
      location.hash = href;
    },
    conversationHref({ source: 'slack', accountId, nativeConversationId }, undefined, parentId),
  );
  await expect(page.getByRole('textbox', { name: parentId ? 'Reply message' : 'Message', exact: true })).toBeVisible();
}

async function sendText(
  app: ElectronApplication,
  page: Page,
  body: string,
  count: number,
  reply = false,
  team = 'T0001',
): Promise<void> {
  const editor = page.getByRole('region', { name: reply ? 'Reply draft' : 'Message draft', exact: true });
  const field = editor.getByRole('textbox', { name: reply ? 'Reply message' : 'Message', exact: true });
  await field.fill(body);
  // A fixture post may complete before the next Playwright poll. Sample the actual busy frame.
  const progress = await field.evaluateHandle((node) => {
    const composer = node.closest('.chat-composer')!;
    const start = node.getBoundingClientRect().top;
    const sample = { start, sending: null as number | null, inline: false };
    const observer = new MutationObserver(() => {
      if (!composer.querySelector('.chat-send[aria-busy="true"]')) return;
      sample.sending = node.getBoundingClientRect().top;
      sample.inline = !!composer.querySelector('.chat-composer__actions [role=status][data-sending]');
      observer.disconnect();
    });
    observer.observe(composer, { attributes: true, subtree: true, attributeFilter: ['aria-busy'] });
    return sample;
  });
  await editor.getByRole('button', { name: 'Send', exact: true }).click();
  const sample = await progress.jsonValue();
  await progress.dispose();
  expect(sample.inline).toBe(true);
  expect(sample.sending).toBe(sample.start);
  await expect.poll(() => postCount(app, team), { timeout: 30_000 }).toBe(count);
  if (!reply && team === 'T0001' && count === 1) {
    await expect(editor.locator('.chat-composer__status')).toHaveText('Sent', { timeout: 30000 });
    await expect(editor.locator('.chat-send-status')).toHaveCount(0);
    expect((await field.boundingBox())?.y).toBe(sample.start);
  }
}

test('explicit sends preserve workspace, conversation and canonical thread across Slack targets', async () => {
  test.setTimeout(300_000);
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'brief-slack-send-e2e-')));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchSlackFixture(profile);
    app = launched.app;
    const page = launched.page;
    // No channel is chosen yet: #general is a channel the user is in that Brief does not import.
    const id = await signIn(app, page, profile, SLACK_ACME, []);
    const targets = [
      { nativeId: 'D1001', body: 'E2E DM send' },
      { nativeId: 'C1001', body: 'E2E unselected channel send' },
    ];
    for (const [index, target] of targets.entries()) {
      await openConversation(page, id, target.nativeId);
      await sendText(app, page, target.body, index + 1);
      await expect
        .poll(
          () =>
            rows<{ state: string }>(
              profile,
              'SELECT state FROM slack_send_attempts WHERE account_id=? AND conversation_id=? AND body=?',
              id,
              target.nativeId,
              target.body,
            )[0]?.state,
          { timeout: 30_000 },
        )
        .toBe('acknowledged');
      expect(
        rows<{ team_id: string; self_id: string; conversation_id: string }>(
          profile,
          'SELECT team_id,self_id,conversation_id FROM slack_send_attempts WHERE body=?',
          target.body,
        ),
      ).toEqual([{ team_id: 'T0001', self_id: 'U0001', conversation_id: target.nativeId }]);
      await expect
        .poll(
          () =>
            rows<{ n: number }>(
              profile,
              'SELECT count(*) n FROM slack_messages WHERE account_id=? AND conversation_id=? AND body=?',
              id,
              target.nativeId,
              target.body,
            )[0]?.n,
          { timeout: 30_000 },
        )
        .toBe(1);
    }
    // Each post went to its own conversation.
    expect(
      (await slackFixture(app).apiCalls()).filter((c) => c.method === 'chat.postMessage').map((c) => c.channel),
    ).toEqual(['D1001', 'C1001']);
    expect(
      rows<{ selected: number }>(
        profile,
        "SELECT selected FROM slack_conversations WHERE account_id=? AND conversation_id='C1001'",
        id,
      )[0]?.selected,
    ).toBe(0);
    // Now #general is chosen: its history, with its thread, imports.
    await chooseSlackConversations(page, id, ['C1001']);
    await expect
      .poll(
        () =>
          rows<{ n: number }>(
            profile,
            "SELECT count(*) n FROM slack_messages WHERE account_id=? AND conversation_id='C1001' AND thread_ts IS NOT NULL AND ts<>thread_ts",
            id,
          )[0]?.n,
        { timeout: CHECK_MS },
      )
      .toBeGreaterThan(0);

    await test.step('A reply in a thread publishes under the canonical root', async () => {
      const heldReply = rows<{ record_id: string; thread_ts: string }>(
        profile,
        "SELECT record_id,thread_ts FROM slack_messages WHERE account_id=? AND conversation_id='C1001' AND thread_ts IS NOT NULL AND ts<>thread_ts ORDER BY ts LIMIT 1",
        id,
      )[0]!;
      expect(heldReply).toBeTruthy();
      const parent = rows<{ record_id: string; ts: string }>(
        profile,
        "SELECT record_id,ts FROM slack_messages WHERE account_id=? AND conversation_id='C1001' AND ts=?",
        id,
        heldReply.thread_ts,
      )[0]!;
      expect(parent).toBeTruthy();
      await openConversation(page, id, 'C1001', parent.ts);
      await expect(
        page.getByTestId('chat-thread-history').locator(`[data-chat-record="${heldReply.record_id}"]`),
      ).toBeVisible();
      expect(new URL(page.url()).hash).toContain(`parent=${encodeURIComponent(parent.ts)}`);
      await sendText(app!, page, 'E2E canonical reply', 3, true);
      await expect
        .poll(
          () =>
            rows<{ state: string; published: number }>(
              profile,
              "SELECT state,published FROM slack_send_attempts WHERE body='E2E canonical reply'",
            )[0],
          { timeout: 30_000 },
        )
        .toEqual({ state: 'acknowledged', published: 1 });
      const attempt = rows<{ parent_id: string | null; receipt_json: string | null }>(
        profile,
        "SELECT parent_id,receipt_json FROM slack_send_attempts WHERE body='E2E canonical reply'",
      )[0]!;
      expect(attempt.parent_id).toBe(parent.ts);
      expect(JSON.parse(attempt.receipt_json!) as { threadTs: string | null }).toHaveProperty('threadTs', parent.ts);
      expect((await slackFixture(app!).posts('T0001')).at(-1)?.thread_ts).toBe(parent.ts);
      await expect
        .poll(
          () =>
            rows<{ account_id: string; conversation_id: string; thread_ts: string | null; ts: string }>(
              profile,
              "SELECT account_id,conversation_id,thread_ts,ts FROM slack_messages WHERE account_id=? AND conversation_id='C1001' AND body='E2E canonical reply'",
              id,
            ),
          { timeout: 30_000 },
        )
        .toEqual([expect.objectContaining({ account_id: id, conversation_id: 'C1001', thread_ts: parent.ts })]);
    });

    // A mention becomes Slack's native mention; formatting and the preview stay Slack's.
    await openConversation(page, id, 'D1001');
    const editor = page.getByRole('textbox', { name: 'Message', exact: true });
    await editor.fill('Hi @An');
    await expect(page.getByRole('listbox', { name: 'Slack people' })).toBeVisible();
    await page.getByRole('option', { name: /Ana Costa/ }).click();
    await expect(editor).toHaveText('Hi @Ana Costa');
    await editor.evaluate((element) => {
      const text = element.firstChild!.firstChild!;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 2);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    await page.getByRole('toolbar', { name: 'Slack formatting' }).getByRole('button', { name: 'Bold' }).click();
    await expect(editor).toHaveText('Hi @Ana Costa');
    await expect(page.locator('.chat-composer textarea')).toHaveValue('*Hi* @Ana Costa');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByLabel('Slack preview')).toContainText('Hi @Ana Costa');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(4);
    expect(
      rows<{ payload: string }>(profile, "SELECT payload FROM slack_send_attempts WHERE body='*Hi* @Ana Costa'")[0]
        ?.payload,
    ).toBe('*Hi* <@U0002>');
    expect((await slackFixture(app).posts('T0001')).at(-1)?.text).toBe('*Hi* <@U0002>');

    await expect(page.locator('.chat-composer__status')).toHaveText('Sent');
    const deliveryClaim = /deliver|receiv|\bread\b|\bseen\b|opened/i;
    await expect(page.getByLabel('Slack delivery history')).toHaveCount(0);
    expect(await page.locator('.chat-composer__status').innerText()).not.toMatch(deliveryClaim);
    await expect(page.locator('.chat-conversation-header')).toContainText('Direct conversation');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('E2E Inbox resumed send');
    await expect(page.getByLabel('Slack delivery history')).toHaveCount(0);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.evaluate(() => {
      location.hash = '/inbox/drafts';
    });
    await page
      .getByTestId('inbox-outbox-list')
      .getByTestId('inbox-row')
      .filter({ hasText: 'E2E Inbox resumed send' })
      .click();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveText('E2E Inbox resumed send');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(5);

    await openConversation(page, id, 'D1001');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('E2E draft kept');
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    // Slack's writer takes no files, so its composer offers no attach control (composer-controls).
    await expect(page.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
    expect(await postCount(app)).toBe(5);

    // A second workspace beside the first: its send goes to its own workspace only.
    const secondId = await signIn(app, page, profile, SLACK_OTHER, ['C2001']);
    await openConversation(page, secondId, 'C2001');
    await sendText(app, page, 'E2E second workspace send', 1, false, 'T0002');
    expect(
      rows<{ team_id: string; self_id: string; account_id: string }>(
        profile,
        "SELECT team_id,self_id,account_id FROM slack_send_attempts WHERE body='E2E second workspace send'",
      ),
    ).toEqual([{ team_id: 'T0002', self_id: 'U0009', account_id: secondId }]);
    expect(await postCount(app)).toBe(5);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// Slack composers offer no attach control (composer-controls). A Slack draft that already holds a file (staged before
// that change) still blocks text Send, so the file is staged here through main's draft file request.
test('a file held by a Slack draft blocks text send without posting, and no attach control is offered', async () => {
  test.setTimeout(180_000);
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'brief-slack-send-file-e2e-')));
  const sourceDir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-slack-send-file-source-e2e-')));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchSlackFixture(profile);
    app = launched.app;
    const page = launched.page;
    const accountId = await signIn(app, page, profile, SLACK_ACME, []);
    await openConversation(page, accountId, 'D1001');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('E2E attachment refused');
    const file = join(sourceDir, 'owned-attachment.txt');
    writeFileSync(file, 'Owned fixture bytes\n');
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, file);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
    const draftId = rows<{ id: string }>(profile, "SELECT id FROM chat_drafts WHERE body='E2E attachment refused'")[0]!
      .id;
    await page.evaluate((id) => window.brief.addChatDraftFiles(id), draftId);
    // A ready chip shows the file's short size, such as "27 B" (messaging-polish D8).
    await expect(page.locator('.chat-draft-files')).toContainText(/\d (?:B|KB|MB|GB)/, { timeout: 30_000 });
    await expect(page.getByText('Remove attached files before sending text to Slack.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    expect(await postCount(app)).toBe(0);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
  }
});

test('mentions in a channel and a thread serialize natively', async () => {
  test.setTimeout(180_000);
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'brief-slack-send-mention-e2e-')));
  let app: ElectronApplication | undefined;
  /** Types `prefix @An`, picks Ana Costa from the held Slack people and checks the editor text. */
  const mentionAna = async (page: Page, textbox: string, prefix: string): Promise<void> => {
    const editor = page.getByRole('textbox', { name: textbox, exact: true });
    await editor.fill(`${prefix} @An`);
    await expect(page.getByRole('listbox', { name: 'Slack people' })).toBeVisible();
    await page.getByRole('option', { name: /Ana Costa/ }).click();
    await expect(editor).toHaveText(`${prefix} @Ana Costa`);
  };
  try {
    const launched = await launchSlackFixture(profile);
    app = launched.app;
    const page = launched.page;
    const id = await signIn(app, page, profile, SLACK_ACME, ['C1001']);

    // A channel post: the selected person becomes Slack's native mention, and the preview shows the label.
    await openConversation(page, id, 'C1001');
    await mentionAna(page, 'Message', 'Channel');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByLabel('Slack preview')).toContainText('Channel @Ana Costa');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          rows<{ state: string; published: number }>(
            profile,
            "SELECT state,published FROM slack_send_attempts WHERE body='Channel @Ana Costa'",
          )[0],
        { timeout: 30_000 },
      )
      .toEqual({ state: 'acknowledged', published: 1 });
    expect(
      rows<{ conversation_id: string; parent_id: string | null; payload: string }>(
        profile,
        "SELECT conversation_id,parent_id,payload FROM slack_send_attempts WHERE body='Channel @Ana Costa'",
      ),
    ).toEqual([{ conversation_id: 'C1001', parent_id: null, payload: 'Channel <@U0002>' }]);

    // A thread reply: the same native mention, posted under the held original.
    const parent = rows<{ ts: string }>(
      profile,
      "SELECT p.ts FROM slack_messages p WHERE p.account_id=? AND p.conversation_id='C1001' AND EXISTS (SELECT 1 FROM slack_messages r WHERE r.account_id=p.account_id AND r.conversation_id=p.conversation_id AND r.thread_ts=p.ts AND r.ts<>p.ts) ORDER BY p.ts LIMIT 1",
      id,
    )[0]!;
    expect(parent).toBeTruthy();
    await openConversation(page, id, 'C1001', parent.ts);
    await mentionAna(page, 'Reply message', 'Thread');
    const composer = page.getByRole('region', { name: 'Reply draft', exact: true });
    await composer.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(composer.getByLabel('Slack preview')).toContainText('Thread @Ana Costa');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(2);
    await expect
      .poll(
        () =>
          rows<{ state: string; published: number }>(
            profile,
            "SELECT state,published FROM slack_send_attempts WHERE body='Thread @Ana Costa'",
          )[0],
        { timeout: 30_000 },
      )
      .toEqual({ state: 'acknowledged', published: 1 });
    const reply = rows<{ conversation_id: string; parent_id: string | null; payload: string; receipt_json: string }>(
      profile,
      "SELECT conversation_id,parent_id,payload,receipt_json FROM slack_send_attempts WHERE body='Thread @Ana Costa'",
    );
    expect(reply).toHaveLength(1);
    expect(reply[0]).toMatchObject({ conversation_id: 'C1001', parent_id: parent.ts, payload: 'Thread <@U0002>' });
    expect(JSON.parse(reply[0]!.receipt_json) as { threadTs: string | null }).toHaveProperty('threadTs', parent.ts);
    expect(await postCount(app)).toBe(2);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
