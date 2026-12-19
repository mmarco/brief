import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { insertTeamsConversation, TEAMS_ACCOUNT_OF_KEY } from '../testing/teams';
import { teamsConversationAttentionOverride, setTeamsConversationAttention } from './teamsAttention';

const first = '72f988bf-86f1-41af-91ab-2d7cd011db47:ada@example.org';
const second = '82f988bf-86f1-41af-91ab-2d7cd011db47:ada@example.org';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  for (const key of [first, second]) {
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
    ).run(key, 'ada@example.org', key.split(':')[0]);
    insertTeamsConversation(db, key, 'same', 'direct', null, 'Chat');
  }
});
afterEach(() => db.close());

it('scopes a conversation rule to its account and leaves the sender alone', () => {
  setTeamsConversationAttention(db, first, 'same', 'never', 10);
  expect(teamsConversationAttentionOverride(db, first, 'same')).toBe('never');
  expect(teamsConversationAttentionOverride(db, second, 'same')).toBeNull();
  expect(db.prepare('SELECT count(*) n FROM contact_profiles').get()).toEqual({ n: 0 });
  setTeamsConversationAttention(db, first, 'same', null, 11);
  expect(teamsConversationAttentionOverride(db, first, 'same')).toBeNull();
});

it('refuses a missing or inaccessible conversation', () => {
  expect(() => setTeamsConversationAttention(db, first, 'missing', 'always', 10)).toThrow();
  db.prepare(`UPDATE teams_conversations SET accessible=0 WHERE account_id=${TEAMS_ACCOUNT_OF_KEY}`).run(first);
  expect(() => setTeamsConversationAttention(db, first, 'same', 'always', 10)).toThrow();
});
