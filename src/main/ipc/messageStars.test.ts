/**
 * Exact-message stars' main effects (complete-uat-ws03-chat-threads-stars D5): Star, Unstar and Retry commit the
 * choice through writeWithoutHolding, announce the Inbox `stars` change and hand only a dispatchable choice to the
 * sync. The capability is injected where a test needs a source's capability other than the shipped one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { writeWithoutHolding } from '../../db/writeRetry';
import { failStarDispatch, beginStarDispatch } from '../../db/stars/messageStars';
import { STAR_CAPABILITY } from '../../shared/web/messageStarCapability';
import { createMessageStarsIpc, type MessageStarsIpcDeps } from './messageStars';

vi.mock('../../db/writeRetry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../db/writeRetry')>();
  return { ...actual, writeWithoutHolding: vi.fn(actual.writeWithoutHolding) };
});

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  vi.mocked(writeWithoutHolding).mockClear();
});
afterEach(() => db.close());
const e = {} as never;
const NOW = 1_800_000_000_000;

function harness(over: Partial<MessageStarsIpcDeps> = {}) {
  const announce = vi.fn(),
    enqueue = vi.fn(),
    granted = vi.fn(() => true);
  const ipc = createMessageStarsIpc({
    db: () => db,
    sync: { enqueue, granted },
    announce,
    allowStarSync: async () => ({ allowed: false }),
    now: () => NOW,
    ...over,
  });
  return { ipc, announce, enqueue, granted };
}

describe('setMessageStar', () => {
  it('setMessageStar commits through writeWithoutHolding and announces stars', async () => {
    const record = seedRecord(db, 'slack', 'star');
    const { ipc, announce, enqueue } = harness();
    expect(STAR_CAPABILITY.slack).toBe('local');
    await expect(ipc.setMessageStar(e, record.id, true)).resolves.toEqual({
      recordId: record.id,
      starred: true,
      sync: 'local',
      failure: null,
      providerOrigin: null,
    });
    expect(writeWithoutHolding).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith([record.account_id]);
    // An Only in Brief star is never handed to the sync.
    expect(enqueue).not.toHaveBeenCalled();
    await expect(ipc.setMessageStar(e, record.id, false)).resolves.toMatchObject({ starred: false, sync: 'provider' });
    expect(db.prepare('SELECT count(*) FROM message_stars').pluck().get()).toBe(0);
  });

  it('Gmail and Outlook sync natively; every other source is Only in Brief until its own change', () => {
    expect(STAR_CAPABILITY).toEqual({
      gmail: 'native',
      'apple-mail': 'local',
      'outlook-mail': 'native',
      slack: 'local',
      whatsapp: 'local',
      imessage: 'local',
      teams: 'local',
    });
  });

  it('with the shipped capability a Gmail star is handed to the sync once the account allows it', async () => {
    const record = seedRecord(db, 'gmail', 'shipped');
    setSourceEnabled(db, record.account_id, true);
    const { ipc, enqueue } = harness();
    await expect(ipc.setMessageStar(e, record.id, true)).resolves.toMatchObject({ starred: true, sync: 'saving' });
    expect(enqueue).toHaveBeenCalledWith(record.id);
  });

  it('with the shipped capability an Outlook star waits for Allow star sync, then is handed to the sync', async () => {
    const record = seedRecord(db, 'outlook-mail', 'shipped-outlook');
    setSourceEnabled(db, record.account_id, true);
    const { ipc, enqueue, granted } = harness();
    granted.mockReturnValue(false);
    await expect(ipc.setMessageStar(e, record.id, true)).resolves.toMatchObject({
      starred: true,
      sync: 'not-synced',
      failure: 'consent',
    });
    expect(granted).toHaveBeenCalledWith(record.account_id, 'outlook-mail');
    expect(enqueue).not.toHaveBeenCalled();
    granted.mockReturnValue(true);
    await expect(ipc.retryMessageStar(e, record.id)).resolves.toMatchObject({ starred: true, sync: 'saving' });
    expect(enqueue).toHaveBeenCalledWith(record.id);
  });

  it('hands a native, granted choice to the sync and leaves an ungranted one Not synced', async () => {
    const record = seedRecord(db, 'gmail', 'native');
    setSourceEnabled(db, record.account_id, true);
    const { ipc, enqueue, granted } = harness({ capability: () => 'native' });
    await expect(ipc.setMessageStar(e, record.id, true)).resolves.toMatchObject({ starred: true, sync: 'saving' });
    expect(granted).toHaveBeenCalledWith(record.account_id, 'gmail');
    expect(enqueue).toHaveBeenCalledWith(record.id);
    granted.mockReturnValue(false);
    enqueue.mockClear();
    await expect(ipc.setMessageStar(e, record.id, false)).resolves.toMatchObject({
      starred: false,
      sync: 'not-synced',
      failure: 'consent',
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  // Value: protects=the grant read (a token file read and a Keychain decrypt for Gmail) never runs while main holds the
  // write lock; fails_when=commit asks the sync's grant inside writeWithoutHolding's transaction; why_new=WS-03 review
  // finding 3; seam=the grant fake observing the connection's transaction state
  it("asks the account's grant before the write transaction, never inside it", async () => {
    const record = seedRecord(db, 'gmail', 'grant-outside');
    setSourceEnabled(db, record.account_id, true);
    const inside: boolean[] = [];
    const enqueue = vi.fn();
    const { ipc } = harness({
      sync: {
        enqueue,
        granted: vi.fn(() => {
          inside.push(db.inTransaction);
          return true;
        }),
      },
    });
    await expect(ipc.setMessageStar(e, record.id, true)).resolves.toMatchObject({ starred: true, sync: 'saving' });
    await expect(ipc.setMessageStar(e, record.id, false)).resolves.toMatchObject({ starred: false, sync: 'saving' });
    expect(inside).toEqual([false, false]);
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('refuses an account pending deletion and a missing record with a code, writing nothing', async () => {
    const record = seedRecord(db, 'gmail', 'removing');
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
    const { ipc, announce } = harness();
    await expect(ipc.setMessageStar(e, record.id, true)).rejects.toThrow(/^inbox-account-removing$/);
    await expect(ipc.setMessageStar(e, 'missing', true)).rejects.toThrow(/^message-star-target-missing$/);
    expect(announce).not.toHaveBeenCalled();
  });
});

describe('retryMessageStar', () => {
  it('retry sends the current choice once', async () => {
    const record = seedRecord(db, 'gmail', 'retry');
    setSourceEnabled(db, record.account_id, true);
    const { ipc, enqueue, announce } = harness({ capability: () => 'native' });
    await ipc.setMessageStar(e, record.id, true);
    beginStarDispatch(db, record.id, NOW);
    failStarDispatch(db, record.id, 1, 'network', NOW);
    enqueue.mockClear();
    announce.mockClear();
    await expect(ipc.retryMessageStar(e, record.id)).resolves.toMatchObject({
      starred: true,
      sync: 'saving',
      failure: null,
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(record.id);
    expect(announce).toHaveBeenCalledWith([record.account_id]);
    // A second Retry while it is saving sends nothing more.
    await expect(ipc.retryMessageStar(e, record.id)).resolves.toMatchObject({ sync: 'saving' });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('allowStarSync', () => {
  it("asks the native source's account consent, by its record or its account; a local source asks nothing", async () => {
    const mail = seedRecord(db, 'gmail', 'allow');
    setSourceEnabled(db, mail.account_id, true);
    const chat = seedRecord(db, 'slack', 'local-allow');
    const allowStarSync = vi.fn(async () => ({ allowed: true }));
    const { ipc, announce } = harness({ allowStarSync });
    await expect(ipc.allowStarSync(e, { recordId: mail.id })).resolves.toEqual({ allowed: true });
    await expect(ipc.allowStarSync(e, { accountId: mail.account_id })).resolves.toEqual({ allowed: true });
    expect(allowStarSync.mock.calls).toEqual([
      [mail.account_id, 'gmail'],
      [mail.account_id, 'gmail'],
    ]);
    // Only in Brief: there is nothing to allow, and no provider is asked.
    await expect(ipc.allowStarSync(e, { recordId: chat.id })).resolves.toEqual({ allowed: false });
    await expect(ipc.allowStarSync(e, { recordId: 'missing' })).rejects.toThrow(/^message-star-target-missing$/);
    expect(allowStarSync).toHaveBeenCalledTimes(2);
    // A consent writes no star: nothing is announced.
    expect(announce).not.toHaveBeenCalled();
  });
});
