/**
 * The oracle for Prioritized Inbox's set-based reads (refactoring-roadmap-2026-10, R1, D3).
 *
 * `recordAttention` and `isPrioritizedInboxRecord` evaluate one record at a time,
 * with the sender's effective setting resolved through its own holders. The
 * counts, the bucket pages, the merged feed and the grouped conversations read
 * whole accounts at once. Over Gmail, iMessage and Slack, with an identity held
 * by an Always and a Never Contact, every candidate must land in the same bucket,
 * with the same reasons, both ways. The inline snapshots were recorded from the
 * per-record rule before the set-based reads were rewritten.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { catalogEntry, ME, party, slackHarness, slackMessage, slackTs } from '../testing/slack';
import { stepContactProjection, contactProjectionStatus, CONTACT_TARGET } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { setIdentityHolders } from '../contacts/contactShares';
import { setContactAttention } from '../contacts/contactProfiles';
import { setDefaultLevels } from '../contacts/contactGroups';
import { inboxAttentionCounts, isPrioritizedInboxRecord, recordAttention, setMessageAttention } from './inboxAttention';
import { INBOX_TABLE, listWhere, visibleInboxAccounts } from './inboxMembership';
import { readStateParams } from './recordReadState';
import { listInboxSource } from '../source/sourceInspection';
import { listInboxFeed } from './inboxFeed';
import { inboxConversationOfRecord, listInboxConversations } from './inboxConversations';
import { setConversationDone } from './conversationDone';
import { addPriority, setPriorityMatchingOn, setPriorityToday } from './priorities';
import { writePriorityAnswers } from './priorityAnswers';
import type { PriorityQuadrant } from '../../shared/web/types/priorities';
import { SLACK_CHAT_MENTION_POLICY } from '../../shared/node/slackChatMentions';
import type { AttentionBucket, RecordAttention } from '../../shared/web/attention';
import type { InboxSource } from '../../shared/web/sourceInspection';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, 1);
});
afterEach(() => db.close());

const NOW = 1_790_100_000_000;
const ME_MAIL = 'me@example.test';
const contactOf = (kind: string, value: string): string =>
  db
    .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
    .pluck()
    .get(kind, value) as string;

async function drain(): Promise<void> {
  for (let n = 0; n < 60; n++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw new Error('contact projection did not settle');
}

function gmail(
  key: string,
  timestamp: number,
  sender: string | null,
  to: string[],
  cc: string[] = [],
  list?: string,
  labels = ['INBOX'],
  thread: string | null = null,
): void {
  seedRecord(db, 'gmail', key, {
    accountKey: ME_MAIL,
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.timestamp = timestamp;
      p.labels = labels;
      p.threadId = thread;
      p.participants = [
        ...(sender ? [{ role: 'sender' as const, kind: 'email' as const, value: sender }] : []),
        ...to.map((value) => ({ role: 'to' as const, kind: 'email' as const, value })),
        ...cc.map((value) => ({ role: 'cc' as const, kind: 'email' as const, value })),
      ];
      p.headers = list ? [{ name: 'List-Id', value: list }] : [];
    },
  });
}
function imessage(key: string, timestamp: number, sender: string, group: boolean, row: number): void {
  seedRecord(db, 'imessage', key, {
    edit: (p) => {
      if (p.source !== 'imessage') return;
      const handle = { handle: sender, kind: 'phone' as const, value: sender };
      p.timestamp = timestamp;
      p.rowId = row;
      p.chatKey = `chat-${key}`;
      p.chat = {
        ...p.chat,
        rowId: row,
        identifier: group ? `chat${row}` : sender,
        isGroup: group,
        members: group ? [handle, { handle: '+14155550177', kind: 'phone', value: '+14155550177' }] : [handle],
      };
      p.participants = [
        { role: 'sender', self: false, handle },
        { role: 'to', self: true, handle: null },
      ];
    },
  });
}

async function seed(): Promise<void> {
  const day = 24 * 3600 * 1000;
  // Gmail: one Always sender, one Never sender, a shared household address, a machine sender, a stranger, no sender, and a sent message.
  gmail('g-ana', NOW - 10 * day, 'ana@example.test', [ME_MAIL]);
  gmail('g-bob', NOW - 9 * day, 'bob@example.test', [ME_MAIL]);
  gmail('g-shared', NOW - 8 * day, 'household@example.test', [ME_MAIL, 'other@example.test']);
  gmail('g-shared-list', NOW - 7 * day, 'household@example.test', [], [ME_MAIL], 'family.list');
  gmail('g-cc', NOW - 6 * day, 'carol@example.test', [], [ME_MAIL], 'news.list');
  gmail('g-newsletter', NOW - 5 * day, 'noreply@news.example.test', [ME_MAIL], [], 'weekly.list');
  gmail('g-stranger', NOW - 4 * day, 'stranger@example.test', ['other@example.test']);
  gmail('g-nobody', NOW - 3 * day, null, [ME_MAIL]);
  gmail('g-sent', NOW - 2 * day, ME_MAIL, ['ana@example.test'], [], undefined, ['SENT']);
  // A thread the user answered, then Ana wrote again: the first waits no more, the second waits.
  gmail('g-thread-old', NOW - 9.5 * day, 'ana@example.test', [ME_MAIL], [], undefined, ['INBOX'], 't-ana');
  gmail('g-thread-reply', NOW - 9.4 * day, ME_MAIL, ['ana@example.test'], [], undefined, ['SENT'], 't-ana');
  gmail('g-thread-new', NOW - 9.3 * day, 'ana@example.test', [ME_MAIL], [], undefined, ['INBOX'], 't-ana');
  // A draft in that thread is never a reply.
  gmail('g-thread-draft', NOW - 9.2 * day, ME_MAIL, ['ana@example.test'], [], undefined, ['DRAFT'], 't-ana');
  // iMessage: direct and group chats, one from the shared phone, one recent enough to count unread.
  imessage('i-ana', NOW - 10 * day, '+14155550101', false, 1);
  imessage('i-group', NOW - 9 * day, '+14155550102', true, 2);
  imessage('i-shared', NOW - 2 * day, '+14155550199', false, 3);
  imessage('i-bob', NOW - 1 * day, '+14155550103', true, 4);
  // Slack: a DM, held channel messages (promoted only by an Always sender), a mention, a starred and a muted channel,
  // a broadcast, an outgoing reply and the reply after it, and a system message.
  const h = slackHarness(
    [
      catalogEntry('D1', 'im'),
      catalogEntry('C1', 'channel'),
      catalogEntry('C2', 'channel', { starred: true }),
      catalogEntry('C3', 'channel', { muted: true }),
    ],
    db,
  );
  const ana = party('U1ANA'),
    bob = party('U2BOB'),
    carol = party('U3CAROL'),
    base = Math.floor(NOW / 1000) - 5 * 86400;
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(base + 100), from: ana, to: [ME] }),
    slackMessage({ conversation: 'C1', ts: slackTs(base + 200), from: ana }),
    slackMessage({ conversation: 'C1', ts: slackTs(base + 300), from: bob, mentionsSelf: true }),
    slackMessage({ conversation: 'C2', ts: slackTs(base + 400), from: carol }),
    slackMessage({ conversation: 'C1', ts: slackTs(base + 500), from: carol }),
    slackMessage({ conversation: 'C1', ts: slackTs(base + 600), from: ME }),
    slackMessage({ conversation: 'C1', ts: slackTs(base + 650), threadTs: slackTs(base + 200), from: ME }),
    slackMessage({ conversation: 'C1', ts: slackTs(base + 700), threadTs: slackTs(base + 200), from: bob }),
    slackMessage({ conversation: 'C3', ts: slackTs(base + 800), from: ana, mentionsSelf: true }),
    slackMessage({ conversation: 'C3', ts: slackTs(base + 850), from: carol }),
    slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(base + 900), from: ana, to: [ME], system: true }),
  ]);
  db.prepare(
    `INSERT INTO slack_chat_mentions SELECT m.record_id,m.account_id,m.conversation_id,m.ts,r.revision,r.input_hash,1,${SLACK_CHAT_MENTION_POLICY},1
  FROM slack_messages m JOIN source_records r ON r.id=m.record_id WHERE m.conversation_id='C1' AND m.ts=?`,
  ).run(slackTs(base + 500));
  await drain();
  const anaContact = contactOf('email', 'ana@example.test'),
    bobContact = contactOf('email', 'bob@example.test');
  setContactAttention(db, anaContact, 'always', NOW);
  setContactAttention(db, bobContact, 'never', NOW);
  setContactAttention(db, contactOf('handle', `slack:t0fixture:u1ana`), 'always', NOW);
  setContactAttention(db, contactOf('handle', `slack:t0fixture:u2bob`), 'never', NOW);
  setContactAttention(db, contactOf('phone', '+14155550103'), 'never', NOW);
  // One identity held by two Contacts whose effective settings differ: the strongest holder decides.
  setIdentityHolders(
    db,
    { kind: 'email', value: 'household@example.test' },
    [anaContact, bobContact],
    'Household',
    NOW,
  );
  setIdentityHolders(db, { kind: 'phone', value: '+14155550199' }, [anaContact, bobContact], 'Household line', NOW);
  // A Done mark: the shared-line chat is done through its one message.
  const shared = db
    .prepare("SELECT timestamp FROM imessage_messages WHERE record_id='imessage:i-shared'")
    .pluck()
    .get();
  setConversationDone(db, inboxConversationOfRecord(db, 'imessage:i-shared')!, shared as number, NOW);
}

interface Oracle {
  source: InboxSource;
  accountId: string;
  attention: RecordAttention;
}
/** Every held row of every visible account, judged one record at a time. */
function perRecord(): Map<string, Oracle> {
  const out = new Map<string, Oracle>();
  for (const { id: accountId, source } of visibleInboxAccounts(db)) {
    const ids = db
      .prepare(`SELECT record_id FROM ${INBOX_TABLE[source]} WHERE account_id=? ORDER BY record_id`)
      .pluck()
      .all(accountId) as string[];
    for (const id of ids) {
      if (!isPrioritizedInboxRecord(db, id)) continue;
      out.set(id, { source, accountId, attention: recordAttention(db, source, id)! });
    }
  }
  return out;
}
/** What the snapshot keeps: the bucket, the sender's level and label, and the message types. */
const nativeName = (id: string): string =>
  db.prepare("SELECT kind||':'||native_key FROM source_records WHERE id=?").pluck().get(id) as string;
