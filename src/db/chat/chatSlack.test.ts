import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { catalogEntry, ME, party, slackHarness, slackMessage, TEAM, type SlackPayload } from '../testing/slack';
import { chatConversation, readChatHistory } from './chatConversations';
import { listChatFavorites } from './chatFavorites';
import { setChatFavorite } from './chatLocalState';
import { activateSlack } from '../slack/slackAccounts';
import { upsertSlackCatalog } from '../slack/slackConversations';
import { putSourceRecord } from '../source/sourceRecords';
import { slackRepository } from '../slack/slack';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { createChatWithFirstTurn } from '../ask/chats';
import { seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
const now = 1700000001000;
const profile = (id: string, over: Partial<Extract<SlackPayload, { type: 'profile' }>> = {}): SlackPayload => ({
  source: 'slack',
  type: 'profile',
  nativeKey: `profile:${id}`,
  teamId: TEAM,
  userId: id,
  handle: `slack:${TEAM}:${id}`,
  realName: null,
  displayName: null,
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
  bodyStatus: 'ok',
  ...over,
});
it('resolves local display/real/handle/participant names in order, rejects identity placeholders and excludes self on outgoing messages', () => {
  const h = slackHarness([catalogEntry('D1', 'im', { name: 'U1', dmUserId: 'U1' })], db);
  h.send([
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: '1700000000.000001',
      from: ME,
      to: [party('U1', 'Recorded Name'), ME],
    }),
  ]);
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'D1' };
  const label = () => chatConversation(db, ref, now).label;
  expect(label()).toBe('Recorded Name');
  h.send([profile('U1', { realName: 'Real Name', displayName: 'Display Name' })]);
  expect(label()).toBe('Display Name');
  h.send([profile('U1', { realName: 'Real Name', displayName: ' U1 ' })]);
  expect(label()).toBe('Real Name');
  h.send([profile('U1', { realName: '  ', displayName: null })]);
  // A meaningful historical stored handle may label a chat; canonical identity handles do not.
  db.prepare("UPDATE slack_profiles SET handle='handle' WHERE account_id=? AND user_id='U1'").run(h.account);
  expect(label()).toBe('handle');
  h.send([profile('U1')]);
  expect(label()).toBe('Recorded Name');
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000002', from: ME, to: [party('U1', 'U1')] }),
  ]);
  expect(label()).toBe('U1');
  expect(readChatHistory(db, { conversation: ref }, now).conversation.label).toBe('U1');
  db.prepare(
    "UPDATE slack_conversations SET name='Recorded catalog name' WHERE account_id=? AND conversation_id='D1'",
  ).run(h.account);
  expect(label()).toBe('Recorded catalog name');
});
it('keeps meaningful groups and names ID-only groups from members without the signed-in user', () => {
  const h = slackHarness([catalogEntry('G1', 'mpim'), catalogEntry('G2', 'mpim', { name: 'Dinner' })], db);
  for (const conversation of ['G1', 'G2'])
    h.send([
      slackMessage({
        conversation,
        kind: 'mpim',
        ts: '1700000000.000001',
        from: ME,
        to: [ME, party('U1', 'Anna Lopez'), party('U2', 'Dev Patel')],
      }),
    ]);
  expect(chatConversation(db, { source: 'slack', accountId: h.account, nativeConversationId: 'G1' }, now).label).toBe(
    'Anna, Dev',
  );
  expect(chatConversation(db, { source: 'slack', accountId: h.account, nativeConversationId: 'G2' }, now).label).toBe(
    'Dinner',
  );
  for (const name of ['GROUP', 'UPPER', 'DESIGN2026', 'GROUP2026', 'UPPER2026']) {
    db.prepare("UPDATE slack_conversations SET name=? WHERE account_id=? AND conversation_id='G2'").run(
      name,
      h.account,
    );
    expect(chatConversation(db, { source: 'slack', accountId: h.account, nativeConversationId: 'G2' }, now).label).toBe(
      name,
    );
  }
});
it.each([
  ['U1, U2', 'U1', 'U2'],
  ['U1 U2', 'U1', 'U2'],
  ['U1; U2', 'U1', 'U2'],
  ['WABC, UDEF', 'WABC', 'UDEF'],
  ['BABC, WDEF', 'BABC', 'WDEF'],
  ['UABC', 'UABC', 'UDEF'],
  [`${ME.userId}, WABC, UDEF`, 'WABC', 'UDEF'],
])('resolves identifier-only group label %s from held member names', (name, first, second) => {
  const h = slackHarness([catalogEntry('G1', 'mpim', { name })], db);
  h.send([
    slackMessage({
      conversation: 'G1',
      kind: 'mpim',
      ts: '1700000000.000001',
      from: ME,
      to: [ME, party(first!, 'Anna Lopez'), party(second!, 'Dev Patel')],
    }),
  ]);
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'G1' };
  expect(chatConversation(db, ref, now).label).toBe('Anna, Dev');
  expect(readChatHistory(db, { conversation: ref }, now).conversation.label).toBe('Anna, Dev');
});
it.each(['mpdm', 'mdmm', 'MPDM'])(
  'resolves %s group slugs from native members across canonical Chat consumers without rewriting evidence',
  (prefix) => {
    const slug = `${prefix}-me--wrong--names-1`;
    const h = slackHarness(
      [
        catalogEntry('G1', 'mpim', { name: slug, lastRead: '1600000000.000000' }),
        catalogEntry('G0', 'mpim', { name: slug }),
        catalogEntry('C1', 'channel', { name: slug }),
      ],
      db,
    );
    h.send([
      slackMessage({
        conversation: 'G1',
        kind: 'mpim',
        ts: '1700000000.000001',
        from: party('U1'),
        to: [ME, party('U1', 'Anna Lopez'), party('U2', 'Dev Patel'), party('U3', 'Lee'), party('U4', 'Kim')],
      }),
    ]);
    const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'G1' };
    setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, now);
    createChatWithFirstTurn(
      db,
      { question: 'Frozen group', contextSnapshot: JSON.stringify({ label: slug, nativeConversationId: 'G1' }) },
      now,
    );
    const sourceBefore = db.prepare('SELECT * FROM slack_messages').all(),
      catalogBefore = db.prepare('SELECT * FROM slack_conversations').all(),
      savedBefore = db.prepare('SELECT * FROM chat_messages').all();
    const check = (expected: string) => {
      expect(chatConversation(db, ref, now).label).toBe(expected);
      expect(readChatHistory(db, { conversation: ref }, now).conversation.label).toBe(expected);
      expect(listChatFavorites(db, {}).items[0]?.label).toBe(expected);
    };
    check('Anna, Dev, Lee +1');
    h.send([profile('U1', { displayName: 'Annie Current' })]);
    check('Annie, Dev, Lee +1');
    expect(chatConversation(db, { ...ref, nativeConversationId: 'G0' }, now).label).toBe('G0');
    expect(chatConversation(db, { ...ref, nativeConversationId: 'C1' }, now).label).toBe(slug);
    expect(db.prepare('SELECT * FROM slack_messages').all()).toEqual(sourceBefore);
    expect(db.prepare('SELECT * FROM slack_conversations').all()).toEqual(catalogBefore);
    expect(db.prepare('SELECT * FROM chat_messages').all()).toEqual(savedBefore);
  },
);
it('does not borrow the same Slack identity from another account, and refreshes all canonical Chat consumers without rewriting payloads', () => {
  const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1', lastRead: '1600000000.000000' })], db);
  h.send([
    profile('U1', { displayName: 'First' }),
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1') }),
  ]);
  const other = activateSlack(db, {
    teamId: 'TOTHER',
    userId: 'UOTHER',
    teamName: 'Other',
    teamUrl: 'https://other.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now,
  });
  upsertSlackCatalog(db, other.id, [catalogEntry('D1', 'im', { dmUserId: 'U1' })], now);
  const p = profile('U1', { teamId: 'TOTHER', handle: 'slack:TOTHER:U1', displayName: 'Second' }),
    record = {
      id: 'other-profile',
      account_id: other.id,
      native_key: p.nativeKey,
      kind: 'slack' as const,
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live' as const,
    };
  db.transaction(() => {
    putSourceRecord(db, record);
    slackRepository.write(db, record, { payload: p, normalized: normalizeContent(p) });
  })();
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'D1' };
  expect(chatConversation(db, { ...ref, accountId: other.id }, now).label).toBe('Second');
  setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, now);
  createChatWithFirstTurn(
    db,
    {
      question: 'Frozen question',
      contextSnapshot: JSON.stringify({ source: 'slack', label: 'Original saved label', nativeConversationId: 'D1' }),
    },
    now,
  );
  const sourceBefore = db.prepare('SELECT * FROM slack_messages').all(),
    savedBefore = db.prepare('SELECT * FROM chat_messages').all();
  h.send([profile('U1', { displayName: 'Current' })]);
  expect(chatConversation(db, ref, now).label).toBe('Current');
  expect(readChatHistory(db, { conversation: ref }, now).conversation.label).toBe('Current');
  expect(listChatFavorites(db, {}).items[0]?.label).toBe('Current');
  expect(db.prepare('SELECT * FROM slack_messages').all()).toEqual(sourceBefore);
  expect(db.prepare('SELECT * FROM chat_messages').all()).toEqual(savedBefore);
});
it('uses a verified Contact ahead of Slack profiles and follows a refreshed card name through the existing projection', async () => {
  await stepContactProjection(db, 'US');
  const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
  h.send([
    profile('U1', { displayName: 'Slack Name', email: 'anna@example.test' }),
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1', 'Recorded') }),
  ]);
  const card = (revision: number, name: string) =>
    seedRecord(db, 'apple-contacts', 'anna', {
      revision,
      edit: (p) => {
        if (p.source === 'apple-contacts') {
          p.displayName = name;
          p.title = name;
          p.identifiers = [
            { kind: 'email', label: 'work', value: 'anna@example.test', normalizedValue: 'anna@example.test' },
          ];
        }
      },
    });
  const settle = async () => {
    for (
      let i = 0;
      i < 60 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
      i++
    )
      await stepContactProjection(db, 'US');
  };
  card(1, 'Anna Card');
  await settle();
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'D1' };
  expect(chatConversation(db, ref, now).label).toBe('Anna Card');
  card(2, 'Anna Updated');
  await settle();
  expect(readChatHistory(db, { conversation: ref }, now).conversation.label).toBe('Anna Updated');
});
it('names catalog-only groups with all/some/no profiles; confirmed membership replaces historical people, unknown preserves them, self-only is honest', () => {
  const h = slackHarness(
    [
      catalogEntry('G1', 'mpim', { name: 'mpdm-self--guessed-name-1', memberIds: [ME.userId, 'U1', 'U2'] }),
      catalogEntry('G2', 'mpim', { name: 'mdmm-test-1', memberIds: [ME.userId, 'U1', 'UMISSING'] }),
      catalogEntry('G3', 'mpim', { name: 'mpdm-test-1', memberIds: ['UMISSING'] }),
      catalogEntry('G4', 'mpim', { name: 'mpdm-test-1', memberIds: [ME.userId] }),
      catalogEntry('G5', 'mpim', { name: 'Team Dinner', memberIds: ['U1'] }),
      catalogEntry('G6', 'mpim', { name: 'mpdm-test-2', memberIds: [ME.userId, 'U1', 'U2', 'UMISSING', 'UOLD'] }),
    ],
    db,
  );
  h.send([profile('U1', { displayName: 'Anna Lopez' }), profile('U2', { realName: 'Dev Patel' })]);
  const label = (id: string) =>
    chatConversation(db, { source: 'slack', accountId: h.account, nativeConversationId: id }, now).label;
  expect(['G1', 'G2', 'G3', 'G4', 'G5'].map(label)).toEqual([
    'Anna, Dev',
    'Anna, UMISSING',
    'UMISSING',
    'G4',
    'Team Dinner',
  ]);
  const heading = (id: string) =>
    chatConversation(db, { source: 'slack', accountId: h.account, nativeConversationId: id }, now);
  expect(heading('G1').headingParticipants?.map((part) => [part.identity, part.text])).toEqual([
    ['slack:T0FIXTURE:U1', 'Anna'],
    ['slack:T0FIXTURE:U2', 'Dev'],
  ]);
  expect(heading('G5').headingParticipants).toBeUndefined();
  expect(heading('G6').label).toBe('Anna, Dev, UMISSING +1');
  expect(heading('G6').headingParticipants?.map((part) => part.text)).toEqual(['Anna', 'Dev', 'UMISSING']);
  expect(heading('G6').headingTail).toBe(' +1');
  h.send([
    slackMessage({
      conversation: 'G1',
      kind: 'mpim',
      ts: '1700000000.000001',
      from: ME,
      to: [party('UOLD', 'Former Member')],
    }),
  ]);
  expect(label('G1')).toBe('Anna, Dev');
  upsertSlackCatalog(db, h.account, [catalogEntry('G1', 'mpim', { name: 'mpdm-test-1', memberIds: [] })], now);
  expect(label('G1')).toBe('G1');
  db.prepare(
    "UPDATE slack_conversations SET member_ids_json=NULL,members_acquired_at=NULL WHERE conversation_id='G1'",
  ).run();
  expect(label('G1')).toBe('Former');
  const second = activateSlack(db, {
    teamId: 'TSECOND',
    userId: 'USELF',
    teamName: 'Second',
    teamUrl: 'https://second.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now,
  });
  upsertSlackCatalog(db, second.id, [catalogEntry('G1', 'mpim', { name: 'mpdm-test-1', memberIds: ['U1'] })], now);
  expect(chatConversation(db, { source: 'slack', accountId: second.id, nativeConversationId: 'G1' }, now).label).toBe(
    'U1',
  );
});
it('uses verified Contact identities for catalog-only DM/group labels before any message projection, and follows current card renames', async () => {
  await stepContactProjection(db, 'US');
  const h = slackHarness(
    [
      catalogEntry('D1', 'im', { name: 'U1', dmUserId: 'U1', memberIds: ['U1'] }),
      catalogEntry('G1', 'mpim', { name: 'mpdm-test-1', memberIds: [ME.userId, 'U1'] }),
    ],
    db,
  );
  h.send([profile('U1', { displayName: 'Slack Name', email: 'catalog@example.test' })]);
  const card = (revision: number, name: string) =>
    seedRecord(db, 'apple-contacts', 'catalog', {
      revision,
      edit: (p) => {
        if (p.source === 'apple-contacts') {
          p.displayName = name;
          p.title = name;
          p.identifiers = [
            { kind: 'email', label: 'work', value: 'catalog@example.test', normalizedValue: 'catalog@example.test' },
          ];
        }
      },
    });
  const settle = async () => {
    for (
      let i = 0;
      i < 60 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
      i++
    )
      await stepContactProjection(db, 'US');
  };
  card(1, 'Verified Person');
  await settle();
  expect(db.prepare('SELECT count(*) FROM slack_messages').pluck().get()).toBe(0);
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'D1' };
  expect(chatConversation(db, ref, now).label).toBe('Verified Person');
  expect(readChatHistory(db, { conversation: ref }, now).conversation.label).toBe('Verified Person');
  expect(chatConversation(db, { ...ref, nativeConversationId: 'G1' }, now).label).toBe('Verified');
  expect(listChatFavorites(db, { scope: { sources: ['slack'], accountIds: [h.account] } }).items).toHaveLength(0);
  card(2, 'Renamed Person');
  await settle();
  expect(chatConversation(db, ref, now).label).toBe('Renamed Person');
});
