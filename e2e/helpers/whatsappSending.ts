/**
 * WhatsApp through the browser session in fixture mode (add-browser-session-sources task 17.7). `BRIEF_WHATSAPP_FIXTURE=1`
 * starts the test Chromium, the fixture pairing page and the fixture WhatsApp Web on loopback hosts
 * (src/connectors/whatsapp/browser/__fixtures__/whatsappWeb.ts). The fixture account has 2 direct chats (Ana and Dee),
 * the Family group, a Channel and the status list.
 *
 * The visible pairing window has no DevTools endpoint, so the spec plays the user through
 * `globalThis.__briefBrowserFixture` in main: it completes the pairing, then it closes the window. The fixture keeps its
 * session and its chats in main's memory: a relaunch starts with no paired number and the default chats.
 */
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { conversationHref } from '../../src/shared/web/chat';
import { signInInWindow } from './browserSessionWindow';

export const NUMBER = '15550001234';
export const ACCOUNT_KEY = `whatsapp:+${NUMBER}`;
export const ANA = '15550002222@s.whatsapp.net';
export const FAMILY = '120363001@g.us';
/** Ana's chat as WhatsApp Web shows it. */
export const ANA_PAGE = '15550002222@c.us';

/** A message of the fixture WhatsApp Web (WaFixtureMessage without its media bytes). */
export interface WhatsappFixtureMessage {
  id: string;
  fromMe?: boolean;
  sender?: string;
  senderName?: string;
  at: number;
  text?: string;
  offscreen?: boolean;
}

/** A send or upload that reached the fixture WhatsApp Web. */
export interface WhatsappFixtureSend {
  chat: string;
  text: string;
  quoted: string | null;
  mentions: string[];
  file: { name: string; size: number } | null;
}

/** What a spec reads and drives of the fixture in main. */
interface WhatsappFixtureControl {
  complete(provider: string, who: { number: string }): void;
  signOut(provider: string): void;
  whatsapp: {
    opened(): Array<[string, number]>;
    sends(): WhatsappFixtureSend[];
    reactions(): Array<{ chat: string; id: string; emoji: string }>;
    ownReactions(chat: string, id: string): string[];
    add(jid: string, message: WhatsappFixtureMessage): void;
    nextWrite(mode: 'ok' | 'drop' | 'fail'): void;
    failNextUpload(): void;
    revoke(jid: string, id: string): void;
    acknowledge(): void;
    addChat(chat: { jid: string; name: string; messages: WhatsappFixtureMessage[] }): void;
    star(jid: string, id: string, starred: boolean): void;
  };
}

type InMain = { __briefBrowserFixture: WhatsappFixtureControl };

/** The fixture in main of `app`, read and driven from the spec. */
export function whatsappFixture(app: ElectronApplication) {
  return {
    sends: () => app.evaluate(() => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.sends()),
    reactions: () => app.evaluate(() => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.reactions()),
    ownReactions: (chat: string, id: string) =>
      app.evaluate(
        (_e, a) => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.ownReactions(a.chat, a.id),
        { chat, id },
      ),
    add: (jid: string, message: WhatsappFixtureMessage) =>
      app.evaluate((_e, a) => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.add(a.jid, a.message), {
        jid,
        message,
      }),
    /** The next write: `drop` gets no acknowledgement (uncertain); `fail` is refused before dispatch. */
    nextWrite: (mode: 'ok' | 'drop' | 'fail') =>
      app.evaluate((_e, m) => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.nextWrite(m), mode),
    revoke: (jid: string, id: string) =>
      app.evaluate((_e, a) => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.revoke(a.jid, a.id), {
        jid,
        id,
      }),
    /** WhatsApp acknowledges every pending write. */
    acknowledge: () =>
      app.evaluate(() => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.acknowledge()),
    addChat: (chat: { jid: string; name: string; messages: WhatsappFixtureMessage[] }) =>
      app.evaluate((_e, c) => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.addChat(c), chat),
    /** The user stars (`true`) or unstars a message in WhatsApp; `jid` is the page's chat id (`@c.us`, `@g.us`). */
    star: (jid: string, id: string, starred: boolean) =>
      app.evaluate(
        (_e, a) => (globalThis as unknown as InMain).__briefBrowserFixture.whatsapp.star(a.jid, a.id, a.starred),
        { jid, id, starred },
      ),
    /** WhatsApp ends the session: the phone removed the linked device. */
    signOut: () => app.evaluate(() => (globalThis as unknown as InMain).__briefBrowserFixture.signOut('whatsapp')),
  };
}

/** Launches Brief on `profileDir` in WhatsApp fixture mode; main's output goes to `output`. */
export async function launchWhatsappFixture(
  profileDir: string,
  output: string[] = [],
  env: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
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
 * The user pairs `number` in the visible window after `start` opened it, then closes the window. `beforePairing` runs
 * while the window shows the pairing page. Returns what `start` returns.
 */
export async function pairWhatsappFixture<T>(
  app: ElectronApplication,
  profileDir: string,
  start: () => Promise<T>,
  o: { number?: string; beforePairing?: () => Promise<unknown> } = {},
): Promise<T> {
  // Brief starts Chrome on the resolved profile path (on macOS the temporary folder is behind a link).
  const [result] = await Promise.all([
    start(),
    signInInWindow(realpathSync(profileDir), async () => {
      await o.beforePairing?.();
      await app.evaluate((_electron, n) => {
        (globalThis as unknown as InMain).__briefBrowserFixture.complete('whatsapp', { number: n });
      }, o.number ?? NUMBER);
    }),
  ]);
  return result;
}

/** Add WhatsApp account through main's Connect, then wait for Ana's chat; returns the account id. */
export async function connectWhatsappFixture(
  app: ElectronApplication,
  page: Page,
  profileDir: string,
  options: { accountKey?: string } = {},
): Promise<string> {
  const connected = await pairWhatsappFixture(app, profileDir, () =>
    page.evaluate((o) => window.brief.connectConnector('whatsapp', o), options),
  );
  expect(connected.error).toBeUndefined();
  await expect.poll(() => accountId(profileDir), { timeout: 30_000 }).not.toBeNull();
  const account = accountId(profileDir)!;
  await expect
    .poll(
      () => count(profileDir, 'SELECT count(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, ANA),
      {
        timeout: 120_000,
      },
    )
    .toBe(1);
  return account;
}

export function count(profile: string, sql: string, ...args: unknown[]): number {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (db.prepare(sql).get(...args) as { n: number }).n;
  } finally {
    db.close();
  }
}

export function accountId(profile: string, key = ACCOUNT_KEY): string | null {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (
      (db.prepare('SELECT id FROM source_accounts WHERE account_key=?').get(key) as { id: string } | undefined)?.id ??
      null
    );
  } finally {
    db.close();
  }
}

export async function openConversation(page: Page, account: string, nativeConversationId: string): Promise<void> {
  await page.evaluate(
    (href) => {
      location.hash = href;
    },
    conversationHref({ source: 'whatsapp', accountId: account, nativeConversationId }),
  );
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
}

/** The next Attach files in `page` chooses `files`; waits until the draft holds them, ready. */
export async function attachFiles(app: ElectronApplication, page: Page, files: string[]): Promise<void> {
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
  }, files);
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  // A ready chip shows the file's short size, such as "22 B" (messaging-polish D8).
  for (const file of files)
    await expect(page.locator('.chat-draft-file').filter({ hasText: file.split(/[\\/]/).pop()! })).toContainText(
      /\d (?:B|KB|MB|GB)/,
      { timeout: 30_000 },
    );
}
