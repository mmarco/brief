import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { inboxStarredMessages, listInboxStarred } from './inboxStarred';
import { listInboxConversations, resolveInboxConversationTarget } from './inboxConversations';
import { setMailStar } from './inboxMailStars';
import { setChatConversationStar } from '../chat/chatFavorites';
import type { OutlookMailFolderRef } from '../../source/payloads/outlook-mail';
import { messageStarStates, setMessageStar } from '../stars/messageStars';
import { createRetentionFixture } from '../../index/testing/retainedSourceFixture';
import { setSourceEnabled } from '../source/sourceAccounts';
import { setConversationStarOptOut } from '../chat/chatLocalState';
import { inboxFilterCounts } from './inboxFilterCounts';
import { upsertSlackCatalog } from '../slack/slackConversations';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());
const NOW = 1_800_000_000_000;
const all = { kind: 'all' } as const;
const gmail = (key: string, labels: string[], timestamp: number, thread: string | null = `t-${key}`) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.labels = labels;
        p.timestamp = timestamp;
        p.threadId = thread;
      }
    },
  });
const whatsapp = (key: string, timestamp: number) =>
  seedRecord(db, 'whatsapp', key, {
    edit: (p) => {
      if (p.source === 'whatsapp') p.timestamp = timestamp;
    },
  });
const starWhatsapp = (account: string, chat: string, msg: string) => {
  db.prepare('INSERT INTO whatsapp_starred_messages VALUES(?,?,?,1)').run(account, chat, msg);
  db.prepare('INSERT INTO whatsapp_starred_state VALUES(?,1) ON CONFLICT DO NOTHING').run(account);
};

it('lists the four-source mixed case newest first, each with its origin', () => {
  gmail('g-star', ['STARRED'], 1_700_000_400_000); // starred outside the Gmail Inbox
  gmail('g-plain', ['INBOX'], 1_700_000_500_000);
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true }), catalogEntry('C2', 'channel')], db);
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000300.000001', from: party('U1') }),
    slackMessage({ conversation: 'C2', ts: '1700000600.000001', from: party('U1') }),
  ]);
  db.prepare('UPDATE slack_conversations SET preferences_acquired_at=1').run();
  const im = seedRecord(db, 'imessage', 'i1', {
    edit: (p) => {
      if (p.source === 'imessage') p.timestamp = 1_700_000_200_000;
    },
  });
  const imChat = db.prepare('SELECT chat_guid FROM imessage_messages WHERE record_id=?').pluck().get(im.id) as string;
  setChatConversationStar(
    db,
    { source: 'imessage', accountId: im.account_id, identity: { kind: 'native', id: imChat } },
    true,
    1,
  );
  const w = whatsapp('w1', 1_700_000_100_000);
  whatsapp('w2', 1_700_000_050_000);
  const chat = db.prepare('SELECT chat_jid FROM whatsapp_messages WHERE record_id=?').pluck().get(w.id) as string;
  starWhatsapp(w.account_id, chat, 'w1');
  const page = listInboxStarred(db, { choice: all }, NOW);
  expect(page.rows.map((r) => [r.conversation.source, r.origins])).toEqual([
    ['gmail', ['gmail']],
    ['slack', ['slack']],
    ['imessage', ['brief']],
    ['whatsapp', ['whatsapp']],
  ]);
  // Opening selects the latest starred message (WhatsApp) or the latest held one (a starred conversation).
  expect(page.rows.find((r) => r.conversation.source === 'whatsapp')?.targetId).toBe(w.id);
  expect(page.unknownSources).toEqual([]);
  expect(page.conversationCount).toBe(4);
  for (const row of page.rows) expect(row.origins).toEqual(row.stars);
  // Every grouped read carries stars (All and Unread too): the starred Gmail thread is not in All, the Slack channel is (D118).
  const inbox = listInboxConversations(db, { limit: 50 }, NOW).rows;
  expect(inbox.find((r) => r.conversation.source === 'slack' && r.conversation.identity.id === 'C1')?.stars).toEqual([
    'slack',
  ]);
  expect(inbox.find((r) => r.conversation.identity.id === 't-g-plain')?.stars).toEqual([]);
  expect(inbox.every((r) => Array.isArray(r.stars))).toBe(true);
  // The reader's target carries the same star state, in any view.
  const slackRow = inbox.find((r) => r.conversation.identity.id === 'C1')!;
  expect(resolveInboxConversationTarget(db, { scope: {}, recordId: slackRow.targetId }, NOW)?.stars).toEqual(['slack']);
  const imRow = page.rows.find((r) => r.conversation.source === 'imessage')!;
  expect(
    resolveInboxConversationTarget(db, { scope: { view: 'starred' }, recordId: imRow.targetId }, NOW)?.stars,
  ).toEqual(['brief']);
});

