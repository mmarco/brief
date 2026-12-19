import { slackHarness, slackMessage, slackTs, catalogEntry, ME, party } from '../testing/slack';
import { attentionGroups, setDefaultLevels } from '../contacts/contactGroups';
import { listContactsPage } from '../contacts/contacts';
import { setContactHidden } from '../contacts/contactProfiles';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { setConversationAttention } from './attentionConversationRules';
import { setConversationDone } from './conversationDone';
import { setMailStar } from './inboxMailStars';
import { inboxConversationOfRecord, listInboxConversations } from './inboxConversations';
import { readStateParams, setRecordRead } from './recordReadState';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import {
  attentionPolicy,
  setMessageAttention,
  recordAttention,
  decorateAttentionRows,
  inboxAttentionCounts,
  isPrioritizedInboxRecord,
  attentionGeneration,
} from './inboxAttention';
import { listInboxFeed } from './inboxFeed';
import { listInboxSent } from './inboxOutbox';
import { listInboxSource } from '../source/sourceInspection';
import { INBOX_TABLE, inboxAccountCounts, isInboxRecord, listWhere } from './inboxMembership';
import { createContact, setIdentityHolders } from '../contacts/contactShares';
import { setContactAttention } from '../contacts/contactProfiles';
import { stepContactProjection, contactProjectionStatus, CONTACT_TARGET } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import type { MessageAttentionType } from '../../shared/web/attention';
import type { Priority, PriorityQuadrant } from '../../shared/web/types/priorities';
import { addPriority, setPriorityMatchingOn, setPriorityToday } from './priorities';
import { writePriorityAnswers } from './priorityAnswers';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { activateOutlookMail } from '../outlook-mail/outlookMailAccounts';
import { upsertMicrosoftAccount } from '../microsoft/microsoftAccounts';
import { microsoftAccountKey } from '../../source/accountKeys';
import type { OutlookMailFolderRef } from '../../source/payloads/outlook-mail';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  // Legacy rule-matrix cases exercise type and scope behavior with a user-selected
  // Unknown default of By priority. The upgrade default is tested separately.
  setDefaultLevels(db, { unknown: 'usual' }, 0);
});
afterEach(() => db.close());
const types = (source: InboxSource, id: string) => recordAttention(db, source, id)!.reasons.map((r) => r.type);
async function drain(): Promise<void> {
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
  }
}
it('seeds global policy, retains source exceptions, resets and rejects invalid mutations atomically', () => {
  expect(attentionPolicy(db).messages.map((r) => [r.type, r.level])).toEqual([
    ['direct', 'always'],
    ['mentions', 'always'],
    ['replies', 'priorities'],
    ['group', 'priorities'],
    ['cc', 'never'],
    ['broadcasts', 'never'],
  ]);
  setMessageAttention(db, 'broadcasts', 'slack', 'always');
  setMessageAttention(db, 'broadcasts', 'all', 'priorities');
  expect(attentionPolicy(db).messages.at(-1)).toMatchObject({ level: 'priorities', overrides: { slack: 'always' } });
  const before = attentionPolicy(db);
  for (const args of [
    ['cc', 'slack', 'always'],
    ['mentions', 'gmail', 'never'],
    ['bad', 'all', 'always'],
    ['direct', 'all', null],
    ['direct', 'all', 'bad'],
  ] as const)
    expect(() =>
      setMessageAttention(db, args[0] as MessageAttentionType, args[1] as InboxSource, args[2] as 'always'),
    ).toThrow();
  expect(attentionPolicy(db)).toEqual(before);
  db.exec(
    "CREATE TRIGGER fail_attention BEFORE UPDATE ON inbox_message_attention BEGIN SELECT RAISE(ABORT,'fixture-failure'); END",
  );
  expect(() => setMessageAttention(db, 'direct', 'all', 'never')).toThrow('fixture-failure');
  expect(attentionPolicy(db)).toEqual(before);
  db.exec('DROP TRIGGER fail_attention');
  setMessageAttention(db, 'broadcasts', 'slack', null);
  expect(attentionPolicy(db).messages.at(-1)!.overrides).toEqual({});
});
// Value: protects=Outlook Mail takes per-source attention rules exactly as Gmail does (R2-I2): a source exception
// is stored, read back and applied to that source's messages only; fails_when=Outlook is refused as a rule source, or
// its exception reaches Gmail; why_new=final review 2; seam=setMessageAttention + recordAttention
it.each(['gmail', 'outlook-mail'] as const)('a %s Cc exception applies to that source only', (source) => {
  const other = source === 'gmail' ? 'outlook-mail' : 'gmail';
  seedRecord(db, 'gmail', 'own', { accountKey: 'me@example.test' });
  const cc = (s: 'gmail' | 'outlook-mail') =>
    seedRecord(db, s, `cc-${s}`, {
      edit: (p) => {
        if (p.source !== s) return;
        p.participants = [
          { role: 'sender', kind: 'email', value: 'person@example.test' },
          { role: 'to', kind: 'email', value: 'other@example.test' },
          { role: 'cc', kind: 'email', value: 'me@example.test' },
        ];
      },
    });
  const mine = cc(source),
    theirs = cc(other);
  // By default Cc is Never everywhere.
  expect(recordAttention(db, source, mine.id)).toMatchObject({ bucket: 'muted' });
  setMessageAttention(db, 'cc', source, 'always');
  expect(attentionPolicy(db).messages.find((r) => r.type === 'cc')).toMatchObject({
    level: 'never',
    overrides: { [source]: 'always' },
  });
  expect(recordAttention(db, source, mine.id)).toMatchObject({
    bucket: 'caught-up',
    reasons: expect.arrayContaining([expect.objectContaining({ type: 'cc', level: 'always' })]),
  });
  expect(recordAttention(db, other, theirs.id)).toMatchObject({ bucket: 'muted' });
  setMessageAttention(db, 'cc', source, null);
  expect(recordAttention(db, source, mine.id)).toMatchObject({ bucket: 'muted' });
  expect(() => setMessageAttention(db, 'mentions', source, 'never')).toThrow();
});
it('counts only the selected account when a scope is supplied', () => {
  const first = seedRecord(db, 'gmail', 'first', { accountKey: 'first@example.test' });
  const second = seedRecord(db, 'gmail', 'second', { accountKey: 'second@example.test' });
  const whatsapp = seedRecord(db, 'whatsapp', 'third');
  const prepare = vi.spyOn(db, 'prepare');
  const all = inboxAttentionCounts(db);
  expect(
    prepare.mock.calls.filter(
      ([sql]) => typeof sql === 'string' && sql.includes('LEFT JOIN inbox_attention_accounts g'),
    ),
  ).toHaveLength(1);
  prepare.mockRestore();
  expect(all.map((row) => row.accountId).sort()).toEqual(
    [first.account_id, second.account_id, whatsapp.account_id].sort(),
  );
  expect(new Set(all.map((row) => row.generation)).size).toBe(1);
  expect(
    inboxAttentionCounts(db, { source: 'gmail' })
      .map((row) => row.accountId)
      .sort(),
  ).toEqual([first.account_id, second.account_id].sort());
  const scoped = inboxAttentionCounts(db, { source: 'gmail', accountId: second.account_id });
  // The fixture message is featured with no Always fact: Caught up.
  expect(scoped).toMatchObject([{ source: 'gmail', accountId: second.account_id, count: 0, caughtUp: 1, muted: 0 }]);
  expect(scoped[0]!.generation).toMatch(/^[a-f0-9]{64}$/);
  expect(scoped[0]!.generation).not.toContain('first@example.test');
  expect(scoped[0]!.generation).not.toContain(first.account_id);
  expect(inboxAttentionCounts(db, { source: 'gmail', accountId: second.account_id })[0]!.generation).toBe(
    scoped[0]!.generation,
  );
  expect(inboxAttentionCounts(db, { source: 'gmail', accountId: whatsapp.account_id })).toEqual([]);
});
it('decorates only the kept merged page with each source’s rule reasons', () => {
  // An Always sender makes both incoming messages wait; their message-type reasons remain visible.
  setDefaultLevels(db, { unknown: 'forward' }, 0);
  seedRecord(db, 'gmail', 'older', {
    accountKey: 'older@example.test',
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.timestamp = 1;
      p.participants = [{ role: 'to', kind: 'email', value: 'older@example.test' }];
    },
  });
  const newest = seedRecord(db, 'whatsapp', 'newer', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.timestamp = 2;
        p.chat.kind = 'direct';
      }
    },
  });
  const first = listInboxFeed(db, { mode: 'prioritized', limit: 1 });
  expect(first.rows.map((row) => row.id)).toEqual([newest.id]);
  expect(first.rows[0]?.attention?.bucket).toBe('attention');
  expect(first.rows[0]?.attention?.reasons).toEqual(
    expect.arrayContaining([expect.objectContaining({ type: 'direct', level: 'always' })]),
  );
  expect(first.nextCursor).not.toBeNull();
  const second = listInboxFeed(db, { mode: 'prioritized', limit: 1, cursor: first.nextCursor! });
  expect(second.rows).toMatchObject([{ id: 'gmail:older', attention: { bucket: 'attention' } }]);
});
it('decorates a full 50-row page with a shared sender using page-scoped reads', () => {
  const contact = createContact(
    db,
    { name: 'Ana', identities: [{ kind: 'email', value: 'ana@example.test', placement: 'move' }] },
    1,
  );
  setContactAttention(db, contact, 'always', 2);
  for (let n = 0; n < 50; n++) {
    const record = seedRecord(db, 'gmail', `dense-${n}`, {
      accountKey: 'me@example.test',
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = n;
          p.participants = [
            { role: 'sender', kind: 'email', value: 'ana@example.test' },
            { role: 'to', kind: 'email', value: 'me@example.test' },
          ];
        }
      },
    });
    db.prepare(
      `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation,identity_kind,identity_value)
   VALUES(?,0,'sender','email','ana@example.test','ana@example.test','personal',1,0,'email','ana@example.test')`,
    ).run(record.id);
  }
  const rows = listInboxFeed(db, { limit: 50 }).rows;
  expect(rows).toHaveLength(50);
  const prototype = Object.getPrototypeOf(db.prepare('SELECT 1')) as {
    get: (...args: unknown[]) => unknown;
    all: (...args: unknown[]) => unknown;
  };
  const gets = vi.spyOn(prototype, 'get'),
    alls = vi.spyOn(prototype, 'all');
  let decorated: ReturnType<typeof decorateAttentionRows>;
  try {
    decorated = decorateAttentionRows(db, rows);
    expect(gets.mock.calls.length + alls.mock.calls.length).toBeLessThan(40);
  } finally {
    gets.mockRestore();
    alls.mockRestore();
  }
  expect(decorated!.every((row) => row.attention?.reasons[0]?.label === 'Set directly')).toBe(true);
  expect(decorated!.every((row) => row.attention?.reasons[0]?.level === 'always')).toBe(true);
  // The deciding fact and the sender come from the same page-scoped reads (no statement per row).
  expect(
    decorated!.every(
      (row) =>
        row.attention?.deciding.kind === 'sender' &&
        row.attention.sender?.name === 'Ana' &&
        row.attention.sender.contactIds.join() === contact,
    ),
  ).toBe(true);
});
// Value: protects=the Why panel's facts (spec "Each Prioritized row explains itself on request" and "The user can
// change the sender's attention in the Why panel"); fails_when=deciding ignores the turn or the order, or the sender
// is not the record's holders; seam=recordAttention.
// Value: protects=a starred conversation is not reported as the user's explicit rule (fix round 1, I1); fails_when=a
// conversation star reads "You set this conversation to Always."; seam=recordAttention.
it('names a starred conversation with no rule as a star, and an explicit rule as the rule', () => {
  const record = seedRecord(db, 'gmail', 'starred-thread', {
    accountKey: 'me@example.test',
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.threadId = 'thread-star';
      p.participants = [
        { role: 'sender', kind: 'email', value: 'ana@example.test' },
        { role: 'to', kind: 'email', value: 'me@example.test' },
        { role: 'to', kind: 'email', value: 'bea@example.test' },
      ];
    },
  });
  const ref = inboxConversationOfRecord(db, record.id)!;
  setMailStar(db, ref, true, 1);
  const starred = recordAttention(db, 'gmail', record.id)!;
  expect(starred.bucket).toBe('attention');
  expect(starred.deciding).toMatchObject({ kind: 'star', reason: { type: 'conversation', explicit: false } });
  setConversationAttention(db, ref, 'always', 2);
  expect(recordAttention(db, 'gmail', record.id)!.deciding).toMatchObject({
    kind: 'conversation-rule',
    reason: { type: 'conversation', explicit: true },
  });
});
it('decides each row by one fact and names the sender from its holders', () => {
  const ana = createContact(
    db,
    { name: 'Ana', identities: [{ kind: 'email', value: 'ana@example.test', placement: 'move' }] },
    1,
  );
  const mail = (key: string, sender: string, timestamp: number, sent = false) => {
    const record = seedRecord(db, 'gmail', key, {
      accountKey: 'me@example.test',
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.timestamp = timestamp;
        p.threadId = 'thread-ana';
        if (sent) p.labels = ['SENT'];
        p.participants = [
          { role: 'sender', kind: 'email', value: sender },
          { role: 'to', kind: 'email', value: sent ? 'ana@example.test' : 'me@example.test' },
        ];
      },
    });
    db.prepare(
      `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation,identity_kind,identity_value)
   VALUES(?,0,'sender','email',?,?,'personal',1,0,'email',?)`,
    ).run(record.id, sender, sender, sender);
    return record.id;
  };
  const first = mail('first', 'ana@example.test', 10);
  // Two Always facts: the sender's setting decides before Direct messages.
  setContactAttention(db, ana, 'always', 2);
  expect(recordAttention(db, 'gmail', first)).toMatchObject({
    bucket: 'attention',
    deciding: { kind: 'sender', reason: { type: 'sender', level: 'always', source: { kind: 'personal' } } },
    sender: { contactIds: [ana], name: 'Ana' },
  });
  // By priority for the sender has no match, so the message stays in For your information.
  setContactAttention(db, ana, 'priorities', 3);
  expect(recordAttention(db, 'gmail', first)).toMatchObject({ bucket: 'caught-up', deciding: { kind: 'priorities' } });
  // Never for the sender: Muted by rule names the sender.
  setContactAttention(db, ana, 'never', 4);
  expect(recordAttention(db, 'gmail', first)).toMatchObject({ bucket: 'muted', deciding: { kind: 'sender' } });
  setContactAttention(db, ana, 'always', 5);
  // Done: the message would wait, so it is done (in no section) and names the mark.
  expect(setConversationDone(db, inboxConversationOfRecord(db, first)!, 10, 6)).toBeNull();
  expect(recordAttention(db, 'gmail', first)).toMatchObject({ bucket: 'done', deciding: { kind: 'done' } });
  setConversationDone(db, inboxConversationOfRecord(db, first)!, null, 7);
  // A later held sent message in the thread: Caught up names the reply.
  mail('reply', 'me@example.test', 20, true);
  expect(recordAttention(db, 'gmail', first)).toMatchObject({ bucket: 'caught-up', deciding: { kind: 'replied' } });
  // A sender with no holder Contact has no sender, and the panel offers no setting.
  const stranger = seedRecord(db, 'gmail', 'stranger', { accountKey: 'me@example.test' });
  expect(recordAttention(db, 'gmail', stranger.id)?.sender).toBeNull();
  // Two holders: the sender is shared. The name and the first Contact id are the same Contact, the first by name,
  // also when the other holder's id sorts first (final review M3).
  let zed = createContact(db, { name: 'Zed', identities: [] }, 8);
  for (let n = 0; zed > ana && n < 64; n++) zed = createContact(db, { name: 'Zed', identities: [] }, 8);
  expect(zed < ana).toBe(true);
  setIdentityHolders(db, { kind: 'email', value: 'ana@example.test' }, [ana, zed], 'Ana', 9);
  expect(recordAttention(db, 'gmail', first)?.sender).toEqual({ contactIds: [ana, zed], name: 'Ana' });
  expect(recordAttention(db, 'gmail', first)?.reasons[0]).not.toHaveProperty('source');
  // The sender reason says that it is shared as a flag (final review M6), not only by its label.
  expect(recordAttention(db, 'gmail', first)?.reasons[0]).toMatchObject({ type: 'sender', shared: true });
});
it('preserves single-sender provenance after more than 200 shared identity holders in a full page', () => {
  const holders = Array.from({ length: 201 }, (_, n) =>
    createContact(db, { name: `Household member ${n}`, identities: [] }, n + 1),
  );
  setIdentityHolders(db, { kind: 'email', value: 'household@example.test' }, holders, 'Household', 202);
  setContactAttention(db, holders[200]!, 'always', 203);
  const individual = createContact(
    db,
    { name: 'Individual', identities: [{ kind: 'email', value: 'individual@example.test', placement: 'move' }] },
    204,
  );
  setContactAttention(db, individual, 'never', 205);
  for (let n = 0; n < 50; n++) {
    const sender = n === 0 ? 'household@example.test' : 'individual@example.test';
    const record = seedRecord(db, 'gmail', n === 0 ? 'chunk-a-shared' : `chunk-z-${n}`, {
      accountKey: 'me@example.test',
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = n;
          p.participants = [
            { role: 'sender', kind: 'email', value: sender },
            { role: 'to', kind: 'email', value: 'me@example.test' },
          ];
        }
      },
    });
    db.prepare(
      `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation,identity_kind,identity_value)
   VALUES(?,0,'sender','email',?,?,'personal',1,0,'email',?)`,
    ).run(record.id, sender, sender, sender);
  }
  const rows = decorateAttentionRows(db, listInboxFeed(db, { limit: 50 }).rows);
  expect(rows).toHaveLength(50);
  expect(rows.find((row) => row.id === 'gmail:chunk-a-shared')?.attention).toMatchObject({
    bucket: 'attention',
    reasons: [
      { type: 'sender', level: 'always', label: 'Shared sender', shared: true },
      { type: 'direct', level: 'always' },
    ],
  });
  expect(
    rows
      .filter((row) => row.id !== 'gmail:chunk-a-shared')
      .every(
        (row) =>
          row.attention?.bucket === 'muted' &&
          row.attention.reasons[0]?.level === 'never' &&
          row.attention.reasons[0]?.label === 'Set directly',
      ),
  ).toBe(true);
});
// Outlook Mail (add-microsoft-outlook-mail 7.1) reads the same facts from its own participant and header tables.
it.each(['gmail', 'apple-mail', 'outlook-mail'] as const)(
  '%s uses verified aliases, To precedence and held List-Id only',
  (source) => {
    seedRecord(db, 'gmail', 'own', { accountKey: 'me@example.test' });
    seedRecord(db, 'gmail', 'alias', { accountKey: 'alias@example.test' });
    const mail = (
      key: string,
      parties: Array<{ role: 'to' | 'cc' | 'bcc'; kind: 'email'; value: string }>,
      list?: string,
    ) =>
      seedRecord(db, source, key, {
        edit: (p) => {
          if (p.source !== source) return;
          p.participants = [{ role: 'sender', kind: 'email', value: 'person@example.test' }, ...parties];
          p.body = '@channel please reply';
          if (list !== undefined) p.headers = [{ name: 'List-Id', value: list }];
        },
      });
    const direct = mail('direct', [
      { role: 'to', kind: 'email', value: ' ME@example.test ' },
      { role: 'to', kind: 'email', value: 'alias@example.test' },
      { role: 'cc', kind: 'email', value: 'me@example.test' },
    ]);
    expect(types(source, direct.id)).toEqual(['sender', 'direct']);
    const group = mail(
      'group',
      [
        { role: 'to', kind: 'email', value: 'me@example.test' },
        { role: 'to', kind: 'email', value: 'other@example.test' },
      ],
      'list.example',
    );
    expect(types(source, group.id)).toEqual(['sender', 'group', 'broadcasts']);
    const cc = mail('cc', [{ role: 'cc', kind: 'email', value: 'me@example.test' }], '  ');
    expect(types(source, cc.id)).toEqual(['sender', 'cc']);
    const bcc = mail('bcc', [{ role: 'bcc', kind: 'email', value: 'me@example.test' }]);
    expect(types(source, bcc.id)).toEqual(['sender']);
  },
);
it.each(['imessage', 'whatsapp'] as const)(
  '%s uses native chat kind and does not infer mention/reply/broadcast',
  (source) => {
    const record = seedRecord(db, source, 'group', {
      edit: (p) => {
        p.body = '@channel @me';
        if (p.source === 'imessage') p.chat.isGroup = true;
        else if (p.source === 'whatsapp') p.chat.kind = 'group';
      },
    });
    expect(types(source, record.id)).toEqual(['sender', 'group']);
  },
);
it('distinguishes current Slack broadcast masks from stale/unknown/known zero', () => {
  const r = seedRecord(db, 'slack', 'broadcast', {
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') {
        p.conversation.kind = 'channel';
        p.mentionsSelf = true;
      }
    },
  });
  expect(recordAttention(db, 'slack', r.id)).toMatchObject({ incomplete: true });
  expect(types('slack', r.id)).toContain('mentions');
  db.prepare(
    `INSERT INTO slack_chat_mentions SELECT record_id,account_id,conversation_id,ts,1,'',1,1,1 FROM slack_messages WHERE record_id=?`,
  ).run(r.id);
  expect(recordAttention(db, 'slack', r.id)).toMatchObject({ bucket: 'muted' });
  expect(types('slack', r.id)).toContain('broadcasts');
  db.prepare('UPDATE slack_chat_mentions SET broadcast_mask=0 WHERE record_id=?').run(r.id);
  expect(types('slack', r.id)).not.toContain('broadcasts');
  db.prepare('UPDATE slack_chat_mentions SET revision=2 WHERE record_id=?').run(r.id);
  expect(recordAttention(db, 'slack', r.id)).toMatchObject({ incomplete: true });
  expect(types('slack', r.id)).not.toContain('broadcasts');
});
it('recognizes earlier held outgoing mail participation within the exact account/thread', () => {
  const outgoing = seedRecord(db, 'gmail', 'out', {
    accountKey: 'me@example.test',
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 'thread';
        p.timestamp = 1;
        p.labels = ['SENT'];
        p.participants = [{ role: 'sender', kind: 'email', value: 'me@example.test' }];
      }
    },
  });
  const reply = seedRecord(db, 'gmail', 'reply', {
    accountKey: 'me@example.test',
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 'thread';
        p.timestamp = 2;
      }
    },
  });
  expect(types('gmail', reply.id)).toContain('replies');
  const another = seedRecord(db, 'gmail', 'other', {
    accountKey: 'other@example.test',
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 'thread';
        p.timestamp = 3;
      }
    },
  });
  expect(types('gmail', another.id)).not.toContain('replies');
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(outgoing.id);
  expect(types('gmail', reply.id)).not.toContain('replies');
});
it('promotes held Slack by Always, applies Never afterwards and preserves Standard counts', async () => {
  const r = seedRecord(db, 'slack', 'channel', {
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') p.conversation.kind = 'channel';
    },
  });
  await drain();
  const before = inboxAccountCounts(db);
  expect(isInboxRecord(db, r.id)).toBe(false);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(false);
  setMessageAttention(db, 'broadcasts', 'slack', 'always');
  db.prepare(
    `INSERT INTO slack_chat_mentions SELECT record_id,account_id,conversation_id,ts,1,'',1,1,1 FROM slack_messages WHERE record_id=?`,
  ).run(r.id);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(true);
  const id = db
    .prepare(
      "SELECT contact_id FROM contact_identities WHERE identity_kind='handle' AND identity_value LIKE 'slack:%:U1ANA'",
    )
    .pluck()
    .get() as string;
  setContactAttention(db, id, 'always', 3);
  expect(inboxAttentionCounts(db)).toMatchObject([{ count: 1, muted: 0 }]);
  setContactAttention(db, id, 'never', 4);
  expect(inboxAttentionCounts(db)).toMatchObject([{ count: 0, muted: 1 }]);
  expect(listInboxFeed(db, { limit: 50, mode: 'prioritized', bucket: 'muted' }).rows.map((row) => row.id)).toEqual([
    r.id,
  ]);
  expect(inboxAccountCounts(db)).toEqual(before);
});
it('pages sparse buckets before limits and rejects changed scopes and equal-total revisions', () => {
  setDefaultLevels(db, { unknown: 'forward' }, 0);
  for (let i = 0; i < 65; i++)
    seedRecord(db, 'gmail', String(i), {
      accountKey: 'me@example.test',
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = i;
          p.participants = [{ role: 'to', kind: 'email', value: 'me@example.test' }];
          p.headers = i % 2 ? [{ name: 'List-Id', value: 'list.test' }] : [];
        }
      },
    });
  const request = { limit: 10, mode: 'prioritized' as const };
  const first = listInboxFeed(db, request);
  expect(first.rows).toHaveLength(10);
  expect(first.rows.every((r) => r.attention?.bucket === 'attention')).toBe(true);
  const second = listInboxFeed(db, { ...request, cursor: first.nextCursor! });
  expect(second.rows).toHaveLength(10);
  expect(second.rows.some((r) => first.rows.some((a) => a.id === r.id))).toBe(false);
  expect(() => listInboxFeed(db, { ...request, bucket: 'muted', cursor: first.nextCursor! })).toThrow();
  setMessageAttention(db, 'broadcasts', 'all', 'priorities');
  expect(() => listInboxFeed(db, { ...request, cursor: first.nextCursor! })).toThrow();
  const account = db.prepare("SELECT account_id FROM source_records WHERE id='gmail:0'").pluck().get() as string;
  expect(
    listInboxSource(db, { source: 'gmail', accountId: account, limit: 50, mode: 'prioritized' }).rows,
  ).toHaveLength(50);
});
it('an Always sender still obeys a Never message rule in every context', () => {
  const contact = createContact(
    db,
    { name: 'Ana', identities: [{ kind: 'email', value: 'ana@example.test', placement: 'move' }] },
    1,
  );
  setContactAttention(db, contact, 'always', 2);
  // projection fixtures bind the current sender without requiring Search indexing.
  for (const context of ['personal', 'work', 'ambiguous'] as const) {
    const r = seedRecord(db, 'gmail', context, {
      accountKey: 'me@example.test',
      edit: (p) => {
        if (p.source === 'gmail') {
          p.context = context;
          p.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test' }];
          p.headers = [{ name: 'List-Id', value: 'list.test' }];
        }
      },
    });
    db.prepare(
      `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation,identity_kind,identity_value)
   VALUES(?,0,'sender','email','ana@example.test','ana@example.test',?,1,0,'email','ana@example.test')`,
    ).run(r.id, context);
    expect(recordAttention(db, 'gmail', r.id)).toMatchObject({
      bucket: 'muted',
      reasons: expect.arrayContaining([
        { type: 'sender', level: 'always', label: 'Set directly', source: { kind: 'personal' } },
      ]),
    });
  }
});

