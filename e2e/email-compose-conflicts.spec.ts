/** External fixture edits are detected before Brief replaces a provider draft. */
import { test, expect } from '@playwright/test';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  composeRegion,
  closeEmailFixture,
  connectFixtureMail,
  fillComposeBody,
  fixtureProfile,
  launchEmailFixture,
  navigateMail,
  removeFixtureProfile,
  addRecipient,
} from './helpers/emailComposeFixture';

test.skip(
  process.platform !== 'darwin',
  'Apple Mail provider draft automation is macOS-only; retained readers run on Windows.',
);

test('a changed Apple fixture draft offers both versions without automatic replacement', async () => {
  test.setTimeout(180_000);
  const profile = fixtureProfile('email-compose-conflict');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const { page } = launched;
    const account = (await connectFixtureMail(page))['apple-mail']!;
    await navigateMail(page, `/inbox/compose?source=apple-mail&account=${encodeURIComponent(account.accountId)}`);
    const composer = composeRegion(page);
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', 'ana@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill('Shared subject');
    await fillComposeBody(page, 'Brief version');
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved to Apple Mail', {
      timeout: 20_000,
    });

    // The fixture JSON is the provider stand-in under this owned profile, never the user's Mail store.
    const file = join(profile, 'apple-mail-compose-fixture.json');
    const state = JSON.parse(readFileSync(file, 'utf8')) as {
      drafts: Record<
        string,
        {
          snapshot: {
            revision: { token: string; semanticFingerprint: string };
            message: { html: string; text: string; semanticFingerprint: string };
          };
        }
      >;
    };
    const held = Object.values(state.drafts)[0]!;
    held.snapshot.revision.token = 'external-revision';
    held.snapshot.revision.semanticFingerprint = 'b'.repeat(64);
    held.snapshot.message.html = '<p>External version</p>';
    held.snapshot.message.text = 'External version';
    held.snapshot.message.semanticFingerprint = 'b'.repeat(64);
    writeFileSync(`${file}.e2e.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${file}.e2e.tmp`, file);

    await composer.getByLabel('Subject', { exact: true }).fill('Shared subject updated');
    await expect(composer.getByRole('alert', { name: 'Draft changed outside Brief' })).toBeVisible({ timeout: 20_000 });
    await expect(composer.getByRole('button', { name: 'Load provider version' })).toBeVisible();
    await expect(composer.getByRole('button', { name: 'Keep Brief as separate draft' })).toBeVisible();
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});
