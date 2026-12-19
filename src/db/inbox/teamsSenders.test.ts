/**
 * A Teams sender as a Contact on the shared owners (unify-teams-shared-surfaces, design 10): the shared Contact
 * projection gives a Teams message its sender by the member's verified email, so Prioritized, the attention reasons and
 * the Inbox People filters read Teams through `source_participant_identifiers` as they read Slack.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { commitTeamsPage, teamsRecordId, teamsTestMessage } from '../testing/teams';
import { setDefaultLevels } from '../contacts/contactGroups';
import { createContact } from '../contacts/contactShares';
import { setContactAttention } from '../contacts/contactProfiles';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../contacts/contactProjection';
import { ensureProjectionTarget, projectionStatus } from '../source/sourceProjection';
import { openAt } from '../testing/openAt';
import {
  fillTeams126,
  IMESSAGE_ACCOUNT_ID,
  OUTLOOK_ACCOUNT_ID,
  SLACK_ACCOUNT_ID,
  WHATSAPP_ACCOUNT_ID,
} from '../testing/teams126Fixture';
import { setChatFavorite } from '../chat/chatLocalState';
import { recordAttention } from './inboxAttention';
import { listInboxConversations } from './inboxConversations';
import type { InboxConversationScope } from '../../shared/web/inboxConversations';

let db: Db;
const KEY = 'tenant:ada@contoso.test';
const NOW = 1_800_000_000_000;
const AVERY = 'avery@example.org';
let avery: string;

beforeEach(() => {
  db = open(':memory:');
  // Unknown senders at Never, so only a resolved sender can lift a message.
  setDefaultLevels(db, { unknown: 'quiet' }, 0);
  avery = createContact(db, { name: 'Avery', identities: [{ kind: 'email', value: AVERY, placement: 'move' }] }, 1);
  setContactAttention(db, avery, 'always', 2);
});
afterEach(() => db.close());

/** The normal projection step, run until the Contact target is current. */
async function drain(): Promise<void> {
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
  }
}
const conversations = (scope: InboxConversationScope) =>
  listInboxConversations(db, { limit: 25, ...scope }, NOW).rows.map((row) => row.conversation.identity.id);
const attention = (conversation: string, message: string) =>
  recordAttention(db, 'teams', teamsRecordId(db, KEY, conversation, message), NOW)!;

/** A direct conversation with one member, verified or not, and one incoming message of that member. */
function direct(conversation: string, member: string, verifiedEmail?: string, at = NOW - 1000): void {
  commitTeamsPage(db, KEY, {
    conversations: [
      {
        id: conversation,
        kind: 'direct',
        name: conversation,
        members: [{ id: member, name: 'Avery', ...(verifiedEmail ? { verifiedEmail } : {}) }],
      },
    ],
    messages: [teamsTestMessage(conversation, `${conversation}-1`, at, { author: member, own: false })],
  });
}

// Value: protects=a Teams sender's Contact level reaches Prioritized; fails_when=every Teams sender falls to the Unknown
// default; why_new=Teams lost Contact resolution in the move to the shared model; seam=none
it('resolves a verified Teams sender to its Contact level, and an unverified one to the Unknown default', async () => {
  direct('dm', 'avery', AVERY);
  direct('other', 'stranger', undefined, NOW - 2000);
  await drain();
  expect(attention('dm', 'dm-1')).toMatchObject({
    bucket: 'attention',
    reasons: expect.arrayContaining([expect.objectContaining({ type: 'sender', level: 'always' })]),
  });
  expect(attention('other', 'other-1')).toMatchObject({
    bucket: 'muted',
    sender: null,
    reasons: expect.arrayContaining([
      expect.objectContaining({ type: 'sender', level: 'never', source: { kind: 'unknown' } }),
    ]),
  });
  expect(conversations({ mode: 'prioritized', bucket: 'attention' })).toEqual(['dm']);
});

