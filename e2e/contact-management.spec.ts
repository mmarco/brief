/**
 * The user's own Contacts end to end (add-contact-management): New contact
 * from an unnamed iMessage handle, a relationship and a name on a carded
 * Contact, a shared number reaching both holders, groups ranked and levelled,
 * People by group, Hide from People, Reset details and Show in People on an
 * imported Contact, Delete of a created one, and everything kept through a relaunch
 * and through a Disconnect that deletes the only records of a Contact the user
 * described.
 *
 * Fixtures: the earlier local Apple Contacts cards, seeded as retained
 * records (Sam and Jo Park share a home phone; add-browser-session-sources
 * task 17.10), iMessage (its shared-landline scenario texts from that phone;
 * Anna and long@ have no card) and the fixture Gmail through the browser
 * session, with the removed gog fixture's default six (Bob Chen has no card).
 * Stock Electron on an owned profile.
 */
import { test, expect, type Page } from '@playwright/test';
import { openContactDetails } from './helpers/contactDetails';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, defaultSixGmailMessages } from './helpers/gmailFixtureMail';
import { launchStockElectron, type LaunchedBrief } from './helpers/stockElectronLaunch';

/** The user signs in to the fixture Gmail, which holds the removed gog fixture's default six beside its own mail. */
const connectGmailWithDefaultSix = (app: LaunchedBrief, page: Page, dir: string) =>
  connectGoogleFixture(app, page, dir, undefined, {
    beforeSignIn: () => addGmailMessages(app, defaultSixGmailMessages()),
  });

