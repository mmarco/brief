import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { slackMentionSuggestions, validateSlackMentionIdentities } from './slackMentions';
import { activateSlack } from './slackAccounts';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

it('offers the exact signed-in identity as Me without requiring a self Contact card', () => {
  const account = activateSlack(db, {
    teamId: 'TSELF',
    userId: 'USELF',
    teamName: 'Own workspace',
    teamUrl: 'https://own.slack.com/',
    enterpriseId: null,
    windowDays: 90,
    now: 1,
  });
  expect(slackMentionSuggestions(db, { accountId: account.id, query: 'Me' })).toEqual([
    { userId: 'USELF', label: 'Me', handle: 'slack:TSELF:USELF' },
  ]);
  expect(() =>
    validateSlackMentionIdentities(db, account.id, {
      version: 1,
      mentions: [{ start: 0, end: 3, userId: 'USELF', label: 'Me' }],
    }),
  ).not.toThrow();
  expect(() =>
    validateSlackMentionIdentities(db, account.id, {
      version: 1,
      mentions: [{ start: 0, end: 3, userId: 'UFOREIGN', label: 'Me' }],
    }),
  ).toThrow('slack-mention-unavailable');
});

function seedProfile(accountId: string, userId: string, label: string, bot = false, deactivated = false): void {
  seedRecord(db, 'slack', `profile-${accountId}-${userId}`, {
    accountId,
    edit(p) {
      const value = p as unknown as Record<string, unknown>;
      for (const key of Object.keys(value)) delete value[key];
      Object.assign(value, {
        source: 'slack',
        type: 'profile',
        nativeKey: `profile:${userId}`,
        teamId: 'T0FIXTURE',
        userId,
        handle: `slack:T0FIXTURE:${userId}`,
        realName: label,
        displayName: label,
        jobTitle: null,
        email: null,
        phone: null,
        bot,
        deactivated,
        external: false,
        self: false,
        context: 'work',
        title: label,
        timestamp: null,
        body: '',
        bodyFormat: 'text',
        bodyStatus: 'ok',
      });
    },
  });
}

it('suggests only held active human IDs from the exact Slack account', () => {
  const local = seedRecord(db, 'slack', 'local', { accountKey: 'local-team' });
  const foreign = seedRecord(db, 'slack', 'foreign', { accountKey: 'foreign-team' });
  seedProfile(local.account_id, 'U2MIA', 'Mia');
  seedProfile(local.account_id, 'U3BOT', 'Helper', true);
  seedProfile(local.account_id, 'U4GONE', 'Gone', false, true);
  seedProfile(foreign.account_id, 'U5OTHER', 'Other');
  expect(slackMentionSuggestions(db, { accountId: local.account_id, query: 'Mia' })).toEqual([
    { userId: 'U2MIA', label: 'Mia', handle: 'slack:T0FIXTURE:U2MIA' },
  ]);
  expect(slackMentionSuggestions(db, { accountId: local.account_id, query: 'Helper' })).toEqual([]);
  expect(slackMentionSuggestions(db, { accountId: local.account_id, query: 'Gone' })).toEqual([]);
  expect(slackMentionSuggestions(db, { accountId: local.account_id, query: 'Other' })).toEqual([]);
  expect(slackMentionSuggestions(db, { accountId: local.account_id, query: 'Ana' }).map((s) => s.userId)).toEqual([
    'U1ANA',
  ]);
});

it('revalidates selected IDs by account and known bot/deactivation facts', () => {
  const local = seedRecord(db, 'slack', 'proof-local', { accountKey: 'proof-local' });
  const foreign = seedRecord(db, 'slack', 'proof-foreign', { accountKey: 'proof-foreign' });
  seedProfile(local.account_id, 'U3BOT', 'Helper', true);
  seedProfile(local.account_id, 'U4GONE', 'Gone', false, true);
  seedProfile(foreign.account_id, 'U5OTHER', 'Other');
  const selected = (userId: string, label: string) => ({
    version: 1 as const,
    mentions: [{ start: 0, end: label.length + 1, userId, label }],
  });
  expect(() => validateSlackMentionIdentities(db, local.account_id, selected('U1ANA', 'Ana'))).not.toThrow();
  for (const [id, label] of [
    ['U3BOT', 'Helper'],
    ['U4GONE', 'Gone'],
    ['U5OTHER', 'Other'],
  ] as const)
    expect(() => validateSlackMentionIdentities(db, local.account_id, selected(id, label))).toThrow(
      'slack-mention-unavailable',
    );
});