const summary = (oracle: Map<string, Oracle>): Record<string, string> =>
  Object.fromEntries(
    [...oracle]
      .map(([id, o]) => [nativeName(id), o] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, { attention: a }]) => {
        const [sender, ...types] = a.reasons;
        return [
          name,
          `${a.bucket} | ${sender!.level} ${sender!.label} | ${types.map((t) => `${t.type}=${t.level}`).join(',')}${a.incomplete ? ' | incomplete' : ''}`,
        ];
      }),
  );

function unreadIds(source: InboxSource, accountId: string): Set<string> {
  return new Set(
    db
      .prepare(
        `SELECT m.record_id FROM ${INBOX_TABLE[source]} m WHERE ${listWhere(source, { unread: true, where: '1' })}`,
      )
      .pluck()
      .all(readStateParams(accountId)) as string[],
  );
}
function sourcePages(
  source: InboxSource,
  accountId: string,
  bucket: AttentionBucket,
  unread: boolean,
): Map<string, RecordAttention> {
  const out = new Map<string, RecordAttention>();
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    const page = listInboxSource(
      db,
      { source, accountId, limit: 3, mode: 'prioritized', bucket, unread, ...(cursor ? { cursor } : {}) },
      NOW,
    );
    for (const row of page.rows) out.set(row.id, row.attention!);
    if (!page.nextCursor) return out;
    cursor = page.nextCursor;
  }
  throw new Error('pages did not end');
}
function feedIds(bucket: AttentionBucket): Set<string> {
  const out = new Set<string>();
  let cursor: string | undefined;
  for (let n = 0; n < 40; n++) {
    const page = listInboxFeed(db, { limit: 2, mode: 'prioritized', bucket, ...(cursor ? { cursor } : {}) }, NOW);
    for (const row of page.rows) out.add(row.id);
    if (!page.nextCursor) return out;
    cursor = page.nextCursor;
  }
  throw new Error('feed did not end');
}

