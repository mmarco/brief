import { test, expect } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, clearFixtureMailbox, defaultSixGmailMessages } from './helpers/gmailFixtureMail';
import { launchStockElectron } from './helpers/stockElectronLaunch';

/**
 * Consolidated Contacts end to end (canonical-contact-dedup).
 *
 * The earlier local Contacts cards, seeded as retained records (add-browser-session-sources task 17.10), hold two
 * cards, Sam Park and Jo Park, that share one home phone. Since add-contact-management a phone on two cards no longer
 * merges them (reversing the 2026-09-22 rule): both Contacts hold the line. The fixture Gmail, with the removed gog
 * fixture's default six, suggests a name for a sender no card holds. Together they cover a shared identity, a person
 * with no card, and the user's merge and split.
 */
const env = { BRIEF_GMAIL_FIXTURE: '1', BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1' };

test('a Contact opens its grouped review and only the confirmed selection merges', async () => {
  test.setTimeout(120_000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    await seedRetainedAppleFixtures(profile.profileDir, { contacts: true, nameMatches: true });
    app = await launchStockElectron(profile.profileDir, env);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const matches = () =>
      page.evaluate(async () =>
        (await window.brief.listPeopleReview({ section: 'same-person', limit: 50 })).items.find(
          (item) => item.kind === 'name-match',
        ),
      );
    await expect.poll(async () => (await matches())?.candidates.length).toBe(3);
    const member = (await matches())!.candidates[2]!;
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, member.contactId);
    await page.getByTestId('contact-review-matches').click();
    await expect(page.getByRole('tab', { name: /^Review/ })).toHaveAttribute('aria-selected', 'true');
    const rows = page.getByTestId('review-name-match-candidate');
    await expect(rows).toHaveCount(3);
    await expect(page.getByTestId('review-name-match-preview')).toBeDisabled();
    for (const address of ['alice@example.com', 'alice.lin@example.org'])
      await rows.filter({ hasText: address }).getByRole('checkbox').check();
    await page.getByTestId('review-name-match-preview').click();
    await expect(page.getByTestId('review-name-match-confirm')).toBeVisible();
    expect((await matches())?.candidates).toHaveLength(3);
    await page.getByTestId('review-name-match-confirm').click();
    await expect.poll(async () => (await matches())?.candidates.length, { timeout: 30_000 }).toBe(2);
    expect((await matches())?.candidates.some((c) => c.identifier === 'alice.reversed@example.org')).toBe(true);
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    await expect(page.getByRole('tab', { name: 'All contacts' })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('tab', { name: /^Review/ }).click();
    await page.getByTestId('review-name-match-dismiss').click();
    await expect.poll(matches).toBeUndefined();
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('keeps cards that share only a phone as two people holding it, keeps card-less senders, and obeys the user', async () => {
  test.setTimeout(240_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  await seedRetainedAppleFixtures(dir, { contacts: true });
  const launch = (): ReturnType<typeof launchStockElectron> => launchStockElectron(dir, env);
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  const read = <T>(sql: string): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get() as T;
    } finally {
      db.close();
    }
  };
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    if (process.platform === 'win32') page.setDefaultTimeout(15000);
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.listAppleSourceCards(null, 100)).items.length))
      .toBe(5);
    // The Gmail fixture's Bob Chen has no card: his message supplies a name
    // suggestion, while his Contact keeps its email as the official title.
    const running = app;
    await connectGoogleFixture(running, page, dir, undefined, {
      beforeSignIn: async () => {
        await clearFixtureMailbox(running);
        await addGmailMessages(running, defaultSixGmailMessages());
      },
    });
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count,
          ),
        { timeout: 60_000 },
      )
      .toBe(6);

    // Both Parks are on one home phone: two people, both holding the line,
    // each Contact saying it is shared with the other.
    await expect
      .poll(
        () =>
          read<{ n: number }>("SELECT count(*) n FROM contact_identity_holders WHERE identity_value='+16175550100'"),
        { timeout: 60_000 },
      )
      .toEqual({ n: 2 });
    const parks = read<{ contact_id: string }>(
      "SELECT contact_id FROM contact_identities WHERE identity_value='+16175550100'",
    );
    const one = await page.evaluate((id) => window.brief.getContactComposition(id), parks.contact_id);
    expect(one!.identities.filter((i) => i.kind === 'card')).toHaveLength(1);
    expect(one!.identities.find((i) => i.kind === 'phone')).toMatchObject({ origin: 'shared', attachedRule: 'shared' });
    expect(one!.identities.find((i) => i.kind === 'phone')!.shared!.holders).toHaveLength(1);
    expect(one!.kind).toBe('person');
    const other = read<{ contact_id: string }>(
      `SELECT contact_id FROM contact_identity_holders WHERE identity_value='+16175550100' AND contact_id<>'${parks.contact_id}'`,
    );
    // Where an identity is now: decisions answer once saved and regroup in the backfill worker
    // (refactoring-roadmap-2026-10 D8), so the spec follows identities, not the answer.
    const holderOf = (value: string): string =>
      read<{ contact_id: string }>(`SELECT contact_id FROM contact_identities WHERE identity_value='${value}'`)
        .contact_id;
    const cardOf = (contactId: string): string =>
      read<{ v: string }>(
        `SELECT identity_value v FROM contact_identities WHERE contact_id='${contactId}' AND identity_kind='card'`,
      ).v;
    const samCard = cardOf(parks.contact_id),
      otherCard = cardOf(other.contact_id);
    // The user says they are one person after all: a merge outranks the rule.
    // Merge with…'s confirmation: the preview's digest is the state the merge is confirmed against.
    const joined = await page.evaluate(
      async (ids) => {
        const [left, right] = ids as [string, string];
        const { digest } = await window.brief.previewContactMerge(left, right);
        return window.brief.mergeContacts(left, right, digest);
      },
      [parks.contact_id, other.contact_id] as const,
    );
    expect(joined).toEqual({ pending: true });
    await expect.poll(() => holderOf(otherCard) === holderOf(samCard), { timeout: 30_000 }).toBe(true);
    parks.contact_id = holderOf(samCard);
    const together = (await page.evaluate((id) => window.brief.getContactComposition(id), parks.contact_id))!;
    expect(together.identities.filter((i) => i.kind === 'card')).toHaveLength(2);
    expect(together.identities.map((i) => i.attachedRule)).toContain('user-merge');

    // A sender no card holds is a person too.
    await expect
      .poll(
        () => read<{ n: number }>("SELECT count(*) n FROM contact_identities WHERE identity_value='bob@icloud.com'"),
        { timeout: 60_000 },
      )
      .toEqual({ n: 1 });
    const sender = read<{ contact_id: string; display_name: string }>(
      `SELECT i.contact_id,c.display_name FROM contact_identities i JOIN contacts c ON c.id=i.contact_id
        WHERE i.identity_value='bob@icloud.com'`,
    );
    // A message name does not establish an official Contact name.
    expect(sender.display_name).toBe('bob@icloud.com');
    const senderDetail = await page.evaluate((id) => window.brief.getContact(id), sender.contact_id);
    expect(senderDetail).toMatchObject({ nameKnown: false, kind: 'person' });
    expect(senderDetail!.contentCount).toBeGreaterThan(0);

    // The user takes one Park back out; it becomes its own Contact.
    const jo = together!.identities.find((i) => i.kind === 'card' && i.label.includes('Jo'))!;
    const split = await page.evaluate(
      ([id, identity]) => window.brief.splitContactIdentity(id as string, identity as { kind: 'card'; value: string }),
      [parks.contact_id, { kind: jo.kind, value: jo.value }] as const,
    );
    expect(split).toEqual({ pending: true });
    await expect.poll(() => holderOf(jo.value) !== parks.contact_id, { timeout: 30_000 }).toBe(true);
    const splitId = holderOf(jo.value);
    const remaining = await page.evaluate((id) => window.brief.getContactComposition(id), parks.contact_id);
    expect(remaining!.identities.filter((i) => i.kind === 'card')).toHaveLength(1);
    expect(remaining!.decisions.map((d) => d.decision)).toContain('split');
    // The card the merged Contact keeps after the split: which Park it is depends on which Contact
    // the first query named, so follow the card itself.
    const keptCard = remaining!.identities.find((i) => i.kind === 'card')!.value;
    // The line is shared again, by both.
    expect(
      read<{ n: number }>("SELECT count(*) n FROM contact_identity_holders WHERE identity_value='+16175550100'"),
    ).toEqual({ n: 2 });

    // It stays split across a relaunch while the cards still share the number
    // and the import runs again.
    await app.close();
    app = undefined;
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(
        () =>
          page.evaluate(
            async (ids) => {
              const [left, right] = ids as [string, string];
              const a = await window.brief.getContactComposition(left);
              const b = await window.brief.getContactComposition(right);
              return a && b ? a.contactId !== b.contactId : null;
            },
            [parks.contact_id, splitId] as const,
          ),
        { timeout: 60_000 },
      )
      .toBe(true);

    // And the user can put two Contacts together by hand.
    const merged = await page.evaluate(
      async (ids) => {
        const [left, right] = ids as [string, string];
        const { digest } = await window.brief.previewContactMerge(left, right);
        return window.brief.mergeContacts(left, right, digest);
      },
      [parks.contact_id, sender.contact_id] as const,
    );
    expect(merged).toEqual({ pending: true });
    await expect.poll(() => holderOf('bob@icloud.com') === holderOf(keptCard), { timeout: 30_000 }).toBe(true);
    const withSender = await page.evaluate((id) => window.brief.getContactComposition(id), holderOf(keptCard));
    expect(withSender!.identities.map((i) => i.attachedRule)).toContain('user-merge');
    expect(withSender!.identities.some((i) => i.value === 'bob@icloud.com')).toBe(true);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