test('creates, describes, shares, groups and deletes Contacts, and keeps all of it through relaunch and Disconnect', async () => {
  test.skip(process.platform !== 'darwin', 'The Messages stub runs on macOS');
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const dir = owned.profileDir;
  await seedRetainedAppleFixtures(dir, { contacts: true });
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    IMSG_STUB_SCENARIO: 'shared-landline',
    BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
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
  const contactOf = (value: string): string =>
    read<{ contact_id: string }>('SELECT contact_id FROM contact_identities WHERE identity_value=?', value).contact_id;
  try {
    let page = await launch();
    const messages = await page.evaluate(() => window.brief.connectConnector('imessage'));
    expect(messages.status, `imessage: ${messages.error ?? ''}`).toBe('connected');
    await connectGmailWithDefaultSix(app!, page, dir);

    // A text from the Parks' shared home line reaches both of them.
    await expect
      .poll(
        () =>
          read<{ n: number }>("SELECT count(*) n FROM contact_identity_holders WHERE identity_value='+16175550100'"),
        { timeout: 90_000 },
      )
      .toEqual({ n: 2 });
    const parks = await page.evaluate(async () => {
      const ids = (await window.brief.listContactsPage({ limit: 100, filter: 'all' })).items
        .filter((c) => c.displayName.endsWith('Park'))
        .map((c) => c.id);
      return Promise.all(
        ids.map(async (id) => ({ id, imessage: (await window.brief.getContactSourceCounts(id)).imessage ?? 0 })),
      );
    });
    expect(parks).toHaveLength(2);
    await expect
      .poll(
        () =>
          page.evaluate(
            async (ids) =>
              Promise.all(ids.map(async (id) => (await window.brief.getContactSourceCounts(id)).imessage ?? 0)),
            parks.map((p) => p.id),
          ),
        { timeout: 60_000 },
      )
      .toEqual([1, 1]);
    // Each holder counts the text (above). Sam's timeline does not show it: only the number that Jo also holds
    // identifies its sender, so it is an exchange with neither of them until evidence resolves the sender
    // (contact-conversation, "Missing or shared sender identity"; unify source timelines and Contact threads).
    const sam = read<{ contact_id: string }>(
      "SELECT h.contact_id FROM contact_identity_holders h JOIN contacts c ON c.id=h.contact_id WHERE h.identity_value='+16175550100' AND c.display_name='Sam Park'",
    ).contact_id;
    await go(page, '/contact/' + encodeURIComponent(sam));
    await expect(page.getByText('No records with this person yet.')).toBeVisible();
    await expect(page.getByTestId('conversation-shared')).toHaveCount(0);

    // New contact from the unnamed long@ handle: it becomes the Contact, with its messages.
    await expect
      .poll(
        () => read<{ n: number }>("SELECT count(*) n FROM contact_identities WHERE identity_value='long@example.com'"),
        { timeout: 60_000 },
      )
      .toEqual({ n: 1 });
    await go(page, '/contacts');
    await page.getByTestId('people-new-contact').click();
    const dialog = page.getByTestId('new-contact-dialog');
    await dialog.getByTestId('new-contact-name').fill('Lena Long');
    await dialog.getByTestId('relationship-input').fill('Friend');
    await dialog.getByTestId('new-contact-identity').fill('long@example.com');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toContainText('person with no name');
    await dialog.getByTestId('new-contact-create').click();
    await expect(page.locator('.contact-header__name')).toHaveText('Lena Long');
    await expect(page.getByTestId('contact-relationship')).toHaveText('Friend');
    const alice = contactOf('long@example.com');
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContactSourceCounts(id), alice))
      .toMatchObject({ imessage: 12 });

    // Sam gets a relationship and a name of the user's own; the card is not touched.
    await go(page, '/contact/' + encodeURIComponent(sam));
    // The header's Edit opens the Contact details pane (D144), whose fields save on Enter (add-contact-ask-and-reply D149).
    await openContactDetails(page, sam);
    await page.getByTestId('relationship-input').fill('Brother');
    await page.getByTestId('relationship-input').press('Enter');
    await expect(page.getByTestId('contact-relationship')).toHaveText('Brother');
    await page.getByTestId('contact-name-input').fill('Sammy Park');
    await page.getByTestId('contact-name-input').press('Enter');
    await expect(page.locator('.contact-header__name')).toHaveText('Sammy Park');
    expect(read<{ n: number }>("SELECT count(*) n FROM apple_contacts_cards WHERE display_name='Sam Park'").n).toBe(1);

    // Anna's number, shared with Alice by the user: Anna's texts reach Alice too.
    const anna = contactOf('+14155551234');
    await page.evaluate(
      ([a, b]) =>
        window.brief.setIdentityHolders(
          { kind: 'phone', value: '+14155551234' },
          [a as string, b as string],
          'Book club line',
          // The holders Change… would have shown: Anna alone.
          [a as string],
        ),
      [anna, alice] as const,
    );
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContactSourceCounts(id), alice))
      .toMatchObject({ imessage: expect.any(Number) });
    expect((await page.evaluate((id) => window.brief.getContactSourceCounts(id), alice)).imessage ?? 0).toBeGreaterThan(
      12,
    );

    // Groups: two made in All contacts › Groups, Close family set to Always on the board, Sam added from his page
    // (restructure-people-three-tabs: a level changes on the board only, and rank has no control).
    await go(page, '/contacts?view=all&list=groups');
    const groupsList = page.getByTestId('people-groups-list');
    for (const name of ['Close family', 'Work VIPs']) {
      await page.getByRole('button', { name: 'New group' }).click();
      await page.getByTestId('groups-new-name').fill(name);
      await page.getByTestId('groups-new-name').press('Enter');
      await expect(groupsList.locator('[data-group-row]').filter({ hasText: name })).toBeVisible();
    }
    await go(page, '/contacts?view=attention');
    const closeFamily = page.locator('[data-board-card]').filter({ hasText: 'Close family' });
    await closeFamily.getByRole('button', { name: 'Show Close family' }).click();
    await closeFamily.getByRole('button', { name: 'Move Close family' }).click();
    await page.getByRole('menuitemradio', { name: 'Always' }).click();
    await expect(
      page.locator('[data-board-column="always"]').locator('[data-board-card]').filter({ hasText: 'Close family' }),
    ).toHaveCount(1);
    await go(page, '/contact/' + encodeURIComponent(sam));
    await openContactDetails(page, sam);
    await page.getByTestId('contact-add-to-group').click();
    await page.getByRole('menuitem', { name: 'Close family' }).click();
    await expect(page.getByTestId('contact-level')).toHaveText('Level: always, from Close family.');

    // All contacts lists Sam with his relationship and his Group (restructure-people-three-tabs).
    await go(page, '/contacts?view=all');
    await expect(page.getByTestId('people-list').locator(`[data-row-id="${sam}"]`)).toContainText('Brother');
    await expect(page.getByTestId('people-list').locator(`[data-row-id="${sam}"]`)).toContainText('Close family');

    // WS-04 2.6 (REV-25): Bob (Gmail only, imported) gets a name, a relationship, Work VIPs and Always. Hide from
    // People leaves him out of People and the Group's count; Search still finds him and his attention is unchanged.
    // The fixture Gmail's import goes on after Connect returns: wait for Bob's address.
    await expect
      .poll(
        () => read<{ n: number }>("SELECT count(*) n FROM contact_identities WHERE identity_value='bob@icloud.com'").n,
        { timeout: 90_000 },
      )
      .toBe(1);
    let bob = contactOf('bob@icloud.com');
    const listed = (id: string) =>
      page.evaluate(
        async (c) => (await window.brief.listContactsPage({ limit: 100, filter: 'all' })).items.some((s) => s.id === c),
        id,
      );
    const vipCount = () =>
      page.evaluate(
        async () => (await window.brief.listContactGroups()).groups.find((g) => g.name === 'Work VIPs')?.memberCount,
      );
    const bobRecords = (id: string) =>
      page.evaluate(async (c) => (await window.brief.getContactSourceCounts(c)).gmail, id);
    const bobGmail = await bobRecords(bob);
    expect(bobGmail).toBeGreaterThan(0);
    await page.evaluate((id) => window.brief.updateContactProfile(id, { relationship: 'Colleague' }), bob);
    await go(page, '/contact/' + encodeURIComponent(bob));
    await openContactDetails(page, bob);
    // Bob has no name yet, so Name in Brief is his name review (align-contact-page-with-mocks D1): type and approve.
    const review = page.getByRole('region', { name: 'Review contact name' });
    await review.getByRole('textbox', { name: 'Contact name' }).fill('Bobby Chen');
    await review.getByRole('button', { name: 'Approve name', exact: true }).click();
    await expect(page.locator('.contact-header__name')).toHaveText('Bobby Chen');
    await page.getByTestId('contact-add-to-group').click();
    await page.getByRole('menuitem', { name: 'Work VIPs' }).click();
    await page
      .getByRole('group', { name: /needs your attention$/ })
      .getByRole('button', { name: 'Always', exact: true })
      .click();
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContact(id), bob))
      .toMatchObject({
        displayName: 'Bobby Chen',
        relationship: 'Colleague',
        groups: [{ name: 'Work VIPs' }],
        attention: { level: 'always', explicit: true },
        profile: { hidden: false },
      });
    expect(await listed(bob)).toBe(true);
    expect(await vipCount()).toBe(1);
    await page.getByTestId('contact-hide').click();
    await expect(page.getByTestId('contact-hidden')).toContainText('Hidden from People');
    await expect(page.getByTestId('contact-hide')).toHaveCount(0);
    expect(await listed(bob)).toBe(false);
    expect(await vipCount()).toBe(0);
    await expect
      .poll(async () => (await page.evaluate((q) => window.brief.search(q), 'Bobby Chen')).contacts.map((c) => c.id), {
        timeout: 60_000,
      })
      .toContain(bob);
    expect(await page.evaluate((id) => window.brief.getContact(id), bob)).toMatchObject({
      displayName: 'Bobby Chen',
      relationship: 'Colleague',
      groups: [{ name: 'Work VIPs' }],
      attention: { level: 'always', explicit: true },
      profile: { hidden: true },
    });

    // Reset while hidden: the details go, the hidden state and the records stay.
    await page.getByTestId('contact-reset').click();
    const resetDialog = page.getByTestId('reset-contact-dialog');
    await expect(resetDialog).toContainText('Hidden from People');
    // It lists what it clears from Bob's current details.
    await expect(resetDialog.getByRole('listitem').filter({ hasText: 'Groups: Work VIPs' })).toHaveCount(1);
    await expect(resetDialog.getByRole('listitem').filter({ hasText: 'The name you gave: “Bobby Chen”' })).toHaveCount(
      1,
    );
    await page.getByTestId('reset-contact-confirm').click();
    await expect(resetDialog).toHaveCount(0);
    await expect.poll(() => contactOf('bob@icloud.com'), { timeout: 30_000 }).toBeTruthy();
    bob = contactOf('bob@icloud.com');
    await expect(page.locator('.contact-header__name')).toHaveText('bob@icloud.com');
    await expect(page.getByTestId('contact-hidden')).toContainText('Hidden from People');
    const resetBob = await page.evaluate((id) => window.brief.getContact(id), bob);
    expect(resetBob).toMatchObject({ displayName: 'bob@icloud.com', profile: { hidden: true, name: null } });
    expect(resetBob?.relationship ?? null).toBeNull();
    expect(resetBob?.groups ?? []).toEqual([]);
    expect(resetBob?.attention?.explicit).toBe(false);
    expect(await listed(bob)).toBe(false);
    expect(await vipCount()).toBe(0);
    expect(await bobRecords(bob)).toBe(bobGmail);
    // Bob stays hidden and reset through the relaunch below; Show in People comes after it.
    const bobAfterReset = bob;

    // WS-04 1.5: a created Contact holding Carol's Gmail address is deleted; Back to its page says it no
    // longer exists and opens no other Contact, and the address is a Contact again, found by Search with its records.
    const carol = 'carol@partner.example';
    const carolBefore = contactOf(carol);
    const carolRecords = (await page.evaluate((id) => window.brief.getContactSourceCounts(id), carolBefore)).gmail ?? 0;
    expect(carolRecords).toBeGreaterThan(0);
    const { contactId: deleteMe } = await page.evaluate(
      (value) =>
        window.brief.createContact({
          name: 'UAT Delete Me',
          identities: [{ kind: 'email', value, placement: 'move' }],
        }),
      carol,
    );
    await expect.poll(() => contactOf(carol), { timeout: 30_000 }).toBe(deleteMe);
    await go(page, '/contact/' + encodeURIComponent(deleteMe));
    await expect(page.locator('.contact-header__name')).toHaveText('UAT Delete Me');
    await openContactDetails(page, deleteMe);
    // A Contact the user created offers only Delete: no Reset details… and no Hide from People.
    await expect(page.getByTestId('contact-delete')).toHaveText('Delete contact…');
    await expect(page.getByTestId('contact-reset')).toHaveCount(0);
    await expect(page.getByTestId('contact-hide')).toHaveCount(0);
    await page.getByRole('button', { name: 'More actions' }).click();
    const more = page.getByRole('menu', { name: 'More actions' });
    await expect(more.getByRole('menuitem', { name: 'Reset details…' })).toHaveCount(0);
    await expect(more.getByRole('menuitem', { name: 'Hide from People' })).toHaveCount(0);
    await more.getByRole('menuitem', { name: 'Delete contact…' }).click();
    await page.getByTestId('delete-contact-confirm').click();
    // People writes the tab it opened into the address (restructure-people-three-tabs).
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/contacts(\?view=(review|all))?$/);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/contact/' + encodeURIComponent(deleteMe));
    const gone = page.getByTestId('people-detail-empty');
    await expect(gone).toContainText('This Contact no longer exists.');
    await expect(gone.getByRole('link', { name: 'People' })).toBeVisible();
    await expect(page.locator('.contact-header__name')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => location.hash)).toBe('#/contact/' + encodeURIComponent(deleteMe));
    expect(await page.evaluate((id) => window.brief.getContact(id), deleteMe)).toBeNull();
    const carolAfter = contactOf(carol);
    expect(carolAfter).not.toBe(deleteMe);
    await expect
      .poll(async () => (await page.evaluate((q) => window.brief.search(q), carol)).contacts.map((c) => c.id), {
        timeout: 60_000,
      })
      .toContain(carolAfter);
    expect((await page.evaluate((id) => window.brief.getContactSourceCounts(id), carolAfter)).gmail).toBe(carolRecords);

    // Layout: no screen scrolls sideways at the window's breakpoints, light or dark (DESIGN.md "Layout").
    for (const appearance of ['light', 'dark'] as const) {
      await page.evaluate((a) => {
        localStorage.setItem('brief.appearance', a);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, appearance);
      for (const width of [1440, 1280, 1100, 700]) {
        await page.setViewportSize({ width, height: 900 });
        for (const hash of [
          '/contacts?view=review',
          '/contacts?view=all',
          '/contacts?view=all&list=groups',
          '/contacts/identities',
          '/contacts?view=attention',
          '/contacts?view=attention&rules=messages',
          '/contact/' + encodeURIComponent(sam),
        ]) {
          await go(page, hash);
          await page.waitForTimeout(150);
          const overflow = await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth);
          expect(overflow, `${hash} at ${width}px, ${appearance}`).toBeLessThanOrEqual(1);
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Relaunch: every detail, group and share is kept, and so are Bob's hidden and reset states.
    await app!.close();
    app = undefined;
    page = await launch();
    expect(await page.evaluate((id) => window.brief.getContact(id), sam)).toMatchObject({
      displayName: 'Sammy Park',
      relationship: 'Brother',
      groups: [{ name: 'Close family' }],
    });
    expect(
      read<{ n: number }>("SELECT count(*) n FROM contact_identity_holders WHERE identity_value='+14155551234'"),
    ).toEqual({ n: 2 });
    expect((await page.evaluate(() => window.brief.listContactGroups())).groups.map((g) => g.name)).toEqual([
      'Close family',
      'Work VIPs',
    ]);
    // Bob is still hidden and reset: same ID, no name, relationship, Group or override of the user's, records kept.
    expect(contactOf('bob@icloud.com')).toBe(bobAfterReset);
    const bobRelaunched = await page.evaluate((id) => window.brief.getContact(id), bob);
    expect(bobRelaunched).toMatchObject({
      id: bobAfterReset,
      displayName: 'bob@icloud.com',
      profile: { hidden: true, name: null },
      groups: [],
      attention: { explicit: false },
    });
    expect(bobRelaunched?.relationship ?? null).toBeNull();
    expect(await listed(bob)).toBe(false);
    expect(await vipCount()).toBe(0);
    expect(await bobRecords(bob)).toBe(bobGmail);

    // Show in People after the relaunch lists him again, still without the details Reset cleared.
    await go(page, '/contact/' + encodeURIComponent(bob));
    await expect(page.getByTestId('contact-hidden')).toContainText('Hidden from People');
    await page.getByTestId('contact-hidden').getByRole('button', { name: 'Show in People' }).click();
    await expect(page.getByTestId('contact-hidden')).toHaveCount(0);
    await openContactDetails(page, bob);
    await expect(page.getByTestId('contact-hide')).toBeVisible();
    expect(await listed(bob)).toBe(true);
    expect(await vipCount()).toBe(0);
    expect((await page.evaluate((id) => window.brief.getContact(id), bob))?.profile?.hidden).toBe(false);
    // Relationship re-set here only for the Disconnect step below (details outlive their only records);
    // it is not evidence about Reset.
    await page.evaluate((id) => window.brief.updateContactProfile(id, { relationship: 'Colleague' }), bob);

    // Disconnect Gmail deleting its data: Bob's only records go, his details stay.
    const disconnected = await page.evaluate(async () => {
      const accountId = (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')!.accountId!;
      return window.brief.disconnectConnector('gmail', { retention: 'delete', accountId });
    });
    expect(disconnected.status).toBe('not-connected');
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContact(id), bob), { timeout: 90_000 })
      .toMatchObject({ relationship: 'Colleague', contentCount: 0 });

    // Merge Lena into Sammy from his page (refactoring-roadmap-2026-10 D8): the decision is saved and shown
    // pending at once, the backfill worker regroups and folds the details, and the Contacts change ends it.
    await go(page, '/contact/' + encodeURIComponent(sam));
    await expect(page.locator('.contact-header__name')).toHaveText('Sammy Park');
    await openContactDetails(page);
    const [samBefore, lenaBefore] = await page.evaluate(
      (ids) => Promise.all(ids.map((id) => window.brief.getContact(id))),
      [sam, alice],
    );
    // Source projection order can make Lena's held ID older than Sam's carded
    // ID. The oldest ID survives; a same-time tie prefers Sam's card. Test
    // that existing rule instead of depending on the formerly ignored placed
    // address merge to preserve the page's details regardless of the survivor.
    const survivor = read<{ id: string }>(
      'SELECT id FROM contacts WHERE id IN (?,?) ORDER BY created_at,(id=?) DESC LIMIT 1',
      samBefore!.id,
      lenaBefore!.id,
      samBefore!.id,
    ).id;
    const kept = survivor === samBefore!.id ? samBefore! : lenaBefore!;
    const dropped = survivor === samBefore!.id ? lenaBefore! : samBefore!;
    await page.evaluate(() => {
      const watch = { pending: false, regrouped: null as Promise<void> | null };
      watch.regrouped = new Promise<void>((resolve) => {
        const stop = window.brief.onSourceDataChanged((change) => {
          if (change.accountId !== 'contacts' || !watch.pending) return;
          stop();
          resolve();
        });
      });
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="contact-decision-pending"]')) watch.pending = true;
      }).observe(document.body, { childList: true, subtree: true });
      (window as unknown as { __merge: typeof watch }).__merge = watch;
    });
    await page.getByRole('button', { name: 'Merge with…' }).last().click();
    await page.getByPlaceholder('Search Contacts').fill('Lena Long');
    await page.getByRole('button', { name: 'Lena Long', exact: true }).click();
    // Merge with…'s confirmation names both Contacts and the survivor; nothing is recorded until Merge.
    await expect(page.getByTestId('merge-contact-dialog')).toContainText('Lena Long');
    await expect(page.getByTestId('merge-contact-dialog')).toContainText(
      "ID and details; empty fields take the other's.",
    );
    await page.getByTestId('merge-contact-confirm').click();
    await page.evaluate(() => (window as unknown as { __merge: { regrouped: Promise<void> } }).__merge.regrouped);
    await expect(page.getByTestId('contact-decision-pending')).toHaveCount(0);
    await expect(page.getByTestId('identity-email-long@example.com')).toBeVisible();
    // Both old links and Lena's placed address resolve to the actual survivor;
    // its own details win, and Sam's Group remains whichever ID survived.
    const merged = await page.evaluate((id) => window.brief.getContact(id), sam);
    expect(merged).toMatchObject({
      id: survivor,
      displayName: kept.displayName,
      relationship: kept.relationship,
      groups: [{ name: 'Close family' }],
    });
    expect((await page.evaluate((id) => window.brief.getContact(id), alice))?.id).toBe(survivor);
    expect(contactOf('long@example.com')).toBe(survivor);
    expect(
      await page.evaluate(
        async (name) =>
          (await window.brief.listContactsPage({ limit: 100, filter: 'all' })).items.some(
            (c) => c.displayName === name,
          ),
        dropped.displayName,
      ),
    ).toBe(false);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

