import type Database from 'better-sqlite3';
/**
 * A Contact's reply channels (add-contact-ask-and-reply D148): one entry per source account Brief can write to the
 * Contact on, from the identities the Contact holds and the conversations Brief holds, with the user's choice.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import { projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { createContact } from './contactShares';
import { catalogEntry, ME, party, slackHarness, slackMessage, TEAM } from '../testing/slack';
import {
  clearContactReplyDraft,
  contactReplyChannels,
  deleteAccountReplyChannels,
  deleteContactReplyChannels,
  setContactReplyChannel,
} from './contactReplyChannels';
import { markSlackSessionLost, slackAccount } from '../slack/slackAccounts';
import { activateWhatsapp, whatsappStoreFor } from '../whatsapp/whatsappAccounts';
import type { SourcePayload } from '../../source/contract';
import type { SlackPayload } from '../testing/slack';

/** A store of an earlier version that WhatsApp logged out (the producer went with its helper; task 17.11 drops the column). */
const markLoggedOut = (db: Database.Database, accountId: string, storeEpoch: string): void => {
  db.prepare("UPDATE whatsapp_stores SET link_state='logged-out' WHERE account_id=? AND epoch=?").run(
    accountId,
    storeEpoch,
  );
};

/** Accounts whose chat lookup is refused, with the code the refusal names, as a Disconnect beginning would. */
const refused = vi.hoisted(() => new Map<string, string>());
vi.mock('../chat/chatLocalState', async (importOriginal) => {
  const real = await importOriginal<typeof import('../chat/chatLocalState')>();
  return {
    ...real,
    requireChatAccount: (...args: Parameters<typeof real.requireChatAccount>) => {
      const code = refused.get(args[2]);
      if (code !== undefined) throw new Error(code);
      return real.requireChatAccount(...args);
    },
  };
});

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  refused.clear();
});
afterEach(() => db.close());

/** A Slack profile payload for `userId`, its canonical handle as Brief's mapper stores it. */
const slackProfile = (
  userId: string,
  names: { displayName: string | null; realName: string | null },
): SlackPayload => ({
  source: 'slack',
  type: 'profile',
  nativeKey: `profile:${userId}`,
  teamId: TEAM,
  userId,
  handle: `slack:${TEAM}:${userId}`,
  ...names,
  jobTitle: null,
  email: null,
  phone: null,
  bot: false,
  deactivated: false,
  external: false,
  self: false,
  context: 'work',
  title: null,
  timestamp: null,
  body: '',
  bodyFormat: 'text',
  bodyStatus: 'source-empty',
});

