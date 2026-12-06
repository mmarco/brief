import { expect, it, vi } from 'vitest';
import { open } from '../../db/index';
import { slackHarness } from '../../db/testing/slack';
import { markSlackEmojiHeld, reconcileSlackEmoji } from '../../db/slack/slackEmoji';
import { REQUESTS } from '../../shared/web/ipc/contract';
import { READS, type ReaderPort } from '../workers/reader-protocol';
import { createSlackSendIpc } from './slackSend';
it('declares a strict send effect without renderer-supplied text, method or credentials', () => {
  const schema = REQUESTS.slackSendAction.args;
  const action = {
    action: 'send',
    draftId: '00000000-0000-4000-8000-000000000001',
    revision: 1,
    requestId: '00000000-0000-4000-8000-000000000002',
  };
  expect(REQUESTS.slackSendAction.execution).toBe('effect');
  expect(schema.safeParse([action]).success).toBe(true);
  for (const key of ['text', 'token', 'storeDir', 'method'])
    expect(schema.safeParse([{ ...action, [key]: 'foreign' }]).success).toBe(false);
  expect(schema.safeParse([{ ...action, action: 'resend', attemptId: action.draftId }]).success).toBe(false);
});
it('routes only explicit user actions to the service', async () => {
  const action = vi.fn().mockResolvedValue({ id: 'attempt' });
  const handlers = createSlackSendIpc({
    action,
    reader: () => {
      throw new Error('unexpected reader');
    },
    db: () => undefined,
  });
  expect(action).not.toHaveBeenCalled();
  await handlers.slackSendAction({} as never, { action: 'check', attemptId: 'attempt' });
  expect(action).toHaveBeenCalledTimes(1);
});

function catalogHarness() {
  const db = open(':memory:');
  const h = slackHarness([], db);
  const read = vi.fn((name: string, ...args: unknown[]) =>
    Promise.resolve((READS as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!(db, ...args)),
  );
  const handlers = createSlackSendIpc({
    action: vi.fn(),
    reader: () => ({ read }) as unknown as ReaderPort,
    db: () => db,
  });
  return { db, account: h.account, read, handlers };
}

it('declares the Slack emoji catalog as a strict read of one account', () => {
  const schema = REQUESTS.slackEmojiCatalog.args;
  const accountId = '00000000-0000-4000-8000-000000000001';
  expect(REQUESTS.slackEmojiCatalog.execution).toBe('reader');
  expect(schema.safeParse([{ accountId }]).success).toBe(true);
  expect(schema.safeParse([{ accountId: 'not-a-uuid' }]).success).toBe(false);
  expect(schema.safeParse([{ accountId, conversationId: 'C1' }]).success).toBe(false);
});

it('refuses the emoji catalog of an account that requireChatAccount refuses, and reads no row', async () => {
  const { db, account, read, handlers } = catalogHarness();
  reconcileSlackEmoji(
    db,
    account,
    [{ name: 'shipit', url: 'https://emoji.slack-edge.com/T/shipit/1.png', alias_for: null }],
    1,
  );
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account);
  await expect(handlers.slackEmojiCatalog({} as never, { accountId: account })).rejects.toThrow(
    'chat-account-removing',
  );
  expect(read).not.toHaveBeenCalled();
});

it('returns the listed custom emoji of the account', async () => {
  const { db, account, read, handlers } = catalogHarness();
  reconcileSlackEmoji(
    db,
    account,
    [
      { name: 'shipit', url: 'https://emoji.slack-edge.com/T/shipit/1.png', alias_for: null },
      { name: 'yay', url: null, alias_for: 'tada' },
    ],
    1,
  );
  markSlackEmojiHeld(
    db,
    account,
    'shipit',
    { relativePath: 'a/shipit.png', contentType: 'image/png', animated: false },
    2,
  );
  const items = await handlers.slackEmojiCatalog({} as never, { accountId: account });
  expect(read).toHaveBeenCalledWith('slackEmojiCatalog', { accountId: account });
  expect(items).toEqual([
    { name: 'shipit', image: expect.stringMatching(/^[0-9a-f]{32}$/), animated: false, aliasChar: null },
    { name: 'yay', image: null, animated: false, aliasChar: '🎉' },
  ]);
});
