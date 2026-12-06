/** WS-09: composed production owners on one offline, disposable profile. */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../src/db';
import { seedOwnedRetentionLab, type OwnedRetentionLab } from '../src/index/testing/retentionAcceptance';
import { createChatWithFirstTurn, insertAssistantMessage, insertToolCall, finishToolCall } from '../src/db/ask/chats';
import { materializeToolCall } from '../src/db/ask/sourceEvidence';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from '../src/db/source/sourceRecordPurge';
import { getSourceRecord } from '../src/db/source/sourceRecords';
import { markAccessLost, retainSourceDeletion } from '../src/db/source/sourceLifecycle';
import { removeSourceRecords } from '../src/db/source/sourceRetention';
import { retentionOperations } from '../src/db/source/sourceRetentionOperations';
import {
  disconnectSource,
  deleteRetainedSourceData,
  retrySourceRetention,
  type RetentionPorts,
} from '../src/main/sourceRetention';
import { removeChatAccountState } from '../src/db/chat/chatRetention';
import { cleanupChatDraftFiles } from '../src/main/workers/chatDraftFileWorker';
import { getRecords } from '../src/mcp/tools/getRecord';
import { toolDeps } from '../src/mcp/tools/testing';

const NOW = 1_792_800_000_000;
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
async function lab(scenario: 'two-accounts' | 'drive-versions' | 'private-work'): Promise<OwnedRetentionLab> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-ws09-')));
  roots.push(root);
  return seedOwnedRetentionLab(root, scenario);
}
function ports(db: Db, failRelease = false): RetentionPorts & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    quiesce: async () => {
      events.push('quiesce');
    },
    release: async () => {
      events.push('release');
      if (failRelease) throw new Error('owned-release-failed');
    },
    deleteRecords: async (source, account) => {
      events.push('delete');
      await removeChatAccountState(db, account);
      removeSourceRecords(db, source, account);
    },
    cleanupFiles: async () => {
      events.push('cleanup');
    },
  };
}
async function answer(db: Db, ids: string[]) {
  const result = await getRecords(toolDeps(db), { ids });
  if (!result.ok) throw new Error(result.error);
  const { userMessageId } = createChatWithFirstTurn(db, { question: 'What is the held plan?' }, NOW);
  const calls: string[] = [];
  for (let branch = 0; branch < 2; branch++) {
    const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
    const call = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} }, NOW);
    finishToolCall(
      db,
      {
        toolCallId: call,
        ok: true,
        resultText: JSON.stringify(result.data),
        sent: result.sent,
        owners: result.owners ?? [],
      },
      NOW,
    );
    db.prepare("UPDATE chat_messages SET content=?,status='complete' WHERE id=?").run(
      'Generated quotation: ws09-version-b',
      assistantMessageId,
    );
    calls.push(call);
  }
  const view = (id: string, purpose: 'display' | 'replay' = 'display') =>
    materializeToolCall(db, { id, result_text: null, record_ids_json: JSON.stringify(ids) }, purpose).text ?? '';
  return { calls, view };
}