async function drain(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
const holderOf = (value: string): string =>
  db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
const enabled = (accountId: string): string => {
  setSourceEnabled(db, accountId, true);
  return accountId;
};
/** A mail message from `from` to the user at `timestamp`, in the account `accountKey` names. */
function mail(
  source: 'gmail' | 'apple-mail' | 'outlook-mail',
  key: string,
  from: string,
  timestamp: number,
  accountKey: string = source,
) {
  return seedRecord(db, source, key, {
    accountKey,
    edit: (p: SourcePayload) => {
      if (p.source !== 'gmail' && p.source !== 'apple-mail' && p.source !== 'outlook-mail') throw Error('fixture');
      p.timestamp = timestamp;
      p.sentAt = timestamp;
      p.receivedAt = timestamp;
      p.participants = [{ role: 'sender', kind: 'email', value: from, name: 'Jonas Berg' }];
    },
  });
}
/** An iMessage from `phone`, in a direct chat with it unless `group` names other members. */
function imessage(
  key: string,
  phone: string,
  o: { service?: string; chat?: string; group?: string[]; at?: number } = {},
) {
  return seedRecord(db, 'imessage', key, {
    edit: (p: SourcePayload) => {
      if (p.source !== 'imessage') throw Error('fixture');
      const handle = { handle: phone, kind: 'phone' as const, value: phone };
      p.timestamp = o.at ?? 100;
      p.service = o.service ?? 'iMessage';
      p.chatKey = o.chat ?? `chat-${phone}`;
      p.chat = {
        ...p.chat,
        identifier: phone,
        isGroup: !!o.group,
        service: o.service ?? 'iMessage',
        members: [handle, ...(o.group ?? []).map((v) => ({ handle: v, kind: 'phone' as const, value: v }))],
      };
      p.participants = [
        { role: 'sender', self: false, handle },
        { role: 'to', self: true, handle: null },
      ];
    },
  });
}
/** A card holding these identities, so a Contact exists before any message. */
function card(key: string, name: string, identifiers: Array<{ kind: 'email' | 'phone'; value: string }>) {
  return seedRecord(db, 'apple-contacts', key, {
    edit: (p: SourcePayload) => {
      if (p.source !== 'apple-contacts') throw Error('fixture');
      p.displayName = name;
      p.title = name;
      p.identifiers = identifiers.map((i) => ({ ...i, label: 'home', normalizedValue: i.value }));
    },
  });
}

it('Slack: the held DM with the Contact, never a channel-only person', async () => {
  const h = slackHarness(
    [catalogEntry('D1', 'im', { name: 'jonas', dmUserId: 'U1JON' }), catalogEntry('C1', 'channel')],
    db,
  );
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1JON', 'Jonas'), to: [ME] }),
    slackMessage({ conversation: 'C1', ts: '1700000001.000001', from: party('U2DEV', 'Dev') }),
  ]);
  await drain();
  // Brief stores a Slack handle lower-cased.
  const handle = `slack:${TEAM}:U1JON`.toLowerCase();
  const jonas = holderOf(handle);
  expect(contactReplyChannels(db, jonas)).toEqual([
    {
      source: 'slack',
      accountId: h.account,
      accountLabel: 'Fixture Co',
      address: handle,
      label: '@jonas',
      conversation: { source: 'slack', accountId: h.account, nativeConversationId: 'D1' },
      lastUsedAt: 1700000000000,
      chosenAt: null,
      draftRef: null,
    },
  ]);
  // Dev appears only in a channel: Brief never starts a Slack conversation.
  const dev = holderOf(`slack:${TEAM}:U2DEV`.toLowerCase());
  expect(dev).toEqual(expect.any(String));
  expect(contactReplyChannels(db, dev)).toEqual([]);
});

it("Slack: the label is the person's Slack @-name from their profile", async () => {
  const h = slackHarness([catalogEntry('D1', 'im', { name: 'D1 dm', dmUserId: 'U1JON' })], db);
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1JON', 'Jonas'), to: [ME] }),
    slackProfile('U1JON', { displayName: 'jonas', realName: 'Jonas Berg' }),
  ]);
  await drain();
  const jonas = holderOf(`slack:${TEAM}:U1JON`.toLowerCase());
  const label = (): string | undefined => contactReplyChannels(db, jonas)[0]?.label;
  // Display name first (Slack's @-name), as the recipient picker orders them; the stored handle is the canonical
  // `slack:<team>:<user>` identity and never a label.
  expect(label()).toBe('@jonas');
  h.send([slackProfile('U1JON', { displayName: null, realName: 'Jonas Berg' })]);
  expect(label()).toBe('@Jonas Berg');
  h.send([slackProfile('U1JON', { displayName: null, realName: null })]);
  expect(label()).toBe('@D1 dm');
});

it('Slack: a session Slack ended is the channel step, and none otherwise', async () => {
  const h = slackHarness([catalogEntry('D1', 'im', { name: 'jonas', dmUserId: 'U1JON' })], db);
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1JON', 'Jonas'), to: [ME] }),
  ]);
  await drain();
  const jonas = holderOf(`slack:${TEAM}:U1JON`.toLowerCase());
  expect(contactReplyChannels(db, jonas)[0]).not.toHaveProperty('step');
  markSlackSessionLost(db, h.account, slackAccount(db, h.account)!.epoch, 1_700_000_100_000);
  expect(contactReplyChannels(db, jonas)[0]).toMatchObject({ source: 'slack', step: 'slack-session-lost' });
});

