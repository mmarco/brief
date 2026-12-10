/**
 * Acquired Apple Contact Groups end to end (complete-uat-ws04-contacts-groups
 * task 1.3, contact-groups spec "imported Groups"): the `groups` Contacts
 * fixture (`BRIEF_CONTACTS_FIXTURE=groups`) publishes "UAT Family" (Sam and
 * Jo Park) and "UAT Work" (Anna and a member key that matches no card).
 * Groups and priority shows both with their Apple origin, View members and no
 * options menu; the members are the resolved cards and "UAT Work" discloses
 * its unresolved member; every membership and catalog write through
 * `window.brief` is refused as `imported-group-read-only`; the group's level
 * is the one thing the user sets, and it survives a relaunch; a local group
 * of the same name stays its own row.
 *
 * Owned temp profile on stock Electron. Apple Contacts reads the fixture iCloud through the browser session
 * (add-browser-session-sources task 17.9); `BRIEF_CONTACTS_FIXTURE=groups` serves the 2 groups there.
 * `browser-session-icloud-contact-groups.spec.ts` covers a group that is removed at iCloud.
 */
import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectAppleFixture, holdAppleCalendarBack } from './helpers/appleBrowserFixture';

type GroupFacts = {
  id: string;
  name: string;
  level: string;
  memberCount: number;
  origin: string;
  source: string | null;
  readOnly: boolean;
  unresolvedCount: number | null;
};