// Value: protects=the Inbox People filters find Teams conversations; fails_when=a Contact or Favorite filter finds no
// Teams conversation or finds another person's; why_new=Teams lost Contact resolution; seam=none
it('lists the Teams conversations of a Contact, and of a Favorite only while it is one', async () => {
  direct('dm', 'avery', AVERY);
  direct('other', 'stranger', undefined, NOW - 2000);
  await drain();
  expect(conversations({ contactId: avery })).toEqual(['dm']);
  expect(conversations({ favorites: true })).toEqual([]);
  setChatFavorite(db, { kind: 'contact', contactId: avery }, true, NOW);
  expect(conversations({ favorites: true })).toEqual(['dm']);
});

// Value: protects=the People filter finds a Teams conversation of a verified member who sent nothing, as Slack finds a
// direct message by its members; fails_when=only the sender is a party, or a channel member becomes a party;
// why_new=the earlier Teams People filter matched verified members; seam=none
it('lists a direct Teams conversation of a verified member who sent nothing, and no channel by its members', async () => {
  commitTeamsPage(db, KEY, {
    conversations: [
      {
        id: 'dm',
        kind: 'direct',
        name: 'dm',
        members: [
          { id: 'avery', name: 'Avery', verifiedEmail: AVERY },
          { id: 'me', name: 'Ada', verifiedEmail: 'ada@contoso.test' },
        ],
      },
      {
        id: 'channel',
        kind: 'channel',
        teamId: 'team',
        name: 'General',
        members: [{ id: 'avery', name: 'Avery', verifiedEmail: AVERY }],
      },
    ],
    // The only incoming messages come from an author that is no verified member.
    messages: [
      teamsTestMessage('dm', 'dm-1', NOW - 1000, { author: 'bot', own: false }),
      teamsTestMessage('channel', 'channel-1', NOW - 2000, { author: 'bot', own: false, mentionsSelf: true }),
    ],
  });
  await drain();
  expect(conversations({})).toEqual(['dm', 'channel']);
  expect(conversations({ contactId: avery })).toEqual(['dm']);
  expect(
    db
      .prepare('SELECT role,value,self FROM source_participant_identifiers WHERE record_id=? ORDER BY ordinal')
      .all(teamsRecordId(db, KEY, 'dm', 'dm-1')),
  ).toEqual([
    { role: 'to', value: 'ada@contoso.test', self: 1 },
    { role: 'to', value: AVERY, self: 0 },
  ]);
});

// Value: protects=a member verified after the messages of others still finds the chat; fails_when=only the messages of
// the verified member are projected again; why_new=verified members are parties of every message in a chat; seam=none
it('finds a chat again when a member who sent nothing is verified later', async () => {
  const group = (members: Array<{ id: string; name: string; verifiedEmail?: string }>) =>
    commitTeamsPage(db, KEY, {
      conversations: [{ id: 'group', kind: 'group', name: 'group', members }],
      messages: [teamsTestMessage('group', 'group-1', NOW - 1000, { author: 'sam', own: false })],
    });
  group([{ id: 'avery', name: 'Avery' }]);
  await drain();
  expect(conversations({ contactId: avery })).toEqual([]);
  group([{ id: 'avery', name: 'Avery', verifiedEmail: AVERY }]);
  await drain();
  expect(conversations({ contactId: avery })).toEqual(['group']);
});

// Value: protects=the reasons name a Teams message's sender; fails_when=the sender is missing from the reasons;
// why_new=Teams lost Contact resolution; seam=none
it('names the Contact as the sender in the attention reasons', async () => {
  direct('dm', 'avery', AVERY);
  await drain();
  expect(attention('dm', 'dm-1')).toMatchObject({
    sender: { contactIds: [avery], name: 'Avery' },
    incomplete: false,
  });
});

// Value: protects=a verified email that arrives after the message still resolves it; fails_when=the held message keeps
// the Unknown default after its author is verified; why_new=Teams verifies members after their messages; seam=none
it('resolves a held message again when its author is verified later', async () => {
  direct('dm', 'avery');
  await drain();
  expect(attention('dm', 'dm-1')).toMatchObject({ bucket: 'muted', sender: null });
  commitTeamsPage(db, KEY, {
    conversations: [
      { id: 'dm', kind: 'direct', name: 'dm', members: [{ id: 'avery', name: 'Avery', verifiedEmail: AVERY }] },
    ],
    messages: [],
  });
  await drain();
  expect(attention('dm', 'dm-1')).toMatchObject({
    bucket: 'attention',
    sender: { contactIds: [avery], name: 'Avery' },
    reasons: expect.arrayContaining([expect.objectContaining({ type: 'sender', level: 'always' })]),
  });
  expect(conversations({ contactId: avery })).toEqual(['dm']);
});