it('WhatsApp: a channel has no reply step, also for the logged-out link of an earlier version', async () => {
  card('ana', 'Ana', [{ kind: 'phone', value: '+14155552671' }]);
  const account = activateWhatsapp(db, {
    e164: '+14155559999',
    rebind: true,
    ownJid: '14155559999@s.whatsapp.net',
    lowerBound: 0,
    now: 1_700_000_000_000,
  });
  const store = whatsappStoreFor(db, account.id)!;
  enabled(account.id);
  await drain();
  const ana = holderOf('+14155552671');
  const whatsapp = () => contactReplyChannels(db, ana).find((c) => c.source === 'whatsapp');
  expect(whatsapp()).toMatchObject({ accountId: account.id, address: '+14155552671' });
  expect(whatsapp()).not.toHaveProperty('step');
  markLoggedOut(db, account.id, store.epoch);
  expect(whatsapp()).not.toHaveProperty('step');
});

it.each([
  'chat-account-removing',
  'chat-recipient-unavailable',
  'invalid-chat-account',
  'unknown-account',
  'disabled-account',
])(
  'an account whose lookup is refused (%s) lists no held chat there, and the rest of the read stands',
  async (code) => {
    const wa = enabled(seedRecord(db, 'whatsapp', 'w1').account_id);
    const gmail = enabled(mail('gmail', 'm1', 'ana@example.test', 900).account_id);
    card('ana', 'Ana', [
      { kind: 'phone', value: '+14155552671' },
      { kind: 'email', value: 'ana@example.test' },
    ]);
    await drain();
    const ana = holderOf('+14155552671');
    expect(contactReplyChannels(db, ana).find((c) => c.source === 'whatsapp')?.conversation).not.toBeNull();

    // A Disconnect began, or the account went, between listing the account and looking it up.
    refused.set(wa, code);
    const channels = contactReplyChannels(db, ana);
    expect(channels.map((c) => [c.source, c.accountId])).toEqual([
      ['gmail', gmail],
      ['whatsapp', wa],
    ]);
    expect(channels[1]).toMatchObject({ address: '+14155552671', conversation: null });
  },
);

it('any other failure of a lookup still fails the read', async () => {
  const wa = enabled(seedRecord(db, 'whatsapp', 'w1').account_id);
  await drain();
  refused.set(wa, 'something-else');
  expect(() => contactReplyChannels(db, holderOf('+14155552671'))).toThrow('something-else');
});

it('WhatsApp: the held direct chat, else the most recently used phone', async () => {
  const wa = enabled(seedRecord(db, 'whatsapp', 'w1').account_id);
  // Bea has no WhatsApp chat; her mobile is the number she last used anywhere.
  card('bea', 'Bea Lund', [
    { kind: 'phone', value: '+14155550111' },
    { kind: 'phone', value: '+14155550122' },
  ]);
  imessage('i1', '+14155550122', { at: 500 });
  imessage('i2', '+14155550111', { at: 200 });
  await drain();

  const ana = contactReplyChannels(db, holderOf('+14155552671')).find((c) => c.source === 'whatsapp');
  expect(ana).toMatchObject({
    accountId: wa,
    address: '+14155552671',
    conversation: { source: 'whatsapp', accountId: wa, nativeConversationId: '14155552671@s.whatsapp.net' },
    lastUsedAt: 100,
  });
  const bea = contactReplyChannels(db, holderOf('+14155550111')).find((c) => c.source === 'whatsapp');
  expect(bea).toMatchObject({ accountId: wa, address: '+14155550122', conversation: null, lastUsedAt: null });
  expect(bea).not.toHaveProperty('imessageService');
});