it('Slack Replies require earlier held outgoing participation in the exact chain, never follows or authored roots alone', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db),
    root = '1700000000.000100';
  h.send([
    slackMessage({ conversation: 'C1', ts: root, from: party('U1') }),
    slackMessage({ conversation: 'C1', ts: '1700000001.000100', threadTs: root, from: ME }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000002.000100',
      threadTs: root,
      from: party('U1'),
      mentionsSelf: true,
    }),
  ]);
  const reply = h.record('message:C1:1700000002.000100');
  expect(types('slack', reply.id)).toEqual(['sender', 'mentions', 'replies']);
  const out = h.record('message:C1:1700000001.000100');
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(out.id);
  expect(types('slack', reply.id)).not.toContain('replies');
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000003.000100', threadTs: '1600000000.000100', from: party('U1') }),
  ]);
  expect(recordAttention(db, 'slack', h.record('message:C1:1700000003.000100').id)).toMatchObject({ incomplete: true });
});
it('Apple Mail Replies use verified own sender evidence and exclude future or missing participation', () => {
  seedRecord(db, 'gmail', 'own', { accountKey: 'me@example.test' });
  seedRecord(db, 'apple-mail', 'earlier', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.threadId = 'thread';
        p.timestamp = 10;
        p.participants = [{ role: 'sender', kind: 'email', value: 'me@example.test' }];
      }
    },
  });
  const reply = seedRecord(db, 'apple-mail', 'reply', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.threadId = 'thread';
        p.timestamp = 20;
        p.participants = [{ role: 'to', kind: 'email', value: 'me@example.test' }];
      }
    },
  });
  expect(types('apple-mail', reply.id)).toEqual(['sender', 'direct', 'replies']);
  db.prepare("UPDATE apple_mail_messages SET timestamp=30 WHERE record_id='apple-mail:earlier'").run();
  expect(types('apple-mail', reply.id)).not.toContain('replies');
});
it('sender Always promotes held Slack independently, while Based, outgoing, system, deleted and removing accounts do not', async () => {
  const r = seedRecord(db, 'slack', 'held', {
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') p.conversation.kind = 'channel';
    },
  });
  await drain();
  const contact = db
    .prepare(
      "SELECT contact_id FROM contact_identities WHERE identity_kind='handle' AND identity_value LIKE 'slack:%:U1ANA'",
    )
    .pluck()
    .get() as string;
  setContactAttention(db, contact, 'priorities', 1);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(false);
  setContactAttention(db, contact, 'always', 2);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(true);
  db.prepare("UPDATE slack_messages SET direction='outgoing' WHERE record_id=?").run(r.id);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(false);
  db.prepare("UPDATE slack_messages SET direction='incoming',system=1 WHERE record_id=?").run(r.id);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(false);
  db.prepare('UPDATE slack_messages SET system=0 WHERE record_id=?').run(r.id);
  db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(r.account_id);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(true);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(r.account_id);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(false);
});
it('equal-total source changes, unread choices and account scope changes invalidate Prioritized cursors', () => {
  const a = seedRecord(db, 'gmail', 'a', {
      edit: (p) => {
        if (p.source === 'gmail') p.timestamp = 1;
      },
    }),
    b = seedRecord(db, 'gmail', 'b', {
      edit: (p) => {
        if (p.source === 'gmail') p.timestamp = 2;
      },
    });
  const request = { mode: 'prioritized' as const, limit: 1 };
  const page = listInboxFeed(db, request);
  db.prepare('UPDATE gmail_messages SET timestamp=3 WHERE record_id=?').run(a.id);
  expect(() => listInboxFeed(db, { ...request, cursor: page.nextCursor! })).toThrow();
  const changed = listInboxFeed(db, request);
  expect(() =>
    listInboxSource(db, { ...request, source: 'gmail', accountId: a.account_id, cursor: changed.nextCursor! }),
  ).toThrow();
  db.prepare('INSERT INTO record_read_state(record_id,read,updated_at) VALUES(?,1,1)').run(b.id);
  expect(() => listInboxFeed(db, { ...request, cursor: changed.nextCursor! })).toThrow();
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a.account_id);
  expect(listInboxFeed(db, request).rows).toEqual([]);
});
it('source overrides replace same-type globals, while overlapping types still veto and deduplicate', () => {
  seedRecord(db, 'gmail', 'own', { accountKey: 'me@example.test' });
  const r = seedRecord(db, 'gmail', 'cc-list', {
    accountKey: 'me@example.test',
    edit: (p) => {
      if (p.source === 'gmail') {
        p.participants = [{ role: 'cc', kind: 'email', value: 'me@example.test' }];
        p.headers = [{ name: 'List-Id', value: 'list.test' }];
      }
    },
  });
  setMessageAttention(db, 'cc', 'gmail', 'always');
  setMessageAttention(db, 'broadcasts', 'gmail', 'priorities');
  expect(recordAttention(db, 'gmail', r.id)).toMatchObject({
    bucket: 'caught-up',
    reasons: expect.arrayContaining([expect.objectContaining({ type: 'cc', level: 'always' })]),
  });
  setMessageAttention(db, 'broadcasts', 'gmail', 'never');
  expect(recordAttention(db, 'gmail', r.id)!.bucket).toBe('muted');
  const muted = listInboxFeed(db, { limit: 50, mode: 'prioritized', bucket: 'muted' });
  expect(muted.rows.filter((row) => row.id === r.id)).toHaveLength(1);
});
it('Groups totals, exceptions, hidden members and People filters share one bounded resolver', () => {
  const id = createContact(
    db,
    { name: 'Ana', identities: [{ kind: 'email', value: 'ana@example.test', placement: 'move' }] },
    1,
  );
  setContactAttention(db, id, 'never', 2);
  expect(
    listContactsPage(db, { limit: 50, query: 'ana@example.test', attention: 'never' }).items.map((c) => c.id),
  ).toEqual([id]);
  expect(attentionGroups(db).rows.find((r) => r.id === 'everyone')).toMatchObject({ count: 1, exceptions: 1 });
  setContactHidden(db, id, true, 3);
  expect(attentionGroups(db).rows.find((r) => r.id === 'everyone')).toMatchObject({ count: 0, exceptions: 0 });
  expect(listContactsPage(db, { limit: 50, attention: 'never' }).items).toEqual([]);
});
it('People attention search finds both holders of an exact shared phone without treating its label as their name', () => {
  const ana = createContact(
    db,
    { name: 'Ana', identities: [{ kind: 'phone', value: '+14155550100', placement: 'move' }] },
    1,
  );
  const bob = createContact(
    db,
    { name: 'Bob', identities: [{ kind: 'email', value: 'bob@example.test', placement: 'move' }] },
    2,
  );
  setIdentityHolders(db, { kind: 'phone', value: '+14155550100' }, [ana, bob], 'Household line', 3);
  expect(
    listContactsPage(db, { limit: 50, query: '+1 415 555 0100', region: 'US' })
      .items.map((c) => c.id)
      .sort(),
  ).toEqual([ana, bob].sort());
  expect(listContactsPage(db, { limit: 50, query: 'Household', region: 'US' }).items).toEqual([]);
});
it('discloses a projected sender whose Contact holder is not yet committed', async () => {
  const r = seedRecord(db, 'gmail', 'pending-holder', {
    edit: (p) => {
      if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: 'pending@example.test' }];
    },
  });
  await drain();
  expect(recordAttention(db, 'gmail', r.id)).toMatchObject({ reasons: [{ type: 'sender', level: 'priorities' }] });
  db.prepare(
    "DELETE FROM contact_identity_holders WHERE identity_kind='email' AND identity_value='pending@example.test'",
  ).run();
  expect(recordAttention(db, 'gmail', r.id)).toMatchObject({
    incomplete: true,
    reasons: [{ type: 'sender', level: 'priorities', label: 'Unknown contact' }],
  });
});
// Value: protects=Outlook Replies count only the user's earlier message in a held folder, never one in Deleted Items;
// fails_when=the replies fact drops `earlier.held=1` for Outlook; why_new=add-microsoft-outlook-mail 7.2 (7.1 review
// follow-up); seam=none
it('Outlook Mail Replies need the earlier own message in a held folder', () => {
  seedRecord(db, 'gmail', 'own', { accountKey: 'me@example.test' });
  const mine = (held: boolean) =>
    seedRecord(db, 'outlook-mail', 'earlier', {
      folder: held
        ? { id: 'f-sent', role: 'sentitems', name: 'Sent Items', held: true }
        : { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
      revision: held ? 1 : 2,
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.threadId = 'thread';
          p.timestamp = 10;
          p.participants = [{ role: 'sender', kind: 'email', value: 'me@example.test' }];
        }
      },
    });
  mine(true);
  const reply = seedRecord(db, 'outlook-mail', 'reply', {
    edit: (p) => {
      if (p.source === 'outlook-mail') {
        p.threadId = 'thread';
        p.timestamp = 20;
        p.participants = [{ role: 'to', kind: 'email', value: 'me@example.test' }];
      }
    },
  });
  expect(types('outlook-mail', reply.id)).toContain('replies');
  mine(false); // the user's message moves to Deleted Items
  expect(
    db.prepare("SELECT held FROM outlook_mail_messages WHERE record_id='outlook-mail:earlier'").pluck().get(),
  ).toBe(0);
  expect(types('outlook-mail', reply.id)).not.toContain('replies');
});

