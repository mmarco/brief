/**
 * add-contact-ask-and-reply (D144–D150): a Contact's page opens on "Ask about <first name>", the header's Edit shows
 * Contact details until Done, and the reply box under the conversation writes through each channel's existing
 * composer and writer.
 *
 * One owned profile holds the Slack, WhatsApp, iMessage and Gmail fixtures, whose Anna is one Contact through her
 * shared number and address (+14155551234, anna@example.com), so every reply channel is hers. Slack, WhatsApp and Gmail
 * come through the fixture pages (add-browser-session-sources group 17). Ask answers through the
 * scripted loopback model as the selected Ollama (helpers/scriptedModel), so nothing leaves the Mac.
 * The iMessage stub refuses every send as Messages Automation denied (IMSG_STUB_SCENARIO=send-automation-denied).
 * Stock Electron; no TCC grant is needed.
 */
import { expect, test, type Page } from '@playwright/test';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { conversationHref } from '../src/shared/web/chat';
import { createAskLab, type AskLab } from './helpers/askLab';
import { openContactDetails } from './helpers/contactDetails';
import { gmailFixtureSendCalls, gmailFixtureStateEnv, recipientAddresses } from './helpers/emailComposeFixture';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { text, type ChatRequest } from './helpers/scriptedModel';
import { SLACK_ACME, slackAccountId } from './helpers/slackBrowserFixture';
import { addSlackCorpus, connectSlackFixtureWith, slackFirstImportDone } from './helpers/slackFixtureConversations';
import { chooseDefaultSlackCorpus, defaultSlackCorpus } from './helpers/slackFixtureDefaultCorpus';
import { annaLopezChat, connectWhatsappFixtureWith } from './helpers/whatsappFixtureChats';

test.skip(process.platform !== 'darwin', 'The iMessage fixture and Messages sending need macOS');
test.describe.configure({ timeout: 480_000 });

const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
const ANNA_PHONE = '+14155551234';
const ANSWER = 'Anna asked about the roadmap; you agreed to review it on Friday.';
const SOURCES = ['slack', 'whatsapp', 'imessage', 'gmail'] as const;

let lab: AskLab;
let page: Page;
let anna: { id: string; name: string };

const go = (hash: string): Promise<void> =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

async function openContact(id: string): Promise<void> {
  await go('/contact/' + encodeURIComponent(id));
  await expect(page.locator(`[data-testid="people-detail-page"][data-contact-id="${id}"]`)).toHaveCount(1, {
    timeout: 30_000,
  });
}

const replyBox = () => page.getByRole('region', { name: /^Reply to / });
const askPane = () => page.getByTestId('contact-rail-ask');
const answerRequests = (): number => lab.model.requests.filter((r) => r.tools?.length).length;

/** Chooses a channel in the reply box's picker, unless it is already chosen. */
async function chooseChannel(source: string): Promise<void> {
  const trigger = replyBox().getByRole('button', { name: /Choose another channel$/ });
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  if ((await trigger.getAttribute('aria-label'))?.startsWith(`Reply on ${source} `)) return;
  await trigger.click();
  // A row's name is its source logo's label, then the channel ("Slack Slack DM @anna").
  await page.getByRole('menuitemradio', { name: new RegExp(`(^| )${source} `) }).click();
  await expect(replyBox().getByRole('button', { name: new RegExp(`^Reply on ${source} `) })).toBeVisible();
}

function accountOf(source: string): string {
  return lab.rows<{ id: string }>('SELECT id FROM source_accounts WHERE source=?', source)[0]!.id;
}