it('iMessage: the held direct chat with its service, else an approved address', async () => {
  const account = enabled(
    imessage('i1', '+14155550100', { service: 'SMS', chat: 'SMS;-;+14155550100', at: 300 }).account_id,
  );
  // Cy writes only in a group over SMS; Dee only by mail.
  imessage('i2', '+14155550133', { service: 'SMS', chat: 'group', group: ['+14155550144'], at: 400 });
  mail('gmail', 'm1', 'dee@example.test', 600);
  await drain();

  expect(contactReplyChannels(db, holderOf('+14155550100'))).toEqual([
    expect.objectContaining({
      source: 'imessage',
      accountId: account,
      address: '+14155550100',
      conversation: { source: 'imessage', accountId: account, nativeConversationId: 'SMS;-;+14155550100' },
      imessageService: 'sms',
      lastUsedAt: 300,
    }),
  ]);
  expect(contactReplyChannels(db, holderOf('+14155550133'))).toEqual([
    expect.objectContaining({
      source: 'imessage',
      address: '+14155550133',
      conversation: null,
      imessageService: 'sms',
    }),
  ]);
  // An email address is iMessage only. Gmail is not enabled, so it lists no mail entry.
  expect(contactReplyChannels(db, holderOf('dee@example.test'))).toEqual([
    expect.objectContaining({
      source: 'imessage',
      address: 'dee@example.test',
      conversation: null,
      imessageService: 'imessage',
    }),
  ]);
});

it('mail: one entry per enabled account, with the most recently used address', async () => {
  card('jonas', 'Jonas Berg', [
    { kind: 'email', value: 'jonas@northwind.example' },
    { kind: 'email', value: 'jonas@home.example' },
  ]);
  const work = enabled(mail('gmail', 'm1', 'jonas@northwind.example', 900, 'me@work.example').account_id);
  const home = enabled(mail('gmail', 'm2', 'jonas@home.example', 100, 'me@home.example').account_id);
  const apple = enabled(mail('apple-mail', 'm3', 'jonas@home.example', 500).account_id);
  await drain();
  const channels = contactReplyChannels(db, holderOf('jonas@home.example'));
  expect(channels.map((c) => [c.source, c.accountId, c.address, c.lastUsedAt])).toEqual([
    ['gmail', work, 'jonas@northwind.example', 900],
    ['apple-mail', apple, 'jonas@home.example', 500],
    ['gmail', home, 'jonas@home.example', 100],
  ]);
  expect(channels[0]).toMatchObject({
    accountLabel: 'me@work.example',
    label: 'jonas@northwind.example',
    conversation: null,
  });
});

it('no channel for a calendar-only Contact', async () => {
  // The organizer's address; the Calendar account is enabled, but Calendar is no channel and no mail account is.
  enabled(seedRecord(db, 'google-calendar', 'e1').account_id);
  await drain();
  const organizer = holderOf('a@example.test');
  expect(organizer).toEqual(expect.any(String));
  expect(contactReplyChannels(db, organizer)).toEqual([]);
});

it('shared phone lists for each holder', async () => {
  const account = enabled(imessage('i1', '+14155550155', { chat: 'home-line' }).account_id);
  await drain();
  const ana = createContact(
    db,
    { name: 'Ana', identities: [{ kind: 'phone', value: '+14155550155', placement: 'move' }] },
    2,
  );
  const ben = createContact(
    db,
    { name: 'Ben', identities: [{ kind: 'phone', value: '+14155550155', placement: 'share' }] },
    3,
  );
  const line = { source: 'imessage', accountId: account, nativeConversationId: 'home-line' };
  for (const id of [ana, ben])
    expect(contactReplyChannels(db, id)).toEqual([
      expect.objectContaining({ source: 'imessage', address: '+14155550155', conversation: line }),
    ]);
});

it('chosen channel sorts first, and keeps its draft', async () => {
  card('jonas', 'Jonas Berg', [{ kind: 'email', value: 'jonas@northwind.example' }]);
  const gmail = enabled(mail('gmail', 'm1', 'jonas@northwind.example', 900).account_id);
  const imsg = enabled(imessage('i1', '+14155550100', { at: 100 }).account_id);
  await drain();
  const jonas = holderOf('jonas@northwind.example');
  expect(contactReplyChannels(db, jonas).map((c) => c.source)).toEqual(['gmail', 'imessage']);

  setContactReplyChannel(
    db,
    { contactId: jonas, source: 'imessage', accountId: imsg, address: 'jonas@northwind.example', draftRef: 'draft-1' },
    1000,
  );
  const [first, second] = contactReplyChannels(db, jonas);
  expect(first).toMatchObject({
    source: 'imessage',
    address: 'jonas@northwind.example',
    chosenAt: 1000,
    draftRef: 'draft-1',
  });
  expect(second).toMatchObject({ source: 'gmail', accountId: gmail, chosenAt: null, draftRef: null });
});