const ARCHIVE: OutlookMailFolderRef = { id: 'f-archive', role: 'archive', name: 'Archive', held: true };
const DELETED: OutlookMailFolderRef = { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false };
/** A work Microsoft account whose verified address is me@contoso.com, and one flagged Outlook message in it. */
function flaggedOutlook(folder: OutlookMailFolderRef, sender: string) {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const key = microsoftAccountKey(tenantId, 'me@contoso.com');
  upsertMicrosoftAccount(
    db,
    { key, address: 'me@contoso.com', tenantId, type: 'work', tenantDomain: 'contoso.com' },
    [],
    1,
  );
  const account = activateOutlookMail(db, key, 'me@contoso.com', 0);
  return seedRecord(db, 'outlook-mail', 'flagged', {
    accountId: account.id,
    folder,
    edit: (p) => {
      if (p.source !== 'outlook-mail') return;
      p.threadId = 'conv-flagged';
      p.flagged = true;
      p.participants = [
        { role: 'sender', kind: 'email', value: sender },
        { role: 'to', kind: 'email', value: sender === 'me@contoso.com' ? 'dev@fabrikam.example' : 'me@contoso.com' },
      ];
    },
  });
}
// Value: protects=Outlook's held rule in Prioritized: a flagged message in a folder Brief does not hold (Deleted Items)
// is neither counted nor promoted, while the same message in a held folder is; fails_when=the promoted candidate drops
// `m.held=1` for Outlook, so the count and the record test disagree with the (held-only) list; why_new=merge review I1;
// seam=none
it.each([
  [ARCHIVE, true],
  [DELETED, false],
] as const)('an Outlook message star promotes only a held message (%o)', (folder, promoted) => {
  const r = flaggedOutlook(folder, 'dev@fabrikam.example');
  expect(isInboxRecord(db, r.id)).toBe(false);
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(promoted);
  expect(inboxAttentionCounts(db, { source: 'outlook-mail' })).toMatchObject([{ count: promoted ? 1 : 0 }]);
});
// Value: protects=the user's own Outlook mail is never incoming, wherever it is filed: Outlook's provider_sent is the
// Sent Items folder only, so own mail in Archive is excluded by its sender, as Apple Mail's is; fails_when=Outlook's
// incoming test is provider_sent/provider_draft alone; why_new=merge review I2; seam=none
it("the user's own flagged Outlook message in Archive is not promoted", () => {
  const r = flaggedOutlook(ARCHIVE, 'me@contoso.com');
  expect(isPrioritizedInboxRecord(db, r.id)).toBe(false);
  expect(inboxAttentionCounts(db, { source: 'outlook-mail' })).toMatchObject([{ count: 0 }]);
});

