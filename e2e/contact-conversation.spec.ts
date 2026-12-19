/**
 * redesign-contact-page: a Contact's page is one conversation across its
 * sources, opened at the newest record, with source chips, Back to the same
 * record and a rail of the user's details and the identity corrections. It
 * has no message box (polish-manuscript-red-screens reversed D107).
 *
 * Gmail and iMessage fixtures; stock Electron (no TCC needed).
 */
import { addComposerLink, guideURL } from './helpers/composerLink';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { launchServices } from './helpers/launchServices';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  defaultSixGmailMessages,
  gmailImportComplete,
} from './helpers/gmailFixtureMail';
import { chooseSlackConversations, SLACK_ACME, slackAccountId } from './helpers/slackBrowserFixture';
import { addSlackConversation, connectSlackFixtureWith, slackTs } from './helpers/slackFixtureConversations';
import { hold, ScriptedModel, text, toolCall } from './helpers/scriptedModel';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

async function launchContactFixture(
  dir: string,
  env: Record<string, string> = {},
): Promise<Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'>> {
  await seedRetainedAppleFixtures(dir, {
    imessage: process.platform === 'win32',
    upcomingContactEvents: true,
  });
  return process.platform === 'win32'
    ? await launchServices(dir, {
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
        ...env,
      })
    : await electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        env: {
          ...process.env,
          BRIEF_GMAIL_FIXTURE: '1',
          BRIEF_IMESSAGE_FIXTURE: '1',
          BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
          BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
          ...env,
        },
      });
}
/**
 * Gmail through the fixture Gmail web app (add-browser-session-sources task 17.1), over the removed gog fixture's
 * default six; returns when they are held.
 */
async function connectGmailSix(app: Pick<ElectronApplication, 'evaluate'>, page: Page, dir: string): Promise<void> {
  await connectGoogleFixture(app, page, dir, undefined, {
    beforeSignIn: async () => {
      await clearFixtureMailbox(app);
      await addGmailMessages(app, defaultSixGmailMessages());
    },
  });
  await gmailImportComplete(page);
}
async function connectContactFixtures(
  app: Pick<ElectronApplication, 'evaluate'>,
  page: Page,
  dir: string,
): Promise<void> {
  await connectGmailSix(app, page, dir);
  if (process.platform === 'win32') {
    await expect(page.evaluate(() => window.brief.connectConnector('imessage'))).rejects.toThrow(
      'source-platform-unsupported',
    );
    return;
  }
  const state = await page.evaluate(() => window.brief.connectConnector('imessage'));
  expect(state.status, `imessage: ${state.error ?? ''}`).toBe('connected');
}

