import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, realpath, writeFile, readFile, rm, symlink, rename, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { discardChatDraft, getChatDraft, saveChatDraft } from '../../db/chat/chatDrafts';
import { stageDraftFileIntents, draftFileRow, draftFileJob, removeDraftFile } from '../../db/chat/chatDraftFiles';
import {
  copyChatDraftFile,
  recoverChatDraftFiles,
  cleanupChatDraftFiles,
  verifiedChatDraftFile,
  inspectImessageDraftFile,
  verifiedImessageAttemptFile,
} from './chatDraftFileWorker';
import { acceptImessageBatch } from '../../db/imessage/imessageSendAttempts';
import { leaseImessageFiles } from '../../db/imessage/imessageSendFiles';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
let db: Db, owned: string, root: string, draftId: string, accountId: string;
beforeEach(async () => {
  owned = await realpath(await mkdtemp(join(tmpdir(), 'brief-chat-owned-')));
  root = join(owned, 'private');
  db = open(join(owned, 'owned.db'));
  const record = seedRecord(db, 'imessage', 'm');
  accountId = record.account_id;
  draftId = saveChatDraft(
    db,
    {
      revision: 0,
      body: 'Local draft',
      target: { source: 'imessage', accountId, nativeConversationId: 'chat', parentId: null, recipients: [] },
    },
    1,
  ).id;
});
afterEach(async () => {
  if (db.open) db.close();
  await rm(owned, { recursive: true, force: true });
});
async function selection(name: string, bytes: Buffer | string) {
  const path = join(owned, name);
  await writeFile(path, bytes);
  const opened = await openSelectedSourceFile(path);
  await opened.file.close();
  const row = stageDraftFileIntents(db, draftId, [{ filename: name, bytes: opened.identity.size }], 2)[0]!;
  return { row, selected: { fileId: row.id, path, identity: opened.identity } };
}
it('leases the exact iMessage attempt file after its draft is discarded', async () => {
  const { row, selected } = await selection('send.txt', 'approved bytes');
  await copyChatDraftFile(db, root, selected);
  const frozen = await inspectImessageDraftFile(db, root, row.id, accountId);
  const draft = getChatDraft(db, draftId)!;
  db.prepare("UPDATE source_connections SET enabled=1,phase='idle' WHERE account_id=?").run(accountId);
  const connection = db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(accountId) as {
    generation: number;
  };
  const batch = acceptImessageBatch(
    db,
    {
      accountId,
      accountGeneration: connection.generation,
      storeIdentity: 'fixture:imsg-stub',
      draftId,
      revision: draft.revision,
      body: draft.body,
      service: 'imessage',
      target: {
        kind: 'conversation',
        guid: 'chat',
        rowId: null,
        isGroup: false,
        members: [{ handle: '+14155552671', kind: 'phone', value: '+14155552671' }],
      },
      files: [frozen],
    },
    5,
  );
  leaseImessageFiles(db, batch.id, [frozen]);
  const part = batch.parts.find((p) => p.kind === 'file')!;
  discardChatDraft(db, draftId, getChatDraft(db, draftId)!.revision);
  await cleanupChatDraftFiles(db, root);
  await unlink(selected.path);
  const path = await verifiedImessageAttemptFile(db, root, part.id, row.id);
  expect(await readFile(path, 'utf8')).toBe('approved bytes');
  await expect(verifiedImessageAttemptFile(db, root, 'foreign-part', row.id)).rejects.toThrow(
    'chat-file-lease-missing',
  );
  await writeFile(path, 'replacement');
  await expect(verifiedImessageAttemptFile(db, root, part.id, row.id)).rejects.toThrow();
});
it('streams empty and large files, verifies exact copies, preserves originals and reserves case-insensitive duplicate names', async () => {
  for (const [name, bytes] of [
    ['Empty.txt', Buffer.alloc(0)],
    ['Report.txt', Buffer.alloc(8 * 1024 * 1024, 42)],
    ['report.TXT', Buffer.from('second')],
  ] as const) {
    const { row, selected } = await selection(name, bytes);
    const before = await stat(selected.path);
    await copyChatDraftFile(db, root, selected);
    expect(draftFileRow(db, row.id)?.state).toBe('ready');
    expect(await readFile(await verifiedChatDraftFile(db, root, row.id))).toEqual(bytes);
    expect(await readFile(selected.path)).toEqual(bytes);
    expect((await stat(selected.path)).mtimeMs).toBe(before.mtimeMs);
  }
  const files = getChatDraft(db, draftId)!.files;
  expect(new Set(files.map((f) => f.filename.toLowerCase())).size).toBe(3);
  expect(files[2]!.filename).not.toBe('report.TXT');
  expect(JSON.stringify(files)).not.toMatch(/relative_path|original|temp_relative_path|expected_inode/);
  // Five complete streamed verification passes over 8 MiB can exceed 30 s
  // alongside the full suite's real crash/copy tests on the shared disk.
}, 60000);
it('refuses linked selections, replaced originals and unwritable roots without partial publication', async () => {
  const first = await selection('first.txt', 'original');
  const linked = process.platform === 'win32' ? join(owned, 'linked', 'first.txt') : join(owned, 'linked.txt');
  if (process.platform === 'win32') await symlink(owned, join(owned, 'linked'), 'junction');
  else await symlink(first.selected.path, linked);
  await expect(openSelectedSourceFile(linked)).rejects.toThrow('unsafe-file-symlink');
  await copyChatDraftFile(db, root, first.selected, {
    hooks: {
      afterCreation: async () => {
        await rename(first.selected.path, first.selected.path + '.old');
        await writeFile(first.selected.path, 'replacement');
      },
    },
  });
  expect(draftFileRow(db, first.row.id)?.state).toBe('failed');
  await expect(readFile(join(root, first.row.relative_path))).rejects.toThrow();
  const second = await selection('second.txt', 'bytes');
  const blocked = join(owned, 'blocked');
  await writeFile(blocked, 'foreign');
  await copyChatDraftFile(db, blocked, second.selected);
  expect(draftFileRow(db, second.row.id)?.state).toBe('failed');
  expect(await readFile(blocked, 'utf8')).toBe('foreign');
});
it('fences generation changes and discard during copying, while cleanup preserves a replaced private occupant', async () => {
  const changed = await selection('changed.txt', 'bytes');
  await copyChatDraftFile(db, root, changed.selected, {
    hooks: {
      afterCreation: async () => {
        db.prepare('UPDATE chat_drafts SET generation=generation+1 WHERE id=?').run(draftId);
      },
    },
  });
  expect(draftFileRow(db, changed.row.id)?.state).toBe('failed');
  db.prepare('UPDATE chat_drafts SET generation=0 WHERE id=?').run(draftId);
  const ready = await selection('ready.txt', 'owned');
  await copyChatDraftFile(db, root, ready.selected);
  await unlink(join(root, ready.row.relative_path));
  await writeFile(join(root, ready.row.relative_path), 'foreign occupant');
  // Preserve the foreign inode even after the owning draft is removed.
  const copying = await selection('copying.txt', 'bytes');
  await copyChatDraftFile(db, root, copying.selected, {
    hooks: {
      afterCreation: async () => {
        discardChatDraft(db, draftId, getChatDraft(db, draftId)!.revision);
      },
    },
  });
  await cleanupChatDraftFiles(db, root);
  expect(await readFile(join(root, ready.row.relative_path), 'utf8')).toBe('foreign occupant');
  expect(draftFileRow(db, copying.row.id)).toBeNull();
});
it('keeps a ready private file when its original disappears, and exposes missing private copies explicitly', async () => {
  const { row, selected } = await selection('ready.txt', 'bytes');
  await copyChatDraftFile(db, root, selected);
  await unlink(selected.path);
  await recoverChatDraftFiles(db, root);
  expect(await readFile(await verifiedChatDraftFile(db, root, row.id), 'utf8')).toBe('bytes');
  await unlink(join(root, row.relative_path));
  await expect(verifiedChatDraftFile(db, root, row.id)).rejects.toThrow();
  expect(draftFileRow(db, row.id)?.state).toBe('missing');
  removeDraftFile(db, row.id, 3);
  await cleanupChatDraftFiles(db, root);
  expect(db.prepare('SELECT count(*) FROM chat_draft_file_cleanup').pluck().get()).toBe(0);
});
for (const barrier of ['afterCreation', 'afterVerification', 'afterLink', 'afterCommit'] as const)
  it(`recovers durable ${barrier} state after the isolated owning connection is lost`, async () => {
    const { row, selected } = await selection('interrupted.txt', 'bytes');
    // Dropping the connection at the exact durability barrier prevents error cleanup,
    // leaving the same journal state a terminated worker leaves, in this owned profile.
    await expect(
      copyChatDraftFile(db, root, selected, {
        hooks: {
          [barrier]: async () => {
            db.close();
            throw new Error('owned-interruption');
          },
        },
      }),
    ).rejects.toThrow();
    db = open(join(owned, 'owned.db'));
    await recoverChatDraftFiles(db, root);
    expect(draftFileRow(db, row.id)?.state).toBe(barrier === 'afterCreation' ? 'failed' : 'ready');
    expect(draftFileJob(db, row.id)).toBeNull();
    if (barrier !== 'afterCreation')
      expect(await readFile(await verifiedChatDraftFile(db, root, row.id), 'utf8')).toBe('bytes');
  });