/*
 * prioritized-attention-by-turn: a featured candidate waits (Needs your attention, 'attention') only while it is
 * incoming, has an Always fact, and no held sent message or Done mark of its conversation is at or after it. Every
 * other featured candidate is Caught up ('caught-up'); an effective Never stays Muted by rule ('muted').
 */
const SECTIONS = ['attention', 'caught-up', 'muted'] as const;
type Section = (typeof SECTIONS)[number];
type Sections = Record<Section, string[]>;
// Recent enough for Slack's acquisition window.
const BASE = Math.floor(Date.now() / 1000) - 86_400;
const at = (n: number): number => BASE + n;
/** The one visible account of `source` these cases seed. */
const accountOf = (source: InboxSource): string =>
  db.prepare('SELECT id FROM source_accounts WHERE source=?').pluck().get(source) as string;
function sections(source: InboxSource, accountId = accountOf(source), unread = false): Sections {
  return Object.fromEntries(
    SECTIONS.map((bucket) => [
      bucket,
      listInboxSource(db, {
        source,
        accountId,
        mode: 'prioritized',
        bucket,
        unread,
        limit: 50,
      })
        .rows.map((row) => row.id)
        .sort(),
    ]),
  ) as Sections;
}
const counts = (source: InboxSource, unread = false) => inboxAttentionCounts(db, { source, unread })[0]!;
const contactOf = (kind: string, value: string): string =>
  db
    .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
    .pluck()
    .get(kind, value) as string;