/** The set-based reads agree with the per-record rule, record by record. */
const COUNT_OF = { attention: 'count', 'caught-up': 'caughtUp', muted: 'muted' } as const;
function expectSameBuckets(oracle: Map<string, Oracle>): void {
  for (const bucket of ['attention', 'caught-up', 'muted'] as const) {
    const expected = [...oracle].filter(([, o]) => o.attention.bucket === bucket);
    expect([...feedIds(bucket)].sort()).toEqual(expected.map(([id]) => id).sort());
    let messages = 0;
    for (const { id: accountId, source } of visibleInboxAccounts(db)) {
      const mine = expected.filter(([, o]) => o.accountId === accountId);
      const unread = unreadIds(source, accountId);
      for (const onlyUnread of [false, true]) {
        const want = mine.filter(([id]) => !onlyUnread || unread.has(id));
        const pages = sourcePages(source, accountId, bucket, onlyUnread);
        expect([...pages.keys()].sort()).toEqual(want.map(([id]) => id).sort());
        for (const [id, o] of want) expect(pages.get(id)).toEqual(o.attention);
        const counts = inboxAttentionCounts(db, { source, accountId, unread: onlyUnread }, NOW);
        expect(counts).toHaveLength(1);
        expect(counts[0]![COUNT_OF[bucket]]).toBe(want.length);
      }
      const groups = listInboxConversations(db, { source, accountId, mode: 'prioritized', bucket, limit: 50 }, NOW);
      expect(groups.messageCount).toBe(mine.length);
      for (const row of groups.rows) {
        expect(oracle.get(row.targetId)?.attention.bucket).toBe(bucket);
        expect(row.targetAttention).toEqual(oracle.get(row.targetId)!.attention);
      }
      messages += groups.messageCount;
    }
    expect(listInboxConversations(db, { mode: 'prioritized', bucket, limit: 50 }, NOW).messageCount).toBe(messages);
    const all = inboxAttentionCounts(db, {}, NOW);
    expect(all.reduce((n, r) => n + r[COUNT_OF[bucket]], 0)).toBe(expected.length);
  }
}

