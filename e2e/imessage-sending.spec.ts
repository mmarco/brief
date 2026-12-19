import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { conversationHref } from '../src/shared/web/chat';

function rows<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}
/** A staged attachment chip shows its short size once its private copy is ready (messaging-polish D8). */
const READY_SIZE = /\d (?:B|KB|MB|GB)/;
function sends(path: string): Array<{ params: Record<string, unknown> }> {
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as { sends: Array<{ params: Record<string, unknown> }> }).sends
    : [];
}

test('typed SMS needs explicit service, email rejects SMS, and restart does not replay', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-send-'));
  const attachments = join(profile, 'Attachments');
  const state = join(profile, 'native-history.json');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  const anchor = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
  const launch = () =>
    electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: anchor,
        IMSG_STUB_ATTACHMENTS_ROOT: attachments,
        IMSG_STUB_SEND_STATE: state,
      },
    });
  let app: ElectronApplication | undefined;
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    await expect
      .poll(() => rows<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'").length)
      .toBe(1);
    const account = rows<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'")[0]!.id;
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    await page.getByLabel('Source account').selectOption(account);
    await page.getByRole('textbox', { name: 'New Messages address' }).fill('+14155550199');
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await page.getByRole('combobox', { name: 'Messages service' }).selectOption('sms');
    await page.getByRole('button', { name: 'Continue' }).click();
    const body = `Fixture SMS ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-imessage-destination')).toContainText('+14155550199');
    expect(sends(state)).toHaveLength(0);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => sends(state).length, { timeout: 30_000 }).toBe(1);
    expect(sends(state)[0]!.params).toMatchObject({
      to: '+14155550199',
      text: body,
      service: 'sms',
      transport: 'applescript',
    });
    await expect(page.locator('.chat-composer__status')).toContainText(/Accepted by Messages|In message history/);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/inbox/drafts';
    });
    expect(sends(state)).toHaveLength(1);
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    await page.getByLabel('Source account').selectOption(account);
    await page.getByRole('textbox', { name: 'New Messages address' }).fill('fixture@example.com');
    await expect(
      page.getByRole('combobox', { name: 'Messages service' }).locator('option[value="sms"]'),
    ).toHaveAttribute('disabled', '');
    await page.getByRole('combobox', { name: 'Messages service' }).selectOption('imessage');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    expect(sends(state)).toHaveLength(1);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('existing group sends text then a separate file, and a later file-only revision', async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-group-send-'));
  const attachments = join(profile, 'Attachments');
  const state = join(profile, 'native-history.json');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: String(Date.now()),
        IMSG_STUB_ATTACHMENTS_ROOT: attachments,
        IMSG_STUB_SEND_STATE: state,
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    await expect
      .poll(
        () =>
          rows<{ chat_guid: string }>(profile, "SELECT chat_guid FROM imessage_chats WHERE display_name='Family'")
            .length,
        { timeout: 30_000 },
      )
      .toBe(1);
    const account = rows<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'")[0]!.id;
    const guid = rows<{ chat_guid: string }>(
      profile,
      "SELECT chat_guid FROM imessage_chats WHERE display_name='Family'",
    )[0]!.chat_guid;
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'imessage', accountId: account, nativeConversationId: guid }),
    );
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    const file = join(realpathSync(profile), 'separate.txt');
    writeFileSync(file, 'Test-owned attachment\n');
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, file);
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(page.locator('.chat-draft-files')).toContainText(READY_SIZE, { timeout: 30_000 });
    const body = `Family fixture ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.locator('.chat-draft-files')).toContainText('separate.txt');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => sends(state).length, { timeout: 30_000 }).toBe(2);
    expect(sends(state).map(({ params }) => ('text' in params ? 'text' : 'file'))).toEqual(['text', 'file']);
    expect(sends(state).map(({ params }) => params.chat_guid)).toEqual([guid, guid]);
    expect(
      rows<{ kind: string }>(profile, 'SELECT kind FROM imessage_send_parts ORDER BY part_index').map(
        (row) => row.kind,
      ),
    ).toEqual(['text', 'file']);
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
    await expect(page.locator('.chat-draft-files')).toHaveCount(0);
    // The conversation shows the sent text at once: the send itself, or the imported message once it arrives.
    await expect(page.getByTestId('chat-history')).toContainText(body, { timeout: 30_000 });
    const secondFile = join(realpathSync(profile), 'file-only.txt');
    writeFileSync(secondFile, 'Second test-owned attachment\n');
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, secondFile);
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(page.locator('.chat-draft-files')).toContainText(READY_SIZE, { timeout: 30_000 });
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
    await expect(page.locator('.chat-draft-files')).toContainText('file-only.txt');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => sends(state).length, { timeout: 30_000 }).toBe(3);
    expect(sends(state)[2]!.params).toMatchObject({ chat_guid: guid, service: 'imessage' });
    expect('file' in sends(state)[2]!.params).toBe(true);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// Native Messages acquisition and the AppleScript send transport require macOS.
// Shared journal and source contracts remain in the Windows unit selection.
test.skip(process.platform !== 'darwin', 'Native Apple Messages sending requires macOS');
