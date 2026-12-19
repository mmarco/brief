import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { conversationHref } from '../src/shared/web/chat';

function one<T>(profile: string, sql: string, ...args: unknown[]): T | undefined {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).get(...args) as T | undefined;
  } finally {
    db.close();
  }
}
function all<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}
function sentParams(path: string): Array<Record<string, unknown>> {
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as { sends: Array<{ params: Record<string, unknown> }> }).sends.map(
        (entry) => entry.params,
      )
    : [];
}
/** The recording Messages launcher's lines (complete-uat-ws08-compose-sending D8). */
function handoffs(profile: string): Array<{ kind: string; at: number }> {
  const path = join(profile, 'fixture-messages-handoffs.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { kind: string; at: number })
    : [];
}
/** A staged attachment chip shows its short size once its private copy is ready (messaging-polish D8). */
const READY_SIZE = /\d (?:B|KB|MB|GB)/;
/** The state of each sent part, on New message or a reopened draft while the conversation is unknown (D4, D5). */
const SENT_STATE = { name: 'Sent message state' } as const;
async function filesReady(page: Page, names: string[]): Promise<void> {
  for (const name of names)
    await expect(page.locator('.chat-draft-file').filter({ hasText: name })).toContainText(READY_SIZE, {
      timeout: 30_000,
    });
}
function sends(path: string): number {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { sends: unknown[] }).sends.length : 0;
}
async function startDraft(page: Page, profile: string): Promise<string> {
  await page.waitForFunction(() => !!window.brief);
  if (!one(profile, "SELECT id FROM source_accounts WHERE source='imessage'"))
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
  await expect
    .poll(() => one<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'")?.id)
    .toBeTruthy();
  const account = one<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'")!.id;
  await page.evaluate(() => {
    location.hash = '/chat/new';
  });
  await page.getByLabel('Source account').selectOption(account);
  await page.getByRole('textbox', { name: 'New Messages address' }).fill('+14155550198');
  await page.getByRole('combobox', { name: 'Messages service' }).selectOption('imessage');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  return account;
}

for (const scenario of ['send-before-dispatch-fail', 'send-post-native-exit', 'send-malformed-reply'] as const)
  test(`${scenario}: restart keeps the journal and never silently replays`, async () => {
    test.setTimeout(150_000);
    const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-recovery-'));
    const attachments = join(profile, 'Attachments');
    const state = join(profile, 'native-history.json');
    cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
    const anchor = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
    const launch = (fault?: string) =>
      electron.launch({
        args: ['.', `--user-data-dir=${profile}`],
        env: {
          ...process.env,
          BRIEF_IMESSAGE_FIXTURE: '1',
          IMSG_STUB_NOW: anchor,
          IMSG_STUB_ATTACHMENTS_ROOT: attachments,
          IMSG_STUB_SEND_STATE: state,
          ...(fault ? { IMSG_STUB_SCENARIO: fault } : {}),
        },
      });
    let app: ElectronApplication | undefined;
    try {
      app = await launch(scenario);
      let page = await app.firstWindow();
      await startDraft(page, profile);
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Recovery fixture ${Date.now()}`);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect
        .poll(() => one<{ state: string }>(profile, 'SELECT state FROM imessage_send_parts LIMIT 1')?.state, {
          timeout: 30_000,
        })
        .toBe('uncertain');
      expect(sends(state)).toBe(scenario === 'send-before-dispatch-fail' ? 0 : 1);
      const draft = one<{ draft_id: string }>(profile, 'SELECT draft_id FROM imessage_send_batches LIMIT 1')!.draft_id;
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await page.evaluate((id) => {
        location.hash = `/chat/draft/${id}`;
      }, draft);
      await expect(page.getByRole('region', SENT_STATE)).toBeVisible();
      expect(sends(state)).toBe(scenario === 'send-before-dispatch-fail' ? 0 : 1);
      if (scenario === 'send-before-dispatch-fail') {
        await page.getByRole('button', { name: 'Send again…' }).click();
        await expect(page.getByRole('alertdialog', { name: 'Confirm duplicate risk' })).toContainText(
          'could create a duplicate',
        );
        expect(sends(state)).toBe(0);
        await page.getByRole('button', { name: 'Send again despite duplicate risk' }).click();
        await expect.poll(() => sends(state), { timeout: 30_000 }).toBe(1);
      } else {
        const uncertain = page.getByRole('button', { name: 'Send again…' });
        if (await uncertain.isVisible()) {
          await uncertain.click();
          await expect(page.getByRole('alertdialog', { name: 'Confirm duplicate risk' })).toContainText(
            'could create a duplicate',
          );
          await page.getByRole('button', { name: 'Keep checking' }).click();
          expect(sends(state)).toBe(1);
        }
      }
    } finally {
      await app?.close();
      rmSync(profile, { recursive: true, force: true });
    }
  });

for (const retention of ['keep', 'delete'] as const)
  test(`${retention}: disconnect quiesces an in-flight native send without replay or orphaned private files`, async () => {
    test.setTimeout(150_000);
    const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-retention-'));
    const attachments = join(profile, 'Attachments');
    const state = join(profile, 'native-history.json');
    cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
    const anchor = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
    const launch = (hold: boolean) =>
      electron.launch({
        args: ['.', `--user-data-dir=${profile}`],
        env: {
          ...process.env,
          BRIEF_IMESSAGE_FIXTURE: '1',
          IMSG_STUB_NOW: anchor,
          IMSG_STUB_ATTACHMENTS_ROOT: attachments,
          IMSG_STUB_SEND_STATE: state,
          ...(hold ? { IMSG_STUB_SCENARIO: 'send-post-native-hold' } : {}),
        },
      });
    let app: ElectronApplication | undefined;
    try {
      app = await launch(true);
      let page = await app.firstWindow();
      const account = await startDraft(page, profile);
      const file = join(realpathSync(profile), 'held-file.txt');
      writeFileSync(file, 'Private staged bytes\n');
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, file);
      await page.getByRole('button', { name: 'Attach files', exact: true }).click();
      await expect(page.locator('.chat-draft-files')).toContainText(READY_SIZE, { timeout: 30_000 });
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Held fixture ${Date.now()}`);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      // This state file is written by the stub only after the native operation ran.
      await expect.poll(() => sends(state), { timeout: 30_000 }).toBe(1);
      const privatePath = one<{ relative_path: string }>(
        profile,
        'SELECT relative_path FROM chat_draft_files LIMIT 1',
      )!.relative_path;
      expect(existsSync(join(profile, 'chat-draft-files', privatePath))).toBe(true);
      const disconnected = await page.evaluate(
        ({ accountId, mode }) => window.brief.disconnectConnector('imessage', { retention: mode, accountId }),
        { accountId: account, mode: retention },
      );
      expect(disconnected.status).toBe('not-connected');
      await app.close();
      app = await launch(false);
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      expect(sends(state)).toBe(1);
      if (retention === 'keep') {
        expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_batches')!.n).toBe(1);
        expect(
          one<{ state: string }>(profile, 'SELECT state FROM imessage_send_parts ORDER BY part_index LIMIT 1')?.state,
        ).toBe('uncertain');
      } else {
        expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_batches')!.n).toBe(0);
        expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_file_leases')!.n).toBe(0);
        expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chat_draft_files')!.n).toBe(0);
        expect(
          one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_messages WHERE account_id=?', account)?.n ?? 0,
        ).toBe(0);
        expect(existsSync(join(profile, 'chat-draft-files', privatePath))).toBe(false);
      }
    } finally {
      await app?.close();
      rmSync(profile, { recursive: true, force: true });
    }
  });

