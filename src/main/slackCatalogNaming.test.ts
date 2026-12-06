/** Local-store acquisition through the production driver; no helper or provider calls. */
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open, type Db } from '../db';
import { activateSlack } from '../db/slack/slackAccounts';
import { chatCatalogSignature } from '../db/chat/chatCatalogChanges';
import { chatConversation, listChatConversations, readChatHistory } from '../db/chat/chatConversations';
import { listChatFavorites } from '../db/chat/chatFavorites';
import {
  createSlacrawlDb,
  addSelf,
  addCatalog,
  addChannel,
  addUser,
  addCounts,
} from '../connectors/slack/testing/slacrawlDb';
import {
  importSlackCatalog,
  importSlackStore,
  type SlackSourceSpec,
  type SlackDriverOptions,
} from './slackSourceDriver';
const dirs: string[] = [],
  dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function setup() {
  const db = open(':memory:');
  dbs.push(db);
  const dir = mkdtempSync(join(tmpdir(), 'brief-catalog-naming-'));
  dirs.push(dir);
  const a = activateSlack(db, {
    teamId: 'TTEST',
    userId: 'UME',
    teamName: 'Test',
    teamUrl: 'https://test.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: 1,
  });
  const native = createSlacrawlDb(dir);
  addSelf(native, { team: 'TTEST', user: 'UME' });
  addUser(native, { id: 'UME', team: 'TTEST', display: 'Self' });
  const account = { id: a.id, key: a.key, generation: a.generation },
    signal = new AbortController().signal;
  const catalog = () => importSlackCatalog(db, account, a.storeEpoch, dir, 2, signal, { markProfiles: 'all' });
  const spec: SlackSourceSpec = {
    kind: 'slack',
    sourceAccount: account,
    binaryPath: '/unused',
    storeDir: dir,
    storeEpoch: a.storeEpoch,
    session: { token: 'unused', cookie: 'unused' },
    step: 'check',
  };
  const profiles = (extra: Partial<SlackDriverOptions> = {}) =>
    importSlackStore(db, spec, [], { signal, region: 'US', filesRoot: join(dir, 'files'), ...extra }, { walk: false });
  return { db, dir, a, native, account, signal, catalog, profiles, spec };
}
it('publishes exact membership, preserves unknown/partial/counts-only facts, replaces confirmed empty, and reports no-op/rollback honestly', () => {
  const s = setup();
  addCatalog(s.native, { id: 'G1', kind: 'mpim', name: 'mpdm-test-1', starred: true });
  addChannel(s.native, { id: 'G1', kind: 'mpim', team: 'TTEST', name: '', members: ['UME', 'UANA', 'UDEV'] });
  s.native.close();
  const before = chatCatalogSignature(s.db, 'slack', s.a.id);
  s.catalog();
  const after = chatCatalogSignature(s.db, 'slack', s.a.id);
  expect(after).not.toBe(before);
  const facts = () =>
    s.db
      .prepare("SELECT member_ids_json,members_acquired_at FROM slack_conversations WHERE conversation_id='G1'")
      .get();
  expect(facts()).toEqual({ member_ids_json: '["UANA","UDEV","UME"]', members_acquired_at: 2 });
  s.catalog();
  expect(chatCatalogSignature(s.db, 'slack', s.a.id)).toBe(after);
  const store = new Database(join(s.dir, 'slacrawl.db'));
  for (const raw of ['{}', '{"members":["UANA",null]}', '{"members":"UANA"}', 'invalid']) {
    store.prepare('UPDATE channels SET raw_json=?').run(raw);
    s.catalog();
    expect(facts()).toMatchObject({ member_ids_json: '["UANA","UDEV","UME"]' });
  }
  store.prepare('UPDATE brief_catalog SET member_count=4').run();
  store.prepare('UPDATE channels SET raw_json=?').run('{"members":["UME","UANA"]}');
  s.catalog();
  expect(facts()).toMatchObject({ member_ids_json: '["UANA","UDEV","UME"]' });
  store.prepare('DELETE FROM brief_catalog').run();
  addCounts(store, 'G1', 'mpim', '0', '1');
  s.catalog();
  expect(facts()).toMatchObject({ member_ids_json: '["UANA","UDEV","UME"]' });
  addCatalog(store, { id: 'G1', kind: 'mpim', name: 'mpdm-test-1', starred: true });
  store.prepare('UPDATE channels SET raw_json=?').run('{"members":[]}');
  s.catalog();
  expect(facts()).toMatchObject({ member_ids_json: '[]' });
  const empty = chatCatalogSignature(s.db, 'slack', s.a.id);
  expect(empty).not.toBe(after);
  expect(() =>
    s.db.transaction(() => {
      s.db.prepare('UPDATE slack_conversations SET member_ids_json=\'["UANA"]\'').run();
      throw Error('rollback');
    })(),
  ).toThrow('rollback');
  expect(chatCatalogSignature(s.db, 'slack', s.a.id)).toBe(empty);
  store.close();
});
it('imports only locally available catalog counterparts/members, resumes bounded pages, repairs changed native profiles without messages and audits every destination independently', async () => {
  const s = setup();
  const expected = new Map<string, string>();
  for (let i = 1; i <= 61; i++) {
    const id = `G${i}`,
      user = `U${String(i).padStart(3, '0')}`;
    addCatalog(s.native, { id, kind: 'mpim', name: `mpdm-test-${i}`, starred: i === 1 });
    addChannel(s.native, { id, kind: 'mpim', team: 'TTEST', name: '', members: ['UME', user] });
    addUser(s.native, { id: user, team: 'TTEST', display: `Person${String(i).padStart(3, '0')} Name` });
    expected.set(id, `Person${String(i).padStart(3, '0')}`);
  }
  addCatalog(s.native, { id: 'DPARTNER', kind: 'im', user: 'UNATIVE' });
  addChannel(s.native, { id: 'DPARTNER', kind: 'im', team: 'TTEST', name: '', user: 'UNATIVE' });
  addUser(s.native, { id: 'UNATIVE', team: 'TTEST', display: 'Native Partner' });
  expected.set('DPARTNER', 'Native Partner');
  addCatalog(s.native, { id: 'DHANDLE', kind: 'im', user: 'UHANDLE' });
  addUser(s.native, { id: 'UHANDLE', team: 'TTEST', name: 'native-handle' });
  expected.set('DHANDLE', 'native-handle');
  addCatalog(s.native, { id: 'GPARTIAL', kind: 'mpim', name: 'mdmm-test-1' });
  addChannel(s.native, { id: 'GPARTIAL', kind: 'mpim', team: 'TTEST', name: '', members: ['UME', 'U001', 'UMISSING'] });
  expected.set('GPARTIAL', 'Person001, UMISSING');
  addCatalog(s.native, { id: 'GNONE', kind: 'mpim', name: 'mpdm-test-1' });
  addChannel(s.native, { id: 'GNONE', kind: 'mpim', team: 'TTEST', name: '', members: ['UME', 'UMISSING'] });
  expected.set('GNONE', 'UMISSING');
  for (const [id, kind, name] of [
    ['C1', 'channel', 'public-name'],
    ['C2', 'private', 'private-name'],
  ] as const) {
    addCatalog(s.native, { id, kind, name });
    expected.set(id, name);
  }
  addUser(s.native, { id: 'UUNRELATED', team: 'TTEST', display: 'Unrelated Directory' });
  s.native.close();
  s.catalog();
  expect(s.db.prepare("SELECT count(*) FROM slack_profiles WHERE user_id='UNATIVE'").pluck().get()).toBe(0);
  let yields = 0;
  for (let i = 0; i < 30; i++) {
    const r = await s.profiles({ pageSize: 4, maxCommittedPages: 1 });
    if (!r.yielded) break;
    yields++;
  }
  expect(yields).toBeGreaterThan(1);
  expect(s.db.prepare('SELECT count(*) FROM slack_profiles').pluck().get()).toBe(64); // 61 group members, two native DMs and self
  expect(
    s.db.prepare("SELECT count(*) FROM slack_profiles WHERE user_id IN ('UMISSING','UUNRELATED')").pluck().get(),
  ).toBe(0);
  expect(s.db.prepare('SELECT count(*) FROM slack_messages').pluck().get()).toBe(0);
  const scope = { sources: ['slack' as const], accountIds: [s.a.id] };
  let cursor: string | null = null;
  const actual = new Map<string, string>();
  do {
    const page = listChatConversations(s.db, {
      scope,
      kinds: ['group', 'direct', 'channel', 'private'],
      order: 'alphabetical',
      ...(cursor ? { cursor } : {}),
    });
    expect(page.items.length).toBeLessThanOrEqual(50);
    for (const c of page.items) actual.set(c.nativeConversationId, c.label);
    cursor = page.nextCursor;
  } while (cursor);
  expect(actual).toEqual(expected);
  const favorite = listChatFavorites(s.db, { scope }).items[0]!;
  expect(favorite.label).toBe('Person001');
  expect(
    readChatHistory(s.db, { conversation: { source: 'slack', accountId: s.a.id, nativeConversationId: 'G1' } })
      .conversation.label,
  ).toBe('Person001');
  const records = s.db.prepare('SELECT id,revision,input_hash,payload_hash FROM source_records ORDER BY id').all();
  s.catalog();
  await s.profiles();
  expect(s.db.prepare('SELECT id,revision,input_hash,payload_hash FROM source_records ORDER BY id').all()).toEqual(
    records,
  );
  const store = new Database(join(s.dir, 'slacrawl.db'));
  store.prepare("UPDATE users SET display_name='Changed Partner' WHERE id='UNATIVE'").run();
  store.close();
  s.catalog();
  await s.profiles();
  expect(
    chatConversation(s.db, { source: 'slack', accountId: s.a.id, nativeConversationId: 'DPARTNER' }, 3).label,
  ).toBe('Changed Partner');
});
it('fences catalog and profiles against abort, generation/store replacement and removal', async () => {
  const s = setup();
  addCatalog(s.native, { id: 'D1', kind: 'im', user: 'UANA' });
  addUser(s.native, { id: 'UANA', team: 'TTEST', display: 'Ana' });
  s.native.close();
  const aborted = new AbortController();
  aborted.abort();
  expect(() =>
    importSlackCatalog(s.db, s.account, s.a.storeEpoch, s.dir, 2, aborted.signal, { markProfiles: 'all' }),
  ).toThrow();
  expect(s.db.prepare('SELECT count(*) FROM slack_conversations').pluck().get()).toBe(0);
  expect(() =>
    importSlackCatalog(
      s.db,
      { ...s.account, generation: s.account.generation + 1 },
      s.a.storeEpoch,
      s.dir,
      2,
      s.signal,
      { markProfiles: 'all' },
    ),
  ).toThrow('stale-slack-request');
  s.catalog();
  await expect(
    s.profiles({
      beforeAccept: async () => {
        s.db.prepare("UPDATE slack_accounts SET store_epoch='replacement'").run();
      },
    }),
  ).rejects.toThrow('stale-slack-request');
  expect(s.db.prepare('SELECT count(*) FROM slack_profiles').pluck().get()).toBe(0);
  expect(() => s.catalog()).toThrow('stale-slack-request');
  s.db.prepare('DELETE FROM source_accounts WHERE id=?').run(s.a.id);
  expect(() => s.catalog()).toThrow();
  expect(s.db.prepare('SELECT count(*) FROM slack_conversations').pluck().get()).toBe(0);
});