function imessageSends(): number {
  const path = join(lab.dir, 'imsg-send-state.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { sends: unknown[] }).sends.length : 0;
}

function gmailSendCalls(): number {
  return gmailFixtureSendCalls(join(lab.dir, 'profile'));
}

test.beforeAll(async () => {
  test.setTimeout(480_000);
  lab = await createAskLab();
  // A title request carries no tools; an answer's does.
  lab.model.script((r: ChatRequest) => (r.tools?.length ? text(ANSWER) : text('Anna roadmap')));
  const attachments = join(lab.dir, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  const profile = join(lab.dir, 'profile');
  page = await lab.launch({
    BRIEF_SLACK_FIXTURE: '1',
    BRIEF_WHATSAPP_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    IMSG_STUB_NOW: ANCHOR,
    IMSG_STUB_ATTACHMENTS_ROOT: attachments,
    IMSG_STUB_SEND_STATE: join(lab.dir, 'imsg-send-state.json'),
    IMSG_STUB_SCENARIO: 'send-automation-denied',
    BRIEF_GMAIL_FIXTURE: '1',
    ...gmailFixtureStateEnv(profile),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await lab.selectBackend('ollama');
  // The fixture pages (add-browser-session-sources group 17): Gmail with the removed default six (Anna's
  // anna@example.com), Slack with the removed default corpus (Anna Lopez with her address and number), and the fixture
  // WhatsApp Web with Anna Lopez's chat on +14155551234.
  const app = lab.app();
  await connectGmailDefaultSix(app, page, profile);
  const imessage = await page.evaluate(() => window.brief.connectConnector('imessage'));
  expect(imessage.status, `imessage: ${imessage.error ?? ''}`).toBe('connected');
  await connectWhatsappFixtureWith(app, page, profile, [annaLopezChat(Date.now())]);
  await connectSlackFixtureWith(app, page, profile, () =>
    addSlackCorpus(app, SLACK_ACME.team, defaultSlackCorpus(Number(ANCHOR))),
  );
  await chooseDefaultSlackCorpus(page, slackAccountId(profile, SLACK_ACME), ['D1ANA', 'G1TRIO', 'C1DESIGN']);
  await slackFirstImportDone(profile);

  // Anna, once every source's records are projected into her one Contact with a channel on each.
  const annaNow = async () => {
    const holders = lab.rows<{ id: string }>(
      "SELECT DISTINCT contact_id id FROM contact_identity_holders WHERE identity_kind='phone' AND identity_value=?",
      ANNA_PHONE,
    );
    for (const { id } of holders) {
      const found = await page.evaluate(async (contactId) => {
        const channels = await window.brief.contactReplyChannels(contactId);
        const contact = await window.brief.getContact(contactId);
        return { sources: channels.map((c) => c.source), name: contact?.displayName ?? '' };
      }, id);
      if (SOURCES.every((source) => found.sources.includes(source))) return { id, name: found.name };
    }
    return null;
  };
  await expect.poll(annaNow, { timeout: 120_000, intervals: [1_000] }).not.toBeNull();
  anna = (await annaNow())!;
});

test.afterAll(async () => {
  if (!lab) return;
  // A composer still open may ask before the window closes; leave it.
  const closing = lab.cleanup();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Leave anyway' })
    .last()
    .click({ timeout: 5_000 })
    .catch(() => undefined);
  await closing;
});

test('asking from a Contact stays on the page and lists the chat in Brief', async () => {
  await openContact(anna.id);
  const first = anna.name.split(/\s+/)[0]!;
  await expect(askPane()).toBeVisible();
  await expect(page.getByTestId('contact-ask-heading')).toHaveText(`Ask about ${first}`);
  await expect(askPane().getByRole('button', { name: 'New question' })).toBeVisible();
  await expect(askPane().getByRole('link', { name: 'Open in Ask' })).toHaveCount(0);
  // The empty pane is the heading and the question box (align-contact-page-with-mocks #13).
  await expect(page.getByTestId('contact-ask-empty')).toHaveCount(0);
  await expect(page.getByTestId('contact-ask-scope')).toHaveCount(0);
  await expect(page.locator('[data-testid="contact-meta"]')).not.toContainText('Person ·');
  const box = askPane().getByTestId('ask-question');
  await expect(box).toHaveAttribute('placeholder', `Ask about ${anna.name}…`);
  const before = answerRequests();
  await box.fill('What did Anna and I agree about the roadmap?');
  await box.press('Enter');
  await expect(page.getByTestId('contact-ask-turns')).toContainText(ANSWER, { timeout: 30_000 });
  await expect(askPane().getByRole('link', { name: 'Open in Ask' })).toBeVisible();
  expect(answerRequests()).toBe(before + 1);
  await expect(page).toHaveURL(/#\/contact\//);
  await expect(page.locator(`[data-testid="people-detail-page"][data-contact-id="${anna.id}"]`)).toHaveCount(1);

  // A saved Ask session linked to Anna. The Assistant page lists it by its question and answer.
  const chats = await page.evaluate((id) => window.brief.contactAskChats(id), anna.id);
  expect(chats).toHaveLength(1);
  const row = page.getByTestId('chats-column').getByTestId(`chat-row-${chats[0]!.id}`);
  await expect(page.getByTestId('contact-ask-open')).toHaveAttribute('href', `#/ask/${chats[0]!.id}`);

  // The Contact pane and Ask page show the same quiet answer frame.
  const paneAnswer = askPane().locator('.ask-answer').first();
  await expect(askPane().locator('.brief-mark')).toHaveCount(0);
  await expect(paneAnswer).toHaveCSS('border-left-width', '0px');
  await expect(paneAnswer).toHaveCSS('padding-left', '0px');
  await page.getByTestId('contact-ask-open').click();
  const pageAnswer = page.locator('.brief-ask .ask-turn--answer').first().locator('.ask-answer');
  await expect(pageAnswer.locator('.brief-mark')).toHaveCount(0);
  await expect(pageAnswer).toHaveAttribute('aria-label', 'Brief answer');
  await expect(pageAnswer).toHaveCSS('border-left-width', '0px');
  await expect(row).toBeVisible();
  await expect(row.locator('.chats__title')).toHaveText('What did Anna and I agree about the roadmap?');
  await expect(row.locator('.chats__preview')).toHaveText(ANSWER);
});

test('Edit opens Contact details, the relationship saves, and Done returns to Ask with its question', async () => {
  await openContact(anna.id);
  const box = askPane().getByTestId('ask-question');
  await expect(page.getByTestId('contact-ask-turns')).toContainText(ANSWER, { timeout: 30_000 });
  const before = answerRequests();
  await box.fill('An unsent follow-up');
  await openContactDetails(page, anna.id);
  await expect(askPane()).toBeHidden();
  const relationship = page.getByTestId('relationship-input');
  await relationship.fill('Manager');
  await relationship.press('Enter');
  await expect(page.getByTestId('contact-relationship')).toHaveText('Manager');
  await page.getByTestId('contact-details-done').click();
  await expect(askPane()).toBeVisible();
  await expect(page.getByTestId('contact-edit')).toHaveAttribute('aria-pressed', 'false');
  await expect(box).toHaveValue('An unsent follow-up');
  await expect(page.getByTestId('contact-ask-turns')).toContainText(ANSWER);
  await expect(page.getByTestId('contact-meta')).toContainText(/^Manager/i);
  expect(answerRequests()).toBe(before);
});

test('Back with an unsent question restores it and sends nothing', async () => {
  await openContact(anna.id);
  const box = askPane().getByTestId('ask-question');
  await expect(page.getByTestId('contact-ask-turns')).toContainText(ANSWER, { timeout: 30_000 });
  const before = { answers: answerRequests(), all: lab.model.requests.length };
  await box.fill('A question typed, not sent');
  const link = page.locator('.contact-conversation__footer a').last();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).not.toHaveURL(/#\/contact\//);
  await page.getByRole('button', { name: /^Back to / }).click();
  await expect(page).toHaveURL(/#\/contact\//);
  await expect(askPane().getByTestId('ask-question')).toHaveValue('A question typed, not sent');
  await expect(page.getByTestId('contact-ask-turns')).toContainText(ANSWER);
  await page.waitForTimeout(1_000);
  expect({ answers: answerRequests(), all: lab.model.requests.length }).toEqual(before);
});

test('a Contact with no channel shows no reply box', async () => {
  const { contactId } = await page.evaluate(() => window.brief.createContact({ name: 'Nadia Nochannel' }));
  expect(await page.evaluate((id) => window.brief.contactReplyChannels(id), contactId)).toEqual([]);
  await openContact(contactId);
  await expect(askPane()).toBeVisible();
  await expect(page.getByTestId('contact-ask-heading')).toHaveText('Ask about Nadia');
  // Anna's page shows the box once its channels load; this page never does.
  await page.waitForTimeout(1_500);
  await expect(replyBox()).toHaveCount(0);
  await expect(page.getByText('Write to Nadia…')).toHaveCount(0);
});

// improve-inbox-reply-composers (contact-reply): the box shows the channel's composer controls, reversing D6.
test('Contact reply box shows the Slack format row and shows today’s save as a time', async () => {
  await openContact(anna.id);
  await chooseChannel('Slack');
  const box = replyBox();
  const message = box.getByRole('textbox', { name: 'Message', exact: true });
  const format = box.getByRole('toolbar', { name: 'Slack formatting' });
  await page.getByTestId('contact-edit').focus();
  await expect(format).toBeVisible();
  await expect(box).toContainText('Local draft · Send only when ready');
  await expect(box.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await message.focus();
  await expect(format).toBeVisible();
  await message.fill('ship it');
  // Icon controls, each named for assistive technology.
  for (const [name, icon] of [
    ['Bold', 'format_bold'],
    ['Italic', 'format_italic'],
    ['Strikethrough', 'strikethrough_s'],
    ['Code', 'code'],
    ['Code block', 'data_object'],
    ['Quote', 'format_quote'],
    ['Link', 'link'],
  ] as const)
    await expect(format.getByRole('button', { name, exact: true }).locator('.brief-icon')).toHaveText(icon);
  await expect(box.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
  await message.selectText();
  await format.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(message).toHaveText('ship it');
  await expect(box.locator('textarea')).toHaveValue('*ship it*');
  await expect(box.locator('.chat-composer__status')).toHaveText(/^Saved locally · \d{1,2}:\d{2}\s?(AM|PM)$/, {
    timeout: 15_000,
  });
  // Leave nothing pending for the later channels.
  await box.getByRole('textbox', { name: 'Message', exact: true }).fill('');
  await expect(box.locator('.chat-composer__status')).toBeVisible();
  await page.getByTestId('contact-edit').focus();
  await expect(format).toBeVisible();
});

// align-contact-page-with-mocks D6a: the text in the box follows the user across channels.
test('text typed in the box follows the channel picker', async () => {
  await openContact(anna.id);
  await chooseChannel('Slack');
  const box = replyBox();
  const line = `Carried across channels ${Date.now()}`;
  await box.getByRole('textbox', { name: 'Message', exact: true }).fill(line);
  await chooseChannel('WhatsApp');
  await expect(replyBox().getByRole('textbox', { name: 'Message', exact: true })).toHaveText(line, {
    timeout: 15_000,
  });
  await chooseChannel('Slack');
  await expect(replyBox().getByRole('textbox', { name: 'Message', exact: true })).toHaveText(line, {
    timeout: 15_000,
  });
  // Leave nothing pending for the later channels.
  await replyBox().getByRole('textbox', { name: 'Message', exact: true }).fill('');
  await expect(replyBox().locator('.chat-composer__status')).toBeVisible();
});

test('a WhatsApp draft typed in the box is the same draft in Chat', async () => {
  await openContact(anna.id);
  await chooseChannel('WhatsApp');
  const box = replyBox();
  // The idle reply box is compact (compact-contact-detail): its actions show once the box has focus.
  await box.getByRole('textbox', { name: 'Message', exact: true }).focus();
  await expect(box.getByRole('button', { name: 'Attach files', exact: true })).toBeVisible();
  const line = `Draft shared with Chat ${Date.now()}`;
  await box.getByRole('textbox', { name: 'Message', exact: true }).fill(line);
  await expect(box.locator('.chat-composer__status')).toContainText('Saved locally', { timeout: 15_000 });
  const account = accountOf('whatsapp');
  await go(
    conversationHref({ source: 'whatsapp', accountId: account, nativeConversationId: '14155551234@s.whatsapp.net' }),
  );
  const chat = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(chat).toHaveText(line, { timeout: 15_000 });
  // Editing it in Chat edits the one draft the box shows.
  await chat.fill(`${line}, edited in Chat`);
  await expect(page.locator('.chat-composer__status')).toContainText('Saved locally', { timeout: 15_000 });
  await openContact(anna.id);
  await chooseChannel('WhatsApp');
  await expect(replyBox().getByRole('textbox', { name: 'Message', exact: true })).toHaveText(
    `${line}, edited in Chat`,
    { timeout: 15_000 },
  );
  // Leave nothing pending for the later channels.
  await replyBox().getByRole('textbox', { name: 'Message', exact: true }).fill('');
  await expect(replyBox().locator('.chat-composer__status')).toBeVisible();
});

test('a Gmail message from the box sends once without a countdown', async () => {
  await openContact(anna.id);
  await chooseChannel('Gmail');
  const first = anna.name.split(/\s+/)[0]!;
  await replyBox()
    .getByRole('button', { name: `Write to ${first}…` })
    .click();
  const composer = page.getByRole('region', { name: 'New message', exact: true });
  await expect(composer).toBeVisible();
  // Addressed to Anna in its To field (the picker chip no longer repeats the address, align-contact-page-with-mocks).
  await expect.poll(() => recipientAddresses(composer, 'To')).toContain('anna@example.com');
  await composer.getByLabel('Subject', { exact: true }).fill('Roadmap review');
  const body = `Can we review the roadmap on Friday? ${Date.now()}`;
  const editor = composer.getByRole('textbox', { name: 'editable markdown' });
  await editor.click();
  await page.keyboard.insertText(body);
  const status = composer.locator('.mail-composer__status [role="status"]');
  await expect(status).toHaveText('Saved in Brief', { timeout: 20_000 });
  const sendsBefore = gmailSendCalls();
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  await expect.poll(gmailSendCalls, { timeout: 30_000 }).toBe(sendsBefore + 1);
  await expect(composer).toHaveCount(0, { timeout: 60_000 });
  expect(gmailSendCalls()).toBe(sendsBefore + 1);
});

test('an iMessage send refused by Messages Automation says so and keeps the draft', async () => {
  await openContact(anna.id);
  await chooseChannel('iMessage');
  const box = replyBox();
  const body = `Denied from the Contact page ${Date.now()}`;
  await box.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
  await expect(box.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 30_000 });
  await box.getByRole('button', { name: 'Send', exact: true }).click();
  await expect
    .poll(
      () =>
        lab
          .rows<{ state: string; error_code: string | null }>(
            'SELECT state,error_code FROM imessage_send_parts ORDER BY part_index,created_at',
          )
          .map((p) => `${p.state}:${p.error_code ?? ''}`),
      { timeout: 30_000 },
    )
    .toEqual(['failed-before-dispatch:imessage-automation-denied']);
  const draft = lab.rows<{ draft_id: string }>('SELECT draft_id FROM imessage_send_batches LIMIT 1')[0]!.draft_id;
  // The state shows under the send in its conversation (messaging-polish D4).
  const conversation = lab.rows<{ conversation_id: string }>(
    'SELECT conversation_id FROM chat_drafts WHERE id=?',
    draft,
  )[0]!.conversation_id;
  await go(
    conversationHref({ source: 'imessage', accountId: accountOf('imessage'), nativeConversationId: conversation }),
  );
  const status = page.locator('[data-chat-send]').filter({ hasText: body });
  await expect(status).toContainText('Not sent', { timeout: 30_000 });
  await expect(status).toContainText("Messages didn't allow");
  await expect(status).toContainText('System Settings');
  await expect(status.getByRole('button', { name: 'Send again…' })).toHaveCount(0);
  expect(lab.count('SELECT count(*) n FROM chat_drafts WHERE id=?', draft)).toBe(1);
  // Nothing is retried by itself.
  await page.waitForTimeout(3_000);
  expect(imessageSends()).toBe(0);
  expect(lab.count('SELECT count(*) n FROM imessage_send_parts')).toBe(1);
});

/**
 * Sends a Slack DM to Anna from the box; waits until Slack acknowledged it and Brief holds the provider message. The
 * Slack cases run last, since their sends leave the stub's posts in Anna's Slack history.
 */
async function sendSlackDm(body: string): Promise<void> {
  await openContact(anna.id);
  await chooseChannel('Slack DM');
  const box = replyBox();
  await box.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
  await box.getByRole('button', { name: 'Send', exact: true }).click();
  const account = accountOf('slack');
  await expect
    .poll(
      () =>
        lab.rows<{ state: string }>(
          'SELECT state FROM slack_send_attempts WHERE account_id=? AND conversation_id=? AND body=?',
          account,
          'D1ANA',
          body,
        )[0]?.state,
      { timeout: 30_000 },
    )
    .toBe('acknowledged');
  await expect
    .poll(() => lab.count('SELECT count(*) n FROM slack_messages WHERE account_id=? AND body=?', account, body), {
      timeout: 30_000,
    })
    .toBe(1);
  // The attempt shows its progress in the box, under Slack text sending's own wording.
  await expect(box.locator('.chat-composer__status')).toHaveText('Sent', {
    timeout: 30_000,
  });
}

test('a Slack DM sends from the box through the held DM, with no Attach files', async () => {
  await openContact(anna.id);
  await chooseChannel('Slack DM');
  await expect(replyBox().getByRole('button', { name: /^Reply on Slack DM · .+ · @/ })).toBeVisible();
  await expect(replyBox().getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
  await sendSlackDm(`E2E Contact Slack DM ${Date.now()}`);
  // The published send released its draft: the box is empty again and may switch channel.
  await expect(replyBox().getByRole('textbox', { name: 'Message', exact: true })).toHaveText('', { timeout: 15_000 });
  await expect(replyBox()).not.toContainText('Could not save');
  await chooseChannel('WhatsApp');
  await expect(page.getByText(/This draft is not saved yet/)).toHaveCount(0);
});

test("a Slack DM sent from the box appears in the conversation as the user's", async () => {
  // The confirmed send is published with the DM's member as its other party, as an acquired message is, so it joins
  // Anna's conversation with no later Slack check.
  const body = `E2E Contact Slack DM in conversation ${Date.now()}`;
  await sendSlackDm(body);
  // The stub dates its posts at the fixture anchor, before the Gmail fixture's newest mail: look under Slack.
  await page
    .getByRole('tablist', { name: 'Show sources' })
    .getByRole('tab', { name: /^Slack/ })
    .click();
  // A Slack row renders as a source message, labelled by its sender, source and time.
  const records = page.getByTestId('contact-history').locator('.contact-conversation__source-message');
  const mine = records.filter({ hasText: body });
  await expect(mine).toHaveCount(1, { timeout: 30_000 });
  await expect(mine).toHaveAttribute('aria-label', /^You · Slack · /);
  // The stub dates every post in the same second, so the previous case's send may sort beside it: at the bottom
  // means nothing after it is anyone else's.
  const after = await page
    .getByTestId('contact-history')
    .locator('[data-row-id]')
    .evaluateAll(
      (rows, text) =>
        rows
          .slice(rows.findIndex((row) => row.textContent?.includes(text)))
          .filter((row) => !row.getAttribute('aria-label')?.startsWith('You · Slack · ')).length,
      body,
    );
  expect(after).toBe(0);
});