for (const barrier of ['afterCreation', 'afterLink', 'afterCommit'] as const)
  it(`recovers after an owned worker is terminated at ${barrier}`, async () => {
    const { row, selected } = await selection('terminated.txt', 'private bytes'),
      bundle = join(owned, 'worker.cjs');
    const require = createRequire(import.meta.url);
    await build({
      stdin: {
        contents: `import Database from 'better-sqlite3'; import { copyChatDraftFile } from ${JSON.stringify(join(process.cwd(), 'src/main/workers/chatDraftFileWorker.ts'))};
    const db = new Database(process.argv[2]); db.pragma('foreign_keys=ON'); db.pragma('busy_timeout=5000');
    (async () => { await copyChatDraftFile(db, process.argv[3], JSON.parse(process.argv[4]), { hooks: { [process.argv[5]]: async () => { process.send({ barrier: true }); await new Promise(() => { setInterval(() => {}, 1000); }); } } }); })().catch(() => process.exit(1));`,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      outfile: bundle,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      // The temporary CommonJS bundle still resolves native packages from this exact checkout.
      define: { 'import.meta.url': JSON.stringify(pathToFileURL(join(process.cwd(), 'package.json')).href) },
      plugins: [
        {
          name: 'owned-native-sqlite',
          setup(b) {
            b.onResolve({ filter: /^better-sqlite3$/ }, () => ({
              path: require.resolve('better-sqlite3'),
              external: true,
            }));
          },
        },
      ],
      logLevel: 'silent',
    });
    const child = fork(bundle, [join(owned, 'owned.db'), root, JSON.stringify(selected), barrier], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('owned-worker-barrier-timeout'));
      }, 10000);
      child.once('error', () => {
        clearTimeout(timer);
        reject(new Error('owned-worker-start-failed'));
      });
      child.once('message', () => {
        child.kill('SIGKILL');
      });
      child.once('exit', (_code, signal) => {
        clearTimeout(timer);
        if (signal === 'SIGKILL') resolve();
        else reject(new Error('owned-worker-ended-before-barrier'));
      });
    });
    await recoverChatDraftFiles(db, root);
    expect(draftFileRow(db, row.id)?.state).toBe(barrier === 'afterCreation' ? 'failed' : 'ready');
    if (barrier !== 'afterCreation')
      expect(await readFile(await verifiedChatDraftFile(db, root, row.id), 'utf8')).toBe('private bytes');
  }, 20000);
