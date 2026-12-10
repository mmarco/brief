/**
 * Source-card replacement for the retired contact-md/QMD integration flow, and
 * Contact decisions off the main thread (refactoring-roadmap-2026-10 D8): a
 * merge and a split answer `{ pending: true }` at once, regroup in the backfill
 * worker and announce a Contacts change; a decision made while that worker is
 * down is applied by the worker the request forks. Apple Contacts reads the fixture iCloud through the browser session
 * (add-browser-session-sources task 17.9), with the cards of Sam and Jo Park, who share one home phone, added before the
 * Apple sign-in; Messages keeps its stub.
 */
import { test, expect, type Page } from '@playwright/test';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { openContactDetails } from './helpers/contactDetails';
import { createTestProfile } from './helpers/profileOwnership';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { APPLE_FIXTURE_EMAIL, holdAppleCalendarBack } from './helpers/appleBrowserFixture';
import { signInInWindow } from './helpers/browserSessionWindow';

/** The cards of Sam and Jo Park in the fixture iCloud Contacts: they share one home phone. */
const PARK_CARDS = [
  {
    contactId: 'park-sam',
    firstName: 'Sam',
    lastName: 'Park',
    phones: [{ field: '+1 617 555 0100', label: 'HOME' }],
    emailAddresses: [{ field: 'sam.park@example.com', label: 'HOME' }],
  },
  {
    contactId: 'park-jo',
    firstName: 'Jo',
    lastName: 'Park',
    phones: [{ field: '+1 617 555 0100', label: 'HOME' }],
    emailAddresses: [{ field: 'jo.park@example.com', label: 'HOME' }],
  },
];

