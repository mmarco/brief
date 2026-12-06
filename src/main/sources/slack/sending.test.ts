import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { open } from '../../../db';
import { activateSlack } from '../../../db/slack/slackAccounts';
import { saveChatDraft } from '../../../db/chat/chatDrafts';
import { createSlackSending } from './sending';
it('persists acceptance before execution and deduplicates simultaneous explicit clicks', async () => {
  const db = open(':memory:');
  try {
    const a = activateSlack(db, {
      teamId: 'TTEST',
      userId: 'UME',
      teamName: 'Test',
      teamUrl: 'https://test.slack.com',
      enterpriseId: null,
      windowDays: 90,
      now: 1,
    });
    db.prepare(
      "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'DTEST','im','Slackbot',1)",
    ).run(a.id);
    const draft = saveChatDraft(
      db,
      {
        target: { source: 'slack', accountId: a.id, nativeConversationId: 'DTEST', parentId: null, recipients: [] },
        body: 'Hello',
        revision: 0,
      },
      2,
    );
    let finish!: () => void;
    const pending = new Promise<void>((r) => {
      finish = r;
    });
    const execute = vi.fn(async (request) => {
      expect(db.prepare('SELECT id FROM slack_send_attempts WHERE id=?').get(request.attemptId)).toBeTruthy();
      await pending;
      return { id: request.attemptId };
    });
    const sending = createSlackSending({
      db: () => db,
      execute: execute as never,
      changed: vi.fn(),
      announce: vi.fn(),
    });
    const request = { action: 'send' as const, draftId: draft.id, revision: draft.revision, requestId: randomUUID() };
    const [first, second] = await Promise.all([sending.action(request), sending.action(request)]);
    expect(first.id).toBe(second.id);
    expect(execute).toHaveBeenCalledTimes(1);
    finish();
    await sending.quiesce(a.id);
  } finally {
    db.close();
  }
});