type Who = 'ana' | 'carol';
type Chat = 'direct' | 'group';
interface TurnFixture {
  /** An incoming message from `from` (default Ana) in the direct or the group conversation, at `at(n)`. */
  incoming(key: string, n: number, chat: Chat, from?: Who): string;
  /** The user's own held sent message in that conversation, at `at(n)`. */
  reply(key: string, n: number, chat: Chat): string;
  contact(who: Who): string;
}
const ME_MAIL = 'me@example.test';
const MAIL: Record<Who, string> = { ana: 'ana@example.test', carol: 'carol@example.test' };
function gmailTurns(): TurnFixture {
  const mail = (key: string, n: number, thread: string | null, sender: string, to: string[], labels: string[]) =>
    seedRecord(db, 'gmail', key, {
      accountKey: ME_MAIL,
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.timestamp = at(n) * 1000;
        p.threadId = thread;
        p.labels = labels;
        p.participants = [
          { role: 'sender', kind: 'email', value: sender },
          ...to.map((value) => ({ role: 'to' as const, kind: 'email' as const, value })),
        ];
      },
    }).id;
  return {
    incoming: (key, n, chat, from = 'ana') =>
      mail(key, n, `t-${chat}`, MAIL[from], chat === 'direct' ? [ME_MAIL] : [ME_MAIL, 'other@example.test'], ['INBOX']),
    reply: (key, n, chat) => mail(key, n, `t-${chat}`, ME_MAIL, [MAIL.ana], ['SENT']),
    contact: (who) => contactOf('email', MAIL[who]),
  };
}
const WA = {
  ana: { jid: '14155552671@s.whatsapp.net', kind: 'phone' as const, value: '+14155552671', name: 'Ana' },
  carol: { jid: '14155552672@s.whatsapp.net', kind: 'phone' as const, value: '+14155552672', name: 'Carol' },
};
const WA_ME = { jid: '14155552699@s.whatsapp.net', kind: 'phone' as const, value: '+14155552699', name: null };
function whatsappTurns(): TurnFixture {
  const message = (key: string, n: number, chat: Chat, from: Who | 'me') =>
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        const chatKey = chat === 'direct' ? WA.ana.jid : '120363000000000001@g.us';
        p.timestamp = at(n) * 1000;
        p.chatKey = chatKey;
        p.nativeKey = JSON.stringify([chatKey, key]);
        p.chat =
          chat === 'direct'
            ? { kind: 'direct', name: 'Ana', members: [WA.ana] }
            : { kind: 'group', name: 'Team', members: [WA.ana, WA.carol] };
        p.direction = from === 'me' ? 'outgoing' : 'incoming';
        p.participants =
          from === 'me'
            ? [
                { role: 'sender', self: true, party: WA_ME },
                { role: 'to', self: false, party: WA.ana },
              ]
            : [
                { role: 'sender', self: false, party: WA[from] },
                { role: 'to', self: true, party: WA_ME },
              ];
      },
    }).id;
  return {
    incoming: (key, n, chat, from = 'ana') => message(key, n, chat, from),
    reply: (key, n, chat) => message(key, n, chat, 'me'),
    contact: (who) => contactOf('phone', WA[who].value),
  };
}
function slackTurns(): TurnFixture {
  const h = slackHarness([catalogEntry('D1', 'im'), catalogEntry('G1', 'mpim')], db);
  const people = { ana: party('U1ANA'), carol: party('U3CAROL') };
  const send = (n: number, chat: Chat, from: ReturnType<typeof party>) => {
    const conversation = chat === 'direct' ? 'D1' : 'G1',
      ts = slackTs(at(n));
    h.send([
      slackMessage({
        conversation,
        kind: chat === 'direct' ? 'im' : 'mpim',
        ts,
        from,
        to: chat === 'direct' ? [ME, people.ana] : [ME, people.ana, people.carol],
      }),
    ]);
    return h.record(`message:${conversation}:${ts}`).id;
  };
  return {
    incoming: (_key, n, chat, from = 'ana') => send(n, chat, people[from]),
    reply: (_key, n, chat) => send(n, chat, ME),
    contact: (who) => contactOf('handle', `slack:t0fixture:${people[who].userId.toLowerCase()}`),
  };
}
const TURNS = { gmail: gmailTurns, whatsapp: whatsappTurns, slack: slackTurns } as const;