test('acquired Apple Contact Groups are read-only Groups whose level the user sets, kept through relaunch', async () => {
  test.skip(process.platform !== 'darwin', 'Apple Contacts is macOS-only');
  test.setTimeout(240_000);
  const owned = createTestProfile();
  const dir = owned.profileDir;
  const env = {
    BRIEF_CONTACTS_FIXTURE: 'groups',
    BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
  };
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  const read = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  const launch = async (): Promise<Page> => {
    app = await launchStockElectron(dir, env);
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const go = (page: Page, hash: string) =>
    page.evaluate((h) => {
      location.hash = h;
    }, hash);
  const groups = (page: Page): Promise<GroupFacts[]> =>
    page.evaluate(async () =>
      (await window.brief.listContactGroups()).groups.map((g) => {
        const imported = g as typeof g & {
          source?: string;
          readOnly?: boolean;
          unresolvedCount?: number;
        };
        return {
          id: g.id,
          name: g.name,
          level: g.level,
          memberCount: g.memberCount,
          origin: g.origin ?? 'local',
          source: imported.source ?? null,
          readOnly: imported.readOnly === true,
          unresolvedCount: imported.unresolvedCount ?? null,
        };
      }),
    );
  const imported = async (page: Page, name: string): Promise<GroupFacts> => {
    const found = (await groups(page)).find((g) => g.name === name && g.origin === 'imported');
    expect(found, `imported group ${name}`).toBeDefined();
    return found!;
  };
  const membersOf = (page: Page, groupId: string): Promise<string[]> =>
    page.evaluate(
      async (group) =>
        (await window.brief.listContactsPage({ limit: 50, filter: 'all', group })).items
          .map((c) => c.displayName)
          .sort(),
      groupId,
    );

  try {
    let page = await launch();
    // The user signs in to the fixture Apple Account; the Apple Calendar run is held back.
    const state = await connectAppleFixture(app!, page, dir, 'apple-contacts');
    expect(state.status, `apple-contacts: ${state.error ?? ''}`).toBe('connected');
    await holdAppleCalendarBack(page, dir, 'apple-contacts');

    // Both acquired groups arrive, source-owned and read-only, with their resolved members counted.
    await expect
      .poll(
        async () =>
          (await groups(page))
            .filter((g) => g.origin === 'imported')
            .map((g) => ({ name: g.name, source: g.source, readOnly: g.readOnly, memberCount: g.memberCount }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        { timeout: 90_000 },
      )
      .toEqual([
        { name: 'UAT Family', source: 'apple-contacts', readOnly: true, memberCount: 2 },
        { name: 'UAT Work', source: 'apple-contacts', readOnly: true, memberCount: 1 },
      ]);
    const family = await imported(page, 'UAT Family');
    const work = await imported(page, 'UAT Work');
    expect(family.unresolvedCount).toBe(0);
    expect(work.unresolvedCount).toBe(1);
    expect(await membersOf(page, family.id)).toEqual(['Jo Park', 'Sam Park']);
    expect(await membersOf(page, work.id)).toEqual([expect.stringContaining('Anna')]);

    // All contacts › Groups: Apple origin, members with no membership control, unresolved membership disclosed
    // (restructure-people-three-tabs).
    await go(page, '/contacts?view=all&list=groups');
    const groupsList = page.getByTestId('people-groups-list');
    const groupRowOf = (name: string) => groupsList.locator('[data-group-row]').filter({ hasText: name });
    for (const name of ['UAT Family', 'UAT Work'])
      await expect(groupRowOf(name)).toContainText('from Apple Contacts, members managed there');
    await expect(groupRowOf('UAT Family')).not.toContainText('not matched to a Contact');
    await expect(groupRowOf('UAT Work')).toContainText('1 not matched to a Contact');
    const familyRow = groupRowOf('UAT Family');
    await familyRow.getByRole('button', { name: 'Show UAT Family members' }).click();
    await expect(familyRow.getByRole('link', { name: 'Sam Park' })).toBeVisible();
    await expect(familyRow.getByRole('link', { name: 'Jo Park' })).toBeVisible();
    await expect(familyRow.getByRole('button', { name: /^Remove / })).toHaveCount(0);
    await expect(familyRow.getByPlaceholder('Add a person to UAT Family')).toHaveCount(0);
    await expect(familyRow.getByRole('button', { name: 'Rename' })).toHaveCount(0);
    await expect(familyRow.getByRole('button', { name: 'Delete group' })).toHaveCount(0);
    const workRow = groupRowOf('UAT Work');
    await workRow.getByRole('button', { name: 'Show UAT Work members' }).click();
    await expect(workRow.getByTestId('group-members').getByRole('link', { name: /Anna/ })).toBeVisible();
    await expect(workRow.getByTestId('group-members').getByRole('link')).toHaveCount(1);

    // Every write route refuses the imported group, even outside the UI.
    const alice = await page.evaluate(
      async () =>
        (await window.brief.listContactsPage({ limit: 100, filter: 'all' })).items.find(
          (c) => c.displayName === 'Alice Chen',
        )?.id,
    );
    expect(alice).toBeDefined();
    const sam = await page.evaluate(
      async (group) =>
        (await window.brief.listContactsPage({ limit: 50, filter: 'all', group })).items.find(
          (c) => c.displayName === 'Sam Park',
        )?.id,
      family.id,
    );
    expect(sam).toBeDefined();
    const refusals = await page.evaluate(
      async ({ group, add, remove }) => {
        const settle = (attempt: Promise<unknown>): Promise<string> =>
          attempt.then(
            () => 'resolved',
            (err: unknown) => (err instanceof Error ? err.message : String(err)),
          );
        return {
          add: await settle(window.brief.addContactToGroup(group, add)),
          remove: await settle(window.brief.removeContactFromGroup(group, remove)),
          rename: await settle(window.brief.renameContactGroup(group, 'Renamed family')),
          delete: await settle(window.brief.deleteContactGroup(group)),
        };
      },
      { group: family.id, add: alice!, remove: sam! },
    );
    for (const [route, message] of Object.entries(refusals))
      expect(message, `${route} on an imported group`).toContain('imported-group-read-only');
    expect(await membersOf(page, family.id)).toEqual(['Jo Park', 'Sam Park']);
    expect((await imported(page, 'UAT Family')).name).toBe('UAT Family');

    // The level is the user's to set, on the board: Always on UAT Family. The imported card has no membership control.
    await go(page, `/contacts?view=attention&focus=${encodeURIComponent(`group:${family.id}`)}`);
    const familyCard = page.locator(`[data-board-card="${family.id}"]`);
    await expect(familyCard).toHaveAttribute('data-highlight', 'true');
    await expect(familyCard.getByRole('link', { name: 'Sam Park' })).toBeVisible();
    await expect(familyCard.getByRole('button', { name: /^Remove / })).toHaveCount(0);
    await expect(familyCard.getByPlaceholder('Add a person')).toHaveCount(0);
    await expect(familyCard.getByRole('button', { name: 'Rename UAT Family' })).toHaveCount(0);
    await expect(familyCard.getByRole('button', { name: 'Delete UAT Family' })).toHaveCount(0);
    await familyCard.getByRole('button', { name: 'Move UAT Family' }).click();
    await page.getByRole('menuitemradio', { name: 'Always' }).click();
    await expect.poll(async () => (await imported(page, 'UAT Family')).level).toBe('forward');
    expect(
      read<{ attention: string }>(
        "SELECT attention FROM contact_imported_group_settings WHERE source='apple-contacts' AND native_group_id='FIXTURE-GROUP-FAMILY'",
      ),
    ).toEqual({ attention: 'always' });

    // A local group of the same name, made with New group in All contacts › Groups, is its own row; the acquired one is
    // untouched (contact-groups "Groups SHALL offer search by Group name and New group").
    await go(page, '/contacts?view=all&list=groups');
    await page.getByRole('button', { name: 'New group' }).click();
    await page.getByTestId('groups-new-name').fill('UAT Family');
    await page.getByTestId('groups-new').click();
    const sameName = groupsList
      .locator('[data-group-row]')
      .filter({ has: page.locator('.contact-list__name', { hasText: /^UAT Family$/ }) });
    await expect(sameName).toHaveCount(2);
    const named = (await groups(page)).filter((g) => g.name === 'UAT Family');
    expect(named.map((g) => g.origin).sort()).toEqual(['imported', 'local']);
    expect(new Set(named.map((g) => g.id)).size).toBe(2);
    const local = named.find((g) => g.origin === 'local')!;
    expect(local).toMatchObject({ level: 'usual', memberCount: 0, readOnly: false });
    expect(named.find((g) => g.origin === 'imported')).toMatchObject({
      id: family.id,
      level: 'forward',
      memberCount: 2,
    });
    // The local row keeps the membership, Rename and Delete controls that the imported row does not have.
    const localRow = groupsList.locator(`[data-group-row="${local.id}"]`);
    await expect(localRow).toHaveCount(1);
    await expect(localRow).not.toContainText('Apple Contacts');
    await expect(localRow).toContainText('your group');
    await localRow.getByRole('button', { name: 'Show UAT Family members' }).click();
    await expect(localRow.getByPlaceholder('Add a person to UAT Family')).toBeVisible();
    await expect(localRow.getByRole('button', { name: 'Rename' })).toBeVisible();
    await expect(localRow.getByRole('button', { name: 'Delete group' })).toBeVisible();

    // Relaunch on the same profile: Always is kept, the groups are still distinct and read-only.
    await app!.close();
    app = undefined;
    page = await launch();
    await expect
      .poll(async () => (await groups(page)).filter((g) => g.name === 'UAT Family').length, { timeout: 90_000 })
      .toBe(2);
    expect(await imported(page, 'UAT Family')).toMatchObject({
      id: family.id,
      level: 'forward',
      readOnly: true,
      memberCount: 2,
    });
    expect((await imported(page, 'UAT Work')).level).toBe('usual');
    await go(page, '/contacts?view=attention');
    await expect(page.locator('[data-board-column="always"]').locator(`[data-board-card="${family.id}"]`)).toHaveCount(
      1,
    );
  } finally {
    await app?.close();
    owned.cleanup();
  }
});
