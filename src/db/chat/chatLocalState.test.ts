import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import {
  chatFollowOverride,
  conversationStarOptOutSql,
  getChatNavigation,
  requireChatAccount,
  setChatFavorite,
  setChatFollow,
  setChatNavigation,
  setConversationStarOptOut,
} from './chatLocalState';
import { forgetChatHiddenAccount } from './chatHiddenAccounts';
import { setSourceEnabled } from '../source/sourceAccounts';
import { seedRecord } from '../rag/testing';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('persists all/none scope, canonical local favorites and follows, without provider writes or account activation', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1'), replyCount: 2 })]);
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' };
  const before = db.prepare('SELECT * FROM slack_conversations').all();
  setChatNavigation(db, { mode: 'brief', sources: [], hiddenAccountIds: [] });
  expect(getChatNavigation(db)).toEqual({ mode: 'brief', sources: [], accountIds: [], hiddenAccountIds: [] });
  setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, 1);
  setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, 2);
  expect(db.prepare('SELECT count(*) FROM chat_favorites').pluck().get()).toBe(1);
  setChatFollow(db, { ...ref, parentId: '1700000000.000001' }, true, 3);
  expect(chatFollowOverride(db, { ...ref, parentId: '1700000000.000001' })).toBe(true);
  expect(db.prepare('SELECT * FROM slack_conversations').all()).toEqual(before);
  expect(db.prepare('SELECT count(*) FROM slack_threads').pluck().get()).toBe(0);
  setSourceEnabled(db, h.account, false);
  expect(requireChatAccount(db, 'slack', h.account).id).toBe(h.account);
  expect(db.prepare('SELECT count(*) FROM chat_favorites').pluck().get()).toBe(1);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(() => setChatFavorite(db, { kind: 'conversation', conversation: ref }, false, 4)).toThrow(
    'chat-account-removing',
  );
});
it('keeps app-wide Contact/Search choices independent of messaging account deletion and rejects invented targets', () => {
  const record = seedRecord(db, 'whatsapp', 'w');
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('p','Person',1,1)").run();
  setChatFavorite(db, { kind: 'contact', contactId: 'p' }, true, 1);
  setChatFavorite(db, { kind: 'search', query: 'budget' }, true, 1);
  expect(() => setChatFavorite(db, { kind: 'contact', contactId: 'invented' }, true, 1)).toThrow();
  expect(() =>
    setChatFollow(
      db,
      {
        source: 'whatsapp',
        accountId: record.account_id,
        nativeConversationId: '14155552671@s.whatsapp.net',
        parentId: 'w',
      },
      true,
      1,
    ),
  ).toThrow('chat-discussion-unsupported');
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(record.account_id);
  expect(db.prepare('SELECT kind FROM chat_favorites ORDER BY kind').all()).toEqual([
    { kind: 'contact' },
    { kind: 'search' },
  ]);
});
it('defaults a missing navigation row to Brief and retains explicitly saved Chat scope', () => {
  expect(getChatNavigation(db)).toEqual({
    mode: 'brief',
    sources: ['slack', 'teams', 'whatsapp', 'imessage'],
    accountIds: [],
    hiddenAccountIds: [],
  });
  seedRecord(db, 'imessage', 'scope');
  const saved = { mode: 'chat' as const, sources: ['imessage' as const], hiddenAccountIds: [] };
  expect(setChatNavigation(db, saved)).toEqual({ ...saved, accountIds: [] });
  expect(getChatNavigation(db)).toEqual({ ...saved, accountIds: [] });
});
// fix-chat-hidden-accounts (D2, D3): Chat saves the accounts the user hid, so an account connected later shows.
const slackAccount = (team: string): string => slackHarness([], db, { team, self: 'U0ME' }).account;
const chat = (sources: Array<'slack' | 'whatsapp' | 'imessage'>, hiddenAccountIds: string[] = []) => ({
  mode: 'chat' as const,
  sources,
  hiddenAccountIds,
});
it('shows an account that is connected after an account was hidden', () => {
  const a = slackAccount('T0A'),
    b = slackAccount('T0B');
  expect(setChatNavigation(db, chat(['slack'], [a]))).toEqual({ ...chat(['slack'], [a]), accountIds: [b] });
  const c = slackAccount('T0C');
  expect(getChatNavigation(db)).toEqual({ ...chat(['slack'], [a]), accountIds: [b, c].sort() });
});
it('derives no account filter while nothing is hidden, so every later account shows', () => {
  slackAccount('T0A');
  setChatNavigation(db, chat(['slack', 'whatsapp']));
  seedRecord(db, 'whatsapp', 'later');
  expect(getChatNavigation(db)).toEqual({ ...chat(['slack', 'whatsapp']), accountIds: [] });
});
it('keeps a hidden account only for a selected source, and saves each id one time', () => {
  const a = slackAccount('T0A'),
    b = slackAccount('T0B');
  const w = seedRecord(db, 'whatsapp', 'w').account_id;
  expect(setChatNavigation(db, chat(['whatsapp'], [a, a, 'invented']))).toEqual({
    ...chat(['whatsapp']),
    accountIds: [],
  });
  expect(setChatNavigation(db, chat(['slack', 'whatsapp'], [a, a]))).toEqual({
    ...chat(['slack', 'whatsapp'], [a]),
    accountIds: [b, w].sort(),
  });
  expect(db.prepare('SELECT hidden_accounts_json FROM chat_navigation_state').pluck().get()).toBe(JSON.stringify([a]));
});
it('deselects a source whose accounts are all hidden, and selecting it again shows them all', () => {
  const a = slackAccount('T0A'),
    b = slackAccount('T0B');
  seedRecord(db, 'whatsapp', 'w');
  expect(setChatNavigation(db, chat(['slack', 'whatsapp'], [a, b]))).toEqual({
    ...chat(['whatsapp']),
    accountIds: [],
  });
  expect(setChatNavigation(db, chat(['whatsapp', 'slack']))).toEqual({
    ...chat(['whatsapp', 'slack']),
    accountIds: [],
  });
});
it('keeps a selected source that has no account, and drops the hidden choice of a deleted account', () => {
  const a = slackAccount('T0A'),
    b = slackAccount('T0B');
  setChatNavigation(db, chat(['slack', 'imessage'], [a]));
  expect(getChatNavigation(db).sources).toEqual(['slack', 'imessage']);
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(a);
  expect(getChatNavigation(db)).toEqual({ ...chat(['slack', 'imessage']), accountIds: [] });
  expect(b).toBeTruthy();
});
it('never widens the scope when the only shown account of a source is removing', () => {
  const a = slackAccount('T0A'),
    b = slackAccount('T0B');
  const w = seedRecord(db, 'whatsapp', 'w').account_id;
  setChatNavigation(db, chat(['slack', 'whatsapp'], [a]));
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(b);
  // Slack has only its hidden account left: it leaves the answer, and WhatsApp is not widened to "all accounts".
  expect(getChatNavigation(db)).toEqual({ ...chat(['whatsapp']), accountIds: [] });
  expect(w).toBeTruthy();
});
it('discards the hidden choice of an account whose data is deleted, so a reconnect shows it', () => {
  // Deletion keeps the account row and its id (finishSourceAccountDeletion returns it to idle), so the id must go.
  const a = slackAccount('T0A'),
    b = slackAccount('T0B');
  setChatNavigation(db, chat(['slack'], [a]));
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a);
  forgetChatHiddenAccount(db, a);
  db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(a);
  expect(getChatNavigation(db)).toEqual({ ...chat(['slack']), accountIds: [] });
  expect(db.prepare('SELECT hidden_accounts_json FROM chat_navigation_state').pluck().get()).toBe('[]');
  // Another account's hidden choice, and a profile with no saved choice, are left alone.
  setChatNavigation(db, chat(['slack'], [b]));
  forgetChatHiddenAccount(db, a);
  expect(getChatNavigation(db).hiddenAccountIds).toEqual([b]);
  db.prepare('DELETE FROM chat_navigation_state').run();
  expect(() => forgetChatHiddenAccount(db, a)).not.toThrow();
});
it('refuses a malformed choice', () => {
  expect(() => setChatNavigation(db, { ...chat([]), mode: 'other' as never })).toThrow('invalid-chat-mode');
  expect(() => setChatNavigation(db, chat(['outlook-mail' as never]))).toThrow('invalid-chat-scope');
  expect(() => setChatNavigation(db, chat(['slack'], ['']))).toThrow('invalid-chat-scope');
  expect(() =>
    setChatNavigation(
      db,
      chat(
        ['slack'],
        Array.from({ length: 101 }, (_, i) => `a${i}`),
      ),
    ),
  ).toThrow('invalid-chat-scope');
});
// unify-inbox-stars D3: Brief-local "not starred" choices on a Slack-starred conversation (migration 097).
const revision = (account: string): number =>
  (db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').pluck().get(account) as
    number | undefined) ?? 0;
