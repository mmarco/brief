import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../../db/index';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import { imessageSendContext, type ImessageContextPaths } from './imessageSendContext';

vi.mock('electron', () => ({ app: { getAppPath: () => '/app', getPath: () => '/owned', isPackaged: true } }));
vi.mock('../sources/imessage/module', () => ({
  imessageChatDbPath: () => '/unused',
  resolveImsgBinaryPath: () => '/unused',
}));
vi.mock('../../db/source/sourceAccounts', () => ({ getSourceAccount: vi.fn(), getSourceConnection: vi.fn() }));
const db = {} as Db;
let owned: string;
let paths: ImessageContextPaths;
beforeEach(async () => {
  owned = await realpath(await mkdtemp(join(tmpdir(), 'brief-imessage-binding-')));
  const messages = join(owned, 'Messages');
  await mkdir(messages);
  const path = join(messages, 'chat.db');
  await writeFile(path, 'owned test file');
  paths = {
    region: 'US',
    chatDbPath: path,
    canonicalChatDbPath: path,
    binaryPath: join(owned, 'imsg'),
    draftFileRoot: join(owned, 'private'),
    fixture: false,
    stubPath: join(owned, 'imsg-stub.sh'),
  };
  vi.mocked(getSourceAccount).mockReturnValue({
    id: 'account',
    source: 'imessage',
    account_key: 'messages-store:' + path,
    label: null,
  });
  vi.mocked(getSourceConnection).mockReturnValue({ enabled: 1, phase: 'idle', generation: 4 } as ReturnType<
    typeof getSourceConnection
  >);
});
afterEach(async () => {
  await rm(owned, { recursive: true, force: true });
  vi.resetAllMocks();
});

describe('Messages send live-store binding', () => {
  it('binds the enabled canonical store and generation', async () => {
    const context = await imessageSendContext(db, 'account', paths);
    expect(context.accountGeneration).toBe(4);
    expect(context.storeIdentity).toContain('store:' + paths.chatDbPath + ':');
    expect(context.fixture).toBe(false);
  });
  it('refuses a copied custom store even when it is readable', async () => {
    const copied = join(owned, 'copy.db');
    await writeFile(copied, 'owned copy');
    await expect(imessageSendContext(db, 'account', { ...paths, chatDbPath: copied })).rejects.toThrow(
      'imessage-send-custom-store',
    );
  });
  it('refuses a disconnected account and stale generation after awaits', async () => {
    vi.mocked(getSourceConnection).mockReturnValueOnce({ enabled: 0, phase: 'idle', generation: 4 } as ReturnType<
      typeof getSourceConnection
    >);
    await expect(imessageSendContext(db, 'account', paths)).rejects.toThrow('imessage-account-unavailable');
    vi.mocked(getSourceConnection).mockReturnValueOnce({ enabled: 1, phase: 'idle', generation: 4 } as ReturnType<
      typeof getSourceConnection
    >);
    vi.mocked(getSourceConnection).mockReturnValueOnce({ enabled: 1, phase: 'idle', generation: 5 } as ReturnType<
      typeof getSourceConnection
    >);
    await expect(imessageSendContext(db, 'account', paths)).rejects.toThrow('imessage-send-stale');
  });
  it('requires both the fixture account and the exact stub binary', async () => {
    vi.mocked(getSourceAccount).mockReturnValue({
      id: 'account',
      source: 'imessage',
      account_key: 'fixture:imsg-stub',
      label: null,
    });
    await expect(imessageSendContext(db, 'account', { ...paths, fixture: true })).rejects.toThrow(
      'imessage-send-fixture-binding',
    );
    await writeFile(paths.stubPath, '# owned test stub');
    const context = await imessageSendContext(db, 'account', { ...paths, fixture: true, binaryPath: paths.stubPath });
    expect(context.storeIdentity).toBe('fixture:imsg-stub');
  });
});
