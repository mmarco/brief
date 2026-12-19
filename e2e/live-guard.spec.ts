/**
 * add-personal-test-profiles task 8.2 (specs/live-test-send-guard): the live test send guard with the contributor's
 * allowlist. Opt-in: `BRIEF_LIVE_TESTS=1 npx playwright test e2e/live-guard.spec.ts --project=live`. It needs no
 * sign-in and sends nothing to a provider.
 *
 * - On the live profile the launcher confirms the guard (active, valid allowlist). The run stops when the guard is
 *   not confirmed: the same profile started with a guard value that names no allowlist reports an invalid allowlist,
 *   and the launcher closes the app and stops.
 * - A send to a recipient outside the allowlist is refused in the composer, with the guard's sentence, and the text
 *   stays. Without a sign-in no composer of the live profile can send (a disconnected chat shows no Send, and mail has
 *   no compose account), so this case runs on a temporary test profile with the fixture Gmail. The guard is active
 *   there because `BRIEF_LIVE_TEST_GUARD` names the owned decisions file (design D12), so it checks the contributor's
 *   own allowlist. The recipient is a reserved example address, and the fixture Gmail must receive no send.
 *
 * The spec prints no allowlist value. `BRIEF_PERSONAL_ROOT` can name a generated owned root in the temporary folder
 * (e2e/helpers/personalProfiles.ts).
 */
import { test, expect } from '@playwright/test';
import { liveTestRefusalText } from '../src/shared/web/liveTestRefusal';
import {
  assertGuardConfirmed,
  liveDecisionsFile,
  liveGuardState,
  openLiveProfile,
  outsideAllowlist,
} from './helpers/personalLaunch';
import {
  addRecipient,
  closeEmailFixture,
  composeRegion,
  fillComposeBody,
  fixtureProfile,
  gmailFixtureSendCalls,
  launchEmailFixture,
  navigateMail,
  removeFixtureProfile,
} from './helpers/emailComposeFixture';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';

test.describe.configure({ mode: 'serial' });

const TEXT = 'Live test guard check. This message must not be sent.';
/** A reserved example address: outside any real allowlist, and no mail server takes it. */
const OUTSIDE = 'guard-check@example.invalid';

test('the guard is confirmed on the live profile, and the run stops when it is not', async () => {
  test.setTimeout(180_000);
  const opened = await openLiveProfile();
  await opened.app.close();
  // On a live profile a guard value that does not name the owned decisions file refuses every send.
  await expect(openLiveProfile({ BRIEF_LIVE_TEST_GUARD: '' })).rejects.toThrow(
    /live test guard is not confirmed: the allowlist is missing, invalid or empty/,
  );
});

test('a send to a recipient outside the allowlist is refused in the composer, and the text stays', async () => {
  test.setTimeout(240_000);
  test.skip(
    !outsideAllowlist('gmail', OUTSIDE),
    'The allowlist holds the reserved address of this case; the refusal case cannot run.',
  );
  const profile = fixtureProfile('live-guard');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile, { BRIEF_LIVE_TEST_GUARD: liveDecisionsFile() });
    const { app, page } = launched;
    assertGuardConfirmed(await liveGuardState(app));
    await connectGoogleFixture(app, page, profile);
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.composeAccounts())).length, { timeout: 60_000 })
      .toBeGreaterThan(0);
    const account = (await page.evaluate(() => window.brief.composeAccounts())).find(
      (item) => item.provider === 'gmail',
    )!;
    await navigateMail(page, `/inbox/compose?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    const composer = composeRegion(page);
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', OUTSIDE);
    await composer.getByLabel('Subject', { exact: true }).fill('Live test guard check');
    await fillComposeBody(page, TEXT);
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText(/Saved/, {
      timeout: 20_000,
    });
    await composer.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(composer.getByText(liveTestRefusalText('live-test-recipient-refused'))).toBeVisible({
      timeout: 30_000,
    });
    await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText(TEXT);
    expect(gmailFixtureSendCalls(profile)).toBe(0);
    expect((await liveGuardState(app))?.dispatched).toBe(0);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});
