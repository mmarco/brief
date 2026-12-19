/**
 * WhatsApp end to end on the browser path with fixture pages (add-whatsapp-source, moved to the browser session by
 * add-browser-session-sources task 17.7): the test Chromium, the fixture pairing page and the fixture WhatsApp Web
 * (e2e/helpers/whatsappSending.ts). Covers: pair from Settings, the first import, Content, an image download, the
 * Contact of a sender, the limit of 1 number, a session that the phone ended, Sign in again with a deletion and a new
 * message, Disconnect with Keep and a relaunch. Also the 7-day unread start and reactions. Owned temporary profile on
 * the stock Electron; the dev bundle is not involved.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import sharp from 'sharp';
import type { WaFixtureChat } from '../src/connectors/whatsapp/browser/__fixtures__/whatsappWeb';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { connectInProcess } from '../src/mcp/inProcess';
import { conversationHref } from '../src/shared/web/chat';
import { createTestProfile } from './helpers/profileOwnership';
import { openContent, openSettings } from './helpers/settings';
import {
  ACCOUNT_KEY,
  ANA_PAGE,
  connectWhatsappFixture,
  launchWhatsappFixture,
  pairWhatsappFixture,
  whatsappFixture,
} from './helpers/whatsappSending';

/** The default fixture chats' 6 messages, and 1 from a sender whose number is a valid E.164 number. */
const FIRST_IMPORT = 7;
/** The fixture's 555 numbers are no valid E.164 numbers: this sender's is, so a Contact can recognise it. */
const SILVA = { jid: '14155551234@c.us', name: 'Ana Silva', number: '+14155551234' };
const CHECK_MS = 120_000;
const DAY = 86_400_000;

function queries(dir: string) {
  const q = <T>(sql: string, ...args: unknown[]): T => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  return { q, n: (sql: string, ...args: unknown[]): number => q<{ n: number }>(sql, ...args).n };
}

const stateOf = async (page: Page): Promise<string | undefined> =>
  (await page.evaluate(() => window.brief.listConnectorStatus()))
    .find((s) => s.id === 'whatsapp')
    ?.accounts?.find((a) => a.key === 'whatsapp:+15550001234')?.state;

/** Sign in again to the account in a new launch; `beforePairing` changes the fixture WhatsApp Web first. */
async function signInAgain(
  app: ElectronApplication,
  page: Page,
  dir: string,
  beforePairing?: () => Promise<unknown>,
): Promise<void> {
  const connected = await pairWhatsappFixture(
    app,
    dir,
    () => page.evaluate((accountKey) => window.brief.connectConnector('whatsapp', { accountKey }), ACCOUNT_KEY),
    beforePairing ? { beforePairing } : {},
  );
  expect(connected.error).toBeUndefined();
}