it('drops a conversation whose only source star is removed, keeping its records', () => {
  const g = gmail('g', ['STARRED', 'INBOX'], 100);
  expect(listInboxStarred(db, { choice: all }, NOW).rows).toHaveLength(1);
  db.prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='STARRED'").run(g.id);
  expect(listInboxStarred(db, { choice: all }, NOW).rows).toHaveLength(0);
  expect(db.prepare('SELECT state FROM source_records WHERE id=?').pluck().get(g.id)).toBe('live');
});

it('matches a record-keyed mail star after the message gains a thread (dec-mail-star-record-key)', () => {
  const lone = gmail('lone', ['INBOX'], 100, null);
  setMailStar(db, { source: 'gmail', accountId: lone.account_id, identity: { kind: 'record', id: lone.id } }, true, 1);
  seedRecord(db, 'gmail', 'lone', {
    revision: 2,
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 't9';
        p.labels = ['INBOX'];
        p.timestamp = 100;
      }
    },
  });
  gmail('reply', ['INBOX'], 200, 't9');
  const [row] = listInboxStarred(db, { choice: all }, NOW).rows;
  expect([row?.conversation.identity, row?.origins, row?.targetId]).toEqual([
    { kind: 'native', id: 't9' },
    ['brief'],
    lone.id,
  ]);
});

it('excludes Slack system events, deleting accounts and other groups', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1'), system: true })]);
  expect(listInboxStarred(db, { choice: all }, NOW).rows).toEqual([]);
  const g = gmail('g', ['STARRED'], 100);
  expect(listInboxStarred(db, { choice: { kind: 'group', group: 'messaging' } }, NOW).rows).toEqual([]);
  expect(listInboxStarred(db, { choice: { kind: 'group', group: 'email' } }, NOW).rows).toHaveLength(1);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(g.account_id);
  expect(listInboxStarred(db, { choice: all }, NOW).rows).toEqual([]);
});

it('reports WhatsApp and Slack stars as unknown until acquired, never as none', () => {
  const w = whatsapp('w1', 100);
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') })]);
  db.prepare('UPDATE slack_conversations SET preferences_acquired_at=NULL').run();
  expect(listInboxStarred(db, { choice: all }, NOW).unknownSources).toEqual(['whatsapp', 'slack']);
  db.prepare('INSERT INTO whatsapp_starred_state VALUES(?,1)').run(w.account_id);
  db.prepare('UPDATE slack_conversations SET preferences_acquired_at=1').run();
  expect(listInboxStarred(db, { choice: all }, NOW).unknownSources).toEqual([]);
  expect(listInboxStarred(db, { choice: { kind: 'group', group: 'email' } }, NOW).unknownSources).toEqual([]);
});

