/**
 * A launch that restores a mail composer (complete-uat-ws10-navigation-recovery, REV-23, user decision 2026-10-24):
 * an Edit draft address reopens the composer with its private preparation, makes no provider save until the user
 * edits, and never sends again; a Send that Quit finished during Undo (REV-32) shows its recorded outcome. The Gmail
 * fake's draft model in the owned profile's gog home is the counter (as e2e/email-compose-recovery.spec.ts reads it).
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComposeAccount } from '../src/shared/web/emailCompose';
import {
  composeRegion,
  closeEmailFixture,
  expectQuitAnnounced,
  fillComposeBody,
  fixtureProfile,
  launchEmailFixture,
  navigateMail,
  removeFixtureProfile,
  addRecipient,
} from './helpers/emailComposeFixture';

type FixtureGmailState = { seq: { draft: number; revision: number; sent: number; sendCalls?: number } };
const fixtureSeq = (profile: string): FixtureGmailState['seq'] | null => {
  try {
    return (
      JSON.parse(readFileSync(join(profile, 'gog-home', 'gmail-fixture-drafts.json'), 'utf8')) as FixtureGmailState
    ).seq;
  } catch {
    return null;
  }
};
const savedHref = (profile: string): string | null => {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (db.prepare('SELECT href FROM app_launch_location').get() as { href: string } | undefined)?.href ?? null;
  } finally {
    db.close();
  }
};
const attemptStates = (profile: string): string[] => {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (db.prepare('SELECT state FROM email_compose_attempts ORDER BY rowid').all() as { state: string }[]).map(
      (row) => row.state,
    );
  } finally {
    db.close();
  }
};

/** The shipped deadline may open Priorities; that is not positive restoration evidence. */
async function requireTimelyRestoration(launched: Awaited<ReturnType<typeof launchEmailFixture>>): Promise<void> {
  if (
    process.platform === 'win32' &&
    launched.launchLog.some((line) => line.trim() === '[launch] location read late; opening Priorities')
  ) {
    await expect.poll(() => launched.page.evaluate(() => location.hash)).toMatch(/^(#\/?)?$/);
    const reason = 'Windows location read exceeded the shipped 1.5 s deadline; positive restoration is unverified';
    test.info().annotations.push({ type: 'blocked', description: reason });
    test.skip(true, reason);
  }
}

async function connectGmail(page: Page): Promise<ComposeAccount> {
  await page.evaluate(() => window.brief.connectConnector('gmail'));
  await expect
    .poll(
      async () =>
        page.evaluate(
          async () =>
            (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail' && r.accountId)?.phase,
        ),
      { timeout: 60_000 },
    )
    .toBe('complete');
  const gmail = (await page.evaluate(() => window.brief.composeAccounts())).find((a) => a.provider === 'gmail');
  if (!gmail) throw new Error('no-gmail-compose-account');
  return gmail;
}

/** A Gmail message saved to Gmail's fake, closed, then reopened from Inbox › Drafts: an Edit draft address. */
async function editDraft(page: Page, account: ComposeAccount, body: string) {
  await navigateMail(page, `/inbox/compose?source=gmail&account=${encodeURIComponent(account.accountId)}`);
  const composer = composeRegion(page);
  await expect(composer).toBeVisible();
  await addRecipient(composer, 'To', 'ana@example.test');
  await composer.getByLabel('Subject', { exact: true }).fill('Restored at launch');
  await fillComposeBody(page, body);
  await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved to Gmail', {
    timeout: 20_000,
  });
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.mail-composer')).toHaveCount(0);
  await navigateMail(page, `/inbox/drafts?source=gmail&account=${encodeURIComponent(account.accountId)}`);
  const row = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: body });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await row.click();
  const edit = composeRegion(page, 'Edit draft');
  await expect(edit.getByRole('textbox', { name: 'editable markdown' })).toContainText(body);
  return edit;
}

test('restored Gmail Edit draft makes no provider save without edits', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('launch-compose-edit');
  const body = 'Reopened by the launch, untouched.';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const account = await connectGmail(launched.page);
    await editDraft(launched.page, account, body);
    await expect.poll(() => savedHref(profile) ?? '').toMatch(/^\/inbox\/compose\?/);
    const route = savedHref(profile)!;
    await closeEmailFixture(launched);
    launched = null;
    const before = fixtureSeq(profile);
    launched = await launchEmailFixture(profile);
    await requireTimelyRestoration(launched);
    await expect.poll(() => launched!.page.evaluate(() => location.hash)).toBe(`#${route}`);
    const reopened = composeRegion(launched.page, 'Edit draft');
    await expect(reopened.getByRole('textbox', { name: 'editable markdown' })).toContainText(body, { timeout: 30_000 });
    await launched.page.waitForTimeout(3_000);
    expect(fixtureSeq(profile)).toEqual(before);
    expect(attemptStates(profile)).toEqual([]);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

test('Gmail Send drained at quit shows its outcome after relaunch with one dispatch', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('launch-compose-drained');
  const body = 'Sent once while Brief quit.';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const account = await connectGmail(launched.page);
    const edit = await editDraft(launched.page, account, body);
    await edit.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(edit.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    // A normal Quit during Undo: the quit sequence finishes the Send once (REV-32).
    const app = launched.app;
    const electronApp = app as Partial<ElectronApplication>;
    const closed = (
      electronApp.waitForEvent
        ? electronApp.waitForEvent('close', { timeout: 90_000 })
        : launched.page.waitForEvent('close', { timeout: 90_000 })
    ).then(async () => {
      if (!electronApp.waitForEvent) await app.close();
    });
    await app.evaluate(({ app: electronApp }) => {
      setTimeout(() => electronApp.quit(), 0);
    });
    await expectQuitAnnounced(launched.page);
    await closed;
    launched = null;
    expect(fixtureSeq(profile)?.sendCalls ?? 0).toBe(1);
    expect(attemptStates(profile)).toEqual([expect.stringMatching(/^(accepted|sent-confirmed)$/)]);
    launched = await launchEmailFixture(profile);
    await requireTimelyRestoration(launched);
    await expect.poll(() => launched!.page.evaluate(() => location.hash)).toMatch(/^#\/inbox\/compose\?/);
    // The composer shows the recorded outcome; nothing is dispatched again.
    await expect(launched.page.locator('.mail-composer')).toBeVisible({ timeout: 30_000 });
    await expect(composeRegion(launched.page, 'Edit draft').getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await launched.page.waitForTimeout(3_000);
    expect(fixtureSeq(profile)?.sendCalls ?? 0).toBe(1);
    expect(attemptStates(profile)).toHaveLength(1);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});
