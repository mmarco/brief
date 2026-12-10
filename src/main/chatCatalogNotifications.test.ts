import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../db';
import { setChatFollow } from '../db/chat/chatLocalState';
import { slackHarness, catalogEntry, slackMessage, party } from '../db/testing/slack';
import type { SlackSourceSpec } from './slackSourceDriver';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import type { WhatsappSourceSpec } from './whatsappSourceDriver';
const run = vi.hoisted(() => vi.fn());
vi.mock('./slackSourceDriver.js', () => ({ runSlackSpec: run }));
vi.mock('./whatsappSourceDriver.js', () => ({ runWhatsappSpec: run }));
// A Slack run takes the workspace's page lease; here the run itself is the fake above.
vi.mock('./workers/browserLeaseClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./workers/browserLeaseClient.js')>()),
  withWorkerAccountPage: (_spec: unknown, work: (page: unknown) => Promise<unknown>) => work('fake-page'),
}));
import { runTrackedSourceSpec, type SourceDispatchEnv } from './sourceDispatch';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  run.mockReset();
});
afterEach(() => db.close());
it('reports committed catalog changes independently of records, including a later failed run and excluding no-op/file reads', async () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  const spec = {
    kind: 'slack',
    step: 'check',
    sourceAccount: { id: h.account, key: 'slack:T0FIXTURE:U0ME', generation: 1 },
    storeDir: 'unused',
    storeEpoch: 'unused',
    browser: {
      endpoint: '',
      account: { provider: 'slack', accountKey: 'slack:T0FIXTURE:U0ME' },
      origins: PROVIDER_ORIGINS.slack,
    },
  } as SlackSourceSpec;
  const env = { signal: new AbortController().signal, phoneRegion: 'US' } as SourceDispatchEnv;
  const result = { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 };
  run.mockImplementation(async () => {
    db.prepare('UPDATE slack_conversations SET starred=1,muted=1 WHERE account_id=?').run(h.account);
    return result;
  });
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({
    result: { changedAccounts: [], chatCatalogAccounts: [h.account] },
  });
  run.mockResolvedValue(result);
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({
    result: { changedAccounts: [], chatCatalogAccounts: [] },
  });
  run.mockImplementation(async () => {
    db.prepare('UPDATE slack_conversations SET starred=0 WHERE account_id=?').run(h.account);
    throw new Error('later-failure');
  });
  await expect(runTrackedSourceSpec(db, 'unused', spec, env)).rejects.toMatchObject({
    changedAccounts: [],
    chatCatalogAccounts: [h.account],
  });
  run.mockResolvedValue(result);
  expect(await runTrackedSourceSpec(db, 'unused', { ...spec, step: 'files' }, env)).toEqual({
    type: 'backfill',
    result,
  });
});
it('reports membership-only publication without source mutations, and excludes rollback and repeated facts', async () => {
  const h = slackHarness([catalogEntry('G1', 'mpim', { name: 'mpdm-test-1' })], db);
  const spec = {
    kind: 'slack',
    step: 'check',
    sourceAccount: { id: h.account, key: 'slack:T0FIXTURE:U0ME', generation: 1 },
    storeDir: 'unused',
    storeEpoch: 'unused',
    browser: {
      endpoint: '',
      account: { provider: 'slack', accountKey: 'slack:T0FIXTURE:U0ME' },
      origins: PROVIDER_ORIGINS.slack,
    },
  } as SlackSourceSpec;
  const env = { signal: new AbortController().signal, phoneRegion: 'US' } as SourceDispatchEnv,
    result = { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 };
  run.mockImplementation(async () => {
    db.prepare(
      'UPDATE slack_conversations SET member_ids_json=\'["UANA"]\',members_acquired_at=1 WHERE account_id=?',
    ).run(h.account);
    return result;
  });
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({
    result: { changedAccounts: [], chatCatalogAccounts: [h.account] },
  });
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({
    result: { changedAccounts: [], chatCatalogAccounts: [] },
  });
  run.mockImplementation(async () => {
    db.transaction(() => {
      db.prepare("UPDATE slack_conversations SET member_ids_json='[]'").run();
      throw Error('rollback');
    })();
    return result;
  });
  await expect(runTrackedSourceSpec(db, 'unused', spec, env)).rejects.toMatchObject({
    changedAccounts: [],
    chatCatalogAccounts: [],
  });
});

