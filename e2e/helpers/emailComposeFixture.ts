/** Isolated, fixture-only compose QA. Each caller owns and removes its temporary profile. */
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComposeAccount, MailProvider } from '../../src/shared/web/emailCompose';
import { openSettings } from './settings';
import { createTestProfile } from './profileOwnership';
import { launchServices } from './launchServices';
export const mailFixtureProviders: readonly MailProvider[] =
  process.platform === 'darwin' ? ['gmail', 'apple-mail', 'outlook-mail'] : ['gmail', 'outlook-mail'];
type FixtureAccounts = Partial<Record<MailProvider, ComposeAccount>>;
type FixtureApplication = Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'>;
const profiles = new Map<string, ReturnType<typeof createTestProfile>>();

export const fixtureProfile = (_name: string): string => {
  const owned = createTestProfile();
  profiles.set(owned.profileDir, owned);
  return owned.profileDir;
};
export const removeFixtureProfile = (profile: string): void => {
  const owned = profiles.get(profile);
  if (!owned) throw Error('unknown-compose-fixture-profile');
  owned.cleanup();
  profiles.delete(profile);
};

/** Capture only state metadata so a failed fixture assertion can expose its provider error code. */
export async function installComposeStatusDiagnostics(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Diagnostic = {
      state: string;
      revision: number;
      localSavedRevision: number;
      providerSavedRevision: number | null;
      code?: string;
      operation?: string;
      quitting?: true;
    };
    const owner = window as typeof window & {
      __briefComposeE2EDiagnostics?: { statuses: Diagnostic[]; off: () => void };
    };
    owner.__briefComposeE2EDiagnostics?.off();
    const statuses: Diagnostic[] = [];
    const off = window.brief.onComposeStatus((status) => {
      const next: Diagnostic = {
        state: status.state,
        revision: status.revision,
        localSavedRevision: status.localSavedRevision,
        providerSavedRevision: status.providerSavedRevision,
        ...('code' in status ? { code: status.code } : {}),
        ...('operation' in status ? { operation: status.operation } : {}),
        ...('quitting' in status && status.quitting ? { quitting: true as const } : {}),
      };
      if (JSON.stringify(statuses.at(-1)) === JSON.stringify(next)) return;
      statuses.push(next);
      if (statuses.length > 40) statuses.shift();
    });
    owner.__briefComposeE2EDiagnostics = { statuses, off };
  });
}

/**
 * Waits until main has announced a quit drain on a pending Send: an `undo` status carrying `quitting` (REV-32, D4).
 * The status is recorded as it arrives (installComposeStatusDiagnostics), so it cannot be missed the way the quitting
 * note can, which shows only while the countdown is still running and is gone once dispatch begins.
 */
export async function expectQuitAnnounced(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const owner = window as typeof window & {
            __briefComposeE2EDiagnostics?: { statuses: { state: string; quitting?: true }[] };
          };
          return (owner.__briefComposeE2EDiagnostics?.statuses ?? []).some(
            (status) => status.state === 'undo' && status.quitting === true,
          );
        }),
      { timeout: 10_000, intervals: [50, 100, 250] },
    )
    .toBe(true);
}

export async function reportComposeStatusFailure(page: Page, provider: MailProvider): Promise<void> {
  const statuses = await page
    .evaluate(() => {
      const owner = window as typeof window & {
        __briefComposeE2EDiagnostics?: { statuses: unknown[] };
      };
      return owner.__briefComposeE2EDiagnostics?.statuses ?? [];
    })
    .catch(() => []);
  console.error(`[compose-status-diagnostic] ${JSON.stringify({ provider, statuses })}`);
}

