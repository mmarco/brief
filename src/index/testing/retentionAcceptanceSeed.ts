/** Offline, test-process-only WS-09 setup. Never imported by production. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { open } from '../../db';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../../db/source/sourceAccounts';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { fixturePayload } from './sourceFixture';
import { SourceIngestion } from '../sourceIngestion';
import type { SourcePayload } from '../../source/contract';
import { openAt } from '../../db/testing/openAt';
import { acceptImessageBatch } from '../../db/imessage/imessageSendAttempts';
import { lstatFile } from '../../shared/node/fileStat';
import { createChatWithFirstTurn, insertAssistantMessage, insertToolCall, finishToolCall } from '../../db/ask/chats';

import { ownedRoot, assertOwnedRetentionLab, type OwnedRetentionLab, type Scenario } from './retentionAcceptance';
const AT = 1_792_800_000_000;
const MARKER = '.ws09-owned.json';
export async function seedOwnedRetentionLab(root: string, scenario: Scenario): Promise<OwnedRetentionLab> {
  const full = ownedRoot(root);
  if (readdirSync(full).length) throw new Error('ws09-owned-empty-root-required');
  writeFileSync(join(full, MARKER), JSON.stringify({ root: full, id: randomUUID(), scenario }), { flag: 'wx' });
  const profileDir = join(full, 'profile');
  mkdirSync(profileDir);
  const lab: OwnedRetentionLab = {
    root: full,
    profileDir,
    dbPath: join(profileDir, 'brief.db'),
    accounts: [],
    records: [],
  };
  const db = scenario === 'legacy' ? openAt(lab.dbPath, 78) : open(lab.dbPath);
  try {
    const source = scenario === 'drive-versions' ? 'google-drive' : 'gmail';
    const repository = RETRIEVAL_REPOSITORIES[source];
    const ingest = new SourceIngestion(
      db,
      { [source]: repository },
      { limits: { records: 50, bytes: 1_000_000 }, now: () => AT },
    );
    for (const alias of ['A', 'B']) {
      const accountKey = `ws09-${alias.toLowerCase()}@example.test`;
      const account = ensureSourceAccount(db, source, accountKey);
      lab.accounts.push({ alias, source, accountId: account.id, accountKey });
      setSourceEnabled(db, account.id, true);
      beginSourceOperation(db, account.id, 'main');
      const connection = getSourceConnection(db, account.id);
      for (const [index, word] of ['ws09-version-a', 'ws09-version-b'].entries()) {
        let payload = fixturePayload('same-native-key', source);
        payload = {
          ...payload,
          title: `WS09 ${alias}`,
          body: `${word} account ${alias}`,
          bodyStatus: 'ok',
        } as SourcePayload;
        if (payload.source === 'google-drive')
          payload = {
            ...payload,
            providerRevision: String(index + 1),
            readProviderRevision: String(index + 1),
            readAt: AT,
            ownedByMe: true,
          };
        ingest.accept(
          {
            type: 'batch',
            contractVersion: 1,
            source,
            accountId: account.id,
            streamId: 'main',
            ingestionOperationId: connection.ingestion_operation_id!,
            generation: connection.generation,
            batchId: `${alias}-${index}`,
            sequence: index,
            checkpoint: { cursor: index },
            terminal: false,
            mutations: [{ type: 'upsert', payload }],
          },
          'available',
        );
      }
      const record = readSourceRecords(db, account.id, ['same-native-key']).get('same-native-key');
      if (!record) throw new Error('ws09-record-not-seeded');
      lab.records.push({
        alias: `RECORD-${alias}`,
        accountAlias: alias,
        recordId: record.id,
        nativeKey: record.native_key,
      });
      // LAB startup must not schedule acquisition or contact a provider.
      setSourceEnabled(db, account.id, false);
    }
    if (scenario === 'private-work') {
      const account = ensureSourceAccount(db, 'imessage', 'ws09:messages');
      lab.accounts.push({ alias: 'MESSAGES', source: 'imessage', accountId: account.id, accountKey: 'ws09:messages' });
      setSourceEnabled(db, account.id, true);
      const bytes = Buffer.from('ws09 immutable file');
      const file = {
        id: 'a'.repeat(64),
        filename: 'approved.txt',
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      const batch = acceptImessageBatch(
        db,
        {
          accountId: account.id,
          draftId: 'discarded-origin',
          revision: 1,
          accountGeneration: getSourceConnection(db, account.id).generation,
          storeIdentity: 'fixture-store',
          target: { kind: 'direct', address: '+14155550123' },
          service: 'imessage',
          body: '',
          files: [file],
        },
        AT,
      );
      const relativePath = `${account.id}/owned/approved.txt`;
      const filePath = join(profileDir, 'chat-draft-files', relativePath);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, bytes);
      // Use the production identity owner: raw numeric Windows inode IDs can lose precision.
      const facts = await lstatFile(filePath);
      db.prepare(
        'INSERT INTO imessage_send_file_leases(part_id,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run(
        batch.parts[0]!.id,
        file.id,
        account.id,
        relativePath,
        file.filename,
        file.bytes,
        file.sha256,
        facts.dev,
        facts.ino,
      );
      // This is an offline recovery-state fixture, never a transport call or authorization.
      db.prepare("UPDATE imessage_send_parts SET state='uncertain',error_code='fixture-response-lost' WHERE id=?").run(
        batch.parts[0]!.id,
      );
      setSourceEnabled(db, account.id, false);
    }
    if (scenario === 'legacy') {
      const record = lab.records[0]!,
        account = lab.accounts[0]!;
      const { userMessageId } = createChatWithFirstTurn(db, { question: 'Inspect owned legacy evidence' }, AT);
      const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, AT);
      const call = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'search', arguments: {} }, AT);
      finishToolCall(
        db,
        {
          toolCallId: call,
          ok: true,
          resultText: JSON.stringify({ records: [{ id: record.recordId, text: 'ws09-legacy-snippet' }] }),
          sent: [
            {
              sentAs: 'snippet',
              entry: {
                contentId: record.recordId,
                source: 'gmail',
                reference: { kind: 'source', source: 'gmail', accountId: account.accountId, recordId: record.recordId },
                sentRevision: 2,
                context: 'work',
                timestamp: AT,
                title: 'WS09 legacy',
                threadId: null,
                bodyStatus: 'ok',
                deepLink: null,
                participants: [],
                metadataLines: [],
                topics: [],
                bodyMd: 'ws09-legacy-snippet',
              },
            },
          ],
        },
        AT,
      );
    }
  } finally {
    db.close();
  }
  assertOwnedRetentionLab(lab);
  return lab;
}