test('Contacts cards and Messages stay independent through reimport, Delete and relaunch', async () => {
  test.skip(process.platform !== 'darwin', 'Apple Contacts and the Messages stub run on macOS');
  test.setTimeout(240_000);
  const owned = createTestProfile();
  const dir = owned.profileDir;
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  const env = {
    BRIEF_CONTACTS_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
  };
  const launch = async () => {
    app = await launchStockElectron(dir, env);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  try {
    let page = await launch();
    // The user signs in to the fixture Apple Account; the Parks' cards are in its iCloud Contacts.
    const running = app!;
    const connected = page.evaluate(() => window.brief.connectConnector('apple-contacts'));
    await signInInWindow(realpathSync(dir), () =>
      running.evaluate(
        (_electron, o) => {
          const fixture = (
            globalThis as unknown as {
              __briefBrowserFixture: {
                complete(provider: string, who: { email: string }): void;
                icloud: { contacts: { put(card: unknown): void } };
              };
            }
          ).__briefBrowserFixture;
          for (const card of o.cards) fixture.icloud.contacts.put(card);
          fixture.complete('apple', { email: o.email });
        },
        { cards: PARK_CARDS, email: APPLE_FIXTURE_EMAIL },
      ),
    );
    expect((await connected).status).toBe('connected');
    await holdAppleCalendarBack(page, dir, 'apple-contacts');
    const messages = await page.evaluate(() => window.brief.connectConnector('imessage'));
    expect(messages.status, `imessage: ${messages.error ?? ''}`).toBe('connected');
    const cards = async () =>
      page.evaluate(async () =>
        (await window.brief.sourceSearch({ query: 'Park', mode: 'lexical', k: 50 })).hits.filter(
          (hit) => hit.source === 'apple-contacts',
        ),
      );
    await expect
      .poll(async () => {
        const hits = await cards();
        return new Set(hits.map((hit) => hit.recordId)).size;
      })
      .toBeGreaterThanOrEqual(2);
    const first = await cards();
    expect(first.some((hit) => hit.title?.includes('Sam Park'))).toBe(true);
    expect(first.some((hit) => hit.title?.includes('Jo Park'))).toBe(true);
    expect(existsSync(join(dir, 'contact-md'))).toBe(false);

    // A merge and a split: each answers pending once committed, and the regrouping follows the Contacts change.
    const parks = async () =>
      page.evaluate(async () =>
        (await window.brief.listContactsPage({ limit: 100, filter: 'all' })).items
          .filter((c) => c.displayName.endsWith('Park'))
          .map((c) => ({ id: c.id, name: c.displayName })),
      );
    await expect.poll(async () => (await parks()).length, { timeout: 60_000 }).toBe(2);
    const [sam, jo] = (await parks()).sort((a, b) => a.name.localeCompare(b.name)).reverse();
    expect([sam!.name, jo!.name]).toEqual(['Sam Park', 'Jo Park']);
    const merged = await decided(page, 'merge', [sam!.id, jo!.id]);
    expect(merged).toEqual({ pending: true });
    await expect.poll(async () => (await parks()).length).toBe(1);
    const together = (await parks())[0]!.id;
    const composition = await page.evaluate((id) => window.brief.getContactComposition(id), together);
    const joCard = composition!.identities.find((i) => i.kind === 'card' && i.label.includes('Jo'))!;
    expect(composition!.identities.filter((i) => i.kind === 'card')).toHaveLength(2);
    const split = await decided(page, 'split', [together, joCard.value]);
    expect(split).toEqual({ pending: true });
    await expect.poll(async () => (await parks()).length).toBe(2);

    // The backfill worker is down when the user changes a kind: the decision is saved and shown pending,
    // and the pass runs in the worker the request forks.
    const backfillWorkers = (): Promise<number[]> =>
      app!.evaluate(({ app: electronApp }) =>
        electronApp
          .getAppMetrics()
          .filter((m) => m.type === 'Utility' && m.name === 'brief-backfill')
          .map((m) => m.pid),
      );
    await expect.poll(async () => (await backfillWorkers()).length).toBe(1);
    const killed = (await backfillWorkers())[0]!;
    const person = (await parks()).find((c) => c.name === 'Sam Park')!.id;
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, person);
    // Person or Service is in the Contact details pane, behind the header's Edit (add-contact-ask-and-reply D144).
    await openContactDetails(page, person);
    await expect(
      page.getByRole('group', { name: 'Person or Service' }).getByRole('button', { name: 'Service', exact: true }),
    ).toBeVisible();
    await page.evaluate(() => {
      const seen = { pending: false };
      (window as unknown as { __pendingSeen: typeof seen }).__pendingSeen = seen;
      const look = () => {
        if (document.querySelector('[data-testid="contact-decision-pending"]')) seen.pending = true;
      };
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
    });
    process.kill(killed, 'SIGKILL');
    await expect.poll(backfillWorkers).not.toContain(killed);
    await page
      .getByRole('group', { name: 'Person or Service' })
      .getByRole('button', { name: 'Service', exact: true })
      .click();
    await expect(
      page.getByRole('group', { name: 'Person or Service' }).getByRole('button', { name: 'Service', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
    await expect(page.getByTestId('contact-decision-pending')).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { __pendingSeen: { pending: boolean } }).__pendingSeen.pending),
    ).toBe(true);
    const replacement = await backfillWorkers();
    expect(replacement).toHaveLength(1);
    expect(replacement[0]).not.toBe(killed);

    const reimport = await page.evaluate(() => window.brief.connectConnector('apple-contacts'));
    expect(reimport.status).toBe('connected');
    const second = await cards();
    expect(new Set(second.map((hit) => hit.recordId))).toEqual(new Set(first.map((hit) => hit.recordId)));

    const deleted = await page.evaluate(() =>
      window.brief.disconnectConnector('apple-contacts', { retention: 'delete' }),
    );
    expect(deleted.status).toBe('not-connected');
    await expect.poll(async () => (await cards()).length).toBe(0);
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await window.brief.sourceSearch({ query: 'hey from fixture', mode: 'lexical', k: 50 })).hits.filter(
              (hit) => hit.source === 'imessage',
            ).length,
        ),
      )
      .toBeGreaterThan(0);
    await app!.close();
    app = undefined;
    page = await launch();
    expect((await cards()).length).toBe(0);
    expect(
      await page.evaluate(
        async () =>
          (await window.brief.sourceSearch({ query: 'hey from fixture', mode: 'lexical', k: 50 })).hits.filter(
            (hit) => hit.source === 'imessage',
          ).length,
      ),
    ).toBeGreaterThan(0);
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      expect(
        (
          db.prepare("SELECT count(*) n FROM source_records WHERE kind='apple-contacts' AND state='live'").get() as {
            n: number;
          }
        ).n,
      ).toBe(0);
      expect(
        (
          db.prepare("SELECT count(*) n FROM source_records WHERE kind='imessage' AND state='live'").get() as {
            n: number;
          }
        ).n,
      ).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

/**
 * Make a Contact decision through the window's API and resolve, with what the
 * decision answered, at the first Contacts change after that answer.
 */
function decided(page: Page, kind: 'merge' | 'split', args: [string, string]): Promise<unknown> {
  return page.evaluate(
    ([decision, a, b]) =>
      new Promise<unknown>((resolve, reject) => {
        let answer: unknown;
        const stop = window.brief.onSourceDataChanged((change) => {
          // A Contacts change from before the answer (the periodic projection) is not this decision's.
          if (change.accountId !== 'contacts' || answer === undefined) return;
          stop();
          resolve(answer);
        });
        const run =
          decision === 'merge'
            ? window.brief.previewContactMerge(a, b).then(({ digest }) => window.brief.mergeContacts(a, b, digest))
            : window.brief.splitContactIdentity(a, { kind: 'card', value: b });
        run.then(
          (result) => {
            answer = result;
          },
          (error: unknown) => {
            stop();
            reject(error instanceof Error ? error : new Error(String(error)));
          },
        );
      }),
    [kind, ...args] as const,
  );
}
