import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { open, type Db } from '../../db';
import { activateSlack } from '../../db/slack/slackAccounts';
import { acceptSlackSend, getSlackSendAttempt } from '../../db/slack/slackSendAttempts';
import { getChatDraft, saveChatDraft } from '../../db/chat/chatDrafts';
import { beginSourceOperation, getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { slackRepository } from '../../db/slack/slack';
import { party, slackMessage, slackTs } from '../../db/testing/slack';
import { setDefaultLevels } from '../../db/contacts/contactGroups';
import { listInboxSource } from '../../db/source/sourceInspection';
import type { SourceEnvelope } from '../../source/contract';
import { SlacrawlClient } from '../../connectors/slack/slacrawl-client';
import { fakeSlacrawl, FIXTURE_SESSION } from '../../connectors/slack/test-fixtures';
import { FIXTURE_TEAMS } from '../../connectors/slack/fixture-core.mjs';
import { importSlackCatalog } from '../slackSourceDriver';
import { mirrorSlackSendReceipts, runSlackSendWorker } from './slackSendWorker';
import { publishSlackSend } from './slackSendPublication';
import {
  disconnectSource,
  deleteRetainedSourceData,
  retrySourceRetention,
  type RetentionPorts,
} from '../sourceRetention';
import { retentionOperations } from '../../db/source/sourceRetentionOperations';
import { removeSourceRecords } from '../../db/source/sourceRetention';
import { removeChatAccountState } from '../../db/chat/chatRetention';
import { indexAll } from '../../db/rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { projectionStatus } from '../../db/source/sourceProjection';
import { listContactInteractions } from '../../db/contacts/contactRelations';
import { slackHandle } from '../../source/payloads/slack';
const owned: Array<{ root: string; db: Db }> = [];
afterEach(() => {
  for (const f of owned.splice(0)) {
    f.db.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
async function fixture(env: Record<string, string> = {}) {
  const now = Date.now(),
    root = mkdtempSync(join(tmpdir(), 'brief-send-owned-')),
    storeDir = join(root, 'store');
  mkdirSync(storeDir);
  const db = open(':memory:');
  owned.push({ root, db });
  const fake = fakeSlacrawl({ SLACRAWL_STUB_NOW: String(now), ...env });
  const client = new SlacrawlClient({
    binaryPath: '/fake/helper',
    storeDir,
    session: FIXTURE_SESSION,
    spawnFn: fake.spawnFn,
  });
  await client.boot({ history: 40, files: 20, search: 10, meta: 30 });
  const a = activateSlack(db, {
    teamId: FIXTURE_TEAMS.default.team,
    userId: FIXTURE_TEAMS.default.self,
    teamName: 'Test',
    teamUrl: 'https://test.slack.com',
    enterpriseId: null,
    windowDays: 90,
    now,
  });
  const sourceAccount = { id: a.id, key: a.key, generation: a.generation };
  importSlackCatalog(db, sourceAccount, a.storeEpoch, storeDir, now, new AbortController().signal, {
    markProfiles: 'all',
  });
  const conversation = db
    .prepare("SELECT conversation_id FROM slack_conversations WHERE account_id=? AND kind='im' LIMIT 1")
    .get(a.id) as { conversation_id: string };
  const target = {
    source: 'slack' as const,
    accountId: a.id,
    nativeConversationId: conversation.conversation_id,
    parentId: null,
    recipients: [],
  };
  const draft = saveChatDraft(db, { target, body: 'Provider confirmed text', revision: 0 }, now);
  const requestId = randomUUID(),
    attempt = acceptSlackSend(db, { action: 'send', draftId: draft.id, revision: draft.revision, requestId }, now);
  const spec = {
    kind: 'slack' as const,
    sourceAccount,
    binaryPath: '/fake/helper',
    storeDir,
    storeEpoch: a.storeEpoch,
    session: FIXTURE_SESSION,
    step: 'check' as const,
  };
  const options = { signal: new AbortController().signal, spawnFn: fake.spawnFn };
  const posts = () => JSON.parse(readFileSync(join(storeDir, '.fixture-state.json'), 'utf8')).posts ?? 0;
  return { db, root, storeDir, a, draft, target, attempt, requestId, spec, options, posts };
}
it('publishes one confirmed native Sent record and preserves newer local edits', async () => {
  const f = await fixture();
  const result = await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    {
      ...f.options,
      changed: () => {
        saveChatDraft(
          f.db,
          { id: f.draft.id, target: f.target, revision: f.draft.revision, body: 'Newer local text' },
          Date.now(),
        );
      },
    },
  );
  expect(result).toMatchObject({ state: 'acknowledged', published: true });
  expect(f.posts()).toBe(1);
  expect(f.db.prepare('SELECT body FROM slack_messages WHERE account_id=?').all(f.a.id)).toEqual([
    { body: 'Provider confirmed text' },
  ]);
  expect(getChatDraft(f.db, f.draft.id)?.body).toBe('Newer local text');
  await runSlackSendWorker(f.db, { action: 'check', attemptId: f.attempt.id }, f.spec, f.options);
  expect(f.posts()).toBe(1);
});
// Value: protects=an acknowledged Slack reply clears its conversation by the normal rule, with no Done mark (spec
// "The user can mark a conversation done", D7); fails_when=the published Sent record does not count as the user's
// turn, or the send writes a mark; seam=publishSlackSend + listInboxSource.
it('an acknowledged send moves the DM to Caught up through its held Sent record, with no Done mark', async () => {
  const f = await fixture();
  setDefaultLevels(f.db, { unknown: 'usual' }, 0);
  const dm = f.db
    .prepare('SELECT dm_user_id FROM slack_conversations WHERE account_id=? AND conversation_id=?')
    .get(f.a.id, f.target.nativeConversationId) as { dm_user_id: string };
  const identity = { team: FIXTURE_TEAMS.default.team, self: FIXTURE_TEAMS.default.self };
  const op = beginSourceOperation(f.db, f.a.id, 'slack-v1');
  new SourceIngestion(f.db, { slack: slackRepository }, { limits: { records: 10, bytes: 1_000_000 } }).accept(
    {
      contractVersion: 1,
      source: 'slack',
      accountId: f.a.id,
      streamId: 'slack-v1',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'incoming',
      sequence: 0,
      checkpoint: 0,
      type: 'batch',
      terminal: false,
      mutations: [
        {
          type: 'upsert',
          payload: slackMessage({
            conversation: f.target.nativeConversationId,
            kind: 'im',
            ts: slackTs(Math.floor(Date.now() / 1000) - 3_600),
            from: party(dm.dm_user_id, null, identity.team),
            identity,
          }),
        },
      ],
    } as SourceEnvelope,
    'available',
  );
  const section = (bucket: 'attention' | 'caught-up') =>
    listInboxSource(f.db, { source: 'slack', accountId: f.a.id, mode: 'prioritized', bucket, limit: 50 }).rows.map(
      (row) => row.id,
    );
  const [incoming] = section('attention');
  expect(incoming).toBeDefined();
  const result = await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    f.options,
  );
  expect(result).toMatchObject({ state: 'acknowledged', published: true });
  expect(section('attention')).toEqual([]);
  expect(section('caught-up')).toContain(incoming);
  expect(f.db.prepare('SELECT count(*) FROM inbox_conversation_done').pluck().get()).toBe(0);
});
/** The sent message's record and the records of the DM member's Contact, once Contacts are projected. */
async function dmMemberHistory(
  f: Awaited<ReturnType<typeof fixture>>,
): Promise<{ recordId: string; history: string[] }> {
  const dm = f.db
    .prepare('SELECT dm_user_id FROM slack_conversations WHERE account_id=? AND conversation_id=?')
    .get(f.a.id, f.target.nativeConversationId) as { dm_user_id: string };
  const { record_id: recordId } = f.db
    .prepare('SELECT record_id FROM slack_messages WHERE account_id=?')
    .get(f.a.id) as {
    record_id: string;
  };
  await stepContactProjection(f.db, 'US');
  await indexAll(f.db);
  for (
    let i = 0;
    i < 30 && (projectionStatus(f.db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(f.db).pending > 0);
    i++
  )
    await stepContactProjection(f.db, 'US');
  const member = f.db
    .prepare('SELECT contact_id FROM contact_identities WHERE lower(identity_value)=lower(?)')
    .get(slackHandle(FIXTURE_TEAMS.default.team, dm.dm_user_id)) as { contact_id: string } | undefined;
  return {
    recordId,
    history: member ? listContactInteractions(f.db, member.contact_id, { limit: 50 }).items.map((i) => i.recordId) : [],
  };
}
it("publishes a sent DM to the DM's member, so it reaches that person's Contact", async () => {
  const f = await fixture();
  const result = await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    f.options,
  );
  expect(result).toMatchObject({ state: 'acknowledged', published: true });
  const { recordId, history } = await dmMemberHistory(f);
  expect(history).toContain(recordId);
});
it("a helper store row without the DM's member still publishes to that member, from the catalog", async () => {
  const f = await fixture();
  // The helper holds the conversation but not its member (a row written without them): the catalog Brief holds names
  // them.
  const store = new Database(join(f.storeDir, 'slacrawl.db'));
  store
    .prepare(
      "INSERT INTO channels(id,workspace_id,name,kind,raw_json,updated_at) VALUES(?,?,'','im','{}','2026-01-01T00:00:00Z')",
    )
    .run(f.target.nativeConversationId, FIXTURE_TEAMS.default.team);
  store.close();
  const result = await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    f.options,
  );
  expect(result).toMatchObject({ state: 'acknowledged', published: true });
  const { dm_user_id: member } = f.db
    .prepare('SELECT dm_user_id FROM slack_conversations WHERE account_id=? AND conversation_id=?')
    .get(f.a.id, f.target.nativeConversationId) as { dm_user_id: string };
  const { members_json: members } = f.db
    .prepare('SELECT members_json FROM slack_messages WHERE account_id=?')
    .get(f.a.id) as { members_json: string };
  expect(members).toContain(member);
});
it('recovers a lost helper acknowledgement without another post', async () => {
  const f = await fixture({ SLACRAWL_STUB_SEND_STOP: 'after-receipt' });
  await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    f.options,
  );
  expect(getSlackSendAttempt(f.db, f.attempt.id)?.state).toBe('uncertain');
  const recovered = await runSlackSendWorker(
    f.db,
    { action: 'recover', attemptId: f.attempt.id, recoveryCutoff: Date.now() + 1 },
    f.spec,
    f.options,
  );
  expect(recovered).toMatchObject({ state: 'acknowledged', published: true });
  expect(f.posts()).toBe(1);
});
it('mirrors provider data before Keep removes helper storage and publishes after current reconnect', async () => {
  const f = await fixture({ SLACRAWL_STUB_SEND_STOP: 'after-receipt' });
  await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    f.options,
  );
  await mirrorSlackSendReceipts(f.db, { accountId: f.a.id, storeDir: f.storeDir });
  setSourceEnabled(f.db, f.a.id, false);
  rmSync(f.storeDir, { recursive: true, force: true });
  expect(getSlackSendAttempt(f.db, f.attempt.id)?.state).toBe('acknowledged');
  setSourceEnabled(f.db, f.a.id, true);
  const spec = {
    ...f.spec,
    sourceAccount: { ...f.spec.sourceAccount, generation: getSourceConnection(f.db, f.a.id).generation },
  };
  await publishSlackSend(f.db, getSlackSendAttempt(f.db, f.attempt.id)!, spec, f.options.signal);
  expect(getSlackSendAttempt(f.db, f.attempt.id)?.published).toBe(true);
  expect(f.db.prepare('SELECT count(*) n FROM slack_messages WHERE account_id=?').get(f.a.id)).toEqual({ n: 1 });
  // With the helper's store released, the catalog Brief holds still names the DM's member.
  const { recordId, history } = await dmMemberHistory(f);
  expect(history).toContain(recordId);
});