it('stores conversation star opt-outs that move the account revision and cascade with the account', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  const columns = db
    .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
    .pluck()
    .all('conversation_star_opt_outs');
  expect(columns).toEqual(['account_id', 'source', 'conversation_id', 'chosen_at']);
  const before = revision(h.account);
  db.prepare("INSERT INTO conversation_star_opt_outs VALUES(?,'slack','C1',1)").run(h.account);
  const inserted = revision(h.account);
  expect(inserted).toBeGreaterThan(before);
  db.prepare('UPDATE conversation_star_opt_outs SET chosen_at=2').run();
  expect(revision(h.account)).toBeGreaterThan(inserted);
  expect(() =>
    db.prepare("INSERT INTO conversation_star_opt_outs VALUES(?,'imessage','C2',1)").run(h.account),
  ).toThrow();
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(h.account);
  expect(db.prepare('SELECT count(*) FROM conversation_star_opt_outs').pluck().get()).toBe(0);
});
const optedOut = (account: string, conversation: string): boolean =>
  db
    .prepare(`SELECT ${conversationStarOptOutSql('slack', '?', '?')}`)
    .pluck()
    .get(account, conversation) === 1;
it('sets, clears and repeats a conversation star opt-out, scoped to its account', () => {
  const a = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db, { team: 'T0A', self: 'U0ME' });
  const b = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db, { team: 'T0B', self: 'U0ME' });
  const ref = { source: 'slack' as const, accountId: a.account, nativeConversationId: 'C1' };
  setConversationStarOptOut(db, ref, true, 1);
  const set = revision(a.account);
  // A repeated set changes nothing, so it writes nothing and Starred cursors stay valid.
  setConversationStarOptOut(db, ref, true, 2);
  expect(db.prepare('SELECT chosen_at FROM conversation_star_opt_outs').pluck().all()).toEqual([1]);
  expect(revision(a.account)).toBe(set);
  expect(optedOut(a.account, 'C1')).toBe(true);
  // Two accounts can hold the same Slack conversation id: the opt-out in one does not hide the star in the other.
  expect(optedOut(b.account, 'C1')).toBe(false);
  setConversationStarOptOut(db, ref, false, 3);
  // A clear moves the account revision (the delete trigger).
  const cleared = revision(a.account);
  expect(cleared).toBeGreaterThan(set);
  setConversationStarOptOut(db, ref, false, 4);
  expect(revision(a.account)).toBe(cleared);
  expect(optedOut(a.account, 'C1')).toBe(false);
  expect(conversationStarOptOutSql('whatsapp', '?', '?')).toBe('0');
  expect(conversationStarOptOutSql('gmail', 'a', 'c')).toBe('0');
});
it('refuses a conversation star opt-out for an account pending deletion or an unknown conversation', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' };
  expect(() => setConversationStarOptOut(db, { ...ref, nativeConversationId: 'C9' }, true, 1)).toThrow(
    'chat-conversation-missing',
  );
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(() => setConversationStarOptOut(db, ref, true, 1)).toThrow('chat-account-removing');
  expect(db.prepare('SELECT count(*) FROM conversation_star_opt_outs').pluck().get()).toBe(0);
});

// unify-teams-shared-surfaces task 4.2: MS Teams is one of the selected sources, with no separate visibility setting.
it('saves Teams as a selected source and reads an earlier saved Teams entry as selected', () => {
  const saved = { mode: 'chat' as const, sources: ['slack' as const, 'teams' as const], hiddenAccountIds: [] };
  expect(setChatNavigation(db, saved)).toEqual({ ...saved, accountIds: [] });
  expect(JSON.parse(db.prepare('SELECT sources_json FROM chat_navigation_state').pluck().get() as string)).toEqual([
    'slack',
    'teams',
  ]);
  // A profile from before this change saved the earlier Teams visibility as a 'teams' entry beside the sources.
  db.prepare(`UPDATE chat_navigation_state SET sources_json='["whatsapp","teams"]'`).run();
  const read = getChatNavigation(db);
  expect(read).toEqual({ mode: 'chat', sources: ['whatsapp', 'teams'], accountIds: [], hiddenAccountIds: [] });
  expect(read).not.toHaveProperty('teamsVisible');
  db.prepare(`UPDATE chat_navigation_state SET sources_json='["whatsapp"]'`).run();
  expect(getChatNavigation(db).sources).toEqual(['whatsapp']);
});
