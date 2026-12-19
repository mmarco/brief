import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { insertTeamsConversation } from '../testing/teams';
import { getTeamsImportSettings, setTeamsImportChoice, setTeamsImportWindow } from './teamsImportSettings';

let db: Db;
const work = '11111111-1111-1111-1111-111111111111:ada@contoso.test';
const other = '22222222-2222-2222-2222-222222222222:ada@contoso.test';
beforeEach(() => {
  db = open(':memory:');
  for (const key of [work, other]) {
    db.prepare(
      "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
    ).run(key, 'ada@contoso.test', key.split(':')[0]);
    for (const [id, kind] of [
      ['chat-1', 'direct'],
      ['channel-1', 'channel'],
    ] as const)
      insertTeamsConversation(db, key, id, kind, kind === 'channel' ? 'team-1' : null, id);
  }
});
afterEach(() => db.close());

it('defaults off and stores a window and chosen chat and channel for only one account', () => {
  expect(getTeamsImportSettings(db, work)).toEqual({ windowDays: 365, selected: [] });
  setTeamsImportWindow(db, work, 180);
  setTeamsImportChoice(db, work, 'chat-1', true);
  setTeamsImportChoice(db, work, 'channel-1', true);
  expect(getTeamsImportSettings(db, work)).toEqual({ windowDays: 180, selected: ['channel-1', 'chat-1'] });
  expect(getTeamsImportSettings(db, other)).toEqual({ windowDays: 365, selected: [] });
  setTeamsImportChoice(db, work, 'chat-1', false);
  expect(getTeamsImportSettings(db, work).selected).toEqual(['channel-1']);
});

it('refuses unknown conversations and unsupported windows', () => {
  expect(() => setTeamsImportChoice(db, work, 'other', true)).toThrow('teams-conversation-unavailable');
  expect(() => setTeamsImportWindow(db, work, 1)).toThrow('teams-window-invalid');
});