test('WhatsApp: a captionless portrait and a captioned landscape open from enlarged previews', async () => {
  test.setTimeout(180000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  const { q } = queries(dir);
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchWhatsappFixture(dir, []);
    app = launched.app;
    const { page } = launched;
    await openSettings(page, 'whatsapp');
    const running = app;
    await pairWhatsappFixture(running, dir, () => page.getByTestId('add-whatsapp-account').click(), {
      beforePairing: async () => {
        const images = await Promise.all(
          [80, 160].map(async (width) =>
            (
              await sharp({ create: { width, height: 240 - width, channels: 3, background: '#439787' } })
                .png()
                .toBuffer()
            ).toString('base64'),
          ),
        );
        await running.evaluate((_electron, pngs) => {
          const fixture = (globalThis as unknown as { __briefBrowserFixture: { whatsapp: { chats: WaFixtureChat[] } } })
            .__briefBrowserFixture.whatsapp;
          const family = fixture.chats.find((c) => c.name === 'Family')!;
          pngs.forEach((png, i) => {
            const message = family.messages.find((m) => m.id === 'FAM' + (i + 1))!;
            message.kind = 'image';
            message.media = { mime: 'image/png', bytes: Buffer.from(png, 'base64') };
            if (!i) delete message.text;
          });
        }, images);
      },
    });
    await expect
      .poll(() => queries(dir).n("SELECT count(*) n FROM whatsapp_messages WHERE message_id IN ('FAM1','FAM2')"), {
        timeout: CHECK_MS,
      })
      .toBe(2);
    const fam2 = q<{ id: string }>("SELECT record_id id FROM whatsapp_messages WHERE message_id='FAM2'").id;
    const fam1 = q<{ id: string }>("SELECT record_id id FROM whatsapp_messages WHERE message_id='FAM1'").id;
    for (const id of [fam1, fam2]) {
      await expect
        .poll(() => page.evaluate((id) => window.brief.inspectContent(id), id), { timeout: 30000 })
        .toMatchObject({ attachments: [{ mediaType: 'image', state: 'downloaded' }] });
      const target = await page.evaluate((id) => window.brief.chatRecordTarget(id), id);
      expect(target).not.toBeNull();
      await page.evaluate(
        (href) => {
          location.hash = href;
        },
        conversationHref(target!.conversation, id, target!.parentId ?? undefined),
      );
      const message = page.locator(`[data-chat-record="${id}"]`);
      await expect(message).toBeVisible({ timeout: 30000 });
      const preview = message.locator('.message-media-strip--whatsapp button');
      await expect(preview).toBeVisible({ timeout: 30000 });
      await expect(message).not.toContainText(/this item has no body/i);
      await expect(preview).toHaveCSS('width', '168px');
      await expect(preview).toHaveCSS('height', '144px');
      await expect(preview.locator('img')).toHaveCSS('max-height', '126px', { timeout: 30000 });
      await expect
        .poll(() => preview.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
      await preview.click();
      const viewer = page.getByTestId('pane-media-preview');
      await expect(viewer.locator('.yarl__slide_current img')).toBeVisible();
      await expect(message.locator('.yarl__slide_current img')).toHaveCount(0);
      if (id === fam2) await expect(message).toContainText('The lake');
      await viewer.getByRole('button', { name: 'Close preview' }).click();
      await expect(preview).toBeFocused();
    }
    await page.setViewportSize({ width: 380, height: 720 });
    const strip = page.locator(`[data-chat-record="${fam2}"] .message-media-strip--whatsapp`);
    await expect(strip).toHaveCSS('flex-wrap', 'wrap');
    await expect.poll(() => strip.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('WhatsApp: pair, import, Content, media, Contacts, the number limit, Sign in again and Disconnect', async ({}, testInfo) => {
  test.setTimeout(480_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  const { q, n } = queries(dir);
  let app: ElectronApplication | undefined;
  const output: string[] = [];
  const summaries = (page: Page) =>
    page.evaluate(async () => (await window.brief.inspectionSummaries()).filter((s) => s.source === 'whatsapp'));
  try {
    let page: Page;
    ({ app, page } = await launchWhatsappFixture(dir, output));

    // ── Pair from Settings: WhatsApp Web's own pairing in the visible window, then the first import ──
    await openSettings(page, 'whatsapp');
    const running = app;
    await pairWhatsappFixture(running, dir, () => page.getByTestId('add-whatsapp-account').click(), {
      beforePairing: () =>
        whatsappFixture(running).addChat({
          jid: SILVA.jid,
          name: SILVA.name,
          messages: [
            { id: 'SILVA1', at: Date.now() - 3_600_000, text: 'The place', offscreen: true, senderName: SILVA.name },
          ],
        }),
    });
    await expect(page.getByTestId(`account-whatsapp-${ACCOUNT_KEY}`)).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await summaries(page))[0]?.count, { timeout: CHECK_MS }).toBe(FIRST_IMPORT);
    const account = (await summaries(page))[0]!.accountId!;
    // Direct and group chats only: no Channel, no status.
    expect(
      n("SELECT count(*) n FROM whatsapp_messages WHERE chat_jid LIKE '%@newsletter' OR chat_jid LIKE 'status@%'"),
    ).toBe(0);
    expect(n("SELECT count(*) n FROM whatsapp_chats WHERE kind='group' AND name='Family'")).toBe(1);

    // ── Content: the stored items, a detail with its parties, the group image downloaded ──
    await openContent(page);
    await page.getByRole('tab', { name: /^WhatsApp/ }).click();
    await expect(page.getByText(`${FIRST_IMPORT} stored items`)).toBeVisible();
    const silva1 = q<{ id: string }>("SELECT record_id id FROM whatsapp_messages WHERE message_id='SILVA1'").id;
    expect(await page.evaluate((id) => window.brief.inspectContent(id), silva1)).toMatchObject({
      source: 'whatsapp',
      chat: { name: SILVA.name, kind: 'direct' },
      bodyMd: 'The place',
      participants: [
        { role: 'sender', self: false, address: SILVA.number },
        { role: 'to', self: true },
      ],
    });
    await expect.poll(async () => (await summaries(page))[0]?.storedAttachments, { timeout: CHECK_MS }).toBe(1);
    const fam2 = q<{ id: string }>("SELECT record_id id FROM whatsapp_messages WHERE message_id='FAM2'").id;
    expect(await page.evaluate((id) => window.brief.inspectContent(id), fam2)).toMatchObject({
      attachments: [{ mediaType: 'image', state: 'downloaded' }],
    });

    // ── Contacts: the sender's number is one person ──
    await expect
      .poll(
        () => n('SELECT count(DISTINCT contact_id) n FROM contact_identities WHERE identity_value=?', SILVA.number),
        {
          timeout: 60_000,
        },
      )
      .toBe(1);

    // ── A second number is refused before any window opens (D2). The connect block states the limit and offers no
    // Link (clarify-source-connection-settings D3); a Connect from main adds no account. ──
    await openSettings(page, 'whatsapp');
    const linkBlock = page.getByTestId('connect-block-whatsapp');
    await expect(linkBlock.getByTestId('connect-block-state')).toContainText('Brief can link only 1 WhatsApp number.');
    await expect(page.getByTestId('add-whatsapp-account')).toHaveCount(0);
    await page.evaluate(() => window.brief.connectConnector('whatsapp'));
    expect(n("SELECT count(*) n FROM source_accounts WHERE source='whatsapp'")).toBe(1);

    // ── While Brief is closed, the phone ends the session: Sign in again needed, records kept ──
    await app.close();
    // Reproduce a pre-fix body on this closed, owned fixture only.
    const legacy = new Database(join(dir, 'brief.db'), { fileMustExist: true });
    try {
      legacy
        .prepare(
          "UPDATE whatsapp_messages SET body='',normalized_body='',body_status='failed',normalized_status='failed' WHERE record_id=?",
        )
        .run(silva1);
    } finally {
      legacy.close();
    }
    ({ app, page } = await launchWhatsappFixture(dir, output));
    await expect.poll(() => stateOf(page), { timeout: CHECK_MS }).not.toBe('connected');
    await openSettings(page, 'whatsapp');
    await expect(page.getByTestId(`account-whatsapp-${ACCOUNT_KEY}`)).toContainText('Sign-in needed');
    expect(n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', account)).toBe(FIRST_IMPORT);

    // ── Sign in again: Dee deleted her message for everyone and Ana wrote again; no duplicates ──
    const fixture = whatsappFixture(app);
    await signInAgain(app, page, dir, async () => {
      await fixture.addChat({
        jid: SILVA.jid,
        name: SILVA.name,
        messages: [
          {
            id: 'SILVA1',
            at: Date.now() - 3_600_000,
            text: 'Recovered meeting place 👋',
            offscreen: true,
            senderName: SILVA.name,
          },
        ],
      });
      await fixture.revoke('15550005555@c.us', 'DEE1');
      await fixture.add(ANA_PAGE, { id: 'ANA5', at: Date.now(), text: 'Lunch tomorrow?', senderName: 'Ana' });
    });
    await expect.poll(() => stateOf(page), { timeout: CHECK_MS }).toBe('connected');
    await expect
      .poll(() => n("SELECT count(*) n FROM whatsapp_messages WHERE message_id='ANA5'"), { timeout: CHECK_MS })
      .toBe(1);
    await expect
      .poll(() => n("SELECT count(*) n FROM whatsapp_messages WHERE message_id='DEE1' AND deleted_at IS NOT NULL"), {
        timeout: CHECK_MS,
      })
      .toBe(1);
    expect(
      n(
        'SELECT count(*) n FROM (SELECT account_id,chat_jid,message_id FROM whatsapp_messages GROUP BY 1,2,3 HAVING count(*)>1)',
      ),
    ).toBe(0);
    await expect
      .poll(
        async () =>
          ((await page.evaluate(() => window.brief.search('Recovered meeting place'))).sourceHits ?? []).some(
            (hit) => hit.recordId === silva1,
          ),
        { timeout: CHECK_MS },
      )
      .toBe(true);
    expect(await page.evaluate((id) => window.brief.inspectContent(id), silva1)).toMatchObject({
      bodyMd: 'Recovered meeting place 👋',
    });
    expect(await fixture.sends()).toHaveLength(0);
    // retain-deleted-source-records: the deleted message stays in Search and in Ask's tools as imported, labelled.
    const dee1 = q<{ id: string }>("SELECT record_id id FROM whatsapp_messages WHERE message_id='DEE1'").id;
    await expect
      .poll(
        async () =>
          ((await page.evaluate(() => window.brief.search('Call me'))).sourceHits ?? []).find(
            (h) => h.recordId === dee1,
          )?.sourceStatus.state ?? null,
        { timeout: 60_000 },
      )
      .toBe('deleted-at-source');
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const tools = await connectInProcess({
      db,
      now: Date.now,
      zone: 'America/New_York',
      region: 'US',
      retrieval: () => ({
        query: (request) => page.evaluate((r) => window.brief.sourceSearch(r), request),
        status: () => page.evaluate(() => window.brief.sourceSearchStatus()),
      }),
    });
    try {
      const read = await tools.call('get_record', { ids: [dee1] });
      expect(read.ok).toBe(true);
      expect(read.text).toContain('Deleted at source');
    } finally {
      await tools.close();
      db.close();
    }

    // ── Disconnect with Keep: the messages stay across a relaunch ──
    await openSettings(page, 'whatsapp');
    await page.getByTestId(`account-whatsapp-${ACCOUNT_KEY}-menu`).click();
    await page.getByTestId(`disconnect-whatsapp-${ACCOUNT_KEY}`).click();
    await page.getByTestId('disconnect-dialog-whatsapp').getByTestId('confirm-disconnect').click();
    await expect.poll(() => stateOf(page), { timeout: CHECK_MS }).toBe('disconnected-retained');
    const kept = n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', account);
    expect(kept).toBe(FIRST_IMPORT + 1);
    await app.close();
    ({ app, page } = await launchWhatsappFixture(dir, output));
    expect(n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', account)).toBe(kept);
    await openSettings(page, 'whatsapp');
    await expect(page.getByTestId(`account-whatsapp-${ACCOUNT_KEY}-status`)).toContainText('Disconnected');
  } finally {
    try {
      if (testInfo.status !== testInfo.expectedStatus)
        await testInfo.attach('whatsapp-main-log', { body: output.join('').slice(-40_000), contentType: 'text/plain' });
    } finally {
      await app?.close();
      profile.cleanup();
    }
  }
});

/**
 * Durable WhatsApp unread (complete-uat-ws02-inbox-unread-attention, inbox-membership "Messages and WhatsApp unread
 * starts once and lasts until read"): the first sign-in fixes the account's unread start at sign-in − 7 days, so Ana's
 * messages are unread and a message from 8 days ago is read. A relaunch and Sign in again keep the start and the
 * unread set. Durability over time is the injected-`now` unit tests' (recordReadState.test.ts, inboxUnread.test.ts).
 */
test('seven-day seed survives relaunch and Sign in again', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  const { q, n } = queries(dir);
  let app: ElectronApplication | undefined;
  /** Every record id an Inbox list for the account holds, paged; `unread` lists only the unread ones. */
  const listed = (page: Page, accountId: string, unread: boolean): Promise<string[]> =>
    page.evaluate(
      async ({ accountId, unread }) => {
        const ids: string[] = [];
        let cursor: string | undefined;
        do {
          const result = await window.brief.listInboxSource({
            source: 'whatsapp',
            accountId,
            limit: 50,
            ...(unread ? { unread: true } : {}),
            ...(cursor ? { cursor } : {}),
          });
          ids.push(...result.rows.map((r) => r.id));
          cursor = result.nextCursor ?? undefined;
        } while (cursor);
        return ids;
      },
      { accountId, unread },
    );
  try {
    let page: Page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const running = app;
    // Someone wrote 8 days ago: before the unread start.
    const connected = await pairWhatsappFixture(
      running,
      dir,
      () => page.evaluate(() => window.brief.connectConnector('whatsapp')),
      {
        beforePairing: () =>
          whatsappFixture(running).addChat({
            jid: '15550008888@c.us',
            name: 'Old',
            messages: [{ id: 'OLD1', at: Date.now() - 8 * DAY, text: 'From last week', senderName: 'Old' }],
          }),
      },
    );
    expect(connected.error).toBeUndefined();
    await expect
      .poll(() => n("SELECT count(*) n FROM whatsapp_messages WHERE message_id IN ('ANA1','OLD1')"), {
        timeout: CHECK_MS,
      })
      .toBe(2);
    const accountId = q<{ id: string }>('SELECT id FROM source_accounts WHERE account_key=?', ACCOUNT_KEY).id;
    const start = q<{ starts_at: number; origin: string; recorded_at: number }>(
      'SELECT starts_at,origin,recorded_at FROM chat_unread_starts WHERE account_id=?',
      accountId,
    );
    expect(start).toMatchObject({ origin: 'connect', starts_at: start.recorded_at - 7 * DAY });
    const recordOf = (id: string): string =>
      q<{ id: string }>('SELECT record_id id FROM whatsapp_messages WHERE message_id=?', id).id;
    const expectSeed = async (): Promise<void> => {
      const all = await listed(page, accountId, false);
      const unread = await listed(page, accountId, true);
      // Ana's question is unread; the message from before the start reads read.
      expect(unread).toContain(recordOf('ANA1'));
      expect(all).toContain(recordOf('OLD1'));
      expect(unread).not.toContain(recordOf('OLD1'));
      // No Brief read choice was written to make it so.
      expect(n('SELECT count(*) n FROM record_read_state')).toBe(0);
    };
    await expect
      .poll(async () => (await listed(page, accountId, true)).includes(recordOf('ANA1')), { timeout: 60_000 })
      .toBe(true);
    await expectSeed();

    // ── Relaunch: the start and the unread set are unchanged ──
    await app.close();
    ({ app, page } = await launchWhatsappFixture(dir));
    expect(q('SELECT starts_at,origin,recorded_at FROM chat_unread_starts WHERE account_id=?', accountId)).toEqual(
      start,
    );
    await expectSeed();

    // ── Sign in again (the session ended while Brief was closed): still the same start ──
    await signInAgain(app, page, dir);
    await expect.poll(() => stateOf(page), { timeout: CHECK_MS }).toBe('connected');
    expect(q('SELECT starts_at,origin,recorded_at FROM chat_unread_starts WHERE account_id=?', accountId)).toEqual(
      start,
    );
    expect(n('SELECT count(*) n FROM chat_unread_starts')).toBe(1);
    await expectSeed();
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

/** Reactions (add-emoji-reactions-and-picker 7.5), confirmed from the fixture WhatsApp Web's own record of them. */
test('WhatsApp reactions: add, replace, remove, and react in a group', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  const { q } = queries(dir);
  let app: ElectronApplication | undefined;
  const journal = (): number => q<{ n: number }>('SELECT count(*) n FROM message_reaction_requests').n;
  try {
    let page: Page;
    ({ app, page } = await launchWhatsappFixture(dir));
    await connectWhatsappFixture(app, page, dir);
    await expect
      .poll(() => q<{ n: number }>("SELECT count(*) n FROM whatsapp_messages WHERE message_id='FAM1'").n, {
        timeout: CHECK_MS,
      })
      .toBe(1);
    const fixture = whatsappFixture(app);
    const recordOf = (messageId: string): string =>
      q<{ id: string }>('SELECT record_id id FROM whatsapp_messages WHERE message_id=?', messageId).id;
    const open = async (id: string): Promise<void> => {
      await page.evaluate((r) => {
        location.hash = `/content/${encodeURIComponent(r)}`;
      }, id);
      await expect(page.locator('.source-reader-actions')).toBeVisible({ timeout: 30_000 });
    };
    const ownChips = () => page.getByTestId('whatsapp-reactions').getByRole('button', { name: /, you reacted$/ });
    /** React from the record's toolbar: the picker opens, the search finds the emoji, the pick sends it. */
    const reactWith = async (search: string, name: string): Promise<void> => {
      const actions = page.locator('.source-reader-actions');
      await actions.hover();
      await actions.getByRole('button', { name: 'React', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search emoji' }).fill(search);
      await page.locator('.emoji-picker').getByRole('button', { name, exact: true }).click();
    };

    // ── Add ❤️ to Ana's direct message: one dispatch, one own chip, confirmed ──
    await open(recordOf('ANA1'));
    expect(await fixture.reactions()).toEqual([]);
    await reactWith('red heart', 'red heart');
    await expect(ownChips()).toHaveCount(1, { timeout: 60_000 });
    await expect(ownChips()).toHaveAccessibleName(/^1 reaction with ❤️, you reacted$/, { timeout: 20_000 });
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    expect(await fixture.ownReactions(ANA_PAGE, 'ANA1')).toEqual(['❤️']);

    // ── Replace it with 😂: still one own chip ──
    await reactWith('face with tears of joy', 'face with tears of joy');
    await expect(ownChips()).toHaveAccessibleName(/^1 reaction with 😂, you reacted$/, { timeout: 60_000 });
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    await expect(ownChips()).toHaveCount(1);
    expect(await fixture.ownReactions(ANA_PAGE, 'ANA1')).toEqual(['😂']);

    // ── Remove it from its details: no own chip is left ──
    await ownChips().click();
    await page.getByRole('button', { name: 'Remove your reaction' }).click();
    await expect.poll(() => fixture.ownReactions(ANA_PAGE, 'ANA1'), { timeout: 60_000 }).toEqual([]);
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    await expect(ownChips()).toHaveCount(0);

    // ── React to Bo's message in the Family group: that message only ──
    await open(recordOf('FAM1'));
    await reactWith('thumbs up', 'thumbs up');
    await expect(ownChips()).toHaveAccessibleName(/^1 reaction with 👍, you reacted$/, { timeout: 60_000 });
    await expect.poll(journal, { timeout: 30_000 }).toBe(0);
    expect(await fixture.ownReactions('120363001@g.us', 'FAM1')).toEqual(['👍']);
    expect(await fixture.reactions()).toHaveLength(4);
    const detail = await page.evaluate((id) => window.brief.inspectContent(id), recordOf('ANA1'));
    expect(detail && detail.source === 'whatsapp' ? detail.reactions.filter((r) => r.self) : null).toEqual([]);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

/** Mutes and stars on the browser path (owner decision 2026-12-07), read from the fixture WhatsApp Web. */
test('WhatsApp mutes and stars: a muted chat and a starred message reach Brief', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  const dir = profile.profileDir;
  const { q } = queries(dir);
  let app: ElectronApplication | undefined;
  type Control = {
    __briefBrowserFixture: {
      whatsapp: { mute(jid: string, expiration: number): void; star(jid: string, id: string, starred: boolean): void };
    };
  };
  try {
    let page: Page;
    ({ app, page } = await launchWhatsappFixture(dir));
    // In WhatsApp the user muted the Family group for always and starred their own message ANA2. The fixture exists
    // in main once Brief starts Chrome, so the change runs while the window shows the pairing page.
    const running = app;
    const connected = await pairWhatsappFixture(
      running,
      dir,
      () => page.evaluate(() => window.brief.connectConnector('whatsapp', {})),
      {
        beforePairing: () =>
          running.evaluate(() => {
            const wa = (globalThis as unknown as Control).__briefBrowserFixture.whatsapp;
            wa.mute('120363001@g.us', -1);
            wa.star('15550002222@c.us', 'ANA2', true);
          }),
      },
    );
    expect(connected.error).toBeUndefined();
    await expect
      .poll(() => q<{ s: string | null }>("SELECT mute_state s FROM whatsapp_chats WHERE kind='group'")?.s, {
        timeout: CHECK_MS,
      })
      .toBe('permanent');
    await expect
      .poll(() => q<{ n: number }>("SELECT count(*) n FROM whatsapp_starred_messages WHERE msg_id='ANA2'").n, {
        timeout: CHECK_MS,
      })
      .toBe(1);
    expect(q<{ s: string | null }>("SELECT mute_state s FROM whatsapp_chats WHERE name='Ana'").s).toBe('unmuted');
    const recordOf = (messageId: string): string =>
      q<{ id: string }>('SELECT record_id id FROM whatsapp_messages WHERE message_id=?', messageId).id;
    const ids = [recordOf('ANA2'), recordOf('ANA1')];
    const states = await page.evaluate((r) => window.brief.messageStarStates(r), ids);
    expect(states.map((s) => [s.recordId, s.starred])).toEqual([
      [ids[0], true],
      [ids[1], false],
    ]);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