it('ignores subscription-only changes without affecting held relevance', async () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000001',
      threadTs: '1700000000.000001',
      replyCount: 1,
      from: party('U1'),
    }),
  ]);
  db.prepare(
    "INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed) VALUES(?,'C1','1700000000.000001',1)",
  ).run(h.account);
  const records = db.prepare('SELECT * FROM source_records').all();
  const spec = {
    kind: 'slack',
    step: 'check',
    sourceAccount: { id: h.account, key: 'slack:T0FIXTURE:U0ME', generation: 1 },
    storeDir: 'unused',
    storeEpoch: 'unused',
    browser: {
      endpoint: '',
      account: { provider: 'slack', accountKey: 'slack:T0FIXTURE:U0ME' },
      origins: PROVIDER_ORIGINS.slack,
    },
  } as SlackSourceSpec;
  const env = { signal: new AbortController().signal, phoneRegion: 'US' } as SourceDispatchEnv,
    result = { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 };
  run.mockImplementation(async () => {
    db.prepare('UPDATE slack_threads SET subscribed=0 WHERE account_id=?').run(h.account);
    return result;
  });
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({
    result: { changedAccounts: [], chatCatalogAccounts: [] },
  });
  expect(db.prepare('SELECT * FROM source_records').all()).toEqual(records);
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({ result: { changedAccounts: [] } });
  run.mockImplementation(async () => {
    db.transaction(() => {
      db.prepare('UPDATE slack_threads SET subscribed=1').run();
      throw Error('rollback');
    })();
    return result;
  });
  await expect(runTrackedSourceSpec(db, 'unused', spec, env)).rejects.toMatchObject({ changedAccounts: [] });
  run.mockImplementation(async () => {
    db.prepare('UPDATE slack_threads SET subscribed=1').run();
    throw Error('after-commit');
  });
  await expect(runTrackedSourceSpec(db, 'unused', spec, env)).rejects.toMatchObject({ changedAccounts: [] });
  setChatFollow(
    db,
    { source: 'slack', accountId: h.account, nativeConversationId: 'C1', parentId: '1700000000.000001' },
    true,
    1,
  );
  run.mockImplementation(async () => {
    db.prepare('UPDATE slack_threads SET subscribed=0').run();
    return result;
  });
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({ result: { changedAccounts: [] } });
});
it('publishes equal-total broadcast membership replacement and commits before later failures', async () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000001',
      threadTs: '1700000000.000001',
      replyCount: 1,
      from: party('U1'),
    }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000001.000001',
      threadTs: '1700000001.000001',
      replyCount: 1,
      from: party('U1'),
    }),
  ]);
  const { publishSlackChatMentions } = await import('../db/slack/slackChatMentions'),
    { slackAccount } = await import('../db/slack/slackAccounts'),
    { getSourceConnection } = await import('../db/source/sourceAccounts');
  const account = { id: h.account, key: 'unused', generation: getSourceConnection(db, h.account).generation },
    epoch = slackAccount(db, h.account)!.epoch;
  const facts = ['message:C1:1700000000.000001', 'message:C1:1700000001.000001'].map((key) => {
    const record = h.record(key);
    return { nativeKey: key, inputHash: record.input_hash, mask: 0 };
  });
  publishSlackChatMentions(db, account, epoch, [{ ...facts[0]!, mask: 1 }, facts[1]!], 1);
  const spec = {
      kind: 'slack',
      step: 'check',
      sourceAccount: account,
      storeDir: 'unused',
      storeEpoch: epoch,
      browser: {
        endpoint: '',
        account: { provider: 'slack', accountKey: account.key },
        origins: PROVIDER_ORIGINS.slack,
      },
    } as SlackSourceSpec,
    env = { signal: new AbortController().signal, phoneRegion: 'US' } as SourceDispatchEnv;
  run.mockImplementation(async () => {
    publishSlackChatMentions(db, account, epoch, [facts[0]!, { ...facts[1]!, mask: 2 }], 2);
    throw Error('later-failure');
  });
  await expect(runTrackedSourceSpec(db, 'unused', spec, env)).rejects.toMatchObject({ changedAccounts: [h.account] });
  run.mockResolvedValue({ batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 });
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({ result: { changedAccounts: [] } });
});

it('announces a WhatsApp account whose only change is a newly starred message, and not an identical check', async () => {
  const { activateWhatsapp, whatsappStoreFor } = await import('../db/whatsapp/whatsappAccounts');
  const { publishWhatsappStarred } = await import('../db/whatsapp/whatsappStarred');
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    rebind: true,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: 1,
  });
  const store = whatsappStoreFor(db, account.id)!;
  const spec = {
    kind: 'whatsapp',
    step: 'messages',
    sourceAccount: account,
    storeDir: 'unused',
    storeEpoch: store.epoch,
    ownJid: '14155552699@s.whatsapp.net',
    backfillDays: 365,
    // A WhatsApp run takes the account's page lease; the mocked lease hands the run a fake page.
    browser: {
      endpoint: '',
      account: { provider: 'whatsapp', accountKey: account.key },
      origins: PROVIDER_ORIGINS.whatsapp,
    },
  } as WhatsappSourceSpec;
  const env = { signal: new AbortController().signal, phoneRegion: 'US' } as SourceDispatchEnv,
    result = { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 };
  const publish = (msgId: string) =>
    publishWhatsappStarred(db, {
      accountId: account.id,
      generation: account.generation,
      storeEpoch: store.epoch,
      rows: [{ chatJid: 'ana@s.whatsapp.net', msgId, starredAt: 1000 }],
      now: 1,
    });
  const records = db.prepare('SELECT * FROM source_records').all();
  run.mockImplementation(async () => {
    publish('m1');
    return result;
  });
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({
    result: { changedAccounts: [account.id] },
  });
  expect(db.prepare('SELECT * FROM source_records').all()).toEqual(records);
  expect(await runTrackedSourceSpec(db, 'unused', spec, env)).toMatchObject({ result: { changedAccounts: [] } });
  run.mockImplementation(async () => {
    publish('m2');
    throw Error('later-failure');
  });
  await expect(runTrackedSourceSpec(db, 'unused', spec, env)).rejects.toMatchObject({ changedAccounts: [account.id] });
});
