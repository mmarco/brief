import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile, assertStoppedTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { launchServices } from './helpers/launchServices';
import { openContent, openSettings } from './helpers/settings';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';

type OfflineAccount = {
  brand: 'google' | 'microsoft' | 'whatsapp' | 'slack' | 'obsidian';
  source: 'google-calendar' | 'google-drive' | 'outlook-mail' | 'whatsapp' | 'slack' | 'obsidian';
  id: string;
  key: string;
  label: string;
};
const offlineAccounts: OfflineAccount[] = [
  { brand: 'google', source: 'google-calendar', id: 'google-calendar-work', key: 'team@example.com', label: 'Team' },
  { brand: 'google', source: 'google-drive', id: 'google-drive-work', key: 'team@example.com', label: 'Team' },
  { brand: 'google', source: 'google-drive', id: 'google-drive-neighbor', key: 'other@example.com', label: 'Team' },
  { brand: 'microsoft', source: 'outlook-mail', id: 'outlook-work', key: 'office@example.com', label: 'Office' },
  { brand: 'whatsapp', source: 'whatsapp', id: 'whatsapp-device', key: '+12025550142', label: '+1 202 555 0142' },
  { brand: 'slack', source: 'slack', id: 'slack-workspace', key: 'T-fixture', label: 'Fixture workspace' },
  { brand: 'obsidian', source: 'obsidian', id: 'obsidian-vault', key: '/fixture/notes', label: 'Fixture notes' },
];

function seedOfflineAccounts(profileDir: string): void {
  const db = new Database(join(assertStoppedTestProfile(profileDir), 'brief.db'));
  try {
    db.pragma('foreign_keys=ON');
    const account = db.prepare('INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,?,?,?)');
    const connection = db.prepare(`INSERT INTO source_connections
      (account_id,enabled,generation,connection_operation_id,phase,last_sequence) VALUES(?,0,1,?,'idle',0)`);
    db.transaction(() => {
      for (const row of offlineAccounts) {
        account.run(row.id, row.source, row.key, row.label);
        connection.run(row.id, `fixture:${row.id}`);
      }
    })();
  } finally {
    db.close();
  }
}