it('stale account excluded', async () => {
  const gmail = enabled(mail('gmail', 'm1', 'jonas@northwind.example', 900).account_id);
  await drain();
  const jonas = holderOf('jonas@northwind.example');
  expect(contactReplyChannels(db, jonas)).toHaveLength(1);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(gmail);
  expect(contactReplyChannels(db, jonas)).toEqual([]);
  db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(gmail);
  setSourceEnabled(db, gmail, false);
  expect(contactReplyChannels(db, jonas)).toEqual([]);
});

it('clearContactReplyDraft forgets only the gone draft and keeps the choice time', () => {
  const choice = { contactId: 'c1', source: 'whatsapp' as const, accountId: 'wa1', address: '+15550123' };
  setContactReplyChannel(db, { ...choice, draftRef: 'draft-1' }, 1000);
  const row = () => db.prepare('SELECT draft_ref,chosen_at FROM contact_reply_channels').get();
  // A newer kept draft is not the gone one: nothing changes.
  clearContactReplyDraft(db, { ...choice, draftRef: 'draft-0' });
  expect(row()).toEqual({ draft_ref: 'draft-1', chosen_at: 1000 });
  clearContactReplyDraft(db, { ...choice, draftRef: 'draft-1' });
  expect(row()).toEqual({ draft_ref: null, chosen_at: 1000 });
});

it('deleteAccountReplyChannels removes rows', () => {
  const choose = (contactId: string, accountId: string) =>
    setContactReplyChannel(db, { contactId, source: 'gmail', accountId, address: 'a@example.test', draftRef: null }, 1);
  choose('c1', 'acc-1');
  choose('c2', 'acc-1');
  choose('c1', 'acc-2');
  deleteAccountReplyChannels(db, 'acc-1');
  expect(db.prepare('SELECT contact_id,account_id FROM contact_reply_channels').all()).toEqual([
    { contact_id: 'c1', account_id: 'acc-2' },
  ]);
  deleteContactReplyChannels(db, 'c1');
  expect(db.prepare('SELECT count(*) FROM contact_reply_channels').pluck().get()).toBe(0);
});

it('a Brazilian number re-keyed to nine digits still finds the chat its source holds in the old form', async () => {
  // Re-keying (v1.78) moved only Contact rows: a WhatsApp chat member and a Messages participant written before it
  // keep the 8-digit form until the source writes them again.
  const stored = '+5511987654321',
    old = '+551187654321';
  const jid = '5511987654321@s.whatsapp.net';
  const wa = enabled(
    seedRecord(db, 'whatsapp', 'w1', {
      edit: (p: SourcePayload) => {
        if (p.source !== 'whatsapp') throw Error('fixture');
        const rui = { jid, kind: 'phone' as const, value: stored, name: 'Rui' };
        p.nativeKey = JSON.stringify([jid, 'w1']);
        p.chatKey = jid;
        p.chat = { kind: 'direct', name: 'Rui', members: [rui] };
        p.participants = [p.participants[1]!, { role: 'sender' as const, self: false, party: rui }].reverse();
      },
    }).account_id,
  );
  const im = enabled(
    imessage('i1', stored, { service: 'SMS', chat: 'group', group: ['+14155550144'], at: 300 }).account_id,
  );
  await drain();
  const rui = holderOf(stored);
  db.prepare('UPDATE whatsapp_chat_members SET value=? WHERE value=?').run(old, stored);
  db.prepare('UPDATE imessage_message_participants SET value=?,handle=? WHERE value=?').run(old, old, stored);
  db.prepare('UPDATE imessage_chat_members SET value=?,handle=? WHERE value=?').run(old, old, stored);

  const channels = contactReplyChannels(db, rui);
  expect(channels.find((c) => c.source === 'whatsapp')).toMatchObject({
    accountId: wa,
    address: stored,
    conversation: { source: 'whatsapp', accountId: wa, nativeConversationId: jid },
  });
  expect(channels.find((c) => c.source === 'imessage')).toMatchObject({
    accountId: im,
    address: stored,
    conversation: null,
    imessageService: 'sms',
  });
});
