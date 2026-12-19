/** The three observed browsing bugs, on owned fixture profiles with no provider dispatch. */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { conversationHref } from '../src/shared/web/chat';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { holdRequest } from './helpers/heldRequest';
import { openContactDetails } from './helpers/contactDetails';

let profile: string, app: ElectronApplication, page: Page;
let ownedProfile: ReturnType<typeof createTestProfile>;
const fixtureEnv = () => ({
  ...process.env,
  BRIEF_IMESSAGE_FIXTURE: '1',
  IMSG_STUB_NOW: String(Math.floor(Date.now() / 86400000) * 86400000),
  IMSG_STUB_ATTACHMENTS_ROOT: join(profile, 'Attachments'),
});
async function launch(): Promise<void> {
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: fixtureEnv() });
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1440, height: 1050 });
}
function query<T>(sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}
function assertNoDispatch(): void {
  for (const table of [
    'imessage_send_batches',
    'imessage_send_requests',
    'slack_send_attempts',
    'whatsapp_send_batches',
    'whatsapp_send_wire_requests',
    'chat_messages',
  ])
    expect(query<{ n: number }>(`SELECT count(*) n FROM ${table}`)[0]!.n).toBe(0);
}
test.beforeEach(async () => {
  test.setTimeout(120000);
  ownedProfile = createTestProfile();
  profile = ownedProfile.profileDir;
  cpSync(resolve('seeds/imsg-fixture/attachments'), join(profile, 'Attachments'), { recursive: true });
  // The 5 cards are earlier local Apple Contacts data (add-browser-session-sources task 17.10): Brief reads iCloud now.
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, {
      imessage: true,
      contacts: true,
      now: Number(fixtureEnv().IMSG_STUB_NOW),
      attachmentsRoot: join(profile, 'Attachments'),
    });
  else await seedRetainedAppleFixtures(profile, { contacts: true });
  await launch();
  if (process.platform !== 'win32') await page.evaluate(() => window.brief.connectConnector('imessage'));
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'imessage')?.count ??
        0,
      { timeout: 30000 },
    )
    .toBeGreaterThan(10);
  await expect
    .poll(
      () =>
        query<{ phase: string }>("SELECT phase FROM source_projection_targets WHERE id='canonical-contacts'")[0]?.phase,
      { timeout: 30000 },
    )
    .toBe('ready');
  await expect
    .poll(
      () =>
        query<{ n: number }>("SELECT count(*) n FROM source_projection_work WHERE target_id='canonical-contacts'")[0]!
          .n,
      { timeout: 30000 },
    )
    .toBe(0);
});
test.afterEach(async () => {
  if (app) {
    await app.close();
    ownedProfile.cleanup();
  }
});