/**
 * WS-04 task 3.6: stale Contact corrections are refused in words, and the happy paths still work. Each stale
 * step mutates through `window.brief` between what the page showed and the user's confirmation, as a
 * test-only concurrent edit. Synthetic Contacts use `.test` addresses; the split and Undo flows use the
 * Gmail fixture's Bob Chen and Carol Diaz, whose identities carry source records.
 */
test.describe('stale Contact corrections (WS-04 3.6)', () => {
  const ALPHA = 'uat-alpha@example.test';
  const BETA = 'uat-beta@example.test';
  const GAMMA = 'uat-gamma@example.test';

  /** One isolated owned profile, launched and relaunched on stock Electron. */
  const isolated = (_prefix: string, env: Record<string, string>) => {
    const owned = createTestProfile();
    const dir = owned.profileDir;
    let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
    const read = <T>(sql: string, ...args: unknown[]): T | undefined => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return db.prepare(sql).get(...args) as T | undefined;
      } finally {
        db.close();
      }
    };
    return {
      read,
      /** The Contact holding an identity now, or null before it is gathered. */
      holderOf: (value: string): string | null =>
        read<{ contact_id: string }>('SELECT contact_id FROM contact_identities WHERE identity_value=?', value)
          ?.contact_id ?? null,
      decisions: (): number => read<{ n: number }>('SELECT count(*) n FROM contact_decisions')?.n ?? 0,
      launch: async (): Promise<Page> => {
        app = await launchStockElectron(dir, {
          BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
          ...env,
        });
        const page = await app.firstWindow();
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForFunction(() => !!window.brief);
        return page;
      },
      close: async (): Promise<void> => {
        await app?.close();
        app = undefined;
      },
      dispose: async (): Promise<void> => {
        await app?.close();
        owned.cleanup();
      },
      /** The user signs in to the fixture Gmail with the default six (Bob Chen and Carol Diaz). */
      connectGmail: (page: Page): Promise<void> => connectGmailWithDefaultSix(app!, page, dir),
    };
  };
  const go = (page: Page, hash: string) =>
    page.evaluate((h) => {
      location.hash = h;
    }, hash);
  /** Open a Contact's page on its Contact details pane (D144); with a name, wait for it in the header. */
  const openContact = async (page: Page, id: string, name?: string): Promise<void> => {
    await go(page, '/contact/' + encodeURIComponent(id));
    if (name) await expect(page.locator('.contact-header__name')).toHaveText(name);
    await openContactDetails(page, id);
    await expect(page.getByTestId('contact-identities')).toBeVisible();
  };
  /** Three Contacts the user created, one `.test` address each. */
  const createUat = (page: Page) =>
    page.evaluate(
      async (values) => {
        const make = async (name: string, value: string) =>
          (await window.brief.createContact({ name, identities: [{ kind: 'email', value, placement: 'move' }] }))
            .contactId;
        return {
          alpha: await make('UAT Alpha', values[0]),
          beta: await make('UAT Beta', values[1]),
          gamma: await make('UAT Gamma', values[2]),
        };
      },
      [ALPHA, BETA, GAMMA] as const,
    );

  test('a merge confirmation whose Beta changed meanwhile is refused, names Beta, and records nothing', async () => {
    test.skip(process.platform !== 'darwin', 'Launched through the macOS TCC wrapper');
    test.setTimeout(180_000);
    const profile = isolated('brief-contact-stale-merge-e2e-', {});
    try {
      const page = await profile.launch();
      const uat = await createUat(page);
      await openContact(page, uat.alpha, 'UAT Alpha');
      await page.getByRole('button', { name: 'Merge with…' }).last().click();
      await page.getByPlaceholder('Search Contacts').fill('UAT Beta');
      await page.getByRole('button', { name: 'UAT Beta', exact: true }).click();
      const dialog = page.getByTestId('merge-contact-dialog');
      await expect(dialog).toContainText('Merge UAT Alpha and UAT Beta?');
      await expect(dialog.getByTestId('merge-contact-sides')).toContainText('1 identity');

      // Elsewhere, before Confirm: Beta and Gamma are merged.
      await page.evaluate(
        async ([b, g]) => window.brief.mergeContacts(b, g, (await window.brief.previewContactMerge(b, g)).digest),
        [uat.beta, uat.gamma] as const,
      );
      await expect.poll(() => profile.holderOf(GAMMA), { timeout: 30_000 }).toBe(profile.holderOf(BETA));
      const before = profile.decisions();

      await page.getByTestId('merge-contact-confirm').click();
      await expect(dialog.getByTestId('merge-contact-refusal')).toHaveText(
        'UAT Beta changed after you opened this. Nothing was merged; review it again.',
      );
      // The old preview is not shown as current, and nothing about Alpha was recorded.
      await expect(dialog.getByTestId('merge-contact-sides')).toHaveCount(0);
      await expect(dialog.getByTestId('merge-contact-confirm')).toHaveCount(0);
      expect(profile.decisions()).toBe(before);
      expect(
        profile.read<{ n: number }>(
          'SELECT count(*) n FROM contact_decisions WHERE a_value=? OR b_value=?',
          ALPHA,
          ALPHA,
        )?.n,
      ).toBe(0);
      expect(profile.holderOf(ALPHA)).toBe(uat.alpha);

      // Review again reads the pair as it is now: Beta holds Gamma's address too.
      await dialog.getByTestId('merge-contact-review').click();
      await expect(dialog.getByTestId('merge-contact-sides')).toContainText('2 identities');
      await expect(dialog.getByTestId('merge-contact-confirm')).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
      expect(profile.decisions()).toBe(before);
    } finally {
      await profile.dispose();
    }
  });

  test('Change… on an identity whose holders changed meanwhile is refused and shows who holds it now', async () => {
    test.skip(process.platform !== 'darwin', 'Launched through the macOS TCC wrapper');
    test.setTimeout(180_000);
    const profile = isolated('brief-contact-stale-holders-e2e-', {});
    try {
      const page = await profile.launch();
      const uat = await createUat(page);
      await go(page, '/contacts/identities');
      const row = page.getByTestId(`identity-row-${ALPHA}`);
      await expect(row).toContainText('UAT Alpha');
      await page.getByTestId(`identity-change-${ALPHA}`).click();
      const change = page.locator('.brief-cm-fieldset').filter({ hasText: `Who is ${ALPHA}?` });
      await expect(change.locator('.brief-cm-check')).toHaveText(['UAT Alpha']);

      // Elsewhere, before Save: Gamma's page attaches Alpha's address, shared.
      await page.evaluate(([g, value]) => window.brief.attachIdentity(g, 'email', value, 'share'), [
        uat.gamma,
        ALPHA,
      ] as const);
      await expect
        .poll(
          () =>
            profile.read<{ n: number }>('SELECT count(*) n FROM contact_identity_holders WHERE identity_value=?', ALPHA)
              ?.n,
          { timeout: 30_000 },
        )
        .toBe(2);
      // The user saves after the Identities list has heard of the change (its row names Gamma too), with
      // Change… still open on what it showed.
      await expect(row).toContainText('UAT Gamma');
      await expect(change).toBeVisible();
      await expect(change.locator('.brief-cm-check')).toHaveText(['UAT Alpha']);

      await change.getByTestId('identity-save').click();
      await expect(change.getByRole('alert')).toHaveText(
        'Who holds this changed while you were choosing. Here is who holds it now; choose again.',
      );
      await expect(change.locator('.brief-cm-check')).toHaveText(['UAT Alpha', 'UAT Gamma']);
      // Nothing was saved: both still hold it.
      expect(
        profile.read<{ n: number }>('SELECT count(*) n FROM contact_identity_holders WHERE identity_value=?', ALPHA)?.n,
      ).toBe(2);
    } finally {
      await profile.dispose();
    }
  });

  test('Merge with…, Not the same person and the Undo of each; a stale Undo is refused; all kept through relaunch', async () => {
    test.skip(process.platform !== 'darwin', 'Launched through the macOS TCC wrapper');
    test.setTimeout(300_000);
    const BOB = 'bob@icloud.com';
    const CAROL = 'carol@partner.example';
    const profile = isolated('brief-contact-corrections-e2e-', { BRIEF_GMAIL_FIXTURE: '1' });
    const pairRows = (decision: 'merge' | 'split'): number =>
      profile.read<{ n: number }>(
        `SELECT count(*) n FROM contact_decisions WHERE decision=? AND a_value IN (?,?) AND b_value IN (?,?)`,
        decision,
        BOB,
        CAROL,
        BOB,
        CAROL,
      )?.n ?? 0;
    const together = (): boolean => !!profile.holderOf(BOB) && profile.holderOf(BOB) === profile.holderOf(CAROL);
    const pending = (page: Page) => page.getByTestId('contact-decision-pending');
    const corrections = (page: Page) =>
      page.getByTestId('contact-identities').locator('.contact-identities__decisions > li');
    const correction = (page: Page, words: string) => corrections(page).filter({ hasText: words });
    /** Merge the pair through window.brief (setup, not the flow under test) and wait for the regrouping. */
    const mergeElsewhere = async (page: Page): Promise<void> => {
      await page.evaluate(
        async ([b, c]) => window.brief.mergeContacts(b, c, (await window.brief.previewContactMerge(b, c)).digest),
        [profile.holderOf(BOB)!, profile.holderOf(CAROL)!] as const,
      );
      await expect.poll(together, { timeout: 30_000 }).toBe(true);
    };
    /** "Not the same person" on Carol's address from Bob's page, settled. */
    const splitCarol = async (page: Page): Promise<void> => {
      await openContact(page, profile.holderOf(BOB)!);
      await page.getByTestId(`identity-actions-email-${CAROL}`).click();
      await page.getByRole('menuitem', { name: 'Not the same person' }).click();
      await expect.poll(together, { timeout: 30_000 }).toBe(false);
      await expect(pending(page)).toHaveCount(0);
      await openContact(page, profile.holderOf(BOB)!);
      await expect(page.getByTestId(`identity-email-${CAROL}`)).toHaveCount(0);
      await expect(correction(page, 'are not the same person')).toHaveCount(1);
    };
    try {
      let page = await profile.launch();
      await profile.connectGmail(page);
      await expect
        .poll(() => [profile.holderOf(BOB), profile.holderOf(CAROL)].every(Boolean), { timeout: 90_000 })
        .toBe(true);
      expect(together()).toBe(false);

      // Merge with… through its confirmation, from Bob's page.
      await openContact(page, profile.holderOf(BOB)!);
      await page.getByRole('button', { name: 'Merge with…' }).last().click();
      await page.getByPlaceholder('Search Contacts').fill('carol@partner');
      await page.getByRole('button', { name: CAROL, exact: true }).click();
      const dialog = page.getByTestId('merge-contact-dialog');
      await expect(dialog).toContainText(`Merge ${BOB} and ${CAROL}?`);
      await page.getByTestId('merge-contact-confirm').click();
      await expect(dialog).toHaveCount(0);
      await expect.poll(together, { timeout: 30_000 }).toBe(true);
      await expect(pending(page)).toHaveCount(0);
      expect(pairRows('merge')).toBe(1);
      await openContact(page, profile.holderOf(BOB)!);
      await expect(page.getByTestId(`identity-email-${CAROL}`)).toBeVisible();
      await expect(correction(page, 'are the same person')).toHaveCount(1);

      // Undo of the merge: the two are apart again and the correction is gone.
      await correction(page, 'are the same person').getByRole('button', { name: 'Undo' }).click();
      await expect.poll(together, { timeout: 30_000 }).toBe(false);
      await expect(pending(page)).toHaveCount(0);
      expect(pairRows('merge')).toBe(0);
      await openContact(page, profile.holderOf(BOB)!);
      await expect(page.getByTestId(`identity-email-${CAROL}`)).toHaveCount(0);
      await expect(corrections(page)).toHaveCount(0);

      // Not the same person on a merged Contact, then its Undo: the split goes, and no rule joins them again.
      await mergeElsewhere(page);
      await splitCarol(page);
      expect(pairRows('split')).toBe(1);
      await correction(page, 'are not the same person').getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => pairRows('split'), { timeout: 30_000 }).toBe(0);
      await expect(pending(page)).toHaveCount(0);
      await expect(corrections(page)).toHaveCount(0);
      expect(together()).toBe(false);

      // A stale Undo: the split is listed, then Carol is merged back before the page hears of it. Undo of the
      // split, from the page that still lists it, is refused, and the merge stands.
      await mergeElsewhere(page);
      await splitCarol(page);
      const undoSplit = correction(page, 'are not the same person').getByRole('button', { name: 'Undo' });
      await expect(undoSplit).toBeEnabled();
      await undoSplit.evaluate(
        async (button, [b, c]) => {
          await window.brief.mergeContacts(b, c, (await window.brief.previewContactMerge(b, c)).digest);
          // Same task as the merge's answer: its regrouping is announced only after the backfill worker's pass,
          // so the page still lists the split it showed.
          (button as HTMLButtonElement).click();
        },
        [profile.holderOf(BOB)!, profile.holderOf(CAROL)!] as const,
      );
      await expect(page.getByTestId('contact-decision-error')).toHaveText(
        'Could not update this Contact: This decision changed after the list was shown. Nothing was undone; review it again.',
      );
      await expect.poll(together, { timeout: 30_000 }).toBe(true);
      expect(pairRows('merge')).toBe(1);
      expect(pairRows('split')).toBe(0);
      // The page re-reads its corrections: the merge is listed, the split is not.
      await expect(correction(page, 'are the same person')).toHaveCount(1);
      await expect(correction(page, 'are not the same person')).toHaveCount(0);
      await expect(page.getByTestId(`identity-email-${CAROL}`)).toBeVisible();

      // Relaunch: the merge, and only it, is kept and listed.
      await profile.close();
      page = await profile.launch();
      expect(together()).toBe(true);
      expect(pairRows('merge')).toBe(1);
      expect(pairRows('split')).toBe(0);
      await openContact(page, profile.holderOf(BOB)!);
      await expect(page.getByTestId(`identity-email-${CAROL}`)).toBeVisible();
      await expect(correction(page, 'are the same person')).toHaveCount(1);
      await expect(correction(page, 'are not the same person')).toHaveCount(0);
    } finally {
      await profile.dispose();
    }
  });
});