describe.each(['gmail', 'whatsapp', 'slack'] as const)(
  'Needs your attention holds messages that wait on %s',
  (source) => {
    let f: TurnFixture;
    beforeEach(() => {
      f = TURNS[source]();
    });
    const none: Sections = { attention: [], 'caught-up': [], muted: [] };

    it('a reply from another device: the message waits until a check holds the outgoing message', async () => {
      const first = f.incoming('m1', 10, 'direct');
      await drain();
      setContactAttention(db, f.contact('ana'), 'always', 1);
      expect(sections(source)).toEqual({ ...none, attention: [first] });
      expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
    });

    it('a reply clears the conversation into Caught up', async () => {
      const first = f.incoming('m1', 10, 'direct');
      await drain();
      setContactAttention(db, f.contact('ana'), 'always', 1);
      f.reply('r1', 20, 'direct');
      await drain();
      expect(sections(source)).toEqual({ ...none, 'caught-up': [first] });
      expect(counts(source)).toMatchObject({ count: 0, caughtUp: 1, muted: 0 });
    });

    it('a new message brings it back, and only the new message waits', async () => {
      const first = f.incoming('m1', 10, 'direct');
      await drain();
      setContactAttention(db, f.contact('ana'), 'always', 1);
      f.reply('r1', 20, 'direct');
      const next = f.incoming('m2', 30, 'direct');
      await drain();
      expect(sections(source)).toEqual({ ...none, attention: [next], 'caught-up': [first] });
      expect(counts(source)).toMatchObject({ count: 1, caughtUp: 1, muted: 0 });
    });

    it('a direct message from a known sender that inherits By priority stays in For your information', async () => {
      const direct = f.incoming('m1', 10, 'direct');
      await drain();
      expect(recordAttention(db, source, direct)?.reasons).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'sender', level: 'priorities' })]),
      );
      expect(sections(source)).toEqual({ ...none, 'caught-up': [direct] });
    });

    it('a later held message that is not outgoing does not answer', async () => {
      const first = f.incoming('m1', 10, 'group');
      await drain();
      setContactAttention(db, f.contact('ana'), 'always', 1);
      // Carol's later message in the same conversation is incoming: it is not the user's reply.
      const other = f.incoming('m2', 20, 'group', 'carol');
      await drain();
      expect(sections(source)).toEqual({ ...none, attention: [first], 'caught-up': [other] });
      expect(counts(source)).toMatchObject({ count: 1, caughtUp: 1, muted: 0 });
    });

    it('By priority only: a group message is in Caught up, not in Needs your attention or Muted', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      await drain();
      expect(sections(source)).toEqual({ ...none, 'caught-up': [group] });
      expect(counts(source)).toMatchObject({ count: 0, caughtUp: 1, muted: 0 });
    });

    it('an Always sender in a group conversation waits whatever the Group setting is, unless a Never applies', async () => {
      const group = f.incoming('m1', 10, 'group');
      await drain();
      setContactAttention(db, f.contact('ana'), 'always', 1);
      expect(sections(source)).toEqual({ ...none, attention: [group] });
      setMessageAttention(db, 'group', 'all', 'always');
      expect(sections(source)).toEqual({ ...none, attention: [group] });
      setMessageAttention(db, 'group', 'all', 'never');
      expect(sections(source)).toEqual({ ...none, muted: [group] });
    });

    it('Never still wins: a waiting message with an effective Never is in Muted by rule only', async () => {
      const direct = f.incoming('m1', 10, 'direct');
      await drain();
      const ana = f.contact('ana');
      setContactAttention(db, ana, 'always', 1);
      expect(sections(source)).toEqual({ ...none, attention: [direct] });
      setContactAttention(db, ana, 'never', 2);
      expect(sections(source)).toEqual({ ...none, muted: [direct] });
      setContactAttention(db, ana, 'always', 3);
      setConversationAttention(db, inboxConversationOfRecord(db, direct)!, 'never', 4);
      expect(sections(source)).toEqual({ ...none, muted: [direct] });
      setConversationAttention(db, inboxConversationOfRecord(db, direct)!, null, 5);
      setMessageAttention(db, 'direct', 'all', 'never');
      expect(sections(source)).toEqual({ ...none, muted: [direct] });
      expect(counts(source)).toMatchObject({ count: 0, caughtUp: 0, muted: 1 });
    });
  },
);

/** A stored answer for `recordId` and a new priority in `quadrant`, with matching on unless `matching` is false. */
function storeMatch(recordId: string, quadrant: PriorityQuadrant = 1, probability = 0.8, matching = true): Priority {
  setPriorityMatchingOn(db, matching);
  const priority = addPriority(db, quadrant, `Priority in quadrant ${quadrant}`, 1);
  writePriorityAnswers(
    db,
    [{ recordId, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability }],
    2,
  );
  return priority;
}

/*
 * add-inbox-priorities D6: the priority path. A stored match with an active priority, while matching is on, makes an
 * incoming featured message wait; a later reply does not clear it; a Done mark that covers a message that would wait
 * puts it in no section.
 */
