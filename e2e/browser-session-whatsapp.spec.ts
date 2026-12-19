/**
 * WhatsApp through the browser session (add-browser-session-sources task 9.7), end to end with fixtures: the test
 * Chromium, the fixture pairing page and the fixture WhatsApp Web on loopback hosts. No WhatsApp and no helper.
 *
 *   - BRIEF_WHATSAPP_FIXTURE=1 selects fixture mode: main starts the test Chromium and the fixture page server.
 *
 * The user pairs in the visible window, the chats import, a text send and a reaction are confirmed from the rendered
 * chat, and Disconnect with Keep states that the phone can still list the device and links to WhatsApp's own page.
 * The kept records stay. The test plays the user through `globalThis.__briefBrowserFixture` in main. Spec:
 * whatsapp-linked-device "WhatsApp Disconnect removes WhatsApp's site data durably"; source-disconnect-retention
 * "WhatsApp composer records follow account retention".
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { expectFeaturePages, signInInWindow } from './helpers/browserSessionWindow';
import { openSettings } from './helpers/settings';
import { openConversation } from './helpers/whatsappSending';

const NUMBER = '15550001234';
const KEY = `whatsapp:+${NUMBER}`;
const ANA = '15550002222@s.whatsapp.net';
const CHECK_MS = 120_000;

interface FixtureControl {
  complete(provider: string, who: { number: string }): void;
  signInPagesServed(provider: string): number;
  typed(): number;
  requests(): Array<{ provider: string | null; app: string | null; method: string; path: string }>;
  whatsapp: {
    opened(): Array<[string, number]>;
    sends(): Array<{ chat: string; text: string }>;
    reactions(): Array<{ chat: string; id: string; emoji: string }>;
    ownReactions(chat: string, id: string): string[];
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
      BRIEF_WHATSAPP_FIXTURE: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1600, height: 1000 });
  return { app, page };
}

const rows = (page: Page) =>
  page.evaluate(async () =>
    ((await window.brief.listConnectorStatus()).find((s) => s.id === 'whatsapp')?.accounts ?? []).map((a) => ({
      id: a.id,
      key: a.key,
      state: a.state,
    })),
  );

test('WhatsApp pairs in the Brief-owned window, imports, sends, reacts and disconnects with Keep', async () => {
  test.setTimeout(420_000);
  const profile = createTestProfile();
  const read = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  const count = (sql: string, ...args: unknown[]): number => read<{ n: number }>(sql, ...args).n;
  let app: ElectronApplication | undefined;
  const output: string[] = [];
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;
    running.process().stdout?.on('data', (b: Buffer) => output.push(b.toString()));
    running.process().stderr?.on('data', (b: Buffer) => output.push(b.toString()));

    // 1. Pair: the user scans WhatsApp Web's own code in the visible window and closes it; Brief types nothing. The
    // pairing is confirmed after the window closed.
    const connected = page.evaluate(() => window.brief.connectConnector('whatsapp'));
    await signInInWindow(profile.profileDir, () =>
      running.evaluate((_e, number) => globalThis.__briefBrowserFixture!.complete('whatsapp', { number }), NUMBER),
    );
    expect((await connected).error).toBeUndefined();
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.typed())).toBe(0);
    const account = (await rows(page)).find((row) => row.key === KEY)!;
    expect(account).toBeDefined();

    // 2. Import: direct and group chats only; every request went to the fixture WhatsApp hosts.
    const messages = () => count('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', account.id);
    await expect.poll(messages, { timeout: CHECK_MS }).toBe(6);
    expect(count("SELECT count(*) n FROM whatsapp_messages WHERE chat_jid LIKE '%@newsletter'")).toBe(0);
    await expect
      .poll(
        () =>
          count(
            `SELECT count(*) n FROM chat_read_observations o
             JOIN whatsapp_messages m ON m.record_id=o.record_id
             WHERE m.account_id=? AND m.chat_jid=? AND m.message_id='ANA1' AND o.read=1`,
            account.id,
            ANA,
          ),
        { timeout: CHECK_MS },
      )
      .toBe(1);
    expect(
      count(
        `SELECT count(*) n FROM chat_read_observations o
         JOIN whatsapp_messages m ON m.record_id=o.record_id
         WHERE m.account_id=? AND m.chat_jid=? AND m.message_id='ANA2'`,
        account.id,
        ANA,
      ),
    ).toBe(0);
    // A chat count alone cannot identify an unread message.
    const unread = await page.evaluate(() =>
      window.brief.listInboxConversations({ source: 'whatsapp', mode: 'standard', unread: true, limit: 25 }),
    );
    expect(unread.rows).toHaveLength(0);
    const providers = await running.evaluate(() => [
      ...new Set(globalThis.__briefBrowserFixture!.requests().map((r) => r.provider)),
    ]);
    await expectFeaturePages(profile.profileDir, 5);
    expect(providers).toEqual(['whatsapp']);

    // 3. Send text in Ana's chat: dispatched once, confirmed from the rendered chat.
    await openConversation(page, account.id, ANA);
    const body = `On my way ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => count("SELECT count(*) n FROM whatsapp_send_operations WHERE state='sent'"), { timeout: CHECK_MS })
      .toBe(1);
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.whatsapp.sends().map((s) => s.text))).toEqual(
      [body],
    );

    // 4. React to Ana's first message: the user's own reaction, confirmed from the message.
    const target = read<{ id: string }>(
      "SELECT record_id id FROM whatsapp_messages WHERE account_id=? AND chat_jid=? AND message_id='ANA1'",
      account.id,
      ANA,
    );
    const reacted = await page.evaluate(
      (o) =>
        window.brief.messageReactionAction({
          requestId: o.request,
          recordId: o.id,
          emoji: { char: '👍' },
          action: 'add',
        }),
      { id: target.id, request: randomUUID() },
    );
    expect(reacted).toEqual({ ok: true });
    await expect
      .poll(
        () =>
          running.evaluate(() => globalThis.__briefBrowserFixture!.whatsapp.ownReactions('15550002222@c.us', 'ANA1')),
        { timeout: CHECK_MS },
      )
      .toEqual(['👍']);
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.whatsapp.reactions().length)).toBe(1);

    // 5. Disconnect with Keep: the dialog says the phone can still list the device and links to WhatsApp's page.
    await openSettings(page, 'whatsapp');
    await page.getByTestId(`account-whatsapp-${KEY}-menu`).click();
    await page.getByTestId(`disconnect-whatsapp-${KEY}`).click();
    const dialog = page.getByTestId('disconnect-dialog-whatsapp');
    await expect(dialog).toContainText('Your phone can still list Brief as a linked device');
    await expect(dialog.getByTestId('browser-provider-page')).toHaveText('Open WhatsApp Help');
    await dialog.getByTestId('confirm-disconnect').click();
    await expect
      .poll(async () => (await rows(page)).find((row) => row.key === KEY)?.state, { timeout: CHECK_MS })
      .toBe('disconnected-retained');
    // The kept records stay, the sent message with them; nothing more was sent.
    await expect.poll(messages, { timeout: CHECK_MS }).toBeGreaterThanOrEqual(7);
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.whatsapp.sends().length)).toBe(1);
  } catch (error) {
    console.log(`--- Brief output ---\n${output.join('').split('\n').slice(-80).join('\n')}`);
    throw error;
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
