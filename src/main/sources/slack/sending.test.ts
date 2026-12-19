import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { open } from '../../../db';
import { activateSlack } from '../../../db/slack/slackAccounts';
import { getChatDraft, saveChatDraft } from '../../../db/chat/chatDrafts';
import { installLiveProfileGuard, installOrdinaryLiveGuard, installTestLiveGuard } from '../../testing/liveTestGuard';
import { requestConversationImport } from '../../conversationImport';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { createSlackSending } from './sending';

vi.mock('../../conversationImport', () => ({ requestConversationImport: vi.fn() }));

// Value: protects=a dispatched Slack send imports its conversation at once (messaging-polish D6); fails_when=the send
// owner never asks, asks for a send Slack did not acknowledge, or names another account, generation or conversation;
// why_new=task 4.4; seam=requestConversationImport
it('asks for an import of the conversation once Slack acknowledges the send', async () => {
  for (const state of ['rejected', 'acknowledged'] as const) {
    vi.mocked(requestConversationImport).mockClear();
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
      const sending = createSlackSending({
        db: () => db,
        execute: (async (request: { attemptId: string }) => ({ id: request.attemptId, state })) as never,
        changed: vi.fn(),
        announce: vi.fn(),
      });
      await sending.action({ action: 'send', draftId: draft.id, revision: draft.revision, requestId: randomUUID() });
      await sending.quiesce(a.id);
      if (state === 'rejected') expect(requestConversationImport).not.toHaveBeenCalled();
      else {
        expect(requestConversationImport).toHaveBeenCalledTimes(1);
        expect(requestConversationImport).toHaveBeenCalledWith({
          accountId: a.id,
          generation: getSourceConnection(db, a.id).generation,
          source: 'slack',
          nativeConversationId: 'DTEST',
        });
      }
    } finally {
      db.close();
    }
  }
});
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

describe('the live test send guard (add-personal-test-profiles task 7.3)', () => {
  let remove = (): void => {};
  afterEach(() => remove());
  /**
   * A saved draft to a direct message with UFRIEND, or to a channel or group DM of `kind` whose stored members are the
   * account and UFRIEND; `send()` sends it with a new request, through a fake execution.
   */
  function prepared(kind: 'im' | 'channel' | 'mpim' = 'im') {
    const db = open(':memory:');
    const a = activateSlack(db, {
      teamId: 'TTEST',
      userId: 'UME',
      teamName: 'Test',
      teamUrl: 'https://test.slack.com',
      enterpriseId: null,
      windowDays: 90,
      now: 1,
    });
    if (kind === 'im')
      db.prepare(
        "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,dm_user_id,updated_at) VALUES(?,'DTEST','im','Friend','UFRIEND',1)",
      ).run(a.id);
    else
      db.prepare(
        `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,member_ids_json,updated_at) VALUES(?,'DTEST',?,'Friends','["UME","UFRIEND"]',1)`,
      ).run(a.id, kind);
    const draft = saveChatDraft(
      db,
      {
        target: { source: 'slack', accountId: a.id, nativeConversationId: 'DTEST', parentId: null, recipients: [] },
        body: 'Hello',
        revision: 0,
      },
      2,
    );
    const execute = vi.fn(async (request: { attemptId: string }) => ({ id: request.attemptId }));
    const sending = createSlackSending({
      db: () => db,
      execute: execute as never,
      changed: vi.fn(),
      announce: vi.fn(),
    });
    const send = async () => {
      try {
        return await sending.action({
          action: 'send',
          draftId: draft.id,
          revision: draft.revision,
          requestId: randomUUID(),
        });
      } finally {
        await sending.quiesce(a.id);
      }
    };
    const attempts = () => db.prepare('SELECT count(*) FROM slack_send_attempts').pluck().get() as number;
    return { db, send, execute, draft, attempts };
  }

  it('refuses before an attempt is recorded, and keeps the draft', async () => {
    remove = installTestLiveGuard([{ role: 'slack-friend', sourceKind: 'slack', value: 'Friend' }]);
    const s = prepared();
    try {
      await expect(s.send()).rejects.toThrow('live-test-recipient-refused');
      expect(s.execute).not.toHaveBeenCalled();
      expect(s.attempts()).toBe(0);
      expect(getChatDraft(s.db, s.draft.id)?.body).toBe('Hello');
    } finally {
      s.db.close();
    }
  });

  it('executes a later send of the same draft revision once the member is allowlisted', async () => {
    remove = installTestLiveGuard([{ role: 'slack-friend', sourceKind: 'slack', value: 'Friend' }]);
    const s = prepared();
    try {
      await expect(s.send()).rejects.toThrow('live-test-recipient-refused');
      remove();
      remove = installTestLiveGuard([
        { role: 'slack-friend', sourceKind: 'slack', value: 'Friend', providerId: 'UFRIEND' },
      ]);
      await s.send();
      expect(s.execute).toHaveBeenCalledOnce();
      expect(s.attempts()).toBe(1);
    } finally {
      s.db.close();
    }
  });

  it('refuses a channel or a group DM, also when every stored member other than the account is allowlisted', async () => {
    remove = installTestLiveGuard([
      { role: 'slack-friend', sourceKind: 'slack', value: 'Friend', providerId: 'UFRIEND' },
    ]);
    for (const kind of ['channel', 'mpim'] as const) {
      const s = prepared(kind);
      try {
        await expect(s.send(), kind).rejects.toThrow('live-test-recipient-refused');
        expect(s.execute).not.toHaveBeenCalled();
        expect(s.attempts()).toBe(0);
      } finally {
        s.db.close();
      }
    }
  });

  it('is active by the live profile path alone: refuses a stranger, then sends to the allowlisted member', async () => {
    const live = installLiveProfileGuard([
      { role: 'slack-other', sourceKind: 'slack', value: 'Other', providerId: 'UOTHER' },
    ]);
    remove = live.remove;
    const s = prepared();
    try {
      await expect(s.send()).rejects.toThrow('live-test-recipient-refused');
      expect(s.execute).not.toHaveBeenCalled();
    } finally {
      s.db.close();
    }
    remove();
    remove = installLiveProfileGuard([
      { role: 'slack-friend', sourceKind: 'slack', value: 'Friend', providerId: 'UFRIEND' },
    ]).remove;
    const t = prepared();
    try {
      await t.send();
      expect(t.execute).toHaveBeenCalledOnce();
    } finally {
      t.db.close();
    }
  });

  it('executes as before under the guard of an ordinary profile', async () => {
    const ordinary = installOrdinaryLiveGuard();
    remove = ordinary.remove;
    const s = prepared();
    try {
      await s.send();
      expect(s.execute).toHaveBeenCalledOnce();
      expect(ordinary.lines).toEqual([]);
    } finally {
      s.db.close();
    }
  });
});