describe('WS-09 composed source evidence and account lifecycle', () => {
  it('same native key in sibling account survives every A version purge across saved branches', async () => {
    const fixture = await lab('two-accounts');
    const db = open(fixture.dbPath);
    try {
      const [a, b] = fixture.records;
      const saved = await answer(db, [a!.recordId, b!.recordId]);
      const before = db.prepare('SELECT id,content FROM chat_messages ORDER BY rowid').all();
      const sibling = db
        .prepare('SELECT * FROM source_record_versions WHERE record_id=? ORDER BY seq')
        .all(b!.recordId);
      for (const call of saved.calls) expect(saved.view(call)).toContain('account A');
      const job = acceptRecordDeletion(db, previewRecordDeletion(db, a!.recordId)!, NOW);
      for (const call of saved.calls) {
        expect(saved.view(call, 'replay')).not.toContain('account A');
        expect(saved.view(call)).not.toContain('WS09 A');
        expect(saved.view(call)).toContain('account B');
      }
      expect(runRecordPurgePages(db, job.id).status).toBe('complete');
      expect(db.prepare('SELECT * FROM source_record_versions WHERE record_id=?').all(a!.recordId)).toEqual([]);
      expect(
        db.prepare('SELECT * FROM source_record_versions WHERE record_id=? ORDER BY seq').all(b!.recordId),
      ).toEqual(sibling);
      expect(db.prepare('SELECT id,content FROM chat_messages ORDER BY rowid').all()).toEqual(before);
    } finally {
      db.close();
    }
  });

  it.each(['current', 'deleted-at-source', 'access-lost'] as const)(
    'Drive %s: Keep/reopen preserves exact versions; Delete purges evidence and preserves sibling',
    async (state) => {
      const fixture = await lab('drive-versions');
      let db = open(fixture.dbPath);
      try {
        const a = fixture.records[0]!,
          b = fixture.records[1]!,
          account = fixture.accounts[0]!;
        const saved = await answer(db, [a.recordId]);
        const record = getSourceRecord(db, a.recordId)!;
        const evidence = { reason: 'controlled-test-proof', observedAt: NOW, sourceDeletedAt: NOW };
        db.transaction(() => {
          if (state === 'access-lost') markAccessLost(db, record, evidence);
          if (state === 'deleted-at-source') retainSourceDeletion(db, record, evidence);
        })();
        const versions = db
          .prepare('SELECT * FROM source_record_versions WHERE record_id=? ORDER BY seq')
          .all(a.recordId);
        const kept = await disconnectSource(db, 'google-drive', 'keep', ports(db), account.accountId);
        expect(kept.cleanup).toBe('complete');
        db.close();
        db = open(fixture.dbPath);
        expect(
          db.prepare('SELECT * FROM source_record_versions WHERE record_id=? ORDER BY seq').all(a.recordId),
        ).toEqual(versions);
        const callRow = { id: saved.calls[0]!, result_text: null, record_ids_json: JSON.stringify([a.recordId]) };
        expect(materializeToolCall(db, callRow, 'display').text).toContain('ws09-version-b');
        const replay = materializeToolCall(db, callRow, 'replay').text;
        if (state === 'access-lost') expect(replay).not.toContain('ws09-version-b');
        else expect(replay).toContain('ws09-version-b');
        const deleted = await deleteRetainedSourceData(db, 'google-drive', ports(db), account.accountId);
        expect(deleted.cleanup).toBe('complete');
        expect(
          db.prepare('SELECT count(*) FROM source_record_versions WHERE record_id=?').pluck().get(a.recordId),
        ).toBe(0);
        expect(materializeToolCall(db, callRow).text).not.toContain('ws09-version-b');
        expect(
          db.prepare('SELECT count(*) FROM source_record_versions WHERE record_id=?').pluck().get(b.recordId),
        ).toBe(2);
      } finally {
        if (db.open) db.close();
      }
    },
  );

  it('failed Keep release remains pending and retries the same choice without losing versions', async () => {
    const fixture = await lab('drive-versions');
    const db = open(fixture.dbPath);
    try {
      const account = fixture.accounts[0]!;
      const pending = await disconnectSource(db, 'google-drive', 'keep', ports(db, true), account.accountId);
      expect(pending.cleanup).toBe('pending');
      const operation = retentionOperations(db).find((operation) => operation.stage !== 'complete')!;
      expect(operation.mode).toBe('keep');
      const retried = await retrySourceRetention(db, operation.operationId, ports(db));
      expect(retried.cleanup).toBe('complete');
      expect(db.prepare('SELECT count(*) FROM source_record_versions').pluck().get()).toBe(4);
    } finally {
      db.close();
    }
  });

  it('Keep holds an orphaned uncertain attempt and bytes; Delete cleans its lease without sending or touching a sibling file', async () => {
    const fixture = await lab('private-work');
    const db = open(fixture.dbPath);
    try {
      const account = fixture.accounts.find((account) => account.source === 'imessage')!;
      const filesRoot = join(fixture.profileDir, 'chat-draft-files');
      const lease = db.prepare('SELECT relative_path FROM imessage_send_file_leases').get() as {
        relative_path: string;
      };
      const approved = join(filesRoot, lease.relative_path);
      const sibling = join(filesRoot, 'independent.txt');
      writeFileSync(sibling, 'sibling bytes');
      const bytes = readFileSync(approved);
      const kept = await disconnectSource(db, 'imessage', 'keep', ports(db), account.accountId);
      expect(kept.cleanup).toBe('complete');
      expect(db.prepare('SELECT state FROM imessage_send_parts').pluck().get()).toBe('uncertain');
      expect(readFileSync(approved)).toEqual(bytes);
      expect(db.prepare('SELECT count(*) FROM imessage_send_authorizations').pluck().get()).toBe(0);
      const owner = ports(db);
      owner.cleanupFiles = async (_source, accountId) => {
        owner.events.push('cleanup');
        await cleanupChatDraftFiles(db, filesRoot, accountId);
      };
      const deleted = await deleteRetainedSourceData(db, 'imessage', owner, account.accountId);
      expect(deleted.cleanup).toBe('complete');
      expect(owner.events.indexOf('quiesce')).toBeLessThan(owner.events.indexOf('delete'));
      expect(db.prepare('SELECT count(*) FROM imessage_send_batches').pluck().get()).toBe(0);
      expect(db.prepare('SELECT count(*) FROM imessage_send_file_leases').pluck().get()).toBe(0);
      expect(existsSync(approved)).toBe(false);
      expect(readFileSync(sibling, 'utf8')).toBe('sibling bytes');
    } finally {
      db.close();
    }
  });
});