/** A failed assertion may leave an open draft; answer its actual leave prompt before waiting for quit. */
export async function closeEmailFixture(launched: {
  app: Pick<ElectronApplication, 'close'>;
  page: Page;
}): Promise<void> {
  await launched.page
    .evaluate(() => {
      const owner = window as typeof window & {
        __briefComposeE2EDiagnostics?: { off: () => void };
      };
      owner.__briefComposeE2EDiagnostics?.off();
      delete owner.__briefComposeE2EDiagnostics;
    })
    .catch(() => {});
  const closing = launched.app.close();
  const leave = launched.page.getByRole('alertdialog').getByRole('button', { name: 'Leave anyway' }).last();
  const outcome = await Promise.race([
    closing.then(() => 'closed' as const),
    leave.waitFor({ state: 'visible', timeout: 15_000 }).then(
      () => 'prompt' as const,
      (error: unknown) => {
        if (launched.page.isClosed()) return 'closed' as const;
        throw error;
      },
    ),
  ]);
  if (outcome === 'prompt') {
    await leave.click();
    // A Close prompt may have been open before quit asked its own guard. Settle either ordering.
    await launched.page.evaluate(() => window.brief.composeQuitAnswer('leave')).catch(() => {});
  }
  await closing;
}

/** `env` adds fixture knobs for this launch only (e.g. `BRIEF_GMAIL_FIXTURE_COMPOSE`). */
export async function launchEmailFixture(
  profile: string,
  env: Record<string, string> = {},
): Promise<{ app: FixtureApplication; page: Page; launchLog: readonly string[] }> {
  const launchLog: string[] = [];
  const collect = (chunk: string): void => {
    launchLog.push(...chunk.split('\n'));
    if (launchLog.length > 2000) launchLog.splice(0, launchLog.length - 2000);
  };
  const fixtures = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_APPLE_MAIL_FIXTURE: '1',
    BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
    BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    ...env,
  };
  const app =
    process.platform === 'win32'
      ? await launchServices(profile, fixtures, { onOutput: collect })
      : await electron.launch({
          args: ['.', `--user-data-dir=${profile}`],
          env: { ...process.env, ...fixtures },
        });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await installComposeStatusDiagnostics(page);
  return { app, page, launchLog };
}

export async function connectFixtureMail(page: Page): Promise<FixtureAccounts> {
  await page.evaluate(() => window.brief.connectConnector('gmail'));
  if (process.platform === 'darwin') await page.evaluate(() => window.brief.connectConnector('apple-mail'));
  else
    await expect(page.evaluate(() => window.brief.connectConnector('apple-mail'))).rejects.toThrow(
      'source-platform-unsupported',
    );
  await openSettings(page, 'microsoft');
  await page.getByTestId('add-microsoft').click();
  await expect
    .poll(async () => page.evaluate(() => window.brief.composeAccounts()), { timeout: 60_000 })
    .toEqual(expect.arrayContaining(mailFixtureProviders.map((provider) => expect.objectContaining({ provider }))));
  const list = await page.evaluate(() => window.brief.composeAccounts());
  return Object.fromEntries(
    mailFixtureProviders.map((provider) => [provider, list.find((item) => item.provider === provider)!]),
  ) as FixtureAccounts;
}

export const navigateMail = (page: Page, route: string): Promise<void> =>
  page.evaluate((next) => {
    location.hash = next;
  }, route);
export const composeRegion = (page: Page, title = 'New message') =>
  page.getByRole('region', { name: title, exact: true });
export async function fillComposeBody(page: Page, text: string): Promise<void> {
  await page.locator('.mail-composer').getByRole('textbox', { name: 'editable markdown' }).fill(text);
}

/** A mail composer's To, Cc or Bcc field (edit-email-recipients): addresses are chips beside one combobox input. */
export type RecipientLabel = 'To' | 'Cc' | 'Bcc';
export const recipientInput = (composer: Locator, label: RecipientLabel): Locator =>
  composer.getByRole('combobox', { name: label, exact: true });
/**
 * The field's chips, as their remove controls: "Remove <name> (<address>)", or "Remove <address or entry>". A locked
 * field (a draft still opening, or frozen) hides those controls, so hidden ones count too.
 */