function fixtureLaunch(profile: string, extra: Record<string, string> = {}): Promise<ElectronApplication> {
  const attachments = join(profile, 'Attachments');
  if (!existsSync(attachments)) cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  return electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    env: {
      ...process.env,
      BRIEF_IMESSAGE_FIXTURE: '1',
      IMSG_STUB_NOW: String(Math.floor(Date.now() / 86_400_000) * 86_400_000),
      IMSG_STUB_ATTACHMENTS_ROOT: attachments,
      IMSG_STUB_SEND_STATE: join(profile, 'native-history.json'),
      ...extra,
    },
  });
}

// Value: protects=REV-05 (M02-a): Send remaining after a mixed outcome dispatches only the never-attempted part, never
// the accepted or the uncertain one; fails_when=Send remaining repeats an accepted or uncertain part, or skips the
// untouched one; why_new=complete-uat-ws08-compose-sending D8 (IMSG_STUB_SEND_SEQUENCE)
test('mixed batch: Send remaining dispatches only the untouched photo', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-mixed-'));
  const state = join(profile, 'native-history.json');
  let app: ElectronApplication | undefined;
  try {
    app = await fixtureLaunch(profile, { IMSG_STUB_SEND_SEQUENCE: 'accept,post-native-exit' });
    const page = await app.firstWindow();
    await startDraft(page, profile);
    const notes = join(realpathSync(profile), 'notes.txt');
    const photo = join(realpathSync(profile), 'photo.jpg');
    writeFileSync(notes, 'Mixed batch notes\n');
    cpSync(resolve('seeds/imsg-fixture/attachments/aa/01/FX-ATT-1/photo.jpg'), photo);
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
      },
      [notes, photo],
    );
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await filesReady(page, ['notes.txt', 'photo.jpg']);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Mixed fixture ${Date.now()}`);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const parts = (): string[] =>
      all<{ kind: string; state: string }>(
        profile,
        'SELECT kind,state FROM imessage_send_parts ORDER BY part_index',
      ).map((part) => `${part.kind}:${part.state}`);
    // accept for the text, post-native-exit for the first file; the batch stops, so the photo is never attempted.
    await expect
      .poll(parts, { timeout: 30_000 })
      .toEqual([expect.stringMatching(/^text:(accepted|observed)$/), 'file:uncertain', 'file:prepared']);
    await expect
      .poll(
        () =>
          one<{ n: number }>(profile, "SELECT COUNT(*) n FROM imessage_send_authorizations WHERE state='prepared'")!.n,
      )
      .toBe(0);
    expect(sends(state)).toBe(2);
    const draft = one<{ draft_id: string }>(profile, 'SELECT draft_id FROM imessage_send_batches LIMIT 1')!.draft_id;
    await page.evaluate((id) => {
      location.hash = `/chat/draft/${id}`;
    }, draft);
    const status = page.getByRole('region', SENT_STATE);
    // The photo never left Brief: it waits behind Send remaining, under the last part that did.
    await expect(status).toContainText('notes.txt · Not confirmed by Messages');
    await expect(status).not.toContainText('photo.jpg');
    await status.getByRole('button', { name: 'Send remaining', exact: true }).click();
    await expect.poll(() => sends(state), { timeout: 30_000 }).toBe(3);
    // The sequence's last outcome repeats, so the photo ends uncertain too; only it was sent.
    await expect
      .poll(parts, { timeout: 30_000 })
      .toEqual([expect.stringMatching(/^text:(accepted|observed)$/), 'file:uncertain', 'file:uncertain']);
    await expect(status).toContainText('photo.jpg · Not confirmed by Messages');
    const params = sentParams(state);
    expect(params.map((sent) => ('text' in sent ? 'text' : 'file'))).toEqual(['text', 'file', 'file']);
    expect(params[2]!.file).not.toBe(params[1]!.file);
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_parts')!.n).toBe(3);
    await expect(status.getByRole('button', { name: 'Send remaining', exact: true })).toHaveCount(0);
    expect(sends(state)).toBe(3);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// Value: protects=M03-e: a Messages Automation denial on the first explicit Send shows Not sent with the System
// Settings recovery, keeps later parts unsent and offers no duplicate-risk action, and a later grant (here a relaunch
// whose next helper call is accepted) sends nothing until Send remaining; fails_when=the denial reads Delivery
// uncertain, offers Send again, opens System Settings by itself, or anything is sent before Send remaining;
// why_new=complete-uat-ws08-compose-sending D6 (IMSG_STUB_SEND_SEQUENCE=automation-denied,accept)
test('send-automation-denied: Not sent with recovery; granting nothing sends until Send remaining', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-denied-'));
  const state = join(profile, 'native-history.json');
  const sequence = { IMSG_STUB_SEND_SEQUENCE: 'automation-denied,accept' };
  let app: ElectronApplication | undefined;
  try {
    app = await fixtureLaunch(profile, sequence);
    let page = await app.firstWindow();
    await startDraft(page, profile);
    const notes = join(realpathSync(profile), 'notes.txt');
    writeFileSync(notes, 'Denied batch notes\n');
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, notes);
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await filesReady(page, ['notes.txt']);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Denied fixture ${Date.now()}`);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const parts = (): string[] =>
      all<{ kind: string; state: string; error_code: string | null }>(
        profile,
        'SELECT kind,state,error_code FROM imessage_send_parts ORDER BY part_index,created_at',
      ).map((part) => `${part.kind}:${part.state}${part.error_code ? `:${part.error_code}` : ''}`);
    // The text is refused before Messages ran it; the batch stops, so the file is never attempted.
    await expect
      .poll(parts, { timeout: 30_000 })
      .toEqual(['text:failed-before-dispatch:imessage-automation-denied', 'file:prepared']);
    expect(sends(state)).toBe(0);
    const draft = one<{ draft_id: string }>(profile, 'SELECT draft_id FROM imessage_send_batches LIMIT 1')!.draft_id;
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chat_drafts WHERE id=?', draft)!.n).toBe(1);
    const openStatus = async (): Promise<Locator> => {
      await page.evaluate((id) => {
        location.hash = `/chat/draft/${id}`;
      }, draft);
      const status = page.getByRole('region', SENT_STATE);
      await expect(status).toContainText('Text · Not sent', { timeout: 30_000 });
      return status;
    };
    let status = await openStatus();
    // The copy names the running app as System Settings lists it: here the stock Electron bundle the spec launches.
    const bundle = basename(resolve(await app.evaluate(() => process.execPath), '..', '..', '..'));
    const appName = bundle.endsWith('.app') ? bundle.slice(0, -'.app'.length) : 'Brief';
    await expect(status).toContainText(
      `Messages didn't allow Brief to send. Allow ${appName} under System Settings › Privacy & Security › Automation › Messages, then choose Send remaining.`,
    );
    // The file never left Brief: it waits behind Send remaining.
    await expect(status).not.toContainText('notes.txt');
    await expect(status.getByRole('button', { name: 'Send remaining', exact: true })).toBeEnabled();
    await expect(status).not.toContainText('Not confirmed');
    await expect(status.getByRole('button', { name: 'Send again…' })).toHaveCount(0);
    await expect(status.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await expect(page.getByRole('alertdialog', { name: 'Confirm duplicate risk' })).toHaveCount(0);
    // The recovery opens System Settings only through main's openExternal; the test records it instead.
    await app.evaluate(({ shell }) => {
      (globalThis as { __openedUrls?: string[] }).__openedUrls = [];
      shell.openExternal = async (url) => {
        (globalThis as { __openedUrls?: string[] }).__openedUrls!.push(url);
      };
    });
    await status.getByRole('button', { name: 'Open System Settings', exact: true }).click();
    await expect
      .poll(() => app!.evaluate(() => (globalThis as { __openedUrls?: string[] }).__openedUrls))
      .toEqual(['x-apple.systempreferences:com.apple.preference.security?Privacy_Automation']);
    expect(sends(state)).toBe(0);
    // Access is granted (the next helper call is accepted) and Brief relaunches: nothing is replayed.
    await app.close();
    app = await fixtureLaunch(profile, sequence);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    status = await openStatus();
    await expect(status).not.toContainText('notes.txt');
    // A wrong startup repair or replay would land shortly after launch: give it a bounded window before asserting.
    await page.waitForTimeout(3_000);
    expect(sends(state)).toBe(0);
    expect(parts()).toEqual(['text:failed-before-dispatch:imessage-automation-denied', 'file:prepared']);
    await expect(status.getByRole('button', { name: 'Send again…' })).toHaveCount(0);
    await status.getByRole('button', { name: 'Send remaining', exact: true }).click();
    await expect.poll(() => sends(state), { timeout: 30_000 }).toBe(2);
    expect(sentParams(state).map((sent) => ('text' in sent ? 'text' : 'file'))).toEqual(['text', 'file']);
    await expect(status.getByRole('button', { name: 'Send remaining', exact: true })).toHaveCount(0);
    expect(sends(state)).toBe(2);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// Value: protects=the D8 rule that a fixture run never opens Messages and a handoff never sends: Reply in Messages and
// a new group each record exactly one {kind, at} line; fails_when=a handoff launches Messages, records nothing or twice,
// or dispatches a send; why_new=complete-uat-ws08-compose-sending D8 (recording Messages launcher)
test('Reply in Messages and new group handoffs record one handoff and send nothing', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-handoff-'));
  const state = join(profile, 'native-history.json');
  const anna = 'iMessage;-;+14155551234';
  let app: ElectronApplication | undefined;
  try {
    app = await fixtureLaunch(profile);
    const page = await app.firstWindow();
    const account = await startDraft(page, profile);
    await expect
      .poll(() => one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_chats WHERE chat_guid=?', anna)!.n, {
        timeout: 30_000,
      })
      .toBe(1);
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'imessage', accountId: account, nativeConversationId: anna }),
    );
    const message = page.getByTestId('chat-history').locator('[data-chat-record]').first();
    await expect(message).toBeVisible({ timeout: 30_000 });
    await message.hover();
    await message.getByRole('button', { name: 'Reply in Messages', exact: true }).click();
    await expect(message.getByRole('status')).toHaveText('Choose this conversation and message in Messages to reply.');
    await expect.poll(() => handoffs(profile).map((line) => line.kind)).toEqual(['reply']);
    // No UI opens a new group yet; the window's own IPC request is the handoff (imessageHandoff 'new-group').
    const draft = one<{ id: string; revision: number }>(
      profile,
      "SELECT id,revision FROM chat_drafts WHERE source='imessage' LIMIT 1",
    )!;
    const group = await page.evaluate(
      ({ id, revision }) => window.brief.openImessageInMessages({ kind: 'new-group', draftId: id, revision }),
      draft,
    );
    expect(group).toEqual({
      state: 'opened-app',
      instruction: 'Create the group in Messages. Your Brief draft stays here.',
    });
    expect(handoffs(profile).map((line) => line.kind)).toEqual(['reply', 'group']);
    expect(sends(state)).toBe(0);
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_batches')!.n).toBe(0);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