it('buckets every candidate exactly as the per-record rule does, under the default policy', async () => {
  await seed();
  const oracle = perRecord();
  expect(summary(oracle)).toMatchInlineSnapshot(`
    {
      "gmail:g-ana": "attention | always Set directly | direct=always",
      "gmail:g-bob": "muted | never Set directly | direct=always",
      "gmail:g-cc": "muted | priorities Unknown contact | cc=never,broadcasts=never",
      "gmail:g-newsletter": "muted | priorities Unknown contact | direct=always,broadcasts=never",
      "gmail:g-nobody": "attention | priorities Unknown contact | direct=always | incomplete",
      "gmail:g-shared": "attention | always Shared sender | group=priorities",
      "gmail:g-shared-list": "muted | always Shared sender | cc=never,broadcasts=never",
      "gmail:g-stranger": "caught-up | priorities Unknown contact | ",
      "gmail:g-thread-new": "attention | always Set directly | direct=always,replies=priorities",
      "gmail:g-thread-old": "caught-up | always Set directly | direct=always",
      "imessage:i-ana": "attention | priorities Unknown contact | direct=always",
      "imessage:i-bob": "muted | never Set directly | group=priorities",
      "imessage:i-group": "caught-up | priorities Unknown contact | group=priorities",
      "imessage:i-shared": "done | always Shared sender | direct=always",
      "slack:message:C1:1789668200.000100": "caught-up | always Set directly |  | incomplete",
      "slack:message:C1:1789668300.000100": "muted | never Set directly | mentions=always | incomplete",
      "slack:message:C2:1789668400.000100": "attention | priorities Unknown contact | conversation=always | incomplete",
      "slack:message:C3:1789668800.000100": "muted | always Set directly | conversation=never,mentions=always | incomplete",
      "slack:message:D1:1789668100.000100": "attention | always Set directly | direct=always",
    }
  `);
  expectSameBuckets(oracle);
});

