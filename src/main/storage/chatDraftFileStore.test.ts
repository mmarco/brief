import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { getChatDraft, saveChatDraft, discardChatDraft } from '../../db/chat/chatDrafts';
import { createChatDraftFileStore } from './chatDraftFileStore';
import { REQUESTS } from '../../shared/web/ipc/contract';
let db: Db, owned: string, id: string, account: string;
beforeEach(async () => {
  db = open(':memory:');
  owned = await realpath(await mkdtemp(join(tmpdir(), 'brief-chooser-owned-')));
  const record = seedRecord(db, 'imessage', 'm');
  account = record.account_id;
  id = saveChatDraft(
    db,
    {
      revision: 0,
      body: '',
      target: { source: 'imessage', accountId: account, nativeConversationId: 'chat', parentId: null, recipients: [] },
    },
    1,
  ).id;
});
afterEach(async () => {
  db.close();
  await rm(owned, { recursive: true, force: true });
});
function harness() {
  const worker = { chatDraftFiles: vi.fn(async (_action: unknown, _root: string, _progress?: unknown) => ({})) },
    changed = vi.fn(),
    reveal = vi.fn();
  return {
    worker,
    changed,
    reveal,
    store: createChatDraftFileStore({
      db: () => db,
      root: () => join(owned, 'private'),
      worker: () => worker,
      changed,
      reveal,
      now: () => 2,
    }),
  };
}
it('accepts only stored IDs at the renderer boundary and cancels without intents or jobs', async () => {
  expect(REQUESTS.addChatDraftFiles.args.safeParse([id, '/native/path']).success).toBe(false);
  expect(REQUESTS.revealChatDraftFile.args.safeParse(['/path']).success).toBe(false);
  const h = harness();
  await h.store.add(id, async () => []);
  expect(h.worker.chatDraftFiles).not.toHaveBeenCalled();
  expect(getChatDraft(db, id)!.files).toEqual([]);
  await expect(h.store.add('missing', async () => [])).rejects.toThrow('chat-draft-missing');
});
it('stages only regular native selections using safe names, and sends paths only to the private worker', async () => {
  const h = harness(),
    path = join(owned, process.platform === 'win32' ? 'a_report.txt' : 'a:report.txt');
  await writeFile(path, 'content');
  await h.store.add(id, async () => [path]);
  const metadata = getChatDraft(db, id)!.files;
  expect(metadata[0]?.filename).toBe('a_report.txt');
  expect(JSON.stringify(metadata)).not.toContain(owned);
  expect(h.worker.chatDraftFiles.mock.calls[0]?.[0]).toMatchObject({
    action: 'copy',
    selections: [{ path, fileId: metadata[0]!.id }],
  });
  expect(h.changed).toHaveBeenCalledWith(account);
});
it('rechecks deletion after the native dialog and refuses directories without writing staging metadata', async () => {
  const h = harness();
  await expect(h.store.add(id, async () => [owned])).rejects.toThrow('selected-file-not-regular');
  expect(getChatDraft(db, id)!.files).toEqual([]);
  await expect(
    h.store.add(id, async () => {
      discardChatDraft(db, id, 1);
      return [join(owned, 'unread')];
    }),
  ).rejects.toThrow('chat-draft-missing');
  expect(h.worker.chatDraftFiles).not.toHaveBeenCalled();
});
it('marks staged files failed and asks for cleanup when the private copy worker rejects asynchronously', async () => {
  const h = harness(),
    path = join(owned, 'original.txt');
  await writeFile(path, 'unchanged original');
  h.worker.chatDraftFiles.mockImplementation(async (action) => {
    if ((action as { action: string }).action === 'copy') throw new Error('worker stopped');
    return {};
  });
  await h.store.add(id, async () => [path]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const file = getChatDraft(db, id)!.files[0]!;
  expect(file.state).toBe('failed');
  expect(file.error).toBe('chat-file-copy-interrupted');
  expect(h.worker.chatDraftFiles.mock.calls.map((call) => (call[0] as { action: string }).action)).toEqual([
    'copy',
    'cleanup',
  ]);
  expect(h.changed).toHaveBeenCalledTimes(2);
  expect(await readFile(path, 'utf8')).toBe('unchanged original');
});

it.runIf(process.platform === 'win32')('refuses native alternate streams before staging any draft intent', async () => {
  const h = harness(),
    path = join(owned, 'original.txt');
  await writeFile(path, 'original');
  await writeFile(path + ':private', 'stream');
  await expect(h.store.add(id, async () => [path + ':private'])).rejects.toThrow();
  expect(getChatDraft(db, id)!.files).toEqual([]);
  expect(h.worker.chatDraftFiles).not.toHaveBeenCalled();
  expect(await readFile(path, 'utf8')).toBe('original');
});