it('failed receipt mirroring keeps release pending; Retry preserves an orphaned attempt and Delete spares sibling preparation', async () => {
  const f = await fixture({ SLACRAWL_STUB_SEND_STOP: 'after-receipt' });
  await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    f.options,
  );
  expect(f.posts()).toBe(1);
  f.db.prepare('DELETE FROM chat_drafts WHERE id=?').run(f.draft.id);
  const sibling = activateSlack(f.db, {
    teamId: 'T0OTHER',
    userId: 'U0OTHER',
    teamName: 'Sibling',
    teamUrl: 'https://sibling.slack.com',
    enterpriseId: null,
    windowDays: 90,
    now: Date.now(),
  });
  f.db
    .prepare(
      "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'DSIBLING','im','Sibling',?)",
    )
    .run(sibling.id, Date.now());
  const siblingDraft = saveChatDraft(
    f.db,
    {
      target: {
        source: 'slack',
        accountId: sibling.id,
        nativeConversationId: 'DSIBLING',
        parentId: null,
        recipients: [],
      },
      body: 'Sibling private work',
      revision: 0,
    },
    Date.now(),
  );
  const owner: RetentionPorts = {
    quiesce: async () => {},
    release: async () => {
      await mirrorSlackSendReceipts(f.db, { accountId: f.a.id, storeDir: f.storeDir });
      expect(getSlackSendAttempt(f.db, f.attempt.id)?.state).toBe('acknowledged');
      expect(f.posts()).toBe(1);
      rmSync(f.storeDir, { recursive: true, force: true });
    },
    deleteRecords: async (source, accountId) => {
      await removeChatAccountState(f.db, accountId);
      removeSourceRecords(f.db, source, accountId);
    },
    cleanupFiles: async () => {},
  };
  f.db.exec(
    "CREATE TRIGGER ws09_refuse_mirror BEFORE UPDATE ON slack_send_attempts BEGIN SELECT RAISE(ABORT,'owned mirror refusal'); END",
  );
  expect((await disconnectSource(f.db, 'slack', 'keep', owner, f.a.id)).cleanup).toBe('pending');
  expect(existsSync(f.storeDir)).toBe(true);
  expect(f.posts()).toBe(1);
  expect(getSlackSendAttempt(f.db, f.attempt.id)?.state).toBe('uncertain');
  f.db.exec('DROP TRIGGER ws09_refuse_mirror');
  const pending = retentionOperations(f.db).find((operation) => operation.stage !== 'complete')!;
  expect(pending.mode).toBe('keep');
  expect((await retrySourceRetention(f.db, pending.operationId, owner)).cleanup).toBe('complete');
  expect(existsSync(f.storeDir)).toBe(false);
  expect(getSlackSendAttempt(f.db, f.attempt.id)?.state).toBe('acknowledged');
  expect(getChatDraft(f.db, siblingDraft.id)?.body).toBe('Sibling private work');
  // No helper remains to contact: Delete acts only on the retained local work.
  const localOwner = { ...owner, release: async () => {} };
  expect((await deleteRetainedSourceData(f.db, 'slack', localOwner, f.a.id)).cleanup).toBe('complete');
  expect(getSlackSendAttempt(f.db, f.attempt.id)).toBeNull();
  expect(getChatDraft(f.db, siblingDraft.id)?.body).toBe('Sibling private work');
});