it('buckets every candidate exactly as the per-record rule does, after message rules and source exceptions change', async () => {
  await seed();
  setMessageAttention(db, 'broadcasts', 'slack', 'always');
  setMessageAttention(db, 'group', 'all', 'never');
  setMessageAttention(db, 'cc', 'gmail', 'priorities');
  const oracle = perRecord();
  expect(summary(oracle)).toMatchInlineSnapshot(`
    {
      "gmail:g-ana": "attention | always Set directly | direct=always",
      "gmail:g-bob": "muted | never Set directly | direct=always",
      "gmail:g-cc": "muted | priorities Unknown contact | cc=priorities,broadcasts=never",
      "gmail:g-newsletter": "muted | priorities Unknown contact | direct=always,broadcasts=never",
      "gmail:g-nobody": "attention | priorities Unknown contact | direct=always | incomplete",
      "gmail:g-shared": "muted | always Shared sender | group=never",
      "gmail:g-shared-list": "muted | always Shared sender | cc=priorities,broadcasts=never",
      "gmail:g-stranger": "caught-up | priorities Unknown contact | ",
      "gmail:g-thread-new": "attention | always Set directly | direct=always,replies=priorities",
      "gmail:g-thread-old": "caught-up | always Set directly | direct=always",
      "imessage:i-ana": "attention | priorities Unknown contact | direct=always",
      "imessage:i-bob": "muted | never Set directly | group=never",
      "imessage:i-group": "muted | priorities Unknown contact | group=never",
      "imessage:i-shared": "done | always Shared sender | direct=always",
      "slack:message:C1:1789668200.000100": "caught-up | always Set directly |  | incomplete",
      "slack:message:C1:1789668300.000100": "muted | never Set directly | mentions=always | incomplete",
      "slack:message:C1:1789668500.000100": "caught-up | priorities Unknown contact | broadcasts=always",
      "slack:message:C2:1789668400.000100": "attention | priorities Unknown contact | conversation=always | incomplete",
      "slack:message:C3:1789668800.000100": "muted | always Set directly | conversation=never,mentions=always | incomplete",
      "slack:message:D1:1789668100.000100": "attention | always Set directly | direct=always",
    }
  `);
  expectSameBuckets(oracle);
});

it('buckets every candidate exactly as the per-record rule does when Unknown overrides Everyone and Services defaults', async () => {
  await seed();
  db.prepare(
    "UPDATE contact_priority_defaults SET unknown_attention='always',everyone_level='forward',services_level='usual' WHERE id=1",
  ).run();
  setContactAttention(db, contactOf('email', 'ana@example.test'), null, NOW);
  const oracle = perRecord();
  expect(summary(oracle)).toMatchInlineSnapshot(`
    {
      "gmail:g-ana": "attention | always Unknown contact | direct=always",
      "gmail:g-bob": "muted | never Set directly | direct=always",
      "gmail:g-cc": "muted | always Unknown contact | cc=never,broadcasts=never",
      "gmail:g-newsletter": "muted | always Unknown contact | direct=always,broadcasts=never",
      "gmail:g-nobody": "attention | always Unknown contact | direct=always | incomplete",
      "gmail:g-shared": "attention | always Shared sender | group=priorities",
      "gmail:g-shared-list": "muted | always Shared sender | cc=never,broadcasts=never",
      "gmail:g-stranger": "attention | always Unknown contact | ",
      "gmail:g-thread-new": "attention | always Unknown contact | direct=always,replies=priorities",
      "gmail:g-thread-old": "caught-up | always Unknown contact | direct=always",
      "imessage:i-ana": "attention | always Unknown contact | direct=always",
      "imessage:i-bob": "muted | never Set directly | group=priorities",
      "imessage:i-group": "attention | always Unknown contact | group=priorities",
      "imessage:i-shared": "done | always Shared sender | direct=always",
      "slack:message:C1:1789668200.000100": "caught-up | always Set directly |  | incomplete",
      "slack:message:C1:1789668300.000100": "muted | never Set directly | mentions=always | incomplete",
      "slack:message:C1:1789668500.000100": "muted | always Unknown contact | broadcasts=never",
      "slack:message:C2:1789668400.000100": "attention | always Unknown contact | conversation=always | incomplete",
      "slack:message:C3:1789668800.000100": "muted | always Set directly | conversation=never,mentions=always | incomplete",
      "slack:message:C3:1789668850.000100": "muted | always Unknown contact | conversation=never | incomplete",
      "slack:message:D1:1789668100.000100": "attention | always Set directly | direct=always",
    }
  `);
  expectSameBuckets(oracle);
});