test('Settings opens exact Google Content and the general entry stays unscoped', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-content-scope-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // Connect opens the Google sign-in window of the browser session; the fixture user signs in there. The one
    // sign-in connects the 4 Google sources (D13), so the account's Content holds the items of its 3 Content sources
    // (Google Contacts are cards under Contacts, not Content).
    await connectGoogleFixture(app, page, dir);
    const googleSummaries = () =>
      page.evaluate(async () =>
        (await window.brief.inspectionSummaries())
          .filter((row) => ['gmail', 'google-calendar', 'google-drive'].includes(row.source))
          .map((row) => ({ source: row.source, count: row.count, phase: row.phase })),
      );
    await expect
      .poll(async () => (await googleSummaries()).map((row) => `${row.source}:${row.phase}`).sort(), {
        timeout: 120_000,
      })
      .toEqual(['gmail:complete', 'google-calendar:complete', 'google-drive:complete']);
    const summaries = await googleSummaries();
    expect(summaries.find((row) => row.source === 'gmail')?.count).toBe(4);
    const total = summaries.reduce((n, row) => n + row.count, 0);

    await openSettings(page, 'google');
    await page.getByTestId('google-account-fixture-user@gmail.com-menu').click();
    await page.getByTestId('google-account-fixture-user@gmail.com-content').click();
    await expect(page).toHaveURL(/scopeBrand=google&scopeAccount=/);
    await expect(page.getByRole('group', { name: 'Google accounts' })).toContainText('fixture-user@gmail.com');
    await expect(page.getByTestId('content-list').locator('li')).toHaveCount(total);
    const scopedUrl = page.url();
    await page.getByTestId('content-list').getByRole('link').first().click();
    await expect(page).toHaveURL(/#\/content\/[^?]+\?scopeBrand=google&scopeAccount=/);
    await page.reload();
    await expect(page.getByTestId('content-detail')).toBeVisible();
    await page
      .getByRole('button', { name: /^(Back to Content|← Content)/ })
      .first()
      .click();
    await expect(page).toHaveURL(scopedUrl);

    await page.getByRole('link', { name: 'Back to account' }).click();
    await expect(page).toHaveURL(/#\/settings\/google\?account=/);
    await openContent(page);
    await expect(page).toHaveURL(/#\/content$/);
    // The general entry is unscoped: it opens on its first source, Gmail, with every Gmail item.
    await expect(page.getByText('4 stored items')).toBeVisible();

    await page.evaluate(() => {
      window.location.hash = '/content?scopeBrand=google&scopeAccount=partial';
    });
    await expect(page.getByText('This account is no longer available in Content.')).toBeVisible();
    await expect(page.getByTestId('content-list')).toHaveCount(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('offline account scopes keep exact members across six brands and hide an out-of-mode account', async () => {
  test.setTimeout(90_000);
  const owner = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    await seedRetainedAppleFixtures(owner.profileDir, { imessage: true });
    seedOfflineAccounts(owner.profileDir);
    const db = new Database(join(owner.profileDir, 'brief.db'), { readonly: true });
    const apple = db
      .prepare("SELECT id, account_key accountKey, label FROM source_accounts WHERE source='imessage'")
      .get() as { id: string; accountKey: string; label: string | null } | undefined;
    db.close();
    expect(apple, 'The retained Apple fixture must store its native Messages identity').toBeTruthy();
    const cases = [
      {
        brand: 'apple',
        key: `key:${apple!.accountKey}`,
        ids: [apple!.id],
        label: apple!.label ?? apple!.accountKey,
        state: 'retained',
      },
      {
        brand: 'google',
        key: 'key:team@example.com',
        ids: ['google-calendar-work', 'google-drive-work'],
        label: 'Team',
        state: 'available',
      },
      { brand: 'microsoft', key: 'key:office@example.com', ids: ['outlook-work'], label: 'Office', state: 'available' },
      {
        brand: 'whatsapp',
        key: 'key:+12025550142',
        ids: ['whatsapp-device'],
        label: '+1 202 555 0142',
        state: 'available',
      },
      {
        brand: 'slack',
        key: 'key:T-fixture',
        ids: ['slack-workspace'],
        label: 'Fixture workspace',
        state: 'available',
      },
      {
        brand: 'obsidian',
        key: 'key:/fixture/notes',
        ids: ['obsidian-vault'],
        label: 'Fixture notes',
        state: 'available',
      },
    ] as const;

    app = await launchServices(owner.profileDir);
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    for (const account of cases) {
      const href = `/content?${new URLSearchParams({ scopeBrand: account.brand, scopeAccount: account.key })}`;
      await page.evaluate((route) => {
        location.hash = route;
      }, href);
      await expect(page.getByTestId('content-list')).toBeAttached();
      const read = await page.evaluate(({ brand, key }) => window.brief.readAccountContent({ brand, key, limit: 25 }), {
        brand: account.brand,
        key: account.key,
      });
      expect(read.state, `${account.brand} scope state`).toBe(account.state);
      expect(read.members.map((member) => member.accountId).sort(), `${account.brand} member IDs`).toEqual(
        [...account.ids].sort(),
      );
      await expect(page.locator('.content-scope__choice--active')).toContainText(account.label);
      await expect(page.getByTestId('import-issues')).toHaveCount(0);
      if (account.brand === 'apple') {
        expect(read.page.rows.length).toBeGreaterThan(0);
        await expect(page.getByText('Disconnected · retained data remains available.')).toBeVisible();
      } else {
        expect(read.page.rows).toEqual([]);
        await expect(page.getByText('No imported records for this account.')).toBeVisible();
      }
      await page.getByRole('link', { name: 'Back to account' }).click();
      if (account.brand === 'apple' && process.platform !== 'darwin') {
        await expect(page).toHaveURL(/#\/settings\/general$/);
        continue;
      }
      await expect(page).toHaveURL(new RegExp(`#\\/settings\\/${account.brand}\\?account=`));
      expect(new URL(page.url()).hash).toContain(encodeURIComponent(account.key));
    }

    const neighbor = await page.evaluate(() =>
      window.brief.readAccountContent({ brand: 'google', key: 'key:other@example.com', limit: 25 }),
    );
    expect(neighbor.members.map((member) => member.accountId)).toEqual(['google-drive-neighbor']);
    await Promise.all([
      page.waitForEvent('domcontentloaded'),
      page.evaluate(() => window.brief.setAccountMode('personal')),
    ]);
    await page.evaluate(() => {
      location.hash = '/content?scopeBrand=slack&scopeAccount=key%3AT-fixture';
    });
    await expect(page.getByText('This account is outside the current account mode.')).toBeVisible();
    await expect(page.getByTestId('content-list')).toHaveCount(0);
    await expect(page.getByTestId('import-issues')).toHaveCount(0);
  } finally {
    await app?.close();
    owner.cleanup();
  }
});