async function expectCompactActions(page: Page, message: Locator, line: 'sender' | 'body'): Promise<void> {
  const bubble = message.locator('.chat-message__bubble');
  // Show all of the bubble, then wait until it holds still: at the top of the list an older page can still load, and
  // Virtuoso then shifts the scroll to keep the rows in place. The measurements below must compare the hover only.
  await expect
    .poll(
      async () => {
        await bubble.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        const first = await bubble.boundingBox();
        await page.waitForTimeout(300);
        const second = await bubble.boundingBox();
        return !!first && JSON.stringify(first) === JSON.stringify(second);
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  await expect(bubble).toBeInViewport({ ratio: 1 });
  await page.mouse.move(0, 0);
  const toolbar = message.getByRole('group', { name: 'Message actions' });
  await expect(toolbar).toHaveCSS('opacity', '0');
  const before = await bubble.boundingBox();
  await bubble.hover();
  await expect(toolbar).toHaveCSS('opacity', '1');
  const star = toolbar.getByRole('button', { name: 'Star', exact: true });
  await expect(star).toHaveCSS('width', '24px');
  await expect(star).toHaveCSS('height', '24px');
  const bounds = (await bubble.boundingBox())!;
  const actions = (await toolbar.boundingBox())!;
  expect(bounds).toEqual(before);
  if (line === 'sender') {
    const sender = (await message.locator('.chat-message__content > header strong').boundingBox())!;
    expect(sender.x + sender.width).toBeLessThanOrEqual(actions.x);
    expect(actions.y).toBeLessThan(sender.y + sender.height);
    expect(actions.y + actions.height).toBeGreaterThan(sender.y);
    expect(bounds.y - (sender.y + sender.height)).toBeLessThan(10);
  } else {
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(actions.x);
    expect(actions.y).toBeCloseTo(bounds.y, 0);
  }
  await bubble.click();
  await page.mouse.move(0, 0);
  await expect(toolbar).toHaveCSS('opacity', '0');
}

test('a Contact reads as one conversation, with no message box', async () => {
  test.setTimeout(120_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  let app: Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'> | undefined;
  try {
    app = await launchContactFixture(dir);
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => !!window.brief);
    await connectContactFixtures(app, page, dir);
    // Select the fixture's phone Contact. A separate paging fixture can have more messages.
    const fixtureContact = async () => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        const id = db
          .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='phone' AND identity_value=?")
          .pluck()
          .get('+14155551234') as string | undefined;
        if (!id) return null;
        return page.evaluate(async (contactId) => {
          const contact = await window.brief.getContact(contactId);
          const counts = await window.brief.getContactSourceCounts(contactId);
          return contact && (counts.imessage ?? 0) > 1 ? { id: contact.id, name: contact.displayName } : null;
        }, id);
      } finally {
        db.close();
      }
    };
    await expect.poll(fixtureContact, { timeout: 60_000 }).not.toBeNull();
    const anna = (await fixtureContact())!;

    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, anna.id);
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    const header = page.locator('.contact-header');
    const avatar = header.locator('.avatar');
    await expect(avatar).toHaveCSS('width', '48px');
    expect((await header.boundingBox())?.height).toBeGreaterThanOrEqual(88);
    const records = page.getByTestId('contact-history').locator('[data-row-id]');
    await expect(records.first()).toBeVisible();
    // Opened at the newest record, at the bottom of the conversation; the old Message form stays gone (the reply box
    // below the conversation is contact-reply's).
    await expect(records.last()).toBeInViewport();
    await expect(page.getByRole('form', { name: `Message ${anna.name}` })).toHaveCount(0);
    await expect(page.locator('.contact-conversation__source-message .chat-message').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Message', exact: true })).toHaveCount(0);

    // The rail opens on Ask about the Contact (add-contact-ask-and-reply D144). Edit, pressed, shows the Contact details
    // pane, its sections in the spec's order (D149); no Your Brief. Done returns to Ask.
    const edit = page.getByTestId('contact-edit');
    await expect(page.getByTestId('contact-rail-ask')).toBeVisible();
    await expect(page.getByTestId('contact-rail-details')).toBeHidden();
    await expect(edit).toHaveAttribute('aria-pressed', 'false');
    await edit.click();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('contact-rail-ask')).toBeHidden();
    await expect(page.locator('.brief-contact__rail .brief-contact__pane-title')).toHaveText([
      'Profile',
      'Groups',
      'Needs your attention',
      'Identities',
    ]);
    await page.getByTestId('contact-details-done').click();
    await expect(page.getByTestId('contact-rail-ask')).toBeVisible();
    await expect(edit).toHaveAttribute('aria-pressed', 'false');

    // Source tabs narrow the conversation, then All restores it.
    const chips = page.getByRole('tablist', { name: 'Show sources' });
    await chips.getByRole('tab', { name: /^Messages/ }).click();
    await expect(chips.getByRole('tab', { name: /^Messages/ })).toHaveAttribute('aria-selected', 'true');
    // Open the record's source conversation and return to its position in Contact.
    const scroller = page.locator('[data-testid="contact-history"] [data-virtuoso-scroller]');
    // The list stays pinned to the newest row while its rows load, and a scroll that ends at the bottom pins it again.
    // So wait until every Messages record is in the list, then scroll to the start with the wheel, as a user does:
    // only the user's own scroll unpins the list. A scroll while the rows still load ends pinned to the newest row.
    const messages = Number(
      await chips
        .getByRole('tab', { name: /^Messages/ })
        .locator('.brief-scope-tab__count')
        .innerText(),
    );
    await expect(page.locator('[data-testid="contact-history"] [data-row-id]')).toHaveCount(messages);
    await scroller.hover();
    // Earlier pages can load as the virtual list reaches the start. Follow them until its source link is in view.
    await expect(async () => {
      await page.mouse.wheel(0, -10_000);
      const first = page.locator('.contact-conversation__provenance').first();
      await expect(first).toContainText('Messages', { timeout: 500 });
      await expect(first).toBeInViewport({ timeout: 500 });
    }).toPass({ timeout: 15_000 });
    const sourceRecordId = await page
      .locator('.contact-conversation__provenance')
      .first()
      .evaluate((node) => node.closest('[data-row-id]')?.getAttribute('data-row-id'));
    expect(sourceRecordId).toBeTruthy();
    // Open the link of that same record, so the record restored on Back is the one opened.
    const link = page.locator(`[data-row-id="${sourceRecordId}"] .contact-conversation__provenance`);
    await expect(link).toBeInViewport();
    await link.click();
    await expect(page).not.toHaveURL(/#\/contact\//);
    await page.getByRole('button', { name: /^Back to / }).click();
    await expect(page.getByTestId('people-detail-page')).toHaveAttribute('data-contact-id', anna.id);
    await expect(chips.getByRole('tab', { name: /^Messages/ })).toHaveAttribute('aria-selected', 'true');
    const sourceRow = page.locator(`[data-row-id="${sourceRecordId}"]`);
    await expect(sourceRow).toBeInViewport({ timeout: 10_000 });
    await expect(sourceRow.locator('.contact-conversation__provenance')).toBeFocused();
    await chips.getByRole('tab', { name: /^All/ }).click();

    // No Contact-level message box: a record's own Reply and Open in source are the paths out (polish-manuscript-red-screens).
    await expect(page.getByRole('textbox', { name: new RegExp(`^Message ${anna.name} on `) })).toHaveCount(0);

    // Each chat record owns its menu and native reply handoff; Contact preparation stays intact.
    await chips.getByRole('tab', { name: /^Messages/ }).click();
    const chatRow = page
      .locator('.contact-conversation__source-message')
      .filter({ has: page.getByRole('button', { name: 'Show more', exact: true }) })
      .last();
    // Hover retries a recycled virtual row and scrolls it atomically before its ID is captured.
    await chatRow.hover();
    const recordId = (await chatRow.getAttribute('data-row-id'))!;
    // The last row with a menu can change while the list settles; keep to the record whose menu is used.
    const more = page.locator(`[data-row-id="${recordId}"]`).getByRole('button', { name: 'Show more', exact: true });
    await more.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Open record', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await more.click();
    await page.getByRole('menuitem', { name: 'Open record', exact: true }).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    await page.getByRole('button', { name: /^Back to / }).click();
    const restored = page.locator(`[data-row-id="${recordId}"]`);
    await expect.poll(() => restored.evaluate((row) => row.contains(document.activeElement))).toBe(true);
    await restored.hover();
    const star = restored.getByRole('button', { name: 'Star', exact: true });
    await expect(star).toBeEnabled();
    await expect(star).toHaveAttribute('title', /Only in Brief/);
    await restored.getByRole('button', { name: 'Mark unread', exact: true }).click();
    await expect(restored.getByRole('status').filter({ hasText: /^Marked unread\.$/ })).toBeVisible();
    const readDb = new Database(join(dir, 'brief.db'), { readonly: true });
    expect(readDb.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(recordId)).toBe(0);
    readDb.close();
    const nativeReply = restored.getByRole('button', { name: 'Reply in Messages', exact: true });
    await expect(nativeReply).toBeEnabled();
    await nativeReply.focus();
    await expect(nativeReply).toBeFocused();
    await expect(page.getByRole('textbox', { name: 'Reply message' })).toHaveCount(0);
    await expect(restored).toBeVisible();

    // A local photo shows as a thumbnail (D106). TEST ONLY: the fixture's copy
    // is text, so it is replaced in place by a real PNG, keeping its identity.
    const db = new Database(join(dir, 'brief.db'));
    let copy: { attachment: string; record: string; path: string } | undefined;
    await expect
      .poll(
        () => {
          copy = db
            .prepare(
              `SELECT a.id attachment,a.record_id record,d.relative_path path FROM imessage_attachments a JOIN imessage_attachment_copies d ON d.attachment_id=a.id
        WHERE a.transfer_name='photo.jpg' AND d.state='copied' ORDER BY a.id LIMIT 1`,
            )
            .get() as typeof copy;
          return !!copy;
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    const png = readFileSync(resolve('src/connectors/testing/media/photo.png'));
    writeFileSync(join(dir, 'source-files', 'imessage', copy!.path), png);
    db.prepare('UPDATE imessage_attachments SET mime_type=?,uti=NULL WHERE id=?').run('image/png', copy!.attachment);
    db.prepare('UPDATE imessage_attachment_copies SET byte_count=?,digest=? WHERE attachment_id=?').run(
      png.length,
      createHash('sha256').update(png).digest('hex'),
      copy!.attachment,
    );
    // Your messages sit on the dark control color: their text takes the bubble's light ink, not the Markdown viewer's.
    const annaByPhone = (
      db
        .prepare(
          `SELECT contact_id id FROM contact_identities WHERE identity_kind='phone' AND identity_value='+14155551234'`,
        )
        .get() as { id: string }
    ).id;
    const bob = (
      db
        .prepare(
          `SELECT i.contact_id id FROM source_participant_identifiers p JOIN contact_identities i ON i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value
      WHERE p.record_id=? AND p.self=0 AND p.value LIKE 'bob@%' LIMIT 1`,
        )
        .get(copy!.record) as { id: string }
    ).id;
    db.close();
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, annaByPhone);
    // This fixture message is older than the newest rows. A real wheel gesture
    // unpins Virtuoso from the bottom before we move to the start of the list.
    await expect(page.getByRole('heading', { level: 1 })).toContainText('555-1234');
    await chips.getByRole('tab', { name: /^Messages/ }).click();
    await expect(chips.getByRole('tab', { name: /^Messages/ })).toHaveAttribute('aria-selected', 'true');
    const mine = page
      .locator('.contact-conversation__source-message .chat-message--outgoing .chat-message__bubble')
      .filter({ hasText: 'on my way' });
    await expect(scroller).toBeVisible();
    await scroller.hover();
    await page.mouse.wheel(0, -3000);
    await expect
      .poll(
        async () => {
          if (await mine.count()) return true;
          await scroller.evaluate((el) => {
            el.scrollTop = 0;
          });
          return false;
        },
        { timeout: 10000 },
      )
      .toBe(true);
    await expect(mine).toBeVisible({ timeout: 3000 });
    const inks = await mine.evaluate((el) => [
      getComputedStyle(el).color,
      getComputedStyle(el.querySelector('.markdown-viewer')!).color,
      getComputedStyle(el).backgroundColor,
    ]);
    expect(inks[1]).toBe(inks[0]);
    expect(inks[1]).not.toBe(inks[2]);
    const timeline = page.getByTestId('contact-history');
    const firstMessage = timeline.locator('.chat-message--incoming').filter({ hasText: 'hey from fixture' });
    const continuation = timeline.locator('.chat-message--last').filter({ hasText: 'second message' });
    // The first message is the oldest: load every older page first, so Virtuoso does not shift the rows while the
    // actions are measured.
    const beginning = timeline.locator('.contact-conversation__beginning');
    await expect
      .poll(
        async () => {
          await scroller.evaluate((el) => {
            el.scrollTop = 0;
          });
          return beginning.isVisible();
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expectCompactActions(page, firstMessage, 'sender');
    await expectCompactActions(page, continuation, 'body');
    await firstMessage.hover();
    await expect(firstMessage.locator('.chat-message-actions')).toHaveCSS('opacity', '1');
    await expect(continuation.locator('.chat-message-actions')).toHaveCSS('opacity', '0');
    await page.mouse.move(0, 0);
    const continuedActions = continuation.getByRole('group', { name: 'Message actions' });
    await continuedActions.getByRole('button', { name: 'Star', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(continuedActions.getByRole('button', { name: 'Reply in Messages' })).toBeFocused();
    await expect(continuedActions).toHaveCSS('opacity', '1');
    await expectCompactActions(
      page,
      timeline.locator('.chat-message--outgoing').filter({ hasText: 'on my way' }),
      'body',
    );
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, bob);
    const preview = page
      .locator(`[data-row-id="${copy!.record}"]`)
      .getByRole('button', { name: 'Preview photo.jpg' })
      .first();
    await preview.scrollIntoViewIfNeeded();
    await expect(preview.locator('img[src^="brief-media:"]')).toBeInViewport({ timeout: 30_000 });
    const bounds = await preview.boundingBox();
    expect(bounds?.width).toBeLessThanOrEqual(60);
    expect(bounds?.height).toBeLessThanOrEqual(52);
    await preview.click();
    await expect(page.getByRole('button', { name: 'Close preview' })).toBeVisible();
    const otherMessage = page
      .locator(`.contact-conversation__source-message:not([data-row-id="${copy!.record}"]) .chat-message`)
      .first();
    await otherMessage.hover();
    await expect(otherMessage.getByRole('group', { name: 'Message actions' })).toHaveCSS('opacity', '1');
    await expect(page.locator(`[data-row-id="${copy!.record}"] .chat-message-actions`)).toHaveCSS('opacity', '0');
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

test('Next event opens a held record and Back restores the selected history source', async ({}, info) => {
  test.setTimeout(120_000);
  const ownedProfile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchContactFixture>> | undefined;
  try {
    app = await launchContactFixture(ownedProfile.profileDir);
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => Boolean(window.brief));
    await connectGmailSix(app, page, ownedProfile.profileDir);
    const findContact = () =>
      page.evaluate(async () => {
        const { items } = await window.brief.listContactsPage({ limit: 100, filter: 'all' });
        for (const item of items) {
          const counts = await window.brief.getContactSourceCounts(item.id);
          if (counts['apple-calendar'] && counts.gmail) return item.id;
        }
        return null;
      });
    await expect.poll(findContact, { timeout: 60_000 }).not.toBeNull();
    await page.evaluate(
      (id) => {
        location.hash = '/contact/' + encodeURIComponent(id!);
      },
      await findContact(),
    );

    const upcoming = page.getByRole('region', { name: 'Next event' });
    const disclosure = upcoming.getByRole('button', { name: /Next event/ });
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    const appearance = () =>
      disclosure.evaluate((button) => {
        const style = getComputedStyle(button);
        return [style.backgroundColor, style.color, style.borderColor];
      });
    const resting = await appearance();
    await disclosure.hover();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    expect(await appearance()).toEqual(resting);
    await disclosure.focus();
    await disclosure.press('Enter');
    const list = upcoming.getByRole('list', { name: 'Upcoming events' });
    await expect(list.getByRole('listitem')).toHaveCount(1, { timeout: 20_000 });
    await expect(list).toContainText('Fixture design review');
    const tab = page.getByRole('tab', { name: /^Gmail/ });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('contact-with-next-event.png') });
    await upcoming.getByRole('button', { name: 'Load more upcoming events' }).click();
    await expect(list.getByRole('listitem')).toHaveCount(2);
    const reply = page.getByRole('region', { name: /^Reply to / });
    await reply.getByRole('button', { name: /^Write to / }).click();
    const composer = page.getByRole('region', { name: 'New message', exact: true });
    const subject = composer.getByLabel('Subject', { exact: true });
    const unsent = 'Unsent design-review reply';
    await subject.fill(unsent);
    const bodyEditor = composer.getByRole('textbox', { name: 'editable markdown' });
    await bodyEditor.click();
    await page.keyboard.insertText('See the design review.');
    await addComposerLink(page, composer, bodyEditor, 'design review', true);
    await expect(bodyEditor).toHaveText('See the design review.');
    await bodyEditor.press('ArrowLeft');
    await composer.getByRole('button', { name: 'Link', exact: true }).click();
    const editLink = page.getByRole('dialog', { name: 'Edit link' });
    await expect(editLink.getByLabel('Link', { exact: true })).toHaveValue(guideURL);
    await editLink.getByLabel('Text', { exact: true }).fill('agenda');
    await editLink.getByLabel('Link', { exact: true }).fill(guideURL + '/agenda');
    await editLink.getByRole('button', { name: 'Save' }).click();
    await expect(bodyEditor.getByRole('link', { name: 'agenda' })).toHaveAttribute('href', guideURL + '/agenda');
    await expect(bodyEditor).toHaveText('See the agenda.');
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText(
      /^(Saved in Brief|Saved to Gmail)/,
      {
        timeout: 20_000,
      },
    );
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    const history = page.getByTestId('contact-history');
    const visibleHistoryRecord = () =>
      history.evaluate((scroller) => {
        const bounds = scroller.getBoundingClientRect();
        return [...scroller.querySelectorAll<HTMLElement>('[data-row-id]')].find((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          return bottom > bounds.top && top < bounds.bottom;
        })?.dataset.rowId;
      });
    const anchor = await visibleHistoryRecord();
    expect(anchor).toBeTruthy();
    const firstEvent = list.getByRole('link', { name: /Fixture design review/ });
    await firstEvent.click();
    await expect(page).toHaveURL(/#\/content\/apple-calendar%3Acontact-upcoming-0/);
    await expect(page.getByRole('heading', { name: 'Fixture design review' })).toBeVisible();
    await page.getByRole('button', { name: /^Back to / }).click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect.poll(visibleHistoryRecord).toBe(anchor);
    await expect(upcoming).toContainText('Fixture design review');
    await reply.getByRole('button', { name: /^Continue your draft/ }).click();
    const resumed = reply.getByRole('region', { name: 'Edit draft', exact: true });
    await expect(resumed.getByLabel('Subject', { exact: true })).toHaveValue(unsent);
    await resumed.getByRole('button', { name: 'Close', exact: true }).click();

    const longName = 'Aurelia Marie Rodriguez Velasquez Montgomery Esperanza de los Santos';
    await page.evaluate(async (name) => {
      const contact = await window.brief.createContact({ name, identities: [] });
      location.hash = '/contact/' + encodeURIComponent(contact.contactId);
    }, longName);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(longName);
    const more = page.getByRole('button', { name: 'More actions' });
    const newQuestion = page.getByRole('button', { name: 'New question' });
    for (const { width, height, zoom, theme } of [
      { width: 1440, height: 900, zoom: 1, theme: 'light' },
      { width: 1440, height: 460, zoom: 1, theme: 'dark' },
      { width: 736, height: 900, zoom: 1, theme: 'dark' },
      { width: 1440, height: 900, zoom: 2, theme: 'light' },
    ] as const) {
      await page.setViewportSize({ width, height });
      await app.evaluate(
        ({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(factor),
        zoom,
      );
      await page.evaluate((appearance) => {
        localStorage.setItem('brief.appearance', appearance);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, theme);
      await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
      await more.scrollIntoViewIfNeeded();
      await more.focus();
      await expect(more).toBeFocused();
      await expect(more).toBeInViewport();
      await more.press('ArrowDown');
      await expect(page.getByRole('menuitem', { name: 'Delete contact…' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await newQuestion.scrollIntoViewIfNeeded();
      await expect(newQuestion).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`compact-contact-${width}-${height}-${zoom}-${theme}.png`) });
    }
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

test('Contact previews compact and expanded reply and both Ask disclosures', async ({}, info) => {
  test.setTimeout(180_000);
  const owner = createTestProfile();
  const model = new ScriptedModel();
  let app: Awaited<ReturnType<typeof launchContactFixture>> | undefined;
  try {
    await model.start();
    app = await launchContactFixture(owner.profileDir, {
      BRIEF_SLACK_FIXTURE: '1',
      BRIEF_OLLAMA_ORIGIN: model.url,
      ANTHROPIC_API_KEY: '',
      LLMAPI_API_KEY: '',
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => Boolean(window.brief));
    // The fixture Slack web client (add-browser-session-sources task 17.5): Acme's #general and the DM in which the
    // user answered Ana. Ana is Anna Lopez (anna@example.com), as in the removed Slack helper corpus, so she is the Contact
    // of the seeded upcoming events, with a Slack reply channel.
    const launched = app as ElectronApplication;
    const now = Date.now();
    await connectSlackFixtureWith(launched, page, owner.profileDir, () =>
      addSlackConversation(launched, SLACK_ACME.team, {
        conversation: { id: 'D1001', name: '', kind: 'im', member: true, user: 'U0002' },
        users: [
          {
            id: 'U0002',
            name: 'anna',
            real_name: 'Anna Lopez',
            display_name: 'anna',
            email: 'anna@example.com',
            title: 'Designer',
          },
        ],
        messages: [
          { ts: slackTs(now, 5 * 3600), user: 'U0002', text: 'Lunch on Thursday?' },
          { ts: slackTs(now, 4 * 3600), user: SLACK_ACME.user, text: 'Yes, *noon* works' },
        ],
      }),
    );
    await chooseSlackConversations(page, slackAccountId(owner.profileDir, SLACK_ACME), ['C1001', 'D1001']);
    const findSlackContact = () =>
      page.evaluate(async () => {
        const { items } = await window.brief.listContactsPage({ limit: 100, filter: 'all' });
        for (const contact of items) {
          const channels = await window.brief.contactReplyChannels(contact.id);
          if (!channels.some((channel) => channel.source === 'slack' && channel.conversation)) continue;
          const history = await window.brief.listContactInteractions(contact.id, { limit: 5, sources: ['slack'] });
          const record = history.items.find((item) => item.bodyStatus === 'ok');
          if (record) return { id: contact.id, recordId: record.recordId };
        }
        return null;
      });
    await expect.poll(findSlackContact, { timeout: 60_000 }).not.toBeNull();
    const contact = (await findSlackContact())!;
    await page.evaluate(async (id) => {
      await window.brief.setLlmSettings({ ask: { backend: 'ollama' } });
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, contact.id);
    const slackTab = page.getByRole('tab', { name: /^Slack/ });
    await slackTab.click();
    await expect(slackTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('region', { name: 'Next event' })).toContainText('Fixture design review');

    await expectCompactActions(
      page,
      page
        .getByTestId('contact-history')
        .locator('.chat-message--slack:is(.chat-message--first, .chat-message--single)')
        .first(),
      'sender',
    );

    const reply = page.getByRole('region', { name: /^Reply to / });
    const message = reply.getByRole('textbox', { name: 'Message', exact: true });
    const send = reply.getByRole('button', { name: 'Send', exact: true });
    const format = reply.getByRole('toolbar', { name: 'Slack formatting' });
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeDisabled();
    await expect(format).toBeVisible();
    await page.screenshot({ path: info.outputPath('contact-reply-compact.png') });
    await message.focus();
    await expect(format).toBeVisible();
    await message.fill('I’ll review the latest draft tomorrow.');
    await expect(message).toHaveText('I’ll review the latest draft tomorrow.');
    await expect(send).toBeEnabled();
    await page.screenshot({ path: info.outputPath('contact-reply-expanded.png') });
    await addComposerLink(page, reply, message, 'latest draft', false);
    await message.fill('');

    const answer = hold();
    model.script((request) => {
      if (!request.tools?.length) return text('Contact design review');
      return request.messages.at(-1)?.role === 'user'
        ? toolCall('get_record', { ids: [contact.recordId] })
        : answer.reply;
    });
    const ask = page.getByTestId('contact-rail-ask');
    const question = ask.getByTestId('ask-question');
    const tools = ask.getByRole('button', { name: 'Tool activity', exact: true });
    await question.fill('What did we discuss in the last message?');
    await question.press('Enter');
    await expect(ask.getByTestId('ask-composer-stop')).toBeVisible();
    await expect(tools).toHaveAttribute('aria-expanded', 'false');
    await tools.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('contact-ask-streaming.png') });
    await tools.click();
    await expect(tools).toBeFocused();
    answer.release(text(`Our last message held the latest update. {{cite:content:${contact.recordId}}}.`));
    await expect(ask.getByTestId('ask-composer-stop')).toHaveCount(0);
    await expect(tools).toHaveAttribute('aria-expanded', 'true');
    await expect(tools).toBeFocused();
    const sources = ask.getByRole('button', { name: 'Sources, 1' });
    await expect(sources).toHaveAttribute('aria-expanded', 'false');
    const requestCount = model.requests.filter((request) => request.tools?.length).length;
    await sources.click();
    await expect(ask.getByTestId('ask-answer-sources').getByRole('link')).toHaveCount(1);
    expect(model.requests.filter((request) => request.tools?.length)).toHaveLength(requestCount);
    await page.screenshot({ path: info.outputPath('contact-ask-complete.png') });
    await ask.getByRole('link', { name: 'Open in Ask' }).click();
    const pageAnswer = page.locator('.brief-ask .ask-answer').first();
    await expect(pageAnswer.getByTestId('ask-answer-read')).toBeVisible();
    await expect(pageAnswer.getByTestId('ask-answer-sources')).toHaveCount(0);
    await expect(pageAnswer.locator('a.citation-chip')).toHaveCount(1);
    await expect(pageAnswer.getByTestId('ask-sources-toggle')).toHaveCount(0);
  } finally {
    await model.stop();
    await app?.close();
    owner.cleanup();
  }
});