/** A stored match for the record with native key `kind:native_key`, with a new priority in `quadrant`. */
function storeMatch(name: string, quadrant: PriorityQuadrant, text: string): string {
  const recordId = db
    .prepare("SELECT id FROM source_records WHERE kind||':'||native_key=?")
    .pluck()
    .get(name) as string;
  const priority = addPriority(db, quadrant, text, NOW);
  writePriorityAnswers(
    db,
    [{ recordId, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    NOW,
  );
  return priority.id;
}

// add-inbox-priorities D6: the priority path, a reply that does not clear it, a done message that would wait (in no
// section) and a match with a priority that is not active.
it('buckets every candidate exactly as the per-record rule does, with stored priority matches', async () => {
  await seed();
  setPriorityMatchingOn(db, true);
  // By priority only, in a group chat: waits by its match.
  storeMatch('imessage:i-group', 1, 'Family plans');
  // Answered by the user's reply, so the Always path is closed: waits by its match.
  storeMatch('gmail:g-thread-old', 2, 'Contract review');
  // A match, then Done covers it: done, in no section.
  storeMatch('gmail:g-stranger', 1, 'Stranger danger');
  const stranger = inboxConversationOfRecord(db, 'gmail:g-stranger')!;
  setConversationDone(
    db,
    stranger,
    db.prepare("SELECT timestamp FROM gmail_messages WHERE record_id='gmail:g-stranger'").pluck().get() as number,
    NOW,
  );
  // A match with a priority in Neither and no Today mark: not active, so it does not wait.
  const inactive = storeMatch('slack:message:C1:1789668200.000100', 4, 'Someday');
  // A Never sender with a match stays Muted by rule.
  storeMatch('gmail:g-bob', 1, 'Bob topics');
  const oracle = perRecord();
  const byName = new Map([...oracle].map(([id, o]) => [nativeName(id), o.attention]));
  expect(Object.fromEntries([...byName].map(([name, a]) => [name, a.bucket]))).toMatchObject({
    'imessage:i-group': 'attention',
    'gmail:g-thread-old': 'attention',
    'gmail:g-stranger': 'done',
    'imessage:i-shared': 'done',
    'slack:message:C1:1789668200.000100': 'caught-up',
    'gmail:g-bob': 'muted',
  });
  expect(byName.get('gmail:g-thread-old')!.deciding).toMatchObject({ kind: 'priority' });
  expect(byName.get('slack:message:C1:1789668200.000100')!.priorities).toEqual([
    { id: inactive, text: 'Someday', today: false, active: false },
  ]);
  expectSameBuckets(oracle);
  // Each change below moves messages between sections; both rules must see it.
  const changes: Array<[string, () => void]> = [
    ['today mark', () => setPriorityToday(db, inactive, true, NOW + 1)],
    ['matching off', () => setPriorityMatchingOn(db, false)],
    ['matching on', () => setPriorityMatchingOn(db, true)],
    ['undo done', () => setConversationDone(db, stranger, null, NOW + 2)],
  ];
  for (const [name, change] of changes) {
    change();
    try {
      expectSameBuckets(perRecord());
    } catch (error) {
      throw new Error(`after ${name}: ${String(error)}`);
    }
  }
});

// Senders are kept between reads (step 1 per account until the policy or that account's revision moves);
// each change below must reach the next read exactly as the per-record rule sees it.
it('keeps matching the per-record rule after each change that kept senders must notice', async () => {
  await seed();
  const check = () => expectSameBuckets(perRecord());
  check();
  const ana = contactOf('email', 'ana@example.test'),
    bob = contactOf('email', 'bob@example.test');
  const changes: Array<[string, () => void | Promise<void>]> = [
    // Holders move the policy revision: the shared address now has only the Never holder.
    [
      'holders',
      () => {
        setIdentityHolders(db, { kind: 'email', value: 'household@example.test' }, [bob], null, NOW + 1);
      },
    ],
    // A new message moves its account's revision.
    [
      'new message',
      async () => {
        gmail('g-new', NOW - 1000, 'household@example.test', [ME_MAIL]);
        await drain();
      },
    ],
    // A participant identity removed by a re-projection moves its record's account.
    [
      'participant',
      () => {
        db.prepare("DELETE FROM source_participant_identifiers WHERE record_id='gmail:g-ana' AND role='sender'").run();
      },
    ],
    [
      'record deleted',
      () => {
        db.prepare("UPDATE source_records SET state='deleted' WHERE id='imessage:i-group'").run();
      },
    ],
    [
      'channel starred',
      () => {
        db.prepare("UPDATE slack_conversations SET starred=1 WHERE conversation_id='C1'").run();
      },
    ],
    [
      'contact setting',
      () => {
        setContactAttention(db, ana, 'never', NOW + 2);
      },
    ],
  ];
  for (const [name, change] of changes) {
    await change();
    try {
      check();
    } catch (error) {
      throw new Error(`after ${name}: ${String(error)}`);
    }
  }
});