/** The stub's send ledger counter; no state file means the helper never posted. */
function helperPosts(storeDir: string): number {
  const file = join(storeDir, '.fixture-state.json');
  return existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { posts?: number }).posts ?? 0) : 0;
}

it('archived target refuses before dispatch with no helper post', async () => {
  const f = await fixture();
  f.db
    .prepare('UPDATE slack_conversations SET is_archived=1 WHERE account_id=? AND conversation_id=?')
    .run(f.a.id, f.target.nativeConversationId);
  await expect(
    runSlackSendWorker(
      f.db,
      { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
      f.spec,
      f.options,
    ),
  ).rejects.toThrow('slack-send-target-unavailable');
  expect(getSlackSendAttempt(f.db, f.attempt.id)?.state).toBe('prepared');
  expect(
    f.db.prepare('SELECT state,dispatched_at FROM slack_send_authorizations WHERE attempt_id=?').all(f.attempt.id),
  ).toEqual([{ state: 'prepared', dispatched_at: null }]);
  expect(helperPosts(f.storeDir)).toBe(0);
});

it('a helper stopped before posting leaves the attempt uncertain, never Not sent, with no post', async () => {
  // SLACRAWL_STUB_SEND_STOP=before-dispatch exits after the payload reached the helper: Brief cannot prove that
  // nothing was posted, so the outcome is Delivery uncertain and a check finds nothing to confirm.
  const f = await fixture({ SLACRAWL_STUB_SEND_STOP: 'before-dispatch' });
  const settled = await runSlackSendWorker(
    f.db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    f.options,
  );
  expect(settled).toMatchObject({ state: 'uncertain', error: 'slack-send-response-lost' });
  const checked = await runSlackSendWorker(f.db, { action: 'check', attemptId: f.attempt.id }, f.spec, f.options);
  expect(checked.state).toBe('uncertain');
  expect(helperPosts(f.storeDir)).toBe(0);
});