/** A normal Quit (Cmd+Q's `app.quit()`), waiting for the process to exit. */
async function quit(app: ElectronApplication): Promise<void> {
  const closed = app.waitForEvent('close', { timeout: 60_000 });
  await app.evaluate(({ app: electronApp }) => {
    setTimeout(() => electronApp.quit(), 0);
  });
  await closed;
}

// Value: protects=M03-b: a normal Quit while Messages holds a dispatched part quiesces it, and the relaunch restores
// Delivery uncertain without sending it again; fails_when=the relaunch resends the held part, leaves it Sending or
// claimed, or reports it sent; why_new=complete-uat-ws08-compose-sending 1.5 (send-post-native-hold under Quit)
test('normal Quit during a held send relaunches uncertain without resend', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-quit-'));
  const state = join(profile, 'native-history.json');
  let app: ElectronApplication | undefined;
  try {
    app = await fixtureLaunch(profile, { IMSG_STUB_SCENARIO: 'send-post-native-hold' });
    let page = await app.firstWindow();
    await startDraft(page, profile);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Quit fixture ${Date.now()}`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    // The stub writes its state file only after the native operation ran; it then never answers.
    await expect.poll(() => sends(state), { timeout: 30_000 }).toBe(1);
    expect(one<{ state: string }>(profile, 'SELECT state FROM imessage_send_parts LIMIT 1')?.state).toBe('dispatching');
    const draft = one<{ draft_id: string }>(profile, 'SELECT draft_id FROM imessage_send_batches LIMIT 1')!.draft_id;
    await quit(app);
    app = undefined;
    expect(sends(state)).toBe(1);

    app = await fixtureLaunch(profile);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(
        () =>
          one<{ state: string; error_code: string | null }>(
            profile,
            'SELECT state,error_code FROM imessage_send_parts ORDER BY part_index LIMIT 1',
          ),
        { timeout: 30_000 },
      )
      .toEqual({ state: 'uncertain', error_code: 'interrupted' });
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_parts')!.n).toBe(1);
    expect(
      one<{ n: number }>(
        profile,
        "SELECT COUNT(*) n FROM imessage_send_authorizations WHERE state IN ('prepared','claimed')",
      )!.n,
    ).toBe(0);
    await page.evaluate((id) => {
      location.hash = `/chat/draft/${id}`;
    }, draft);
    const status = page.getByRole('region', SENT_STATE);
    await expect(status).toContainText('Text · Not confirmed by Messages');
    await expect(status).toContainText('The send result is unknown. Check Messages before trying again.');
    await expect(status.getByRole('button', { name: 'Send again…' })).toBeVisible();
    await expect(status.getByRole('button', { name: 'Send remaining', exact: true })).toHaveCount(0);
    // Nothing replays on its own: the held part was sent once, before the Quit.
    await page.waitForTimeout(2_000);
    expect(sends(state)).toBe(1);
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_parts')!.n).toBe(1);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

// Value: protects=M03-c (imessage-sending "Draft discarded after acceptance"): discarding the origin draft of an
// accepted batch keeps each file part's lease and exact private bytes, and its recovery controls still work;
// fails_when=discard removes a lease or the leased bytes, hides Check or Send again, or a repeat sends other bytes;
// why_new=complete-uat-ws08-compose-sending 1.5 (IMSG_STUB_SEND_SEQUENCE=accept,accept,post-native-exit)
test('discard after acceptance keeps the file lease', async () => {
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-imessage-discard-'));
  const state = join(profile, 'native-history.json');
  let app: ElectronApplication | undefined;
  try {
    app = await fixtureLaunch(profile, { IMSG_STUB_SEND_SEQUENCE: 'accept,accept,post-native-exit' });
    const page = await app.firstWindow();
    await startDraft(page, profile);
    const notes = join(realpathSync(profile), 'notes.txt');
    const photo = join(realpathSync(profile), 'photo.jpg');
    writeFileSync(notes, 'Discarded draft notes\n');
    cpSync(resolve('seeds/imsg-fixture/attachments/aa/01/FX-ATT-1/photo.jpg'), photo);
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
      },
      [notes, photo],
    );
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await filesReady(page, ['notes.txt', 'photo.jpg']);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Discard fixture ${Date.now()}`);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const parts = (): string[] =>
      all<{ kind: string; state: string }>(
        profile,
        'SELECT kind,state FROM imessage_send_parts ORDER BY part_index,created_at',
      ).map((part) => `${part.kind}:${part.state}`);
    // The text and notes.txt are accepted; photo.jpg is sent and then lost, so the batch is not complete.
    await expect
      .poll(parts, { timeout: 30_000 })
      .toEqual([expect.stringMatching(/^text:(accepted|observed)$/), 'file:accepted', 'file:uncertain']);
    expect(sends(state)).toBe(3);
    const batch = one<{ draft_id: string }>(profile, 'SELECT draft_id FROM imessage_send_batches LIMIT 1')!;
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chat_drafts WHERE id=?', batch.draft_id)!.n).toBe(1);
    type Lease = { part_id: string; filename: string; relative_path: string; bytes: number; digest: string };
    const leases = (): Lease[] =>
      all<Lease>(
        profile,
        `SELECT l.part_id,l.filename,l.relative_path,l.bytes,l.digest FROM imessage_send_file_leases l
        JOIN imessage_send_parts p ON p.id=l.part_id ORDER BY p.part_index,p.created_at`,
      );
    const leased = leases();
    expect(leased.map((lease) => lease.filename)).toEqual(['notes.txt', 'photo.jpg']);
    expect(leased.map((lease) => lease.digest)).toEqual([sha256(notes), sha256(photo)]);

    await page.evaluate((id) => {
      location.hash = `/chat/draft/${id}`;
    }, batch.draft_id);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await expect(page.getByText('This local draft was discarded.')).toBeVisible();
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chat_drafts WHERE id=?', batch.draft_id)!.n).toBe(0);
    // The draft's file rows go; their cleanup stays pending (never failed) while a lease holds the path, and the
    // leased private bytes stay (chatDraftFileWorker cleanupChatDraftFiles skips a leased path).
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chat_draft_files')!.n).toBe(0);
    const heldBytes = (): void => {
      expect(leases()).toEqual(leased);
      expect(
        all<{ relative_path: string; attempts: number; error_code: string | null }>(
          profile,
          'SELECT relative_path,attempts,error_code FROM chat_draft_file_cleanup ORDER BY relative_path',
        ),
      ).toEqual(
        leased
          .map((lease) => ({ relative_path: lease.relative_path, attempts: 0, error_code: null }))
          .sort((a, b) => a.relative_path.localeCompare(b.relative_path)),
      );
      for (const lease of leased) {
        const path = join(profile, 'chat-draft-files', lease.relative_path);
        expect(existsSync(path)).toBe(true);
        expect(sha256(path)).toBe(lease.digest);
      }
    };
    await page.waitForTimeout(2_000);
    heldBytes();
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM imessage_send_batches')!.n).toBe(1);

    // Its recovery controls stay with the batch after the draft is gone: the conversation that Messages made for the
    // address shows the uncertain photo under the sent message (messaging-polish D4).
    const directChat = (): string | undefined =>
      one<{ chat_guid: string }>(profile, "SELECT chat_guid FROM imessage_chats WHERE chat_guid LIKE '%;+14155550198'")
        ?.chat_guid;
    await expect.poll(directChat, { timeout: 30_000 }).toBeTruthy();
    const accountId = one<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'")!.id;
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'imessage', accountId, nativeConversationId: directChat()! }),
    );
    const status = page.getByTestId('chat-history');
    const item = (filename: string) => status.locator('[data-chat-send]').filter({ hasText: filename });
    await expect(item('photo.jpg')).toContainText('Not confirmed by Messages', { timeout: 30_000 });
    await expect(item('photo.jpg').getByRole('button', { name: 'Check delivery', exact: true })).toBeVisible();
    await expect(item('notes.txt').getByRole('button', { name: 'Send again…' })).toHaveCount(0);
    await expect(status.getByRole('button', { name: 'Send again…' })).toHaveCount(1);
    expect(sends(state)).toBe(3);
    // Send again repeats only the uncertain photo, from the same leased bytes.
    await item('photo.jpg').getByRole('button', { name: 'Send again…' }).click();
    await expect(page.getByRole('alertdialog', { name: 'Confirm duplicate risk' })).toContainText(
      'could create a duplicate',
    );
    expect(sends(state)).toBe(3);
    await page.getByRole('button', { name: 'Send again despite duplicate risk' }).click();
    await expect.poll(() => sends(state), { timeout: 30_000 }).toBe(4);
    await expect.poll(() => leases().length, { timeout: 30_000 }).toBe(3);
    const successor = leases()[2]!;
    expect(successor).toMatchObject({
      filename: 'photo.jpg',
      relative_path: leased[1]!.relative_path,
      digest: leased[1]!.digest,
      bytes: leased[1]!.bytes,
    });
    expect(
      one<{ predecessor_id: string }>(
        profile,
        'SELECT predecessor_id FROM imessage_send_parts WHERE id=?',
        successor.part_id,
      )!.predecessor_id,
    ).toBe(leased[1]!.part_id);
    const params = sentParams(state);
    expect(params.map((sent) => ('text' in sent ? 'text' : 'file'))).toEqual(['text', 'file', 'file', 'file']);
    expect(params[3]!.file).not.toBe(params[1]!.file);
    expect(one<{ n: number }>(profile, 'SELECT COUNT(*) n FROM chat_drafts WHERE id=?', batch.draft_id)!.n).toBe(0);
    await page.waitForTimeout(1_000);
    expect(sends(state)).toBe(4);
    // The original leases and bytes are still held after the repeat.
    expect(leases().slice(0, 2)).toEqual(leased);
    for (const lease of leased)
      expect(sha256(join(profile, 'chat-draft-files', lease.relative_path))).toBe(lease.digest);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// Native Messages acquisition and the AppleScript send transport require macOS.
// Shared journal and source contracts remain in the Windows unit selection.
test.skip(process.platform !== 'darwin', 'Native Apple Messages sending requires macOS');
