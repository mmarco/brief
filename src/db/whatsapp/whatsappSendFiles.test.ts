import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { open, type Db } from '../index';
import { activateWhatsapp, createPairingStore } from './whatsappAccounts';
import { saveWhatsappPreparation } from './whatsappSendPreparation';
import { acceptWhatsappSend, claimWhatsappOperation, settleWhatsappOperation } from './whatsappSendAttempts';
import { getWhatsappOperationExecution } from './whatsappSendExecution';
import { authorizeWhatsappRemaining, retryWhatsappOperation } from './whatsappSendSuccessors';
import { releaseWhatsappFileLeases } from './whatsappSendFiles';
import { stageDraftFileIntents, draftFileRow } from '../chat/chatDraftFiles';
import { discardChatDraft, getChatDraft } from '../chat/chatDrafts';
import {
  cleanupChatDraftFiles,
  copyChatDraftFile,
  verifiedChatDraftFile,
} from '../../main/workers/chatDraftFileWorker';
import { openSelectedSourceFile } from '../../main/storage/sourceFileSafety';
import { seedRecord } from '../rag/testing';
import { publishWhatsappSentFile, verifiedWhatsappFile } from '../../main/storage/whatsappFileStore';

let db: Db, owned: string, root: string, accountId: string, storeBinding: string, generation: number;
const own = '14155552699@s.whatsapp.net',
  peer = '14155552671@s.whatsapp.net';
beforeEach(async () => {
  owned = await realpath(await mkdtemp(join(tmpdir(), 'brief-wa-send-')));
  root = join(owned, 'private');
  db = open(join(owned, 'owned.db'));
  const store = createPairingStore(db, 1);
  storeBinding = store.store_epoch;
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: own,
    lowerBound: 0,
    now: 1,
  });
  accountId = account.id;
  generation = account.generation;
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('draft',?,'whatsapp',?,NULL,'',1,1,1)",
  ).run(accountId, peer);
  saveWhatsappPreparation(
    db,
    'draft',
    1,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    2,
  );
});
afterEach(async () => {
  db.close();
  await rm(owned, { recursive: true, force: true });
});

