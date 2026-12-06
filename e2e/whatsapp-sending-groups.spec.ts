import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import {
  ANCHOR,
  ANA,
  FAMILY,
  accountId,
  count,
  counters,
  fixtureState,
  launchEnv,
  launchPage,
  link,
  nativeOperation,
  prepareGroup,
} from './helpers/whatsappSending';

// Every case owns a temporary profile. Closing Brief also waits for its fixture helper and workers.
test.describe.configure({ timeout: 150_000 });

test('new group requires separate Create group and first-message Send decisions', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-group-send-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const account = accountId(profile)!;
    await expect
      .poll(() => count(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', account))
      .toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    const recipients = page.getByRole('combobox', { name: 'Add recipients' });
    await recipients.fill('Ana');
    await page.getByRole('option', { name: /Ana/ }).first().click();
    await recipients.fill('Ben');
    await page.getByRole('option', { name: /Ben/ }).first().click();
    await page.getByRole('checkbox', { name: 'Create a WhatsApp group' }).check();
    await page.getByLabel('Group name').fill('Fixture created group');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('region', { name: 'WhatsApp group preparation' })).toBeVisible();
    expect(counters(profile).briefCreates).toBe(0);
    await page.getByRole('button', { name: 'Create group', exact: true }).click();
    await expect.poll(() => counters(profile).briefCreates, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() =>
        count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='create-group' AND state='sent'"),
      )
      .toBe(1);
    await expect.poll(() => count(profile, 'SELECT COUNT(*) n FROM whatsapp_created_group_catalog')).toBe(1);
    await expect
      .poll(() => count(profile, "SELECT COUNT(*) n FROM whatsapp_chats WHERE kind='group'"))
      .toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await page.evaluate(() => {
      location.hash = '/chat';
    });
    // A window starts with the icon rail (dock-assistant-beside-search); the conversation list is in the wide navigation.
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('button', { name: 'Show all conversations' }).click();
    await page.getByRole('link', { name: 'Fixture created group' }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    const body = `Created group fixture ${Date.now()}`;
    await composer.fill(body);
    await page.getByRole('button', { name: 'Mention', exact: true }).click();
    await page.getByRole('textbox', { name: 'Find a person to mention' }).fill('Ana');
    await page
      .getByRole('list', { name: 'Local WhatsApp mention suggestions' })
      .getByRole('button', { name: /Ana/ })
      .click();
    const mentionText = '@Ana Silva';
    await expect(composer).toHaveValue(new RegExp(mentionText));
    const mentionedBody = await composer.inputValue();
    const mentionStart = mentionedBody.indexOf(mentionText);
    expect(mentionStart).toBeGreaterThanOrEqual(0);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => counters(profile).briefSends, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() =>
        count(
          profile,
          "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
          account,
          mentionedBody,
        ),
      )
      .toBe(1);
    const proof = new Database(join(profile, 'brief.db'), { readonly: true });
    const accepted = proof
      .prepare(
        `SELECT b.snapshot_json,o.id operation_id,o.native_message_id,w.request_json,w.request_digest
         FROM whatsapp_send_batches b JOIN whatsapp_send_operations o ON o.batch_id=b.id
         JOIN whatsapp_send_wire_requests w ON w.operation_id=o.id
         WHERE b.account_id=? AND b.action='send' AND json_extract(b.snapshot_json,'$.text')=?`,
      )
      .get(account, mentionedBody) as {
      snapshot_json: string;
      operation_id: string;
      native_message_id: string;
      request_json: string;
      request_digest: string;
    };
    const published = proof
      .prepare('SELECT message_id,body FROM whatsapp_messages WHERE account_id=? AND body=?')
      .get(account, mentionedBody) as { message_id: string; body: string };
    proof.close();
    const snapshot = JSON.parse(accepted.snapshot_json) as {
      text: string;
      mentions: Array<{ start: number; end: number; label: string; jid: string }>;
    };
    expect(snapshot.text).toBe(mentionedBody);
    expect(snapshot.mentions).toEqual([
      { start: mentionStart, end: mentionStart + mentionText.length, label: 'Ana Silva', jid: ANA },
    ]);
    expect(mentionedBody.slice(snapshot.mentions[0]!.start, snapshot.mentions[0]!.end)).toBe(mentionText);
    const wire = JSON.parse(accepted.request_json) as { text: string; mentions: string[] };
    expect(wire).toMatchObject({ text: mentionedBody, mentions: [ANA] });
    const native = nativeOperation(profile, accepted.operation_id);
    expect(native.request_digest).toBe(accepted.request_digest);
    const envelope = JSON.parse(native.envelope) as {
      nativeId: string;
      wireMessage: { extendedTextMessage: { text: string; contextInfo: { mentionedJid: string[] } } };
    };
    expect(envelope.wireMessage.extendedTextMessage).toMatchObject({
      text: mentionedBody,
      contextInfo: { mentionedJid: [ANA] },
    });
    expect(published).toEqual({ message_id: accepted.native_message_id, body: mentionedBody });
    expect(envelope.nativeId).toBe(published.message_id);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('created group reports exact partial membership without implying the declined member joined', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-group-partial-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_SCENARIO: 'partial-membership',
      WACLI_STUB_NOW: ANCHOR,
      WACLI_STUB_QR_MS: '100',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    await expect.poll(() => count(profile, 'SELECT COUNT(*) n FROM whatsapp_messages')).toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    const recipients = page.getByRole('combobox', { name: 'Add recipients' });
    await recipients.fill('Ana');
    await page.getByRole('option', { name: /Ana/ }).first().click();
    await recipients.fill('Declined member');
    await expect(page.getByRole('option', { name: /Declined member/ })).toBeVisible({ timeout: 5_000 });
    await page
      .getByRole('option', { name: /Declined member/ })
      .first()
      .click();
    await page.getByRole('checkbox', { name: 'Create a WhatsApp group' }).check();
    await page.getByLabel('Group name').fill('Fixture partial membership');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    expect(counters(profile).briefCreates).toBe(0);
    await page.getByRole('button', { name: 'Create group', exact: true }).click();
    await expect.poll(() => counters(profile).briefCreates, { timeout: 30_000 }).toBe(1);
    const result = page.getByRole('list', { name: 'Group membership result' });
    await expect(result).toContainText('14155551234@s.whatsapp.net · Added');
    await expect(result).toContainText('99900000001@s.whatsapp.net · Not added: 403');
    expect(
      count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='create-group' AND state='sent'"),
    ).toBe(1);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('cancel before Create group creates nothing', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-group-cancel-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, launchEnv(profile));
    let page = await launchPage(app);
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const account = accountId(profile)!;
    await expect
      .poll(() => count(profile, 'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?', account))
      .toBeGreaterThan(0);
    await prepareGroup(page, 'Fixture cancelled group');
    const groups = count(profile, "SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND kind='group'", account);
    // Reviewing the preparation made no WhatsApp request and accepted nothing.
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches')).toBe(0);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await expect(page.getByRole('region', { name: 'WhatsApp group preparation' })).toHaveCount(0);
    await expect.poll(() => count(profile, 'SELECT COUNT(*) n FROM chat_drafts WHERE account_id=?', account)).toBe(0);
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches')).toBe(0);
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_operations')).toBe(0);
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_authorizations')).toBe(0);
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });

    // No retained attempt can create it later: a relaunch and its sync create nothing either.
    const syncs = fixtureState(profile).syncs;
    await app.close();
    app = await launchServices(profile, launchEnv(profile));
    page = await launchPage(app);
    await expect.poll(() => fixtureState(profile).syncs, { timeout: 60_000 }).toBeGreaterThan(syncs);
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_send_batches')).toBe(0);
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_created_group_catalog')).toBe(0);
    expect(count(profile, "SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND kind='group'", account)).toBe(
      groups,
    );
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('binding an uncertain creation records user resolution and sends nothing', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-whatsapp-group-bind-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, launchEnv(profile, { WACLI_STUB_BARRIER: 'after-dispatch' }));
    const page = await launchPage(app);
    await link(page);
    await expect.poll(() => accountId(profile)).toBeTruthy();
    const account = accountId(profile)!;
    await expect
      .poll(() =>
        count(profile, 'SELECT COUNT(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, FAMILY),
      )
      .toBe(1);
    await prepareGroup(page, 'Fixture uncertain group');
    expect(counters(profile).briefCreates).toBe(0);
    await page.getByRole('button', { name: 'Create group', exact: true }).click();
    await expect.poll(() => counters(profile).briefCreates, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          count(
            profile,
            "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='create-group' AND state='uncertain'",
          ),
        {
          timeout: 30_000,
        },
      )
      .toBe(1);
    const select = page.getByRole('combobox', { name: 'Existing WhatsApp group' });
    await expect(select.locator(`option[value="${FAMILY}"]`)).toHaveCount(1, { timeout: 30_000 });
    await select.selectOption(FAMILY);
    await page.getByRole('button', { name: 'Use selected group', exact: true }).click();
    await expect
      .poll(() =>
        count(
          profile,
          'SELECT COUNT(*) n FROM whatsapp_send_group_resolutions WHERE account_id=? AND selected_group_jid=?',
          account,
          FAMILY,
        ),
      )
      .toBe(1);
    // Recorded as the user's resolution, never as creation success.
    expect(
      count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE kind='create-group' AND state='uncertain'"),
    ).toBe(1);
    expect(count(profile, "SELECT COUNT(*) n FROM whatsapp_send_operations WHERE state='sent'")).toBe(0);
    expect(count(profile, 'SELECT COUNT(*) n FROM whatsapp_created_group_catalog')).toBe(0);
    await expect(page.getByText(`User-selected group: ${FAMILY}. Creation delivery remains uncertain.`)).toBeVisible();
    // The draft now targets the chosen group, and its first message stays unsent.
    expect(
      count(profile, 'SELECT COUNT(*) n FROM chat_drafts WHERE account_id=? AND conversation_id=?', account, FAMILY),
    ).toBe(1);
    expect(count(profile, "SELECT COUNT(*) n FROM whatsapp_send_batches WHERE action='send'")).toBe(0);
    expect(counters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 1 });
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
