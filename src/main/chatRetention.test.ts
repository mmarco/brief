import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, realpath, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import { seedRecord } from '../db/rag/testing';
import { slackHarness, catalogEntry, slackMessage, party } from '../db/testing/slack';
import { saveChatDraft, getChatDraft } from '../db/chat/chatDrafts';
import { setChatFavorite, setChatFollow } from '../db/chat/chatLocalState';
import { removeChatAccountState } from '../db/chat/chatRetention';
import { stageDraftFileIntents } from '../db/chat/chatDraftFiles';
import { createChatWithFirstTurn, getChat } from '../db/ask/chats';
import { removeSourceRecords } from '../db/source/sourceRetention';
import { disconnectSource, type RetentionPorts } from './sourceRetention';
import { copyChatDraftFile, cleanupChatDraftFiles } from './workers/chatDraftFileWorker';
import { openSelectedSourceFile } from './storage/sourceFileSafety';
import { chatReadJobAccounts, getChatReadJob, snapshotChatReadJob, stepChatReadJob } from '../db/chat/chatReadJobs';
let db: Db, owned: string;
beforeEach(async () => {
  db = open(':memory:');
  owned = await realpath(await mkdtemp(join(tmpdir(), 'brief-retention-owned-')));
});
afterEach(async () => {
  db.close();
  await rm(owned, { recursive: true, force: true });
});
for (const source of ['slack', 'imessage', 'whatsapp'] as const)
  it(`${source} Keep preserves local work; Delete removes its local choices/copies and preserves Ask plus other accounts`, async () => {
    const h = source === 'slack' ? slackHarness([catalogEntry('C1', 'channel')], db) : null;
    h?.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') })]);
    const record = h
      ? h.record('message:C1:1700000000.000001')
      : seedRecord(db, source as 'imessage' | 'whatsapp', 'm');
    const native = source === 'slack' ? 'C1' : source === 'imessage' ? 'chat' : '14155552671@s.whatsapp.net';
    const ref = { source, accountId: record.account_id, nativeConversationId: native };
    const draft = saveChatDraft(
      db,
      { revision: 0, body: 'Local work', target: { ...ref, parentId: null, recipients: [] } },
      1,
    );
    const other = seedRecord(db, source === 'whatsapp' ? 'imessage' : 'whatsapp', 'other');
    const otherDraft = saveChatDraft(
      db,
      {
        revision: 0,
        body: 'Other local work',
        target: {
          source: source === 'whatsapp' ? 'imessage' : 'whatsapp',
          accountId: other.account_id,
          nativeConversationId: source === 'whatsapp' ? 'chat' : '14155552671@s.whatsapp.net',
          parentId: null,
          recipients: [],
        },
      },
      1,
    );
    db.prepare(
      "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('contact','Current person',1,1)",
    ).run();
    setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, 1);
    setChatFavorite(db, { kind: 'contact', contactId: 'contact' }, true, 1);
    setChatFavorite(db, { kind: 'search', query: 'budget' }, true, 1);
    if (source !== 'whatsapp')
      setChatFollow(db, { ...ref, parentId: source === 'slack' ? '1700000000.000001' : 'm' }, true, 1);
    const ask = createChatWithFirstTurn(db, { question: 'App-wide saved evidence' }, 1),
      beforeAsk = getChat(db, ask.chatId);
    const original = join(owned, 'original.txt');
    await writeFile(original, 'original bytes');
    const opened = await openSelectedSourceFile(original);
    await opened.file.close();
    const file = stageDraftFileIntents(
        db,
        draft.id,
        [{ filename: 'original.txt', bytes: opened.identity.size }],
        2,
      )[0]!,
      root = join(owned, 'chat-draft-files');
    await copyChatDraftFile(db, root, { fileId: file.id, path: original, identity: opened.identity });
    const ports: RetentionPorts = {
      quiesce: async () => {},
      release: async () => {},
      deleteRecords: async (_s, account) => {
        await removeChatAccountState(db, account);
        await cleanupChatDraftFiles(db, root, account);
        removeSourceRecords(db, source, account);
      },
      cleanupFiles: async () => {},
    };
    expect(await disconnectSource(db, source, 'keep', ports, record.account_id)).toEqual({ cleanup: 'complete' });
    expect(getChatDraft(db, draft.id)?.files[0]?.state).toBe('ready');
    expect(await readFile(join(root, file.relative_path), 'utf8')).toBe('original bytes');
    expect(await disconnectSource(db, source, 'delete', ports, record.account_id)).toEqual({ cleanup: 'complete' });
    expect(getChatDraft(db, draft.id)).toBeNull();
    expect(getChatDraft(db, otherDraft.id)?.body).toBe('Other local work');
    expect(db.prepare('SELECT kind FROM chat_favorites ORDER BY kind').all()).toEqual([
      { kind: 'contact' },
      { kind: 'search' },
    ]);
    expect(
      db.prepare('SELECT count(*) FROM chat_follow_overrides WHERE account_id=?').pluck().get(record.account_id),
    ).toBe(0);
    await expect(readFile(join(root, file.relative_path))).rejects.toThrow();
    expect(await readFile(original, 'utf8')).toBe('original bytes');
    expect(getChat(db, ask.chatId)).toEqual(beforeAsk);
  });
it('Delete prunes account-owned read jobs and preserves the rest of a paused mixed-account snapshot', async () => {
  const now = Date.UTC(2026, 9, 1);
  const first = seedRecord(db, 'imessage', 'a', {
    accountKey: 'first',
    edit: (p) => {
      p.timestamp = now;
    },
  });
  const second = seedRecord(db, 'imessage', 'b', {
    accountKey: 'second',
    edit: (p) => {
      p.timestamp = now;
    },
  });
  const scope = { sources: ['imessage'] as const, accountIds: [] };
  const mixed = snapshotChatReadJob(db, { ...scope, sources: [...scope.sources] }, now);
  const own = snapshotChatReadJob(db, { sources: ['imessage'], accountIds: [first.account_id] }, now);
  db.prepare("UPDATE chat_mark_read_jobs SET state='paused'").run();
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(first.account_id);
  await removeChatAccountState(db, first.account_id);
  expect(getChatReadJob(db, own.id)).toBeNull();
  expect(getChatReadJob(db, mixed.id)).toMatchObject({ state: 'paused', total: 2, processed: 1, skipped: 1 });
  expect(chatReadJobAccounts(db, mixed.id)).toEqual([second.account_id]);
  expect(db.prepare('SELECT account_id,record_id FROM chat_mark_read_records').all()).toEqual([
    { account_id: second.account_id, record_id: second.id },
  ]);
  expect(db.prepare('SELECT scope_json FROM chat_mark_read_jobs').pluck().get()).not.toContain(first.account_id);
  // A later account was never accepted into this job, even though its original scope was All accounts.
  seedRecord(db, 'imessage', 'later', {
    accountKey: 'third',
    edit: (p) => {
      p.timestamp = now;
    },
  });
  expect(chatReadJobAccounts(db, mixed.id)).toEqual([second.account_id]);
  // As before the pause this test applied: the job runs on with only the remaining account's record.
  db.prepare("UPDATE chat_mark_read_jobs SET state='running' WHERE id=?").run(mixed.id);
  expect(stepChatReadJob(db, mixed.id, now)).toMatchObject({ state: 'complete', total: 2, processed: 2, skipped: 1 });
  expect(db.prepare('SELECT record_id FROM record_read_state').pluck().all()).toEqual([second.id]);
});