describe.each(['gmail', 'whatsapp', 'slack'] as const)(
  'Needs your attention holds messages that wait by the priority path on %s',
  (source) => {
    let f: TurnFixture;
    beforeEach(() => {
      f = TURNS[source]();
    });
    const none: Sections = { attention: [], 'caught-up': [], muted: [] };

    it('A priority match makes a By priority message wait', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      await drain();
      expect(sections(source)).toEqual({ ...none, 'caught-up': [group] });
      const priority = storeMatch(group, 1);
      expect(sections(source)).toEqual({ ...none, attention: [group] });
      expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
      expect(recordAttention(db, source, group)).toMatchObject({
        bucket: 'attention',
        deciding: { kind: 'priority', reason: { type: 'priority', priorityId: priority.id } },
        priorities: [{ id: priority.id, text: priority.text, today: false, active: true }],
      });
    });

    it('A reply does not clear a priority row', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      await drain();
      storeMatch(group, 1);
      f.reply('r1', 20, 'group');
      await drain();
      expect(sections(source)).toEqual({ ...none, attention: [group] });
      expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
      // An Always sender that the user answered still waits by its match, and the match decides.
      setContactAttention(db, f.contact('carol'), 'always', 3);
      expect(sections(source)).toEqual({ ...none, attention: [group] });
      expect(recordAttention(db, source, group)?.deciding).toMatchObject({ kind: 'priority' });
      // Only Done clears it.
      setConversationDone(db, inboxConversationOfRecord(db, group)!, timeOf(source, group), 4);
      expect(sections(source)).toEqual(none);
    });

    it('A match with a priority that is not active', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      await drain();
      const neither = storeMatch(group, 4);
      expect(sections(source)).toEqual({ ...none, 'caught-up': [group] });
      expect(counts(source)).toMatchObject({ count: 0, caughtUp: 1, muted: 0 });
      expect(recordAttention(db, source, group)).toMatchObject({
        bucket: 'caught-up',
        priorities: [{ id: neither.id, today: false, active: false }],
      });
      // A Today mark makes it active: the message waits.
      setPriorityToday(db, neither.id, true, 3);
      expect(sections(source)).toEqual({ ...none, attention: [group] });
      expect(recordAttention(db, source, group)?.priorities).toEqual([
        { id: neither.id, text: neither.text, today: true, active: true },
      ]);
    });

    it('a match below the threshold is not a match', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      await drain();
      storeMatch(group, 1, 0.49);
      expect(sections(source)).toEqual({ ...none, 'caught-up': [group] });
      expect(recordAttention(db, source, group)?.priorities).toEqual([]);
    });

    it('Matching is off', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      const direct = f.incoming('m2', 20, 'direct');
      await drain();
      setContactAttention(db, f.contact('ana'), 'always', 1);
      storeMatch(group, 1, 0.9, false);
      // Only the Always path decides, as before.
      expect(sections(source)).toEqual({ ...none, attention: [direct], 'caught-up': [group] });
      expect(counts(source)).toMatchObject({ count: 1, caughtUp: 1, muted: 0 });
      expect(recordAttention(db, source, group)).toMatchObject({ bucket: 'caught-up', priorities: [] });
      setPriorityMatchingOn(db, true);
      expect(sections(source)).toEqual({ ...none, attention: [direct, group].sort() });
    });

    it('a Never sender with a stored match is in Muted by rule', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      await drain();
      storeMatch(group, 1);
      setContactAttention(db, f.contact('carol'), 'never', 3);
      expect(sections(source)).toEqual({ ...none, muted: [group] });
      expect(counts(source)).toMatchObject({ count: 0, caughtUp: 0, muted: 1 });
      expect(recordAttention(db, source, group)?.bucket).toBe('muted');
    });

    it('a done message with a match is in no section, and the second count is unchanged', async () => {
      const group = f.incoming('m1', 10, 'group', 'carol');
      const other = f.incoming('m2', 5, 'direct', 'carol');
      await drain();
      setMessageAttention(db, 'direct', 'all', 'priorities');
      storeMatch(group, 1);
      expect(sections(source)).toEqual({ ...none, attention: [group], 'caught-up': [other] });
      const before = counts(source);
      expect(before).toMatchObject({ count: 1, caughtUp: 1, muted: 0 });
      setConversationDone(db, inboxConversationOfRecord(db, group)!, timeOf(source, group), 3);
      expect(sections(source)).toEqual({ ...none, 'caught-up': [other] });
      expect(sections(source, accountOf(source), true).attention).toEqual([]);
      expect(counts(source)).toMatchObject({ count: 0, caughtUp: before.caughtUp, muted: 0 });
      expect(recordAttention(db, source, group)).toMatchObject({ bucket: 'done', deciding: { kind: 'done' } });
      expect(
        listInboxConversations(db, { source, mode: 'prioritized', bucket: 'caught-up', limit: 50 }).messageCount,
      ).toBe(1);
      expect(listInboxFeed(db, { limit: 50, mode: 'prioritized', bucket: 'caught-up' }).rows.map((r) => r.id)).toEqual([
        other,
      ]);
    });
  },
);

it('a later outgoing Slack system message is not a reply: the Sent tab does not list it and the message still waits', async () => {
  const f = slackTurns();
  const first = f.incoming('m1', 10, 'direct');
  await drain();
  setContactAttention(db, f.contact('ana'), 'always', 1);
  const system = f.reply('r1', 20, 'direct');
  await drain();
  db.prepare('UPDATE slack_messages SET system=1 WHERE record_id=?').run(system);
  expect(listInboxSent(db, { choice: { kind: 'all' } }).rows.map((r) => r.recordId)).not.toContain(system);
  expect(sections('slack')).toEqual({ attention: [first], 'caught-up': [], muted: [] });
  expect(counts('slack')).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
  // The same row as an ordinary outgoing message answers the conversation.
  db.prepare('UPDATE slack_messages SET system=0 WHERE record_id=?').run(system);
  expect(sections('slack')).toEqual({ attention: [], 'caught-up': [first], muted: [] });
});