it('pages 25 by default, at most 50, with no repeats, and keeps its cursors apart from All', () => {
  for (let i = 0; i < 60; i++) gmail(`s${i}`, ['STARRED', 'INBOX'], 1000 + i);
  const seen: string[] = [];
  let cursor: string | undefined;
  const sizes: number[] = [];
  do {
    const page = listInboxStarred(db, { choice: all, ...(cursor ? { cursor } : {}) }, NOW);
    sizes.push(page.rows.length);
    seen.push(...page.rows.map((r) => r.key));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(sizes).toEqual([25, 25, 10]);
  expect(new Set(seen).size).toBe(60);
  expect(listInboxStarred(db, { choice: all, limit: 50 }, NOW).rows).toHaveLength(50);
  expect(() => listInboxStarred(db, { choice: all, limit: 51 }, NOW)).toThrow('invalid-inbox-request');
  // A Starred cursor is refused under All, and an All cursor under Starred.
  const starred = listInboxStarred(db, { choice: all }, NOW);
  expect(() => listInboxConversations(db, { limit: 25, cursor: starred.nextCursor! }, NOW)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  const inbox = listInboxConversations(db, { limit: 25 }, NOW);
  expect(() => listInboxStarred(db, { choice: all, cursor: inbox.nextCursor! }, NOW)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  expect(() => listInboxConversations(db, { limit: 25, view: 'starred', cursor: inbox.nextCursor! }, NOW)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
});

it('filters a grouped read by its view: Starred holds only starred conversations, All keeps membership', () => {
  gmail('starred-out', ['STARRED'], 300);
  gmail('plain-in', ['INBOX'], 200);
  gmail('starred-in', ['STARRED', 'INBOX'], 100);
  const ids = (rows: ReadonlyArray<{ conversation: { identity: { id: string } } }>) =>
    rows.map((r) => r.conversation.identity.id);
  expect(ids(listInboxConversations(db, { limit: 25, view: 'starred' }, NOW).rows)).toEqual([
    't-starred-out',
    't-starred-in',
  ]);
  expect(ids(listInboxConversations(db, { limit: 25, view: 'all' }, NOW).rows)).toEqual(['t-plain-in', 't-starred-in']);
  expect(ids(listInboxConversations(db, { limit: 25 }, NOW).rows)).toEqual(['t-plain-in', 't-starred-in']);
  // The reader's eligibility follows the view: a starred thread outside the Gmail Inbox opens under Starred only.
  const out = db
    .prepare("SELECT record_id FROM gmail_messages WHERE thread_id='t-starred-out'")
    .pluck()
    .get() as string;
  expect(resolveInboxConversationTarget(db, { scope: {}, recordId: out }, NOW)).toBeNull();
  expect(resolveInboxConversationTarget(db, { scope: { view: 'starred' }, recordId: out }, NOW)?.stars).toEqual([
    'gmail',
  ]);
});

it('names both origins of a conversation starred in its source and in Brief, and lists Apple Mail flags and chat favorites', () => {
  const g = gmail('both', ['STARRED', 'INBOX'], 300);
  setMailStar(db, { source: 'gmail', accountId: g.account_id, identity: { kind: 'native', id: 't-both' } }, true, 1);
  seedRecord(db, 'apple-mail', 'a1', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.flagged = true;
        p.timestamp = 200;
      }
    },
  });
  const w1 = whatsapp('w1', 100);
  const w2 = whatsapp('w2', 150);
  const chat = db.prepare('SELECT chat_jid FROM whatsapp_messages WHERE record_id=?').pluck().get(w1.id) as string;
  setChatConversationStar(
    db,
    { source: 'whatsapp', accountId: w1.account_id, identity: { kind: 'native', id: chat } },
    true,
    1,
  );
  const page = listInboxStarred(db, { choice: all }, NOW);
  expect(page.rows.map((r) => [r.conversation.source, r.origins])).toEqual([
    ['gmail', ['gmail', 'brief']],
    ['apple-mail', ['apple-mail']],
    ['whatsapp', ['brief']],
  ]);
  // A starred conversation opens on its latest held message.
  expect(page.rows.at(-1)?.targetId).toBe(w2.id);
  // WhatsApp's own stars were never acquired: unknown, not none.
  expect(page.unknownSources).toEqual(['whatsapp']);
});

const ARCHIVE: OutlookMailFolderRef = { id: 'f-archive', role: 'archive', name: 'Archive', held: true };
const DELETED: OutlookMailFolderRef = { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false };
const outlook = (key: string, conversation: string, timestamp: number, flagged: boolean, folder = ARCHIVE) =>
  seedRecord(db, 'outlook-mail', key, {
    folder,
    edit: (p) => {
      if (p.source === 'outlook-mail') {
        p.threadId = conversation;
        p.timestamp = timestamp;
        p.flagged = flagged;
      }
    },
  });
// Value: protects=Outlook's flag on a held message stars its conversation as origin outlook-mail, never from a message in
// a folder Brief does not hold; fails_when=the held test is dropped from the flag arm or a Deleted Items flag lists or
// becomes the target; why_new=add-microsoft-outlook-mail 7.2; seam=none
it('lists an Outlook conversation flagged in Archive as Flagged in Outlook, never one flagged only in Deleted Items', () => {
  const flagged = outlook('flagged', 'conv-a', 100, true);
  outlook('later', 'conv-a', 300, true, DELETED); // newer, flagged, but in a folder Brief does not hold
  outlook('gone', 'conv-b', 400, true, DELETED);
  const page = listInboxStarred(db, { choice: { kind: 'group', group: 'email' } }, NOW);
  expect(page.rows.map((r) => [r.conversation.identity.id, r.origins, r.targetId])).toEqual([
    ['conv-a', ['outlook-mail'], flagged.id],
  ]);
  expect(page.unknownSources).toEqual([]);
  expect(listInboxStarred(db, { choice: { kind: 'group', group: 'messaging' } }, NOW).rows).toEqual([]);
});
// Value: protects=a Brief star on an Outlook conversation is a local inbox_mail_stars row that Starred lists, with no
// request to Microsoft; fails_when=setMailStar refuses Outlook, Starred leaves out its Brief-star arm, or a star reaches
// the network; why_new=add-microsoft-outlook-mail 7.2; seam=fetch (Graph's only route) stubbed to record calls
it('stars an Outlook conversation in Brief locally, and Starred lists it, with no call to Graph', () => {
  const graph = vi.fn();
  vi.stubGlobal('fetch', graph);
  try {
    const plain = outlook('plain', 'conv-c', 200, false);
    const ref = {
      source: 'outlook-mail' as const,
      accountId: plain.account_id,
      identity: { kind: 'native' as const, id: 'conv-c' },
    };
    setMailStar(db, ref, true, 1);
    expect(db.prepare('SELECT source,identity_kind,identity_id FROM inbox_mail_stars').all()).toEqual([
      { source: 'outlook-mail', identity_kind: 'native', identity_id: 'conv-c' },
    ]);
    const [row] = listInboxStarred(db, { choice: all }, NOW).rows;
    expect([row?.conversation, row?.origins, row?.targetId]).toEqual([ref, ['brief'], plain.id]);
    expect(
      db.prepare('SELECT provider_starred FROM outlook_mail_messages WHERE record_id=?').pluck().get(plain.id),
    ).toBe(0);
    setMailStar(db, ref, false);
    expect(listInboxStarred(db, { choice: all }, NOW).rows).toEqual([]);
    expect(graph).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

// complete-uat-ws03-chat-threads-stars D5, D8: exact-message stars in Starred (inbox-filters delta).
const slackChannel = (count: number) => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send(
    Array.from({ length: count }, (_, i) =>
      slackMessage({ conversation: 'C1', ts: `${1_700_000_000 + i}.000001`, from: party('U1'), body: `m${i}` }),
    ),
  );
  db.prepare('UPDATE slack_conversations SET preferences_acquired_at=1').run();
  const ids = db
    .prepare("SELECT record_id FROM slack_messages WHERE conversation_id='C1' ORDER BY ts")
    .pluck()
    .all() as string[];
  return { account: h.account, ids };
};

// Value: protects=two message stars in one conversation are one Starred row naming its count (REV-33); fails_when=a
// message star makes its own row, the count is per page or the row loses its Brief origin; why_new=WS-03 3.3; seam=none
it('two starred messages in one Slack channel give one row with starredMessageCount 2', () => {
  const { ids } = slackChannel(5);
  setMessageStar(db, ids[1]!, true, false, 10);
  setMessageStar(db, ids[3]!, true, false, 11);
  const page = listInboxStarred(db, { choice: all }, NOW);
  expect(page.rows).toHaveLength(1);
  const [row] = page.rows;
  expect([row?.conversation.identity, row?.origins, row?.starredMessageCount, row?.notSynced]).toEqual([
    { kind: 'native', id: 'C1' },
    ['brief'],
    2,
    false,
  ]);
  // Opening the row selects the latest starred message, not the channel's latest message.
  expect(row?.targetId).toBe(ids[3]);
  // A conversation without message stars says none, in any view.
  setMessageStar(db, ids[1]!, false, false, 12);
  setMessageStar(db, ids[3]!, false, false, 13);
  expect(listInboxStarred(db, { choice: all }, NOW).rows).toEqual([]);
});

// Value: protects=the disclosure pages a group's starred messages newest first under the shared 50 bound with no
// repeats (REV-33); fails_when=it returns every message, pages by offset or exceeds 50; why_new=WS-03 3.3; seam=none
it('inboxStarredMessages pages a group starred messages newest first, 50 at most', () => {
  const { account, ids } = slackChannel(60);
  for (const [i, id] of ids.entries()) if (i !== 7) setMessageStar(db, id, true, false, i);
  const ref = { source: 'slack' as const, accountId: account, identity: { kind: 'native' as const, id: 'C1' } };
  const first = inboxStarredMessages(db, ref);
  expect(first.items).toHaveLength(50);
  expect(first.items[0]?.item.id).toBe(ids[59]);
  expect(first.items[0]?.state).toMatchObject({ starred: true, sync: 'local' });
  const second = inboxStarredMessages(db, ref, first.nextCursor!);
  expect(second.nextCursor).toBeNull();
  const seen = [...first.items, ...second.items].map((m) => m.item.id);
  expect(seen).toEqual(ids.filter((_, i) => i !== 7).reverse());
  expect(listInboxStarred(db, { choice: all }, NOW).rows[0]?.starredMessageCount).toBe(59);
  // A cursor names its conversation.
  const other = { ...ref, identity: { kind: 'native' as const, id: 'C2' } };
  expect(() => inboxStarredMessages(db, other, first.nextCursor!)).toThrow('invalid-chat-cursor');
});

// Value: protects=line 3 adds Not synced when one of a group's message stars is not synced (inbox-filters delta);
// fails_when=notSynced ignores the row's sync state; why_new=WS-03 3.3; seam=none
it('a not-synced star marks the row notSynced', () => {
  const g = gmail('pending', ['INBOX'], 100);
  setSourceEnabled(db, g.account_id, true);
  setMessageStar(db, g.id, true, true, 10, false);
  const [row] = listInboxStarred(db, { choice: all }, NOW).rows;
  expect([row?.targetId, row?.origins, row?.starredMessageCount, row?.notSynced]).toEqual([g.id, ['brief'], 1, true]);
  // A provider star with no Brief row is the source's star, counted as a starred message.
  const own = gmail('own', ['STARRED'], 200);
  const ownRow = listInboxStarred(db, { choice: all }, NOW).rows.find((r) => r.targetId === own.id);
  expect([ownRow?.origins, ownRow?.starredMessageCount, ownRow?.notSynced]).toEqual([['gmail'], 1, false]);
  // A local unstar of that message takes it out of Starred.
  setMessageStar(db, own.id, false, false, 11);
  expect(listInboxStarred(db, { choice: all }, NOW).rows.map((r) => r.targetId)).toEqual([g.id]);
});

// Value: protects=a star on a record retained Deleted at source stays on that record only and never qualifies, counts
// or lists in Starred (inbox-filters; WS-03 D9; BUG-006); fails_when=Starred's own filter replaces Inbox's rule and a
// WhatsApp tombstone, which keeps a live registry row, still qualifies its chat; why_new=UAT run 08 BUG-006; seam=none
it('a star on a message retained Deleted at source leaves Starred (BUG-006)', () => {
  const fixture = createRetentionFixture('whatsapp', { now: () => NOW });
  try {
    const fx = fixture.db;
    fixture.deliver('a', 'Family lunch on Sunday?');
    fixture.deliver('b', 'See you then');
    const [a, b] = [fixture.recordId('a'), fixture.recordId('b')];
    setMessageStar(fx, a, true, false, 10);
    setMessageStar(fx, b, true, false, 11);
    // The source's own star of the same message is a star too, until the message is deleted.
    const chat = fx.prepare('SELECT chat_jid,message_id FROM whatsapp_messages WHERE record_id=?').get(a) as {
      chat_jid: string;
      message_id: string;
    };
    fx.prepare('INSERT INTO whatsapp_starred_messages VALUES(?,?,?,1)').run(
      fixture.accountId,
      chat.chat_jid,
      chat.message_id,
    );
    fx.prepare('INSERT INTO whatsapp_starred_state VALUES(?,1) ON CONFLICT DO NOTHING').run(fixture.accountId);
    expect(listInboxStarred(fx, { choice: all }, NOW).rows[0]?.starredMessageCount).toBe(2);

    fixture.proveDeletion('a');
    expect(fixture.status(a)?.state).toBe('deleted-at-source');
    // The retained record keeps its star, locally.
    expect(messageStarStates(fx, [a])[0]).toMatchObject({ starred: true, sync: 'local' });
    const [row] = listInboxStarred(fx, { choice: all }, NOW).rows;
    expect([row?.targetId, row?.starredMessageCount]).toEqual([b, 1]);
    const ref = row!.conversation;
    expect(inboxStarredMessages(fx, ref).items.map((m) => m.item.id)).toEqual([b]);

    // With the retained message's star the only one left, the chat leaves Starred.
    setMessageStar(fx, b, false, false, 12);
    expect(listInboxStarred(fx, { choice: all }, NOW).rows).toEqual([]);
    expect(inboxStarredMessages(fx, ref).items).toEqual([]);
  } finally {
    fixture.close();
  }
});

// Value: protects=the conversation control's state is the effective conversation star of any origin, so the row
// and the reader agree with Starred (unify-inbox-stars D1); fails_when=rows and targets carry only the conversation's
// own Brief star, so a message star or a source star leaves the control unset; why_new=unify-inbox-stars 2.4; seam=none
it('a message star, a source star or a Brief star sets the conversation control (D1)', () => {
  const { account, ids } = slackChannel(3);
  setMessageStar(db, ids[1]!, true, false, 10);
  const ref = { source: 'slack' as const, accountId: account, identity: { kind: 'native' as const, id: 'C1' } };
  const read = () => {
    const row = listInboxStarred(db, { choice: all }, NOW).rows[0];
    const target = resolveInboxConversationTarget(db, { scope: { view: 'starred' }, recordId: row!.targetId }, NOW);
    return [row?.stars, row?.starred, target?.stars, target?.starred];
  };
  expect(read()).toEqual([['brief'], true, ['brief'], true]);
  setChatConversationStar(db, ref, true, 20);
  setMessageStar(db, ids[1]!, false, false, 30);
  expect(read()).toEqual([['brief'], true, ['brief'], true]);
  // A provider-only star sets the control too.
  const g = gmail('g', ['STARRED', 'INBOX'], 100);
  const mailRow = () => listInboxStarred(db, { choice: all }, NOW).rows.find((r) => r.targetId === g.id);
  expect([mailRow()?.stars, mailRow()?.starred, mailRow()?.hiddenStars]).toEqual([['gmail'], true, undefined]);
});

// unify-inbox-stars D2, D3: a Brief-local "not starred" choice hides a source star from Starred, its origins and counts.
const starredCount = () => inboxFilterCounts(db, NOW).reduce((n, r) => n + r.starred, 0);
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

// Value: protects=an Apple Mail flag removed in Brief leaves Starred, its origins and its count, and stays hidden after a
// later Mail check that still reports the flag (inbox-filters delta; Review focus 2.3, 2.4); fails_when=Starred reads the
// flag column alone or a source delivery clears the Brief choice; why_new=unify-inbox-stars 2.4; seam=none
it('an Apple Mail flag removed in Brief leaves Starred, is not counted and stays out after a Mail check', () => {
  const a = appleMail('a1', 'th-a', 100, true);
  expect(listInboxStarred(db, { choice: all }, NOW).rows.map((r) => r.origins)).toEqual([['apple-mail']]);
  expect(starredCount()).toBe(1);
  setMessageStar(db, a.id, false, false, 10);
  const hidden = () => {
    expect(listInboxStarred(db, { choice: all }, NOW)).toMatchObject({ rows: [], conversationCount: 0 });
    expect(starredCount()).toBe(0);
    const row = listInboxConversations(db, { limit: 50 }, NOW).rows.find((r) => r.conversation.source === 'apple-mail');
    expect([row?.stars, row?.starred, row?.hiddenStars]).toEqual([[], false, ['apple-mail']]);
  };
  hidden();
  // The next Mail check delivers the message again, still flagged: the Brief choice stays.
  seedRecord(db, 'apple-mail', 'a1', {
    revision: 2,
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.flagged = true;
        p.timestamp = 100;
        p.threadId = 'th-a';
        p.mailboxKey = 'imap://ACCOUNT/INBOX';
        p.read = !p.read;
      }
    },
  });
  expect(db.prepare('SELECT flagged FROM apple_mail_messages WHERE record_id=?').pluck().get(a.id)).toBe(1);
  hidden();
});

// Value: protects=a WhatsApp starred message removed in Brief leaves Starred, its origins and its count (message-stars
// delta); fails_when=Starred reads whatsapp_starred_messages alone; why_new=unify-inbox-stars 2.4; seam=none
it('a WhatsApp star removed in Brief leaves Starred, is not an origin and is not counted', () => {
  const w = whatsapp('w1', 100);
  const chat = db.prepare('SELECT chat_jid FROM whatsapp_messages WHERE record_id=?').pluck().get(w.id) as string;
  starWhatsapp(w.account_id, chat, 'w1');
  expect(listInboxStarred(db, { choice: all }, NOW).rows.map((r) => r.origins)).toEqual([['whatsapp']]);
  setMessageStar(db, w.id, false, false, 10);
  expect(listInboxStarred(db, { choice: all }, NOW)).toMatchObject({ rows: [], conversationCount: 0 });
  expect(starredCount()).toBe(0);
  const row = listInboxConversations(db, { limit: 50 }, NOW).rows.find((r) => r.conversation.source === 'whatsapp');
  expect([row?.stars, row?.starred, row?.hiddenStars]).toEqual([[], false, ['whatsapp']]);
});

// Value: protects=a Slack-starred channel removed in Brief leaves Starred, its origins and its count, only in its own
// account (inbox-filters delta; Review focus 2.2); fails_when=Starred reads slack_conversations.starred alone or keys the
// opt-out by conversation id only; why_new=unify-inbox-stars 2.4; seam=none
it('a Slack channel star removed in Brief leaves Starred in its account only', () => {
  const a = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db, { team: 'T0A', self: 'U0ME' });
  const b = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db, { team: 'T0B', self: 'U0ME' });
  for (const h of [a, b]) h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') })]);
  db.prepare('UPDATE slack_conversations SET preferences_acquired_at=1').run();
  expect(starredCount()).toBe(2);
  setConversationStarOptOut(db, { source: 'slack', accountId: a.account, nativeConversationId: 'C1' }, true, 10);
  const page = listInboxStarred(db, { choice: all }, NOW);
  expect(page.rows.map((r) => [r.conversation.accountId, r.origins])).toEqual([[b.account, ['slack']]]);
  expect(page.conversationCount).toBe(1);
  expect(starredCount()).toBe(1);
  const rows = listInboxConversations(db, { limit: 50 }, NOW).rows;
  const of = (account: string) => rows.find((r) => r.conversation.accountId === account);
  expect([of(a.account)?.stars, of(a.account)?.starred, of(a.account)?.hiddenStars]).toEqual([[], false, ['slack']]);
  expect([of(b.account)?.stars, of(b.account)?.starred, of(b.account)?.hiddenStars]).toEqual([
    ['slack'],
    true,
    undefined,
  ]);
  const target = resolveInboxConversationTarget(db, { scope: {}, recordId: of(a.account)!.targetId }, NOW);
  expect([target?.stars, target?.starred, target?.hiddenStars]).toEqual([[], false, ['slack']]);
  // The next Slack check still reports the star (and a check that changes another column): the channel stays out.
  upsertSlackCatalog(db, a.account, [catalogEntry('C1', 'channel', { starred: true, mentionCount: 3 })], NOW + 1);
  expect(db.prepare('SELECT starred FROM slack_conversations WHERE account_id=?').pluck().get(a.account)).toBe(1);
  const again = listInboxStarred(db, { choice: all }, NOW);
  expect(again.rows.map((r) => [r.conversation.accountId, r.origins])).toEqual([[b.account, ['slack']]]);
  expect(again.conversationCount).toBe(1);
  expect(starredCount()).toBe(1);
  const after = listInboxConversations(db, { limit: 50 }, NOW).rows.find((r) => r.conversation.accountId === a.account);
  expect([after?.stars, after?.starred, after?.hiddenStars]).toEqual([[], false, ['slack']]);
});