export const recipientChips = (composer: Locator, label: RecipientLabel): Locator =>
  composer
    .locator('.recipient-field')
    .filter({ has: composer.page().getByRole('combobox', { name: label, exact: true }) })
    .getByRole('button', { name: /^Remove /, includeHidden: true });
/** The field's chips as addresses (an invalid chip as its text), in order, read from their accessible names. */
export async function recipientAddresses(composer: Locator, label: RecipientLabel): Promise<string[]> {
  const names = await recipientChips(composer, label).evaluateAll((controls) =>
    controls.map((control) => control.getAttribute('aria-label') ?? ''),
  );
  return names.map((name) => {
    const entry = name.replace(/^Remove /, '');
    return /\(([^()]+@[^()]+)\)$/.exec(entry)?.[1] ?? entry;
  });
}
/** Types each entry into the field and presses Enter, as a person adds a recipient; each becomes a chip. */
export async function addRecipient(composer: Locator, label: RecipientLabel, ...entries: string[]): Promise<void> {
  const input = recipientInput(composer, label);
  for (const entry of entries) {
    await input.fill(entry);
    await input.press('Enter');
    await expect(input).toHaveValue('');
  }
}

/** The Gmail fixture's draft model in the profile's gog home (gmail-fixture-drafts.json): main's fake reads it too. */
export type GmailFixtureState = {
  seq?: { sendCalls?: number };
  mailboxes: Record<
    string,
    { drafts: { draftId: string; messageId: string; body: string }[]; messages: { id: string }[] }
  >;
};
export const gmailFixtureStateFile = (profile: string): string =>
  join(profile, 'gog-home', 'gmail-fixture-drafts.json');
/** The fixture creates its file on the first provider draft write: no file is an empty Gmail. */
export function gmailFixtureState(profile: string): GmailFixtureState {
  const file = gmailFixtureStateFile(profile);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as GmailFixtureState) : { mailboxes: {} };
}
/** Every draft Gmail holds now, in the fixture's mailboxes, as draft id and text. */
export const gmailFixtureDrafts = (profile: string): { draftId: string; body: string }[] =>
  Object.values(gmailFixtureState(profile).mailboxes).flatMap((box) =>
    box.drafts.map(({ draftId, body }) => ({ draftId, body })),
  );
/** Every `drafts send` that reached the fixture's Gmail (its `seq.sendCalls`), whether or not it answered. */
export const gmailFixtureSendCalls = (profile: string): number => gmailFixtureState(profile).seq?.sendCalls ?? 0;

/** The Inbox reader's reply box (improve-inbox-reply-composers D4). */
export const readerReplyBox = (page: Page) => page.getByRole('region', { name: 'Reply box', exact: true });
/**
 * Draws `message` in the reader's virtualized email history: the history shares the reader with the reply box, so a
 * message can lie outside the drawn window. Scrolls between the two ends until it is drawn.
 */
export async function drawHistoryMessage(page: Page, message: Locator): Promise<void> {
  if (!(await message.count())) {
    const show = page.getByRole('button', { name: /^Show \d+ (earlier|later|other) messages?$/ });
    if (await show.count()) await show.click();
  }
  let end = 0;
  await expect
    .poll(async () => {
      if (await message.count()) return true;
      await page.locator('.inbox-email-history .inbox-history-list').evaluate(
        (el, top) => {
          el.scrollTop = top ? 0 : el.scrollHeight;
        },
        end++ % 2 === 0,
      );
      return false;
    })
    .toBe(true);
}
/** The toolbar Reply on an email of the reader: it makes that email the box's target, with Reply, and focuses it. */
export async function toolbarReply(page: Page, message: Locator): Promise<void> {
  await drawHistoryMessage(page, message);
  const id = await message.getAttribute('data-inbox-email');
  const selected = page.locator(`[data-selected-email-actions="${id}"]`);
  if (await selected.count()) await selected.getByRole('button', { name: 'Reply', exact: true }).click();
  else {
    await message.locator('.inbox-email-toggle').hover();
    await message.getByRole('button', { name: 'Reply', exact: true }).first().click();
  }
}
