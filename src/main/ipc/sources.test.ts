import { describe, expect, it } from 'vitest';
import { open } from '../../db/index';
import { ensureSourceAccount, getSourceAccount } from '../../db/source/sourceAccounts';
import { recordSetAside } from '../../db/source/sourceSetAside';
import { sourceSetAsideList } from '../../db/source/sourceSetAsideReads';
import { BACKGROUND_READ_REQUEST_NAMES, REQUEST_CHANNELS } from '../../shared/web/ipc/channels';
import { REQUESTS } from '../../shared/web/ipc/contract';
import type { SetAsideEntry } from '../../shared/web/setAsideKinds';
import { createSourcesIpc, type SourceOperations } from './sources';

function ops(setAside: SourceOperations['setAside']): SourceOperations {
  return {
    statuses: async () => [],
    checkConnections: () => undefined,
    retryRead: () => false,
    syncStatus: async () => [],
    whatsappHistory: async () => ({}),
    setAside,
    connect: async (id) => ({ id, status: 'connected' }),
    cancel: (id) => ({ id, status: 'not-connected' }),
    disconnect: async (id) => ({ id, status: 'not-connected' }),
    deleteRetained: async (id) => ({ id, status: 'not-connected' }),
    retryRetention: async () => 'complete',
  };
}

// Value: protects=Settings can list what an account set aside, with no provider key (make-source-imports-resilient
// task 2.5); fails_when=the read is missing from the contract, refuses a background read, or gives the key;
// why_new=task 2.5; seam=the operation reads an in-memory database
describe('sourceSetAside', () => {
  it('gives the kind, the reason code and the times of each set-aside item, and no key', async () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'outlook-mail', 'person@example.test');
      recordSetAside(
        db,
        account.id,
        [
          { kind: 'thread', key: 'private-thread-key', code: 'outlook-mail-conversation-unavailable' },
          { kind: 'thread', key: 'second-thread-key', code: 'outlook-mail-conversation-unavailable' },
        ],
        1_000,
      );
      const handlers = createSourcesIpc(
        ops((accountId) => sourceSetAsideList(db, accountId, getSourceAccount(db, accountId).source)),
      );
      const read = handlers.sourceSetAside as (event: unknown, accountId: string) => Promise<SetAsideEntry[]>;
      const list = await read(undefined, account.id);
      expect(list).toEqual([
        {
          kind: 'thread',
          reasonCode: 'outlook-mail-conversation-unavailable',
          firstFailedAt: 1_000,
          nextTryAt: 3_601_000,
        },
        {
          kind: 'thread',
          reasonCode: 'outlook-mail-conversation-unavailable',
          firstFailedAt: 1_000,
          nextTryAt: 3_601_000,
        },
      ]);
      expect(JSON.stringify(list)).not.toContain('thread-key');
    } finally {
      db.close();
    }
  });

  it('is a read of the contract with 1 account id that the background bridge can call', () => {
    expect(REQUESTS.sourceSetAside.channel).toBe(REQUEST_CHANNELS.sourceSetAside);
    expect(REQUESTS.sourceSetAside.execution).toBe('specialized-read');
    expect(REQUESTS.sourceSetAside.args.safeParse(['account-1']).success).toBe(true);
    expect(REQUESTS.sourceSetAside.args.safeParse([]).success).toBe(false);
    expect(REQUESTS.sourceSetAside.args.safeParse(['']).success).toBe(false);
    expect(BACKGROUND_READ_REQUEST_NAMES).toContain('sourceSetAside');
  });
});

it('accepts only an optional account ID for connection checks', () => {
  expect(REQUESTS.checkConnections.args.safeParse([{}]).success).toBe(true);
  expect(REQUESTS.checkConnections.args.safeParse([{ accountKey: 'secret' }]).success).toBe(false);
});
