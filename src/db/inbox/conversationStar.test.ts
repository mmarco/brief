/**
 * The conversation star owner (unify-inbox-stars D4): Remove star and Star of one Inbox conversation in one
 * transaction, through the message-star owner and the Chat Favorite. Records come from the production repositories
 * (seedRecord, the Slack harness, the retention fixture).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { createRetentionFixture } from '../../index/testing/retainedSourceFixture';
import type { SourcePayload } from '../../source/contract';
import type { OutlookMailFolderRef } from '../../source/payloads/outlook-mail';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import { setConversationStar } from './conversationStar';
import { setMailStar } from './inboxMailStars';
import { listInboxStarred } from './inboxStarred';
import { messageStarStates, setMessageStar } from '../stars/messageStars';
import { setChatConversationStar } from '../chat/chatFavorites';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());
const NOW = 1_800_000_000_000;
const all = { kind: 'all' } as const;
const rowOf = (id: string, on: Db = db) =>
  on.prepare('SELECT starred,sync,failure FROM message_stars WHERE record_id=?').get(id) as
    { starred: number; sync: string; failure: string | null } | undefined;
const gmail = (key: string, thread: string, labels: string[], timestamp: number) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.labels = labels;
        p.timestamp = timestamp;
        p.threadId = thread;
      }
    },
  });
const appleMail = (key: string, thread: string, timestamp: number, flagged: boolean) =>
  seedRecord(db, 'apple-mail', key, {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.flagged = flagged;
        p.timestamp = timestamp;
        p.threadId = thread;
        p.mailboxKey = 'imap://ACCOUNT/INBOX';
      }
    },
  });
const thread = (source: 'gmail' | 'apple-mail', accountId: string, id: string): InboxConversationRef => ({
  source,
  accountId,
  identity: { kind: 'native', id },
});
const starredRows = (on: Db = db) => listInboxStarred(on, { choice: all }, NOW).rows;
const slackChannel = (starred: boolean) => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred })], db);
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') }),
    slackMessage({ conversation: 'C1', ts: '1700000100.000001', from: party('U1') }),
  ]);
  db.prepare('UPDATE slack_conversations SET preferences_acquired_at=1').run();
  const ids = db.prepare('SELECT record_id FROM slack_messages ORDER BY ts').pluck().all() as string[];
  const ref: InboxConversationRef = { source: 'slack', accountId: h.account, identity: { kind: 'native', id: 'C1' } };
  return { account: h.account, ids, ref };
};
const optOuts = () => db.prepare('SELECT account_id,conversation_id FROM conversation_star_opt_outs').all();
const favorites = () => db.prepare("SELECT count(*) FROM chat_favorites WHERE kind='conversation'").pluck().get();

// Value: protects=Remove star on a Gmail thread unstars every provider-starred message through message-stars and
// removes the Brief thread star in one choice (inbox-filters "A conversation star is one Brief choice"; Review focus
// 3.1); fails_when=Remove star deletes only the inbox_mail_stars row; why_new=unify-inbox-stars 3.1; seam=none
it('Remove star on a Gmail thread unstars each provider-starred message and the Brief thread star', () => {
  const a = gmail('a', 'T1', ['STARRED', 'INBOX'], 100);
  const b = gmail('b', 'T1', ['STARRED', 'INBOX'], 200);
  const c = gmail('c', 'T1', ['INBOX'], 300);
  const ref = thread('gmail', a.account_id, 'T1');
  setMailStar(db, ref, true, 1);
  expect(starredRows().map((r) => r.origins)).toEqual([['gmail', 'brief']]);
  const result = setConversationStar(db, ref, false, NOW, true);
  expect([...result.dispatch].sort()).toEqual([a.id, b.id].sort());
  for (const id of [a.id, b.id]) expect(rowOf(id)).toEqual({ starred: 0, sync: 'saving', failure: null });
  expect(rowOf(c.id)).toBeUndefined();
  expect(db.prepare('SELECT count(*) FROM inbox_mail_stars').pluck().get()).toBe(0);
  expect(starredRows()).toEqual([]);
});

// Value: protects=an account without the star-sync grant keeps the choice Not synced with its reason and dispatches
// nothing (inbox-filters "No star-sync consent"); fails_when=the owner always writes `saving`; why_new=unify-inbox-stars
// 3.1; seam=none
it('Remove star without the star-sync grant leaves each choice Not synced with consent and dispatches nothing', () => {
  const a = gmail('a', 'T1', ['STARRED', 'INBOX'], 100);
  const result = setConversationStar(db, thread('gmail', a.account_id, 'T1'), false, NOW, false);
  expect(result.dispatch).toEqual([]);
  expect(rowOf(a.id)).toEqual({ starred: 0, sync: 'not-synced', failure: 'consent' });
  expect(starredRows()).toEqual([]);
});

// Value: protects=Remove star on an Apple Mail thread records a Brief-local "not starred" choice for each flagged
// message and sends nothing (message-stars D2); fails_when=the flag decides again or a `saving` row is written;
// why_new=unify-inbox-stars 3.1; seam=none
it('Remove star on an Apple Mail thread keeps local starred=0 rows and dispatches nothing', () => {
  const a = appleMail('a1', 'th-a', 100, true);
  const b = appleMail('a2', 'th-a', 200, true);
  const c = appleMail('a3', 'th-a', 300, false);
  const result = setConversationStar(db, thread('apple-mail', a.account_id, 'th-a'), false, NOW, true);
  expect(result.dispatch).toEqual([]);
  for (const id of [a.id, b.id]) expect(rowOf(id)).toEqual({ starred: 0, sync: 'local', failure: null });
  expect(rowOf(c.id)).toBeUndefined();
  expect(starredRows()).toEqual([]);
  expect(messageStarStates(db, [a.id])[0]).toMatchObject({ starred: false });
});

// Value: protects=Remove star on a Slack-starred channel removes the Chat Favorite, records the conversation opt-out
// and removes Only in Brief message stars, with no dispatch (chat-favorites delta); fails_when=Slack's star still
// lists the channel; why_new=unify-inbox-stars 3.1; seam=none
it('Remove star on a Slack-starred channel inserts the opt-out and removes the Chat Favorite', () => {
  const { account, ids, ref } = slackChannel(true);
  setChatConversationStar(db, ref, true, 1);
  setMessageStar(db, ids[0]!, true, false, 2);
  expect(starredRows().map((r) => r.origins)).toEqual([['slack', 'brief']]);
  expect(setConversationStar(db, ref, false, NOW, true)).toEqual({ dispatch: [] });
  expect(optOuts()).toEqual([{ account_id: account, conversation_id: 'C1' }]);
  expect(favorites()).toBe(0);
  expect(rowOf(ids[0]!)).toBeUndefined();
  expect(starredRows()).toEqual([]);
});

// Value: protects=Remove star on a Slack channel that Slack did not star records no opt-out (D3: only an active source
// star is hidden); fails_when=every Remove star writes an opt-out; why_new=unify-inbox-stars 3.1; seam=none
it('Remove star on an unstarred Slack channel records no opt-out', () => {
  const { ref } = slackChannel(false);
  setChatConversationStar(db, ref, true, 1);
  setConversationStar(db, ref, false, NOW, true);
  expect([optOuts(), favorites()]).toEqual([[], 0]);
});

// Value: protects=Star on a Gmail thread stars its latest held message through message-stars, with that message's
// sync status (inbox-filters "Star a mail thread"); fails_when=Star writes a Brief-only thread mark; why_new=
// unify-inbox-stars 3.1; seam=none
it('Star on a Gmail thread stars the latest held message as one saving row', () => {
  const a = gmail('a', 'T1', ['INBOX'], 100);
  const b = gmail('b', 'T1', ['INBOX'], 300);
  gmail('c', 'T1', ['INBOX'], 200);
  const ref = thread('gmail', a.account_id, 'T1');
  expect(setConversationStar(db, ref, true, NOW, true)).toEqual({ dispatch: [b.id] });
  expect(rowOf(b.id)).toEqual({ starred: 1, sync: 'saving', failure: null });
  expect(db.prepare('SELECT count(*) FROM message_stars').pluck().get()).toBe(1);
  expect(db.prepare('SELECT count(*) FROM inbox_mail_stars').pluck().get()).toBe(0);
  expect(starredRows().map((r) => r.conversation.identity.id)).toEqual(['T1']);
  // Star again while the latest message is starred changes nothing.
  expect(setConversationStar(db, ref, true, NOW + 1, true)).toEqual({ dispatch: [] });
  // A thread with no held message is refused.
  expect(() => setConversationStar(db, thread('gmail', a.account_id, 'none'), true, NOW, true)).toThrow(
    'inbox-star-target-missing',
  );
});

const OUTLOOK_HELD: OutlookMailFolderRef = { id: 'f-archive', role: 'archive', name: 'Archive', held: true };
const OUTLOOK_DELETED: OutlookMailFolderRef = {
  id: 'f-deleted',
  role: 'deleteditems',
  name: 'Deleted Items',
  held: false,
};
const OUTLOOK_DRAFTS: OutlookMailFolderRef = { id: 'f-drafts', role: 'drafts', name: 'Drafts', held: true };
const outlook = (key: string, timestamp: number, flagged: boolean, folder: OutlookMailFolderRef, isDraft = false) =>
  seedRecord(db, 'outlook-mail', key, {
    folder,
    edit: (p) => {
      if (p.source === 'outlook-mail') {
        p.threadId = 'conv-o';
        p.timestamp = timestamp;
        p.flagged = flagged;
        p.isDraft = isDraft;
      }
    },
  });

// Value: protects=Star on a conversation that is already starred writes nothing new: no extra star on the latest
// message reaches Gmail (spec: Star applies to "a conversation that is not starred"; review Minor 5); fails_when=Star
// stars the latest message whatever the other stars; why_new=unify-inbox-stars fix round 1; seam=none
it('Star on an already starred Gmail thread writes and dispatches nothing', () => {
  const a = gmail('a', 'T1', ['STARRED', 'INBOX'], 100);
  gmail('b', 'T1', ['INBOX'], 200);
  expect(setConversationStar(db, thread('gmail', a.account_id, 'T1'), true, NOW, true)).toEqual({ dispatch: [] });
  const c = gmail('c', 'T2', ['INBOX'], 300);
  setMailStar(db, thread('gmail', c.account_id, 'T2'), true, 1);
  expect(setConversationStar(db, thread('gmail', c.account_id, 'T2'), true, NOW, true)).toEqual({ dispatch: [] });
  expect(db.prepare('SELECT count(*) FROM message_stars').pluck().get()).toBe(0);
});

// Value: protects=Star never picks a draft as the latest held message: a Gmail DRAFT, an Outlook draft (fix round 1,
// "Cannot verify" a); fails_when=latestMessage orders every held message; why_new=unify-inbox-stars fix round 1;
// seam=none
it('Star picks the latest held message that is not a draft', () => {
  const sent = gmail('sent', 'T1', ['INBOX'], 100);
  gmail('draft', 'T1', ['DRAFT'], 200);
  expect(setConversationStar(db, thread('gmail', sent.account_id, 'T1'), true, NOW, true)).toEqual({
    dispatch: [sent.id],
  });
  const held = outlook('held', 100, false, OUTLOOK_HELD);
  outlook('odraft', 300, false, OUTLOOK_DRAFTS, true);
  outlook('deleted', 400, false, OUTLOOK_DELETED);
  const ref: InboxConversationRef = {
    source: 'outlook-mail',
    accountId: held.account_id,
    identity: { kind: 'native', id: 'conv-o' },
  };
  expect(setConversationStar(db, ref, true, NOW, true)).toEqual({ dispatch: [held.id] });
  expect(rowOf(held.id)).toEqual({ starred: 1, sync: 'saving', failure: null });
});

// Value: protects=Outlook Remove star unstars only flagged messages in a held folder; a flag in Deleted Items is no star
// and gets no write (review Minor 6); fails_when=the fan-out drops the held rule; why_new=unify-inbox-stars fix round 1;
// seam=none
it('Remove star on an Outlook conversation unstars only the flagged held message', () => {
  const held = outlook('held', 100, true, OUTLOOK_HELD);
  const deleted = outlook('deleted', 200, true, OUTLOOK_DELETED);
  const ref: InboxConversationRef = {
    source: 'outlook-mail',
    accountId: held.account_id,
    identity: { kind: 'native', id: 'conv-o' },
  };
  expect(setConversationStar(db, ref, false, NOW, true)).toEqual({ dispatch: [held.id] });
  expect(rowOf(held.id)).toEqual({ starred: 0, sync: 'saving', failure: null });
  expect(rowOf(deleted.id)).toBeUndefined();
});

// Value: protects=Remove star never sends a provider write for a draft: a starred Gmail DRAFT or a flagged Outlook draft
// gets a Brief-local "not starred" choice and no dispatch (final review Important 2); fails_when=the fan-out sends every
// effectively starred message; why_new=unify-inbox-stars final fix wave; seam=none
it('Remove star writes a local choice, never a dispatch, for a starred draft', () => {
  const sent = gmail('sent', 'T1', ['STARRED', 'INBOX'], 100);
  const draft = gmail('draft', 'T1', ['STARRED', 'DRAFT'], 200);
  expect(setConversationStar(db, thread('gmail', sent.account_id, 'T1'), false, NOW, true)).toEqual({
    dispatch: [sent.id],
  });
  expect(rowOf(draft.id)).toEqual({ starred: 0, sync: 'local', failure: null });
  expect(starredRows().filter((r) => r.conversation.source === 'gmail')).toEqual([]);
  const held = outlook('held', 100, true, OUTLOOK_HELD);
  const odraft = outlook('odraft', 300, true, OUTLOOK_DRAFTS, true);
  const ref: InboxConversationRef = {
    source: 'outlook-mail',
    accountId: held.account_id,
    identity: { kind: 'native', id: 'conv-o' },
  };
  expect(setConversationStar(db, ref, false, NOW, true)).toEqual({ dispatch: [held.id] });
  expect(rowOf(odraft.id)).toEqual({ starred: 0, sync: 'local', failure: null });
  expect(starredRows()).toEqual([]);
});

// Value: protects=Remove star on a threadless Apple Mail message (record identity) records the local opt-out for that
// message (review Minor 6); fails_when=the record-identity arm reads another column; why_new=unify-inbox-stars fix
// round 1; seam=none
it('Remove star on a threadless Apple Mail message keeps a local starred=0 row', () => {
  const lone = seedRecord(db, 'apple-mail', 'lone', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.flagged = true;
        p.threadId = null;
        p.mailboxKey = 'imap://ACCOUNT/INBOX';
      }
    },
  });
  appleMail('other', 'th-x', 200, true);
  const ref: InboxConversationRef = {
    source: 'apple-mail',
    accountId: lone.account_id,
    identity: { kind: 'record', id: lone.id },
  };
  setMailStar(db, ref, true, 1);
  expect(setConversationStar(db, ref, false, NOW, true)).toEqual({ dispatch: [] });
  expect(rowOf(lone.id)).toEqual({ starred: 0, sync: 'local', failure: null });
  expect(db.prepare('SELECT count(*) FROM inbox_mail_stars').pluck().get()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM message_stars').pluck().get()).toBe(1);
});

// Value: protects=Star on Slack deletes the conversation opt-out and adds the Chat Favorite, so both origins show
// (inbox-filters "Star again after a Brief-local removal"); fails_when=the opt-out stays and hides Slack's star;
// why_new=unify-inbox-stars 3.1; seam=none
it('Star on a Slack channel deletes the opt-out and adds the Chat Favorite', () => {
  const { ref } = slackChannel(true);
  setConversationStar(db, ref, false, 1, true);
  expect(starredRows()).toEqual([]);
  expect(setConversationStar(db, ref, true, NOW, true)).toEqual({ dispatch: [] });
  expect([optOuts(), favorites()]).toEqual([[], 1]);
  expect(starredRows().map((r) => r.origins)).toEqual([['slack', 'brief']]);
});

// Value: protects=Star on an Apple Mail thread is a Brief-local thread mark (inbox-filters); fails_when=Apple Mail
// takes the message path; why_new=unify-inbox-stars 3.1; seam=none
it('Star on an Apple Mail thread sets the Brief thread mark', () => {
  const a = appleMail('a1', 'th-a', 100, false);
  expect(setConversationStar(db, thread('apple-mail', a.account_id, 'th-a'), true, NOW, true)).toEqual({
    dispatch: [],
  });
  expect(db.prepare('SELECT identity_kind,identity_id FROM inbox_mail_stars').all()).toEqual([
    { identity_kind: 'native', identity_id: 'th-a' },
  ]);
  expect(db.prepare('SELECT count(*) FROM message_stars').pluck().get()).toBe(0);
});

// Value: protects=a retained Deleted-at-source message of the conversation is never dispatched by Remove star
// (Review focus 3.1; message-stars D9); fails_when=the fan-out reads every message of the thread; why_new=
// unify-inbox-stars 3.1; seam=none
it('Remove star dispatches nothing for a message retained Deleted at source', () => {
  const fixture = createRetentionFixture('gmail', { now: () => NOW });
  try {
    const fx = fixture.db;
    for (const key of ['a', 'b']) {
      fixture.deliver(key, `text ${key}`);
      fixture.send([
        {
          type: 'upsert',
          payload: { ...fixture.payload(key), threadId: 'T9', labels: ['STARRED', 'INBOX'] } as SourcePayload,
        },
      ]);
    }
    const [a, b] = [fixture.recordId('a'), fixture.recordId('b')];
    fixture.proveDeletion('a');
    expect(fixture.status(a)?.state).toBe('deleted-at-source');
    const result = setConversationStar(fx, thread('gmail', fixture.accountId, 'T9'), false, NOW, true);
    expect(result.dispatch).toEqual([b]);
    expect(rowOf(a, fx)).toBeUndefined();
    expect(rowOf(b, fx)).toMatchObject({ starred: 0, sync: 'saving' });
  } finally {
    fixture.close();
  }
});

// Value: protects=an account pending deletion refuses a new choice (inbox-filters); fails_when=the owner writes for a
// removing account; why_new=unify-inbox-stars 3.1; seam=none
it('refuses an account pending deletion and writes nothing', () => {
  const a = gmail('a', 'T1', ['STARRED', 'INBOX'], 100);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a.account_id);
  for (const starred of [true, false])
    expect(() => setConversationStar(db, thread('gmail', a.account_id, 'T1'), starred, NOW, true)).toThrow(
      'inbox-account-removing',
    );
  expect(db.prepare('SELECT count(*) FROM message_stars').pluck().get()).toBe(0);
});