// Value: protects=a conversation with another star stays listed without the hidden origin (inbox-filters delta);
// fails_when=an opt-out hides the whole conversation or the hidden origin is still named; why_new=unify-inbox-stars 2.4;
// seam=none
it('keeps a conversation with another star listed, without the hidden origin', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') })]);
  db.prepare('UPDATE slack_conversations SET preferences_acquired_at=1').run();
  const ref = { source: 'slack' as const, accountId: h.account, identity: { kind: 'native' as const, id: 'C1' } };
  setChatConversationStar(db, ref, true, 5);
  setConversationStarOptOut(db, { source: 'slack', accountId: h.account, nativeConversationId: 'C1' }, true, 10);
  const [row] = listInboxStarred(db, { choice: all }, NOW).rows;
  expect([row?.origins, row?.stars, row?.starred, row?.hiddenStars]).toEqual([['brief'], ['brief'], true, ['slack']]);
  // Apple Mail: a flag removed in Brief beside a Brief thread star.
  const a = appleMail('a1', 'th-a', 100, true);
  appleMail('a2', 'th-a', 50, false);
  setMessageStar(db, a.id, false, false, 20);
  setMailStar(
    db,
    { source: 'apple-mail', accountId: a.account_id, identity: { kind: 'native', id: 'th-a' } },
    true,
    30,
  );
  const mail = listInboxStarred(db, { choice: all }, NOW).rows.find((r) => r.conversation.source === 'apple-mail');
  expect([mail?.origins, mail?.starred, mail?.hiddenStars, mail?.starredMessageCount]).toEqual([
    ['brief'],
    true,
    ['apple-mail'],
    0,
  ]);
  expect(starredCount()).toBe(2);
});

