import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { conversationHref } from '../src/shared/web/chat';
import { openSettings } from './helpers/settings';
import { launchServices } from './helpers/launchServices';

type MessagingApp = Pick<ElectronApplication, 'firstWindow' | 'close' | 'evaluate'> &
  Partial<Pick<ElectronApplication, 'process'>>;
function launchMessaging(profile: string, env: NodeJS.ProcessEnv): Promise<MessagingApp> {
  return process.platform === 'win32'
    ? launchServices(profile, env)
    : electron.launch({ args: ['.', '--user-data-dir=' + profile], env });
}

const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);

function rows<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

function postCount(profile: string): number {
  const root = join(profile, 'slack', 'stores');
  if (!existsSync(root)) return 0;
  return readdirSync(root).reduce((sum, name) => {
    const file = join(root, name, '.fixture-state.json');
    return sum + (existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { posts?: number }).posts ?? 0) : 0);
  }, 0);
}

async function signIn(page: Page, selected: string[] = []): Promise<void> {
  await openSettings(page, 'slack');
  await page.getByTestId('add-slack-workspace').click();
  await page.getByTestId('slack-sign-in-start').click();
  // The picker opens when the user chooses it (show-import-progress D7).
  await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
  await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
  for (const nativeId of selected) await page.getByTestId(`slack-picker-${nativeId}`).check();
  await page.getByTestId('slack-picker-save').click();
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

async function sendText(page: Page, body: string, count: number, profile: string, reply = false): Promise<void> {
  const editor = page.getByRole('region', { name: reply ? 'Reply draft' : 'Message draft', exact: true });
  await editor.getByRole('textbox', { name: reply ? 'Reply message' : 'Message', exact: true }).fill(body);
  await editor.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(count);
}

async function killOwnedApp(app: MessagingApp): Promise<void> {
  let process: ReturnType<ElectronApplication['process']>;
  try {
    if (!app.process) {
      await app.close();
      return;
    }
    process = app.process();
  } catch {
    return;
  }
  if (process.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => process.once('exit', () => resolve()));
  process.kill('SIGKILL');
  await exited;
}

function captureProcessDiagnostics(app: MessagingApp, output: string[]): void {
  const capture = (chunk: Buffer) => {
    output.push(chunk.toString());
    if (output.length > 200) output.splice(0, output.length - 200);
  };
  const child = app.process?.();
  child?.stdout?.on('data', capture);
  child?.stderr?.on('data', capture);
}

function safeDiagnosticLines(output: string[]): string {
  return output
    .join('')
    .split(/\r?\n/)
    .filter((line) => /slack|worker|SQLITE|quit|stop|close|error/i.test(line))
    .slice(-12)
    .map((line) =>
      line
        .replace(/xox[a-z]-[^\s"']+/gi, '[redacted]')
        .replace(/E2E [^\n]+/g, '[fixture text]')
        .slice(0, 220),
    )
    .join(' | ');
}

test('explicit sends preserve workspace, conversation and canonical thread across Slack targets', async () => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-slack-send-e2e-'));
  const sourceDir = mkdtempSync(join(tmpdir(), 'brief-slack-send-source-e2e-'));
  let app: MessagingApp | undefined;
  const output: string[] = [];
  try {
    app = await launchMessaging(profile, {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      SLACRAWL_STUB_NOW: ANCHOR,
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    captureProcessDiagnostics(app, output);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await signIn(page, ['C3ENG']);
    await expect
      .poll(
        () =>
          rows<{ id: string }>(
            profile,
            "SELECT a.account_id id FROM slack_accounts a JOIN source_accounts s ON s.id=a.account_id WHERE s.account_key='slack:T0FIXTURE:U0ME' AND a.first_import_done_at IS NOT NULL",
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    const id = rows<{ id: string }>(
      profile,
      "SELECT id FROM source_accounts WHERE account_key='slack:T0FIXTURE:U0ME'",
    )[0]!.id;
    const targets = [
      { nativeId: 'D1ANA', body: 'E2E DM send' },
      { nativeId: 'G1TRIO', body: 'E2E group DM send' },
      { nativeId: 'C1DESIGN', body: 'E2E public channel send' },
      { nativeId: 'C3ENG', body: 'E2E private channel send' },
      { nativeId: 'C4ANNOUNCE', body: 'E2E unselected channel send' },
    ];
    for (const [index, target] of targets.entries()) {
      await openConversation(page, id, target.nativeId);
      await sendText(page, target.body, index + 1, profile);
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
      ).toEqual([{ team_id: 'T0FIXTURE', self_id: 'U0ME', conversation_id: target.nativeId }]);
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
    expect(
      rows<{ selected: number }>(
        profile,
        "SELECT selected FROM slack_conversations WHERE account_id=? AND conversation_id='C4ANNOUNCE'",
        id,
      )[0]?.selected,
    ).toBe(0);

    await test.step('Reply on an existing Slack reply publishes under the canonical root', async () => {
      const heldReply = rows<{ record_id: string; thread_ts: string }>(
        profile,
        "SELECT record_id,thread_ts FROM slack_messages WHERE account_id=? AND conversation_id='C1DESIGN' AND thread_ts IS NOT NULL AND ts<>thread_ts ORDER BY ts LIMIT 1",
        id,
      )[0]!;
      expect(heldReply).toBeTruthy();
      const parent = rows<{ record_id: string; ts: string }>(
        profile,
        "SELECT record_id,ts FROM slack_messages WHERE account_id=? AND conversation_id='C1DESIGN' AND ts=?",
        id,
        heldReply.thread_ts,
      )[0]!;
      expect(parent).toBeTruthy();
      await openConversation(page, id, 'C1DESIGN', parent.ts);
      const replyRow = page.getByTestId('chat-thread-history').locator(`[data-chat-record="${heldReply.record_id}"]`);
      await expect(replyRow).toBeVisible();
      await replyRow.hover();
      await replyRow.getByRole('button', { name: 'Reply', exact: true }).click();
      await expect(page.getByRole('textbox', { name: 'Reply message' })).toBeFocused();
      expect(new URL(page.url()).hash).toContain(`parent=${encodeURIComponent(parent.ts)}`);
      await sendText(page, 'E2E canonical reply', 6, profile, true);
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
      await expect
        .poll(
          () =>
            rows<{ account_id: string; conversation_id: string; thread_ts: string | null; ts: string }>(
              profile,
              "SELECT account_id,conversation_id,thread_ts,ts FROM slack_messages WHERE account_id=? AND conversation_id='C1DESIGN' AND body='E2E canonical reply'",
              id,
            ),
          { timeout: 30_000 },
        )
        .toEqual([expect.objectContaining({ account_id: id, conversation_id: 'C1DESIGN', thread_ts: parent.ts })]);
      const published = rows<{ ts: string }>(
        profile,
        "SELECT ts FROM slack_messages WHERE account_id=? AND conversation_id='C1DESIGN' AND body='E2E canonical reply'",
        id,
      )[0]!;
      expect(published.ts).not.toBe(parent.ts);
    });

    await openConversation(page, id, 'D1ANA');
    const editor = page.getByRole('textbox', { name: 'Message', exact: true });
    await editor.fill('Hi @An');
    await expect(page.getByRole('listbox', { name: 'Slack people' })).toBeVisible();
    await page.getByRole('option', { name: /Anna Lopez/ }).click();
    await expect(editor).toHaveValue('Hi @Anna Lopez');
    await editor.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 2));
    await page.getByRole('toolbar', { name: 'Slack formatting' }).getByRole('button', { name: 'Bold' }).click();
    await expect(editor).toHaveValue('*Hi* @Anna Lopez');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByLabel('Slack preview')).toContainText('Hi @Anna Lopez');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(7);
    expect(
      rows<{ payload: string }>(profile, "SELECT payload FROM slack_send_attempts WHERE body='*Hi* @Anna Lopez'")[0]
        ?.payload,
    ).toBe('*Hi* <@U1ANA>');

    await expect(page.getByLabel('Slack delivery history')).toContainText('Sent');
    const deliveryClaim = /deliver|receiv|\bread\b|\bseen\b|opened/i;
    expect(await page.getByLabel('Slack delivery history').innerText()).not.toMatch(deliveryClaim);
    expect(await page.locator('.chat-composer__status').innerText()).not.toMatch(deliveryClaim);
    await openConversation(page, id, 'G1TRIO');
    await expect(page.locator('.chat-conversation-header')).toContainText('Group conversation');
    await openConversation(page, id, 'D1ANA');
    await expect(page.locator('.chat-conversation-header')).toContainText('Direct conversation');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('E2E Inbox resumed send');
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.evaluate(() => {
      location.hash = '/inbox/drafts';
    });
    await page
      .getByTestId('inbox-outbox-list')
      .getByTestId('inbox-row')
      .filter({ hasText: 'E2E Inbox resumed send' })
      .click();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('E2E Inbox resumed send');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(8);

    await openConversation(page, id, 'D1ANA');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('E2E draft kept at quit');
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    // Slack's writer takes no files, so its composer offers no attach control (composer-controls).
    await expect(page.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
    expect(postCount(profile)).toBe(8);

    const closing = app.close().then(
      () => true,
      () => false,
    );
    const closed = await Promise.race([
      closing,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 30_000)),
    ]);
    if (!closed) {
      throw new Error(
        `owned Electron app.close exceeded 30s; pid=${app.process?.()?.pid} exitCode=${app.process?.()?.exitCode}; diagnostics=${safeDiagnosticLines(output)}`,
      );
    }
    app = await launchMessaging(profile, {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      SLACRAWL_STUB_ACCOUNT: 'second',
      SLACRAWL_STUB_NOW: ANCHOR,
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    captureProcessDiagnostics(app, output);
    const secondPage = await app.firstWindow();
    await secondPage.waitForFunction(() => !!window.brief);
    await signIn(secondPage);
    await expect
      .poll(
        () =>
          rows<{ id: string }>(
            profile,
            "SELECT a.account_id id FROM slack_accounts a JOIN source_accounts s ON s.id=a.account_id WHERE s.account_key='slack:T0SECOND:U0ME2' AND a.first_import_done_at IS NOT NULL",
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    const secondId = rows<{ id: string }>(
      profile,
      "SELECT id FROM source_accounts WHERE account_key='slack:T0SECOND:U0ME2'",
    )[0]!.id;
    await openConversation(secondPage, secondId, 'D1ANA');
    await sendText(secondPage, 'E2E second workspace send', 9, profile);
    expect(
      rows<{ team_id: string; self_id: string; account_id: string }>(
        profile,
        "SELECT team_id,self_id,account_id FROM slack_send_attempts WHERE body='E2E second workspace send'",
      ),
    ).toEqual([{ team_id: 'T0SECOND', self_id: 'U0ME2', account_id: secondId }]);
  } finally {
    if (app) await killOwnedApp(app);
    rmSync(profile, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
  }
});

// Slack composers offer no attach control (composer-controls). A Slack draft that already holds a file (staged before
// that change) still blocks text Send, so the file is staged here through main's draft file request.
test('a file held by a Slack draft blocks text send without posting, and no attach control is offered', async () => {
  test.setTimeout(90_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-slack-send-file-e2e-'));
  const sourceDir = mkdtempSync(join(tmpdir(), 'brief-slack-send-file-source-e2e-'));
  let app: MessagingApp | undefined;
  const output: string[] = [];
  try {
    app = await launchMessaging(profile, {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      SLACRAWL_STUB_NOW: ANCHOR,
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    captureProcessDiagnostics(app, output);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await signIn(page);
    await expect
      .poll(
        () =>
          rows<{ id: string }>(
            profile,
            "SELECT a.account_id id FROM slack_accounts a JOIN source_accounts s ON s.id=a.account_id WHERE s.account_key='slack:T0FIXTURE:U0ME' AND a.first_import_done_at IS NOT NULL",
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    const accountId = rows<{ id: string }>(
      profile,
      "SELECT id FROM source_accounts WHERE account_key='slack:T0FIXTURE:U0ME'",
    )[0]!.id;
    await openConversation(page, accountId, 'D1ANA');
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('E2E attachment refused');
    const file = join(realpathSync(sourceDir), 'owned-attachment.txt');
    writeFileSync(file, 'Owned fixture bytes\n');
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, file);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await expect(page.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
    const draftId = rows<{ id: string }>(profile, "SELECT id FROM chat_drafts WHERE body='E2E attachment refused'")[0]!
      .id;
    await page.evaluate((id) => window.brief.addChatDraftFiles(id), draftId);
    try {
      await expect(page.locator('.chat-draft-files')).toContainText('Ready', { timeout: 30_000 });
    } catch (error) {
      throw new Error(`attachment staging did not reach Ready; diagnostics=${safeDiagnosticLines(output)}`, {
        cause: error,
      });
    }
    await expect(page.getByText('Remove attached files before sending text to Slack.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    expect(postCount(profile)).toBe(0);
    const close = app.close().then(
      () => true,
      () => false,
    );
    const closed = await Promise.race([
      close,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
    ]);
    expect(
      closed,
      `owned Electron closes after staging an attachment; diagnostics=${safeDiagnosticLines(output)}`,
    ).toBe(true);
  } finally {
    if (app) await killOwnedApp(app);
    rmSync(profile, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
  }
});

/** One owned launch signed in to the default fixture workspace, its first import done. */
async function signedIn(
  profile: string,
  output: string[],
): Promise<{ app: MessagingApp; page: Page; accountId: string }> {
  const app = await launchMessaging(profile, {
    ...process.env,
    BRIEF_SLACK_FIXTURE: '1',
    SLACRAWL_STUB_NOW: ANCHOR,
    BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
  });
  captureProcessDiagnostics(app, output);
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await signIn(page);
  await expect
    .poll(
      () =>
        rows<{ id: string }>(
          profile,
          "SELECT a.account_id id FROM slack_accounts a JOIN source_accounts s ON s.id=a.account_id WHERE s.account_key='slack:T0FIXTURE:U0ME' AND a.first_import_done_at IS NOT NULL",
        ).length,
      { timeout: 60_000 },
    )
    .toBe(1);
  const accountId = rows<{ id: string }>(
    profile,
    "SELECT id FROM source_accounts WHERE account_key='slack:T0FIXTURE:U0ME'",
  )[0]!.id;
  return { app, page, accountId };
}

/** Types `prefix@An`, picks Anna Lopez from the held Slack people and checks the editor text. */
async function mentionAnna(page: Page, textbox: string, prefix: string): Promise<void> {
  const editor = page.getByRole('textbox', { name: textbox, exact: true });
  await editor.fill(`${prefix} @An`);
  await expect(page.getByRole('listbox', { name: 'Slack people' })).toBeVisible();
  await page.getByRole('option', { name: /Anna Lopez/ }).click();
  await expect(editor).toHaveValue(`${prefix} @Anna Lopez`);
}

test('mentions in a channel and a thread serialize natively', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-slack-send-mention-e2e-'));
  let app: MessagingApp | undefined;
  const output: string[] = [];
  try {
    const owned = await signedIn(profile, output);
    app = owned.app;
    const { page, accountId: id } = owned;

    // A channel post: the selected person becomes Slack's native mention, and the preview shows the label.
    await openConversation(page, id, 'C1DESIGN');
    await mentionAnna(page, 'Message', 'Channel');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByLabel('Slack preview')).toContainText('Channel @Anna Lopez');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          rows<{ state: string; published: number }>(
            profile,
            "SELECT state,published FROM slack_send_attempts WHERE body='Channel @Anna Lopez'",
          )[0],
        { timeout: 30_000 },
      )
      .toEqual({ state: 'acknowledged', published: 1 });
    expect(
      rows<{ conversation_id: string; parent_id: string | null; payload: string }>(
        profile,
        "SELECT conversation_id,parent_id,payload FROM slack_send_attempts WHERE body='Channel @Anna Lopez'",
      ),
    ).toEqual([{ conversation_id: 'C1DESIGN', parent_id: null, payload: 'Channel <@U1ANA>' }]);

    // A thread reply: the same native mention, posted under the held original.
    const parent = rows<{ ts: string }>(
      profile,
      "SELECT p.ts FROM slack_messages p WHERE p.account_id=? AND p.conversation_id='C1DESIGN' AND EXISTS (SELECT 1 FROM slack_messages r WHERE r.account_id=p.account_id AND r.conversation_id=p.conversation_id AND r.thread_ts=p.ts AND r.ts<>p.ts) ORDER BY p.ts LIMIT 1",
      id,
    )[0]!;
    expect(parent).toBeTruthy();
    await openConversation(page, id, 'C1DESIGN', parent.ts);
    await mentionAnna(page, 'Reply message', 'Thread');
    const composer = page.getByRole('region', { name: 'Reply draft', exact: true });
    await composer.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(composer.getByLabel('Slack preview')).toContainText('Thread @Anna Lopez');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(2);
    await expect
      .poll(
        () =>
          rows<{ state: string; published: number }>(
            profile,
            "SELECT state,published FROM slack_send_attempts WHERE body='Thread @Anna Lopez'",
          )[0],
        { timeout: 30_000 },
      )
      .toEqual({ state: 'acknowledged', published: 1 });
    const reply = rows<{ conversation_id: string; parent_id: string | null; payload: string; receipt_json: string }>(
      profile,
      "SELECT conversation_id,parent_id,payload,receipt_json FROM slack_send_attempts WHERE body='Thread @Anna Lopez'",
    );
    expect(reply).toHaveLength(1);
    expect(reply[0]).toMatchObject({ conversation_id: 'C1DESIGN', parent_id: parent.ts, payload: 'Thread <@U1ANA>' });
    expect(JSON.parse(reply[0]!.receipt_json) as { threadTs: string | null }).toHaveProperty('threadTs', parent.ts);
    expect(postCount(profile)).toBe(2);
  } finally {
    if (app) await killOwnedApp(app);
    rmSync(profile, { recursive: true, force: true });
  }
});