// Value: protects=the user's own Teams message is never a Contact's; fails_when=an own message has no self sender or is
// attributed to a Contact; why_new=Teams lost Contact resolution; seam=none
it('keeps the user’s own message as self, never a Contact', async () => {
  commitTeamsPage(db, KEY, {
    conversations: [
      { id: 'dm', kind: 'direct', name: 'dm', members: [{ id: 'me', name: 'Ada', verifiedEmail: 'ada@contoso.test' }] },
    ],
    messages: [teamsTestMessage('dm', 'mine', NOW - 1000, { author: 'me', own: true })],
  });
  await drain();
  const id = teamsRecordId(db, KEY, 'dm', 'mine');
  expect(
    db
      .prepare(
        'SELECT role,kind,self,identity_kind identityKind FROM source_participant_identifiers WHERE record_id=? ORDER BY ordinal',
      )
      .all(id),
  ).toEqual([{ role: 'sender', kind: 'email', self: 1, identityKind: null }]);
  expect(recordAttention(db, 'teams', id, NOW)?.sender).toBeNull();
  expect(conversations({ contactId: avery })).toEqual([]);
});

// Value: protects=a profile upgraded from schema 126 gets its held Teams senders through the projection work that
// migration 127 queues for the Teams records, and no other source is projected again; fails_when=Teams records keep no
// sender after the upgrade, or a Contact recipe change resets every account's projection progress; why_new=review D5;
// seam=migration 127's projection queue
it('gives the Teams records of a profile upgraded from 126 their senders and walks no other source again', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'brief-teams-senders-'));
  try {
    const path = join(directory, 'brief.db');
    const old = openAt(path, 126);
    fillTeams126(old);
    // The recipe of a released profile at 126.
    ensureProjectionTarget(old, CONTACT_TARGET, 'consolidated-identities-v4-name-suggestions');
    const progress = old.prepare(
      'INSERT INTO contact_projection_progress(account_id,connection_generation,after_record_id,enumerated,last_success_at) VALUES(?,4,?,1,5)',
    );
    for (const account of [OUTLOOK_ACCOUNT_ID, SLACK_ACCOUNT_ID, WHATSAPP_ACCOUNT_ID, IMESSAGE_ACCOUNT_ID])
      progress.run(account, `${account}-last`);
    const others = () =>
      db
        .prepare('SELECT * FROM contact_projection_progress WHERE account_id IN (?,?,?,?) ORDER BY account_id')
        .all(OUTLOOK_ACCOUNT_ID, SLACK_ACCOUNT_ID, WHATSAPP_ACCOUNT_ID, IMESSAGE_ACCOUNT_ID);
    const generation = () =>
      db.prepare('SELECT index_generation FROM source_projection_targets WHERE id=?').pluck().get(CONTACT_TARGET);
    old.close();
    db.close();
    db = open(path);
    const before = { others: others(), generation: generation() };
    expect(before.others).toHaveLength(4);
    await drain();
    // The Teams records got their parties: the sender of an incoming message and of an own message.
    const senders = db
      .prepare(
        `SELECT m.message,p.value,p.self FROM source_participant_identifiers p JOIN teams_messages m ON m.record_id=p.record_id
         WHERE p.role='sender' AND m.message IN ('d1','d2') ORDER BY m.message`,
      )
      .all();
    expect(senders).toEqual([
      { message: 'd1', value: 'ana@contoso.test', self: 0 },
      { message: 'd2', value: 'ana@contoso.test', self: 1 },
    ]);
    // No other source was walked again, and the Contact target was not rebuilt.
    expect(others()).toEqual(before.others);
    expect(generation()).toBe(before.generation);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
