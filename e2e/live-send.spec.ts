/**
 * add-personal-test-profiles task 8.3 (design D11 and D12): real sends from the contributor's live profile, behind the
 * live test send guard. Opt-in and maintainer-run only: `BRIEF_LIVE_TESTS=1 npx playwright test e2e/live-send.spec.ts
 * --project=live`.
 *
 * WARNING: each test that runs sends one real message through the contributor's own account to the recipient of an
 * allowlist role. Run it only on purpose. The guard refuses any other recipient and stops at the send limit.
 *
 * For each source kind, the test:
 * - skips, with the reason, when the decisions do not allow live sends from the kind, when the allowlist has no entry
 *   for it, when the kind waits for task 6.4 (iMessage and Apple Mail), when no account of the kind is signed in on the
 *   live profile, or when the live profile has no direct conversation with the role recipient (chat kinds);
 * - sends one message to the first allowlist role of the kind: a new mail to the role's address, or a message in the
 *   direct conversation with the role recipient. The spec names the role; the value stays in the process;
 * - waits until the send owner's record reaches its provider-confirmed state (mail `sent-confirmed`, Slack
 *   `acknowledged`, WhatsApp `sent`, Teams `confirmed`) and the guard counts one more dispatched send.
 *
 * The launcher confirms the guard before the first test (active, valid allowlist); the run stops otherwise. The spec
 * prints role names and counts only.
 */
import { test, expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import type { AllowlistEntry } from '../src/shared/node/liveTestDecisions';
import { addRecipient, composeRegion, fillComposeBody, navigateMail } from './helpers/emailComposeFixture';
import {
  liveDecisions,
  liveGuardState,
  liveProfileDir,
  matchesRole,
  openLiveProfile,
  type OpenedApp,
} from './helpers/personalLaunch';

// Not serial: the source kinds are independent, so a failure of one kind must not skip the others. After a failure,
// Playwright starts a new worker, and beforeAll opens the live profile again behind the same guard.
test.describe.configure({ mode: 'default' });

type SendKind = 'gmail' | 'outlook-mail' | 'whatsapp' | 'slack' | 'teams' | 'imessage' | 'apple-mail';
const MAIL_KINDS: readonly SendKind[] = ['gmail', 'outlook-mail'];
/** iMessage and Apple Mail send through macOS automation; task 6.4 decides whether they join the live tier. */
const PENDING_KINDS: readonly SendKind[] = ['imessage', 'apple-mail'];
/** The record and state that show a provider-confirmed send of each kind. */
const CONFIRMED: Record<Exclude<SendKind, 'imessage' | 'apple-mail'>, { table: string; state: string }> = {
  gmail: { table: 'email_compose_attempts', state: 'sent-confirmed' },
  'outlook-mail': { table: 'email_compose_attempts', state: 'sent-confirmed' },
  whatsapp: { table: 'whatsapp_send_operations', state: 'sent' },
  slack: { table: 'slack_send_attempts', state: 'acknowledged' },
  teams: { table: 'teams_attempts', state: 'confirmed' },
};
const SEND_KINDS: readonly SendKind[] = [
  'gmail',
  'outlook-mail',
  'whatsapp',
  'slack',
  'teams',
  'imessage',
  'apple-mail',
];

let opened: OpenedApp;
let profile = '';

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Stops the run when the guard is not confirmed (e2e/helpers/personalLaunch.ts).
  opened = await openLiveProfile();
  profile = liveProfileDir();
});

test.afterAll(async () => {
  await opened?.app.close();
});