it('copies acknowledged leased bytes into the exact source attachment reservation', async () => {
  const original = join(owned, 'outbound.txt');
  await writeFile(original, 'private bytes');
  const selected = await openSelectedSourceFile(original);
  await selected.file.close();
  const row = stageDraftFileIntents(db, 'draft', [{ filename: 'outbound.txt', bytes: selected.identity.size }], 2)[0]!;
  await copyChatDraftFile(db, root, { fileId: row.id, path: original, identity: selected.identity });
  const ready = draftFileRow(db, row.id)!;
  const revision = getChatDraft(db, 'draft')!.revision;
  saveWhatsappPreparation(
    db,
    'draft',
    revision,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    3,
  );
  const batch = acceptWhatsappSend(
    db,
    {
      draftId: 'draft',
      revision: revision + 1,
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      targetJid: peer,
      text: '',
      mentions: [],
      quote: null,
      files: [
        {
          id: row.id,
          sha256: ready.digest!,
          bytes: ready.bytes!,
          filename: ready.filename,
          mime: 'text/plain',
          presentation: 'document',
        },
      ],
    },
    4,
  );
  const nativeId = 'native-outbound-file';
  seedRecord(db, 'whatsapp', nativeId, {
    accountId,
    edit: (payload) => {
      if (payload.source !== 'whatsapp') throw new Error('wrong fixture source');
      payload.nativeKey = JSON.stringify([peer, nativeId]);
      payload.chatKey = peer;
      payload.messageId = nativeId;
      payload.direction = 'outgoing';
      payload.attachments = [
        {
          key: 'media',
          mediaType: 'document',
          mimeType: 'text/plain',
          filename: ready.filename,
          size: ready.bytes!,
          caption: null,
          downloadable: true,
          unavailableAt: null,
        },
      ];
    },
  });
  const filesRoot = join(owned, 'source-files', 'whatsapp');
  const operationId = batch.operations[0]!.id;
  const authorizationId = getWhatsappOperationExecution(db, accountId, operationId)!.authorization!.id;
  claimWhatsappOperation(db, operationId, authorizationId, 5);
  settleWhatsappOperation(
    db,
    operationId,
    {
      state: 'sent',
      operationId,
      nativeMessageId: nativeId,
      synchronizationPending: true,
    },
    6,
  );
  await expect(
    publishWhatsappSentFile(
      db,
      filesRoot,
      join(owned, 'missing-draft-file-root'),
      accountId,
      generation,
      operationId,
      row.id,
      peer,
      nativeId,
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  const failed = db
    .prepare(
      `SELECT d.attachment_id id,d.state,d.error_code FROM whatsapp_attachment_downloads d
      JOIN whatsapp_attachments a ON a.id=d.attachment_id
      JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
    )
    .get(nativeId) as { id: string; state: string; error_code: string | null };
  expect(failed.state).toBe('failed');
  expect(failed.error_code).toBe('ENOENT');
  expect(getWhatsappOperationExecution(db, accountId, operationId)!.operation.state).toBe('sent');
  const retryCopy = () =>
    publishWhatsappSentFile(
      db,
      filesRoot,
      root,
      accountId,
      generation,
      operationId,
      row.id,
      peer,
      nativeId,
      new AbortController().signal,
    );
  db.prepare("UPDATE whatsapp_attachment_downloads SET state='downloading' WHERE attachment_id=?").run(failed.id);
  await expect(retryCopy()).rejects.toThrow('whatsapp-send-file-publication-busy');
  db.prepare("UPDATE whatsapp_attachment_downloads SET state='unavailable' WHERE attachment_id=?").run(failed.id);
  db.prepare("UPDATE whatsapp_stores SET store_epoch='different-store' WHERE account_id=?").run(accountId);
  await expect(retryCopy()).rejects.toThrow('whatsapp-send-account-changed');
  db.prepare('UPDATE whatsapp_stores SET store_epoch=? WHERE account_id=?').run(storeBinding, accountId);
  db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(accountId);
  await expect(retryCopy()).rejects.toThrow('whatsapp-send-account-changed');
  db.prepare('UPDATE source_connections SET generation=? WHERE account_id=?').run(generation, accountId);
  expect(db.prepare('SELECT state FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(failed.id)).toEqual({
    state: 'unavailable',
  });
  // The copy can also fail after writing and hashing: the accepted path retains
  // its inode and size, while its bytes no longer match the frozen digest.
  await writeFile(join(root, row.relative_path), 'changed bytes');
  await expect(retryCopy()).rejects.toThrow();
  const afterVerifyFailure = db
    .prepare(
      `SELECT d.state,d.relative_path,d.temp_path FROM whatsapp_attachment_downloads d
      JOIN whatsapp_attachments a ON a.id=d.attachment_id
      JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
    )
    .get(nativeId) as { state: string; relative_path: string | null; temp_path: string | null };
  expect(afterVerifyFailure).toMatchObject({ state: 'failed', relative_path: null, temp_path: null });
  await writeFile(join(root, row.relative_path), 'private bytes');
  await retryCopy();
  const source = db
    .prepare(
      `SELECT d.attachment_id id,d.state FROM whatsapp_attachment_downloads d
    JOIN whatsapp_attachments a ON a.id=d.attachment_id
    JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
    )
    .get(nativeId) as { id: string; state: string };
  expect(source.state).toBe('downloaded');
  expect(await readFile((await verifiedWhatsappFile(db, filesRoot, source.id))!, 'utf8')).toBe('private bytes');
  await unlink(original);
  // The all-Sent send already completed its draft; its file cleanup must not reach the source copy.
  expect(getChatDraft(db, 'draft')).toBeNull();
  await cleanupChatDraftFiles(db, root);
  expect(await readFile((await verifiedWhatsappFile(db, filesRoot, source.id))!, 'utf8')).toBe('private bytes');
});

it('retries an accepted third file then explicitly authorizes the fourth after origin discard', async () => {
  const files = await Promise.all(
    [1, 2, 3, 4].map(async (number) => {
      const path = join(owned, `file-${number}.txt`);
      await writeFile(path, `private-${number}`);
      const selected = await openSelectedSourceFile(path);
      await selected.file.close();
      return { path, identity: selected.identity };
    }),
  );
  const staged = stageDraftFileIntents(
    db,
    'draft',
    files.map((file, index) => ({
      filename: `file-${index + 1}.txt`,
      bytes: file.identity.size,
    })),
    2,
  );
  for (let index = 0; index < staged.length; index++)
    await copyChatDraftFile(db, root, {
      fileId: staged[index]!.id,
      path: files[index]!.path,
      identity: files[index]!.identity,
    });
  const revision = getChatDraft(db, 'draft')!.revision;
  saveWhatsappPreparation(
    db,
    'draft',
    revision,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    3,
  );
  const batch = acceptWhatsappSend(
    db,
    {
      draftId: 'draft',
      revision: revision + 1,
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      targetJid: peer,
      text: '',
      mentions: [],
      quote: null,
      files: staged.map((row) => {
        const ready = draftFileRow(db, row.id)!;
        return {
          id: row.id,
          sha256: ready.digest!,
          bytes: ready.bytes!,
          filename: ready.filename,
          mime: 'text/plain',
          presentation: 'document' as const,
        };
      }),
    },
    4,
  );
  expect(batch.operations).toHaveLength(4);
  for (const operation of batch.operations.slice(0, 3)) {
    const auth = getWhatsappOperationExecution(db, accountId, operation.id)!.authorization!.id;
    claimWhatsappOperation(db, operation.id, auth, 5 + operation.partIndex);
    if (operation.partIndex === 2) {
      settleWhatsappOperation(
        db,
        operation.id,
        {
          state: 'failed-before-dispatch',
          operationId: operation.id,
          code: 'third-file-rejected',
        },
        9,
      );
    } else {
      settleWhatsappOperation(
        db,
        operation.id,
        {
          state: 'sent',
          operationId: operation.id,
          nativeMessageId: `native-${operation.partIndex}`,
          synchronizationPending: true,
        },
        9,
      );
    }
  }
  db.prepare("DELETE FROM chat_drafts WHERE id='draft'").run();
  const third = batch.operations[2]!;
  const successor = retryWhatsappOperation(
    db,
    {
      accountId,
      operationId: third.id,
      requestId: 'third-file-retry',
      duplicateRiskApproved: false,
    },
    10,
  ).operations[0]!;
  expect(getWhatsappOperationExecution(db, accountId, successor.id)?.part).toEqual(
    getWhatsappOperationExecution(db, accountId, third.id)?.part,
  );
  const successorAuth = getWhatsappOperationExecution(db, accountId, successor.id)!.authorization!.id;
  claimWhatsappOperation(db, successor.id, successorAuth, 11);
  settleWhatsappOperation(
    db,
    successor.id,
    {
      state: 'sent',
      operationId: successor.id,
      nativeMessageId: 'native-third-retry',
      synchronizationPending: true,
    },
    12,
  );
  const fourth = batch.operations[3]!;
  const remaining = authorizeWhatsappRemaining(
    db,
    {
      accountId,
      batchId: batch.id,
      operationId: fourth.id,
      requestId: 'send-remaining',
    },
    13,
  );
  expect(() => claimWhatsappOperation(db, fourth.id, remaining.authorizationId, 14)).not.toThrow();
  expect(getWhatsappOperationExecution(db, accountId, third.id)?.operation.state).toBe('failed-before-dispatch');
});

it('refuses a ready file owned by another draft in the same account', () => {
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('other',?,'whatsapp',NULL,NULL,'',1,1,1)",
  ).run(accountId);
  const id = 'c'.repeat(64),
    digest = 'd'.repeat(64);
  db.prepare(
    `INSERT INTO chat_draft_files(id,draft_id,account_id,filename,bytes,digest,relative_path,generation,state,expected_device,expected_inode)
    VALUES(?,'other',?,'foreign.txt',4,?,?,0,'ready',1,2)`,
  ).run(id, accountId, digest, `${accountId}/foreign.txt`);
  expect(() =>
    acceptWhatsappSend(
      db,
      {
        draftId: 'draft',
        revision: 2,
        accountId,
        accountJid: own,
        accountGeneration: generation,
        storeBinding,
        targetJid: peer,
        text: '',
        mentions: [],
        quote: null,
        files: [
          { id, sha256: digest, bytes: 4, filename: 'foreign.txt', mime: 'text/plain', presentation: 'document' },
        ],
      },
      3,
    ),
  ).toThrow('whatsapp-file-not-ready');
});

it('retains a verified leased copy after original and draft deletion, then cleans it only after release', async () => {
  const original = join(owned, 'original.txt');
  await writeFile(original, 'private bytes');
  const selected = await openSelectedSourceFile(original);
  await selected.file.close();
  const row = stageDraftFileIntents(db, 'draft', [{ filename: 'original.txt', bytes: selected.identity.size }], 2)[0]!;
  await copyChatDraftFile(db, root, { fileId: row.id, path: original, identity: selected.identity });
  const ready = draftFileRow(db, row.id)!;
  const revision = getChatDraft(db, 'draft')!.revision;
  saveWhatsappPreparation(
    db,
    'draft',
    revision,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    3,
  );
  const batch = acceptWhatsappSend(
    db,
    {
      draftId: 'draft',
      revision: revision + 1,
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      targetJid: peer,
      text: '',
      mentions: [],
      quote: null,
      files: [
        {
          id: row.id,
          sha256: ready.digest!,
          bytes: ready.bytes!,
          filename: ready.filename,
          mime: 'text/plain',
          presentation: 'document',
        },
      ],
    },
    3,
  );
  const operationId = batch.operations[0]!.id;
  await unlink(original);
  discardChatDraft(db, 'draft', getChatDraft(db, 'draft')!.revision);
  await cleanupChatDraftFiles(db, root);
  expect(await readFile(await verifiedChatDraftFile(db, root, row.id, operationId), 'utf8')).toBe('private bytes');
  await expect(verifiedChatDraftFile(db, root, row.id)).rejects.toThrow();
  db.prepare("UPDATE whatsapp_send_operations SET state='cancelled' WHERE id=?").run(operationId);
  releaseWhatsappFileLeases(db, operationId);
  await cleanupChatDraftFiles(db, root);
  await expect(readFile(join(root, row.relative_path))).rejects.toThrow();
});

it('rejects a symlink replacement of a leased private file', async () => {
  const original = join(owned, 'original.txt');
  await writeFile(original, 'private bytes');
  const selected = await openSelectedSourceFile(original);
  await selected.file.close();
  const row = stageDraftFileIntents(db, 'draft', [{ filename: 'original.txt', bytes: selected.identity.size }], 2)[0]!;
  await copyChatDraftFile(db, root, { fileId: row.id, path: original, identity: selected.identity });
  const ready = draftFileRow(db, row.id)!;
  const revision = getChatDraft(db, 'draft')!.revision;
  saveWhatsappPreparation(
    db,
    'draft',
    revision,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    3,
  );
  const batch = acceptWhatsappSend(
    db,
    {
      draftId: 'draft',
      revision: revision + 1,
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      targetJid: peer,
      text: '',
      mentions: [],
      quote: null,
      files: [
        {
          id: row.id,
          sha256: ready.digest!,
          bytes: ready.bytes!,
          filename: ready.filename,
          mime: 'text/plain',
          presentation: 'document',
        },
      ],
    },
    3,
  );
  discardChatDraft(db, 'draft', getChatDraft(db, 'draft')!.revision);
  const path = join(root, row.relative_path);
  await writeFile(path, 'changed bytes');
  await expect(verifiedChatDraftFile(db, root, row.id, batch.operations[0]!.id)).rejects.toThrow();
  await unlink(path);
  const parent = dirname(path),
    held = parent + '.held',
    foreign = join(owned, 'foreign');
  if (process.platform === 'win32') {
    await mkdir(foreign);
    await writeFile(join(foreign, basename(path)), 'private bytes');
    await rename(parent, held);
    await symlink(foreign, parent, 'junction');
  } else await symlink(original, path);
  try {
    await expect(verifiedChatDraftFile(db, root, row.id, batch.operations[0]!.id)).rejects.toThrow();
    await cleanupChatDraftFiles(db, root);
    expect(await readFile(original, 'utf8')).toBe('private bytes');
    if (process.platform === 'win32')
      expect(await readFile(join(foreign, basename(path)), 'utf8')).toBe('private bytes');
  } finally {
    if (process.platform === 'win32') {
      await rmdir(parent);
      await rename(held, parent);
    }
  }
});