// Value: protects=Starred narrowed to unread (move-unread-starred-to-filters D2; inbox-filters "Unread and Starred
// together") is a conversation-level rule: it lists the starred conversations with an unread held message, inside Inbox
// membership or not, also when the unread message is not the starred one; it keeps its cursors apart from the full
// Starred list and leaves the Starred count alone; fails_when=the flag is dropped, only starred messages are tested for
// unread, the narrowed list keeps Inbox membership, a full-list cursor pages the narrowed list, or the count follows the
// flag; why_new=move-unread-starred-to-filters 2.2, fix round 1; seam=none
it('narrows Starred to the conversations with an unread qualifying message', () => {
  gmail('read-a', ['STARRED', 'INBOX'], 500);
  gmail('unread-in', ['STARRED', 'INBOX', 'UNREAD'], 400);
  gmail('read-b', ['STARRED', 'INBOX'], 300);
  // Starred outside the Gmail Inbox and unread: Starred's full reach stays under the narrowing.
  gmail('unread-out', ['STARRED', 'UNREAD'], 200);
  // A Brief thread star lists every held message, so an older unread message qualifies.
  gmail('thread-new', ['INBOX'], 150, 't-thread');
  const older = gmail('thread-old', ['INBOX', 'UNREAD'], 100, 't-thread');
  setMailStar(
    db,
    { source: 'gmail', accountId: older.account_id, identity: { kind: 'native', id: 't-thread' } },
    true,
    1,
  );
  // An exact-message star on a read message, with an unread reply that is not starred: the conversation has an unread
  // message, so it is listed.
  gmail('exact-starred', ['STARRED', 'INBOX'], 90, 't-exact');
  gmail('exact-reply', ['INBOX', 'UNREAD'], 80, 't-exact');
  // A read starred message whose unread reply is outside the Gmail Inbox: listed too.
  gmail('out-starred', ['STARRED', 'INBOX'], 70, 't-out');
  gmail('out-reply', ['UNREAD'], 60, 't-out');
  // A starred conversation with every message read: not listed.
  gmail('all-read-starred', ['STARRED', 'INBOX'], 50, 't-all-read');
  gmail('all-read-reply', ['INBOX'], 40, 't-all-read');
  const ids = (rows: ReadonlyArray<{ conversation: { identity: { id: string } } }>) =>
    rows.map((r) => r.conversation.identity.id);
  expect(ids(listInboxStarred(db, { choice: all }, 1000).rows)).toEqual([
    't-read-a',
    't-unread-in',
    't-read-b',
    't-unread-out',
    't-thread',
    't-exact',
    't-out',
    't-all-read',
  ]);
  const narrowed = listInboxStarred(db, { choice: all, unread: true }, 1000);
  expect(ids(narrowed.rows)).toEqual(['t-unread-in', 't-unread-out', 't-thread', 't-exact', 't-out']);
  expect(narrowed.conversationCount).toBe(5);
  // A row opens where it opens on the full list: the narrowing chooses conversations, not messages.
  const fullRows = listInboxStarred(db, { choice: all }, 1000).rows;
  for (const row of narrowed.rows) expect(row.targetId).toBe(fullRows.find((r) => r.key === row.key)?.targetId);
  expect(narrowed.rows.find((r) => r.conversation.identity.id === 't-thread')?.unreadCount).toBe(1);
  expect(listInboxStarred(db, { choice: all, unread: false }, 1000).rows).toHaveLength(8);
  // The grouped read gives the same rows under the Starred scope.
  expect(ids(listInboxConversations(db, { limit: 25, view: 'starred', unread: true }, 1000).rows)).toEqual(
    ids(narrowed.rows),
  );
  // A cursor of the full Starred list is refused by the narrowed one, and the other way.
  const full = listInboxStarred(db, { choice: all, limit: 1 }, 1000);
  expect(() => listInboxStarred(db, { choice: all, unread: true, cursor: full.nextCursor! }, 1000)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  const first = listInboxStarred(db, { choice: all, unread: true, limit: 1 }, 1000);
  expect(() => listInboxStarred(db, { choice: all, cursor: first.nextCursor! }, 1000)).toThrow(
    'invalid-inbox-conversation-cursor',
  );
  const second = listInboxStarred(db, { choice: all, unread: true, limit: 1, cursor: first.nextCursor! }, 1000);
  expect(ids(second.rows)).toEqual(['t-unread-out']);
  // The Starred count is the full list's: the flag does not change it.
  expect(starredCount()).toBe(8);
});