/** The number of records of the confirmed state of `kind`, read-only from the live profile. */
function confirmedCount(kind: keyof typeof CONFIRMED, accountId: string | null = null): number {
  const { table, state } = CONFIRMED[kind];
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    // Gmail and Outlook mail share one table: count the sends of the account that the test sent from only.
    return accountId === null
      ? (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE state=?`).get(state) as { n: number }).n
      : (
          db.prepare(`SELECT count(*) AS n FROM ${table} WHERE state=? AND account_id=?`).get(state, accountId) as {
            n: number;
          }
        ).n;
  } finally {
    db.close();
  }
}

/** Whether an account of `kind` is signed in on the live profile, as Settings lists it. */
async function signedIn(page: Page, kind: SendKind): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  // Right after launch on the live profile, the retrieval worker can be busy, and the status call fails with
  // `source-status-timeout` (5 s, src/main/workers/retrieval-client.ts). Ask again until the deadline. When no call
  // gave states, fail with the last error: the account is not known to be signed out.
  let lastError: unknown = null;
  let answered = false;
  for (;;) {
    try {
      const states = await page.evaluate(
        async (id) =>
          (await window.brief.listConnectorStatus()).find((row) => row.id === id)?.accounts?.map((a) => a.state) ?? [],
        kind,
      );
      answered = true;
      if (states.some((state) => state === 'connected' || state === 'importing')) return true;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      if (!answered) throw lastError;
      return false;
    }
    await page.waitForTimeout(1_000);
  }
}

/** The newest direct Inbox conversation of `kind` with the recipient of `entry`, or null. */
async function directConversation(
  page: Page,
  kind: SendKind,
  entry: AllowlistEntry,
): Promise<{ accountId: string; id: string } | null> {
  const rows = await page.evaluate(async (source) => {
    const found: Array<{ accountId: string; id: string; identity: string | null }> = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 40; pages++) {
      const listed: Awaited<ReturnType<typeof window.brief.listInboxFeed>> = await window.brief.listInboxFeed(
        cursor ? { limit: 50, cursor } : { limit: 50 },
      );
      for (const row of listed.rows)
        if (row.source === source && row.accountId && row.who && row.who.more === 0)
          found.push({ accountId: row.accountId, id: row.id, identity: row.who.identity ?? null });
      cursor = listed.nextCursor;
      if (!cursor) break;
    }
    return found;
  }, kind);
  const row = rows.find((candidate) => matchesRole(entry, candidate.identity));
  return row ? { accountId: row.accountId, id: row.id } : null;
}

/** Sends one mail from the account of `kind` to the role's address (the account's own address for `self`). */
/** The compose account of a mail kind, or null when none is signed in. */
async function mailAccount(page: Page, kind: SendKind): Promise<{ accountId: string; address: string } | null> {
  const account = (await page.evaluate(() => window.brief.composeAccounts())).find((item) => item.provider === kind);
  return account ? { accountId: account.accountId, address: account.address } : null;
}

async function sendMail(
  page: Page,
  account: { accountId: string; address: string },
  kind: SendKind,
  entry: AllowlistEntry,
  text: string,
): Promise<void> {
  // The first composer after launch can open on the first sendable account and not on the one that the route names
  // (the Inbox source choice loads after the composer settles its account). Open the Inbox on the account first, then
  // the composer; choose the account in From when it is still not there, and check From before the send.
  const choice = `source=${kind}&account=${encodeURIComponent(account.accountId)}`;
  await navigateMail(page, `/inbox?${choice}`);
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible({ timeout: 30_000 });
  await navigateMail(page, `/inbox/compose?${choice}`);
  const composer = composeRegion(page);
  await expect(composer).toBeVisible();
  const from = composer.locator('.mail-composer__from');
  const item = new RegExp(`^${account.address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ·`);
  await expect(async () => {
    if (!(await from.innerText()).includes(account.address)) {
      await from.getByRole('button').click({ timeout: 5_000 });
      await page
        .getByRole('menu', { name: 'From' })
        .getByRole('menuitemradio', { name: item })
        .click({ timeout: 5_000 });
    }
    await expect(from).toContainText(account.address, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await expect(from).toContainText(account.address);
  await addRecipient(composer, 'To', entry.value === 'self' ? account.address : entry.value);
  await composer.getByLabel('Subject', { exact: true }).fill('Brief live test');
  await fillComposeBody(page, text);
  await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText(/Saved/, { timeout: 30_000 });
  await expect(from).toContainText(account.address);
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
}

/** Sends one message in the direct conversation of `kind` with the role recipient. */
async function sendChat(page: Page, kind: SendKind, entry: AllowlistEntry, text: string): Promise<boolean> {
  const conversation = await directConversation(page, kind, entry);
  if (!conversation) return false;
  await page.evaluate(
    ({ source, row }) => {
      location.hash = `/inbox?source=${source}&account=${encodeURIComponent(row.accountId)}&record=${encodeURIComponent(row.id)}`;
    },
    { source: kind, row: conversation },
  );
  await expect(page.getByTestId('inbox-conversation-reader')).toBeVisible({ timeout: 30_000 });
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill(text);
  await expect(page.locator('.chat-composer__status')).toContainText(/Saved/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  return true;
}

for (const kind of SEND_KINDS) {
  test(`sends one ${kind} message to its role recipient and waits for the provider`, async () => {
    test.setTimeout(240_000);
    const decisions = liveDecisions();
    test.skip(!decisions.liveSendSourceKinds.includes(kind), `The decisions do not allow live sends from ${kind}.`);
    const entry = decisions.allowlist.find((candidate) => candidate.sourceKind === kind);
    test.skip(!entry, `The allowlist has no role for ${kind}.`);
    test.skip(
      PENDING_KINDS.includes(kind),
      `${kind} live sends wait for task 6.4 (macOS automation from stock Electron).`,
    );
    const { page, app } = opened;
    test.skip(!(await signedIn(page, kind)), `No ${kind} account is signed in on the live profile.`);
    const confirmed = kind as keyof typeof CONFIRMED;
    const mail = MAIL_KINDS.includes(kind) ? await mailAccount(page, kind) : null;
    test.skip(MAIL_KINDS.includes(kind) && !mail, `No ${kind} compose account is signed in on the live profile.`);
    const accountId = mail?.accountId ?? null;
    const before = {
      records: confirmedCount(confirmed, accountId),
      dispatched: (await liveGuardState(app))?.dispatched ?? 0,
    };
    const text = `Brief live test ${new Date().toISOString()}`;
    const sent = mail
      ? (await sendMail(page, mail, kind, entry!, text), true)
      : await sendChat(page, kind, entry!, text);
    test.skip(
      !sent,
      MAIL_KINDS.includes(kind)
        ? `No ${kind} compose account is signed in on the live profile.`
        : `The live profile has no direct ${kind} conversation with the role ${entry!.role}.`,
    );
    console.log(`[live-send] ${kind}: sent to role ${entry!.role}`);
    await expect.poll(() => confirmedCount(confirmed, accountId), { timeout: 180_000 }).toBe(before.records + 1);
    expect((await liveGuardState(app))?.dispatched).toBe(before.dispatched + 1);
  });
}