describe('waiting edge cases (Review focus)', () => {
  const none: Sections = { attention: [], 'caught-up': [], muted: [] };
  const lone = (key: string, n: number, sender: string, labels = ['INBOX'], to = [ME_MAIL]) =>
    seedRecord(db, 'gmail', key, {
      accountKey: ME_MAIL,
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.timestamp = at(n) * 1000;
        p.threadId = null;
        p.labels = labels;
        p.participants = [
          { role: 'sender', kind: 'email', value: sender },
          ...to.map((value) => ({ role: 'to' as const, kind: 'email' as const, value })),
        ];
      },
    }).id;

  it.each([null, ''])(
    'a message with an empty native conversation value (%o) is its own conversation and waits until Done',
    async (thread) => {
      const message = lone('lone', 10, MAIL.ana);
      // A later sent message with no thread is another conversation: it answers nothing.
      const sent = lone('sent', 20, ME_MAIL, ['SENT'], [MAIL.ana]);
      await drain();
      setContactAttention(db, contactOf('email', MAIL.ana), 'always', 1);
      // The stored native value itself, so both NULL and '' reach the turn test.
      db.prepare('UPDATE gmail_messages SET thread_id=? WHERE record_id IN (?,?)').run(thread, message, sent);
      expect(db.prepare('SELECT DISTINCT thread_id FROM gmail_messages').pluck().all()).toEqual([thread]);
      expect(sections('gmail')).toEqual({ ...none, attention: [message] });
      const ref = inboxConversationOfRecord(db, message)!;
      expect(ref.identity.kind).toBe('record');
      setConversationDone(db, ref, at(10) * 1000, 1);
      expect(db.prepare('SELECT identity_kind FROM inbox_conversation_done').pluck().all()).toEqual(['record']);
      // Done covers a message that would wait: it is in no section (add-inbox-priorities D6).
      expect(sections('gmail')).toEqual(none);
    },
  );

  it('a message the user sent to their own address is in Caught up and never waits', async () => {
    const own = lone('own', 10, ME_MAIL, ['INBOX', 'SENT']);
    await drain();
    expect(sections('gmail')).toEqual({ ...none, 'caught-up': [own] });
    expect(counts('gmail')).toMatchObject({ count: 0, caughtUp: 1, muted: 0 });
  });

  it('a sent message at the same time is not later, so it does not answer; a Done mark at that time covers', async () => {
    const f = gmailTurns();
    const first = f.incoming('m1', 10, 'direct');
    f.reply('r1', 10, 'direct');
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    expect(sections('gmail')).toEqual({ ...none, attention: [first] });
    setConversationDone(db, inboxConversationOfRecord(db, first)!, at(10) * 1000, 1);
    expect(sections('gmail')).toEqual(none);
  });

  it('a message with a null time is in exactly one section and does not break a page', async () => {
    const timed = lone('timed', 10, MAIL.ana);
    const untimed = lone('untimed', 20, MAIL.ana);
    await drain();
    setContactAttention(db, contactOf('email', MAIL.ana), 'always', 1);
    db.prepare('UPDATE gmail_messages SET timestamp=NULL WHERE record_id=?').run(untimed);
    const all = sections('gmail');
    for (const id of [timed, untimed]) expect(SECTIONS.filter((s) => all[s].includes(id))).toHaveLength(1);
    // No reply and no Done: both wait.
    expect(all).toEqual({ ...none, attention: [timed, untimed].sort() });
    const paged: string[] = [];
    let cursor: string | undefined;
    for (let n = 0; n < 5; n++) {
      const page = listInboxSource(db, {
        source: 'gmail',
        accountId: accountOf('gmail'),
        mode: 'prioritized',
        bucket: 'attention',
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      paged.push(...page.rows.map((row) => row.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(paged.sort()).toEqual([timed, untimed].sort());
    expect(counts('gmail')).toMatchObject({ count: 2, caughtUp: 0, muted: 0 });
  });

  it('Unread composition: each of the three sections applies the unread rule before grouping', async () => {
    const f = gmailTurns();
    const waitingUnread = f.incoming('w-unread', 10, 'direct');
    const waitingRead = f.incoming('w-read', 11, 'direct');
    const caughtUnread = f.incoming('c-unread', 12, 'group', 'carol');
    const caughtRead = f.incoming('c-read', 13, 'group', 'carol');
    // Cc only: Cc is Never by default.
    const cc = (key: string, n: number) =>
      seedRecord(db, 'gmail', key, {
        accountKey: ME_MAIL,
        edit: (p) => {
          if (p.source !== 'gmail') return;
          p.timestamp = at(n) * 1000;
          p.threadId = 't-cc';
          p.participants = [
            { role: 'sender', kind: 'email', value: MAIL.carol },
            { role: 'to', kind: 'email', value: 'other@example.test' },
            { role: 'cc', kind: 'email', value: ME_MAIL },
          ];
        },
      }).id;
    const mutedUnread = cc('m-unread', 14);
    const mutedRead = cc('m-read', 15);
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    db.prepare('UPDATE gmail_messages SET provider_unread=1 WHERE record_id IN (?,?,?)').run(
      waitingUnread,
      caughtUnread,
      mutedUnread,
    );
    expect(sections('gmail')).toEqual({
      attention: [waitingUnread, waitingRead].sort(),
      'caught-up': [caughtUnread, caughtRead].sort(),
      muted: [mutedUnread, mutedRead].sort(),
    });
    expect(sections('gmail', undefined, true)).toEqual({
      attention: [waitingUnread],
      'caught-up': [caughtUnread],
      muted: [mutedUnread],
    });
    expect(counts('gmail', true)).toMatchObject({ count: 1, caughtUp: 1, muted: 1 });
    expect(counts('gmail')).toMatchObject({ count: 2, caughtUp: 2, muted: 2 });
    // Unread filtering happens before grouping: the Caught up conversation counts only its unread message.
    const grouped = (unread: boolean) =>
      listInboxConversations(db, {
        source: 'gmail',
        accountId: accountOf('gmail'),
        mode: 'prioritized',
        bucket: 'caught-up',
        unread,
        limit: 50,
      });
    expect(grouped(false)).toMatchObject({ conversationCount: 1, messageCount: 2 });
    expect(grouped(false).rows).toMatchObject([{ messageCount: 2, targetId: caughtRead }]);
    expect(grouped(true)).toMatchObject({ conversationCount: 1, messageCount: 1 });
    expect(grouped(true).rows).toMatchObject([{ messageCount: 1, targetId: caughtUnread }]);
    // Reading changes the unread count without a provider write and keeps the section.
    setRecordRead(db, waitingUnread, true, at(20) * 1000 + 1);
    expect(sections('gmail', undefined, true).attention).toEqual([]);
    expect(sections('gmail').attention).toEqual([waitingUnread, waitingRead].sort());
  });
});

/** The record's unread state by the list rule, whatever its section. */
const isRecordUnread = (source: InboxSource, id: string): boolean =>
  db
    .prepare(
      `SELECT 1 FROM ${INBOX_TABLE[source]} m WHERE m.record_id=@id AND ${listWhere(source, { unread: true, where: '1' })}`,
    )
    .get({ ...readStateParams(accountOf(source)), id }) !== undefined;
const timeOf = (source: InboxSource, id: string): number =>
  db.prepare(`SELECT timestamp FROM ${INBOX_TABLE[source]} WHERE record_id=?`).pluck().get(id) as number;

describe.each(['gmail', 'whatsapp', 'slack'] as const)('Done marks and the three counts on %s', (source) => {
  let f: TurnFixture;
  beforeEach(() => {
    f = TURNS[source]();
  });
  const none: Sections = { attention: [], 'caught-up': [], muted: [] };

  it('Done without a reply takes the conversation out of every section and keeps its unread state', async () => {
    const first = f.incoming('m1', 10, 'direct');
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    const unreadBefore = isRecordUnread(source, first);
    expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
    // The row showed `first`: the mark covers it by its order value.
    expect(setConversationDone(db, inboxConversationOfRecord(db, first)!, timeOf(source, first), 2)).toBeNull();
    // The covered message would wait: it is in no section, and the second section's count is unchanged (D6).
    expect(sections(source)).toEqual(none);
    expect(counts(source)).toMatchObject({ count: 0, caughtUp: 0, muted: 0 });
    expect(recordAttention(db, source, first)?.bucket).toBe('done');
    expect(isRecordUnread(source, first)).toBe(unreadBefore);
    // Undo sends back the value Done replaced.
    setConversationDone(db, inboxConversationOfRecord(db, first)!, null, 3);
    expect(sections(source)).toEqual({ ...none, attention: [first] });
    expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
  });

  it('a message after Done waits, and only the new message waits', async () => {
    const first = f.incoming('m1', 10, 'direct');
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    setConversationDone(db, inboxConversationOfRecord(db, first)!, timeOf(source, first), 2);
    const next = f.incoming('m2', 20, 'direct');
    await drain();
    expect(sections(source)).toEqual({ ...none, attention: [next] });
    expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
  });

  it('a message that arrives before the click still waits; one held later with an older time is covered', async () => {
    const shown = f.incoming('m1', 10, 'direct');
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    const through = timeOf(source, shown);
    // Arrives after the row was drawn, before Done.
    const arrived = f.incoming('m2', 20, 'direct');
    await drain();
    setConversationDone(db, inboxConversationOfRecord(db, shown)!, through, 2);
    expect(sections(source)).toEqual({ ...none, attention: [arrived] });
    // Held after the mark, but its time is not later than the mark: covered.
    const late = f.incoming('m0', 5, 'direct');
    await drain();
    expect(sections(source)).toEqual({ ...none, attention: [arrived] });
    expect(recordAttention(db, source, late)?.bucket).toBe('done');
    expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
  });

  it('answered and waiting messages in one conversation: one row in each section with its own count', async () => {
    const answered = Array.from({ length: 10 }, (_, i) => f.incoming(`a${i}`, 10 + i, 'direct'));
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    f.reply('r1', 30, 'direct');
    const waiting = f.incoming('w1', 40, 'direct');
    await drain();
    const accountId = accountOf(source);
    const attention = listInboxConversations(db, {
      source,
      accountId,
      mode: 'prioritized',
      bucket: 'attention',
      limit: 50,
    });
    expect(attention).toMatchObject({ conversationCount: 1, messageCount: 1 });
    expect(attention.rows).toMatchObject([{ messageCount: 1, targetId: waiting }]);
    const caught = listInboxConversations(db, {
      source,
      accountId,
      mode: 'prioritized',
      bucket: 'caught-up',
      limit: 50,
    });
    expect(caught).toMatchObject({ conversationCount: 1, messageCount: 10 });
    expect(caught.rows).toMatchObject([{ messageCount: 10, targetId: answered.at(-1) }]);
    expect(counts(source)).toMatchObject({ count: 1, caughtUp: 10, muted: 0 });
  });

  it('reading does not clear: the unread count changes and the message stays in Needs your attention', async () => {
    const first = f.incoming('m1', 10, 'direct');
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    setRecordRead(db, first, false, at(20) * 1000 + 2);
    expect(sections(source, accountOf(source), true).attention).toEqual([first]);
    expect(counts(source, true)).toMatchObject({ count: 1 });
    setRecordRead(db, first, true, at(20) * 1000 + 3);
    expect(sections(source, accountOf(source), true).attention).toEqual([]);
    expect(counts(source, true)).toMatchObject({ count: 0, caughtUp: 0 });
    expect(sections(source)).toEqual({ ...none, attention: [first] });
    expect(counts(source)).toMatchObject({ count: 1, caughtUp: 0, muted: 0 });
  });

  it('a Done mark moves the attention generation, and a cursor from before it is refused', async () => {
    const first = f.incoming('m1', 10, 'direct');
    f.incoming('m2', 20, 'direct');
    await drain();
    setContactAttention(db, f.contact('ana'), 'always', 1);
    const accountId = accountOf(source);
    const request = { source, accountId, mode: 'prioritized' as const, bucket: 'attention' as const, limit: 1 };
    const page = listInboxSource(db, request);
    expect(page.nextCursor).not.toBeNull();
    const before = attentionGeneration(db, { source, accountId, bucket: 'attention' });
    const countsBefore = counts(source);
    // Done during a read: the read returns the generation it describes; the next read describes the mark.
    setConversationDone(db, inboxConversationOfRecord(db, first)!, timeOf(source, first), 2);
    expect(attentionGeneration(db, { source, accountId, bucket: 'attention' })).not.toBe(before);
    expect(counts(source).generation).not.toBe(countsBefore.generation);
    expect(() => listInboxSource(db, { ...request, cursor: page.nextCursor! })).toThrow();
  });
});