test('nested local unread preserves expanded discussion and viewport', async ({}, info) => {
  const family = await page.evaluate(async () =>
    (await window.brief.chatConversations({ scope: { sources: ['imessage'], accountIds: [] } })).items.find(
      (c) => c.label === 'Family',
    ),
  );
  expect(family).toBeTruthy();
  const rootId = await page.evaluate(
    async ({ source, accountId, nativeConversationId }) =>
      (await window.brief.chatHistory({ conversation: { source, accountId, nativeConversationId }, limit: 50 }))
        .messages[0]!.id,
    family!,
  );
  await page.evaluate(
    (href) => {
      location.hash = href;
    },
    conversationHref(family!, rootId),
  );
  await page.getByRole('button', { name: /1 held reply/ }).click();
  const region = page.getByRole('region', { name: 'Held discussion' });
  await expect(region).toBeVisible();
  const child = region.locator('[data-chat-record]').last();
  await child.scrollIntoViewIfNeeded();
  await child.hover();
  const id = await child.getAttribute('data-chat-record');
  expect(id).toBeTruthy();
  const before = (await child.boundingBox())!;
  const bubble = child.locator('.chat-message__bubble');
  const bubbleBefore = (await bubble.boundingBox())!;
  const held = await holdRequest(app, 'brief:inboxChatHistory');
  try {
    await child.getByRole('button', { name: 'Mark unread', exact: true }).click();
    await expect.poll(() => held.calls()).toBeGreaterThan(0);
    await expect(region).toBeVisible();
    expect(Math.abs((await child.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2);
    await expect(child.getByRole('status')).toContainText('Marked unread.');
    expect(Math.abs((await bubble.boundingBox())!.y - bubbleBefore.y)).toBeLessThanOrEqual(2);
  } finally {
    await held.release();
  }
  await expect(region).toBeVisible();
  await expect
    .poll(() => query<{ read: number }>('SELECT read FROM record_read_state WHERE record_id=?', id)[0]?.read)
    .toBe(0);
  expect(Math.abs((await child.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2);
  expect(Math.abs((await bubble.boundingBox())!.y - bubbleBefore.y)).toBeLessThanOrEqual(2);
  assertNoDispatch();
  await page.screenshot({ path: info.outputPath('nested-unread-stable.png'), animations: 'disabled' });
});

// The Review Focus line for WS-03 PR3 (message-stars; BUG-002's precedent): starring a reply inside an expanded native
// discussion is Only in Brief for iMessage, keeps the discussion open at the same anchor and writes nothing else.
test('starring inside an expanded native discussion keeps it open at the same anchor', async ({}, info) => {
  const family = await page.evaluate(async () =>
    (await window.brief.chatConversations({ scope: { sources: ['imessage'], accountIds: [] } })).items.find(
      (c) => c.label === 'Family',
    ),
  );
  expect(family).toBeTruthy();
  const rootId = await page.evaluate(
    async ({ source, accountId, nativeConversationId }) =>
      (await window.brief.chatHistory({ conversation: { source, accountId, nativeConversationId }, limit: 50 }))
        .messages[0]!.id,
    family!,
  );
  await page.evaluate(
    (href) => {
      location.hash = href;
    },
    conversationHref(family!, rootId),
  );
  await page.getByRole('button', { name: /1 held reply/ }).click();
  const region = page.getByRole('region', { name: 'Held discussion' });
  await expect(region).toBeVisible();
  const child = region.locator('[data-chat-record]').last();
  await child.scrollIntoViewIfNeeded();
  await child.hover();
  const id = (await child.getAttribute('data-chat-record'))!;
  expect(id).toBeTruthy();
  const star = child.getByRole('button', { name: 'Star', exact: true });
  await expect(star).toBeEnabled();
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await expect(star).toHaveAttribute('title', 'Star · Only in Brief');
  const before = (await child.boundingBox())!;
  const bubble = child.locator('.chat-message__bubble');
  const bubbleBefore = (await bubble.boundingBox())!;
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await expect(region).toBeVisible();
  expect(Math.abs((await child.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2);
  expect(Math.abs((await child.boundingBox())!.height - before.height)).toBeLessThanOrEqual(2);
  expect(Math.abs((await bubble.boundingBox())!.y - bubbleBefore.y)).toBeLessThanOrEqual(2);
  await expect
    .poll(() =>
      query<{ sync: string; starred: number }>('SELECT sync,starred FROM message_stars WHERE record_id=?', id),
    )
    .toEqual([{ sync: 'local', starred: 1 }]);
  await expect(star).toHaveAttribute('title', 'Starred · Only in Brief');
  // The star stays in sight off hover, and the discussion stays open at the same place once the change settles.
  await page.mouse.move(0, 0);
  await expect(star).toBeVisible();
  await page.waitForTimeout(300);
  await expect(region).toBeVisible();
  expect(Math.abs((await child.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2);
  expect(query<{ n: number }>('SELECT count(*) n FROM message_stars')[0]!.n).toBe(1);
  assertNoDispatch();
  await page.screenshot({ path: info.outputPath('nested-star-stable.png'), animations: 'disabled' });
});

test('identity regrouping has no extra empty Contact', async ({}, info) => {
  await expect
    .poll(
      () =>
        query<{ n: number }>(`SELECT count(*) n FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    LEFT JOIN contact_projection_progress p ON p.account_id=a.id
    WHERE p.account_id IS NULL OR p.connection_generation<>c.generation OR p.enumerated=0`)[0]!.n,
      { timeout: 30000 },
    )
    .toBe(0);
  await expect
    .poll(() => query<{ n: number }>('SELECT count(*) n FROM contact_source_cards')[0]!.n, { timeout: 30000 })
    .toBe(5);
  const before = query('SELECT id,revision,payload_hash FROM source_records ORDER BY id');
  const count = () => query<{ n: number }>('SELECT count(*) n FROM contacts')[0]!.n;
  const initial = count();
  const openContact = async (id: string): Promise<void> => {
    await page.evaluate((id) => {
      location.hash = `/contact/${id}`;
    }, id);
    await expect(page.getByTestId('contact-edit')).toBeVisible();
    // The details below are in the Contact details pane, behind the header's Edit (add-contact-ask-and-reply D144).
    // A Contact merged away opens its survivor, whichever of the two the survivor rule kept.
    const shown = await page.evaluate(
      async (requested) => (await window.brief.getContact(requested))?.id ?? requested,
      decodeURIComponent(id),
    );
    await openContactDetails(page, shown);
  };
  const create = async (name: string, email?: string): Promise<string> => {
    await page
      .getByRole('link', { name: /^People\b/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'New contact', exact: true }).click();
    await page.getByTestId('new-contact-name').fill(name);
    if (email) {
      await page.getByTestId('new-contact-identity').fill(email);
      await page.getByTestId('new-contact-dialog').getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByTestId('new-contact-identities')).toContainText(email);
    }
    await page.getByTestId('new-contact-create').click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    return page.evaluate(() => location.hash.split('/contact/')[1]!.split('?')[0]!);
  };
  // Navigation starts as the icon rail; the People link is in the wide sidebar (dock-assistant-beside-search).
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  const a = await create('UAT Alpha', 'uat-alpha@example.test');
  const b = await create('UAT Beta', 'uat-beta@example.test');
  const empty = await create('UAT empty person');
  await expect.poll(count).toBe(initial + 3);
  await openContact(a);
  await page.getByTestId('contact-name-input').fill('UAT Contact Renamed');
  await page.getByTestId('contact-name-input').press('Enter');
  await expect(page.getByRole('heading', { name: 'UAT Contact Renamed', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Relationship', exact: true }).fill('Friend');
  await page.getByRole('combobox', { name: 'Relationship', exact: true }).press('Enter');
  await expect(page.getByTestId('contact-relationship')).toHaveText('Friend');
  await page.getByTestId('contact-add-to-group').click();
  await page.getByRole('menuitem', { name: 'New group…', exact: true }).click();
  await page.getByRole('textbox', { name: 'New group', exact: true }).fill('UAT friends');
  await page.getByRole('button', { name: 'Create and add', exact: true }).click();
  const attach = async (choice: 'Share with both' | 'Move to UAT'): Promise<void> => {
    await page.getByTestId('contact-attach').click();
    await page.getByTestId('attach-identity-value').fill('uat-alpha@example.test');
    await page.getByTestId('attach-identity').getByRole('button', { name: 'Check', exact: true }).click();
    await page.getByRole('button', { name: choice, exact: true }).click();
    await page.getByTestId('attach-identity-confirm').click();
    await expect(page.getByTestId('attach-identity')).not.toBeVisible();
    await expect(page.getByTestId('identity-email-uat-alpha@example.test')).toBeVisible();
  };
  await openContact(b);
  await attach('Share with both');
  const alphaHolders = () =>
    query<{ contact_id: string }>(
      "SELECT contact_id FROM contact_identity_holders WHERE identity_kind='email' AND identity_value='uat-alpha@example.test' ORDER BY contact_id",
    ).map((r) => r.contact_id);
  await expect.poll(alphaHolders).toHaveLength(2);
  await page.getByTestId('identity-actions-email-uat-alpha@example.test').click();
  await page.getByTestId('detach-email-uat-alpha@example.test').click();
  await expect.poll(alphaHolders).toHaveLength(1);
  await expect(page.getByTestId('identity-email-uat-alpha@example.test')).not.toBeVisible();
  await attach('Move to UAT');
  await expect.poll(alphaHolders).toHaveLength(1);
  const remainingA = query<{ contact_id: string }>(
    "SELECT i.contact_id FROM contact_profiles p JOIN contact_identities i ON i.identity_kind='local' AND i.identity_value=p.local_id WHERE p.name='UAT Contact Renamed'",
  )[0]!.contact_id;
  await openContact(alphaHolders()[0]!);
  await page.getByRole('button', { name: 'Merge with…', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Merge with', exact: true }).fill('UAT Contact Renamed');
  await page.getByRole('button', { name: 'UAT Contact Renamed', exact: true }).click();
  await expect(page.getByTestId('merge-contact-dialog')).toContainText('UAT Contact Renamed');
  await page.getByTestId('merge-contact-confirm').click();
  await expect.poll(count, { timeout: 30000 }).toBe(initial + 2);
  const survivor = alphaHolders()[0]!;
  await openContact(survivor);
  await expect(page.getByRole('heading', { name: 'UAT Beta', exact: true })).toBeVisible();
  await expect(page.getByTestId('identity-email-uat-alpha@example.test')).toBeVisible();
  await expect(page.getByTestId('identity-email-uat-beta@example.test')).toBeVisible();
  await openContact(empty);
  await expect(page.getByRole('heading', { name: 'UAT empty person', exact: true })).toBeVisible();
  await app.close();
  await launch();
  await expect.poll(count).toBe(initial + 2);
  await openContact(remainingA);
  await expect(page.getByTestId('identity-email-uat-alpha@example.test')).toBeVisible();
  await openContact(empty);
  await expect(page.getByRole('heading', { name: 'UAT empty person', exact: true })).toBeVisible();
  expect(query('SELECT id,revision,payload_hash FROM source_records ORDER BY id')).toEqual(before);
  assertNoDispatch();
  await page.screenshot({ path: info.outputPath('contact-regrouping.png'), animations: 'disabled' });
});

test('Messages destination labels match held direct and group names', async ({}, info) => {
  const conversations = await page.evaluate(async () =>
    (await window.brief.chatConversations({ scope: { sources: ['imessage'], accountIds: [] } })).items
      .filter((c) => c.label === 'Alice Chen' || c.label === 'Family')
      .map(({ source, accountId, nativeConversationId, label }) => ({
        source,
        accountId,
        nativeConversationId,
        label,
      })),
  );
  expect(conversations).toHaveLength(2);
  const drafts = [];
  for (const { label, ...conversation } of conversations) {
    await page.evaluate((href) => {
      location.hash = href;
    }, conversationHref(conversation));
    // The conversation header names the held label alone, with the source on its own line (efdd1bf2).
    await expect(page.getByRole('heading', { level: 1, name: label, exact: true })).toBeVisible();
    await expect(page.locator('.chat-conversation-header__source')).toContainText('iMessage');
    // The composer names the destination above the message; the service shows beside Send (messaging-polish D8).
    await expect(page.locator('.chat-imessage-destination').getByText(`To ${label}`, { exact: true })).toBeVisible();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Unsent ${label}`);
    await expect(page.locator('.chat-composer__service')).toHaveText('iMessage');
    await expect
      .poll(() =>
        page.evaluate(async (ref) => (await window.brief.chatDraftForConversation(ref, null))?.body, conversation),
      )
      .toBe(`Unsent ${label}`);
    drafts.push(await page.evaluate((ref) => window.brief.chatDraftForConversation(ref, null), conversation));
    await page.getByRole('link', { name: 'Priorities', exact: true }).click();
    await page.evaluate((href) => {
      location.hash = href;
    }, conversationHref(conversation));
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(`Unsent ${label}`);
  }
  await app.close();
  await launch();
  for (const [i, { label, ...conversation }] of conversations.entries()) {
    await page.evaluate((href) => {
      location.hash = href;
    }, conversationHref(conversation));
    await expect(page.locator('.chat-imessage-destination').getByText(`To ${label}`, { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(`Unsent ${label}`);
    const after = await page.evaluate((ref) => window.brief.chatDraftForConversation(ref, null), conversation);
    expect(after).toEqual(drafts[i]);
    expect(after).toMatchObject({
      ...conversation,
      parentId: null,
      recipients: [],
      imessagePreparation: null,
    });
  }
  assertNoDispatch();
  await page.screenshot({ path: info.outputPath('messages-canonical-labels.png'), animations: 'disabled' });
});

// Value: protects=M03 (complete-uat-ws08-compose-sending D7): the Messages status after an explicit Send names the
// held group as the composer header does, never by its internal chat GUID; fails_when=the status panel shows the GUID
// or a different name; why_new=WS-08 3.3. The send goes only to the imsg fixture stub.
test('Messages status after Send uses the held group name', async ({}, info) => {
  test.skip(process.platform !== 'darwin', 'Messages sending requires the native macOS transport');
  const family = await page.evaluate(async () =>
    (await window.brief.chatConversations({ scope: { sources: ['imessage'], accountIds: [] } })).items
      .filter((c) => c.label === 'Family')
      .map(({ source, accountId, nativeConversationId }) => ({ source, accountId, nativeConversationId })),
  );
  expect(family).toHaveLength(1);
  const conversation = family[0]!;
  await page.evaluate((href) => {
    location.hash = href;
  }, conversationHref(conversation));
  const destination = page.locator('.chat-imessage-destination').getByText('To Family', { exact: true });
  await expect(destination).toBeVisible();
  const body = `Status label ${Date.now()}`;
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
  await expect(page.locator('.chat-composer__service')).toHaveText('iMessage');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 30000 });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect
    .poll(() => query<{ state: string }>('SELECT state FROM imessage_send_parts').map((part) => part.state), {
      timeout: 30000,
    })
    .toEqual([expect.stringMatching(/^(accepted|observed)$/)]);
  // The send shows in the Family conversation, under its held name, never by its GUID (messaging-polish D4).
  const status = page.getByTestId('chat-history');
  await expect(status).toContainText(body, { timeout: 30000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Family', exact: true })).toBeVisible();
  await expect(destination).toBeVisible();
  await expect(page.locator('main')).not.toContainText(conversation.nativeConversationId);
  await page.screenshot({ path: info.outputPath('messages-status-label.png'), animations: 'disabled' });
  // The same send's later draft page never names the group by its GUID.
  const draftId = query<{ draft_id: string }>('SELECT draft_id FROM imessage_send_batches')[0]!.draft_id;
  await page.evaluate((id) => {
    location.hash = `/chat/draft/${id}`;
  }, draftId);
  // The accepted send completed its draft, so the page says the draft is gone.
  await expect(page.getByRole('alert')).toHaveText('This local draft was removed.', { timeout: 30000 });
  await expect(page.locator('main')).not.toContainText(conversation.nativeConversationId);
  await page.screenshot({ path: info.outputPath('messages-draft-status-label.png'), animations: 'disabled' });
});
