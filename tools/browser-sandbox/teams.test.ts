import { describe, expect, it } from 'vitest';
import { createRuntime } from './runtime';
import { createWorkspace } from './workspace';
import { teamsHandlers } from './teams';

const open = () => {
  const workspace = createWorkspace();
  return {
    workspace,
    handlers: teamsHandlers(
      workspace,
      createRuntime(null, '/teams/', () => {}),
    ),
  };
};

describe('browser sandbox Teams', () => {
  it('grants no send, edit, delete or reaction, and refuses every Teams action', async () => {
    const { handlers } = open();
    const shown = [{ id: 'sandbox-teams-anna-chat-reply', revision: 1 }];
    expect(
      await handlers.teamsMessagePermissions?.('sandbox-teams-work', '19:anna-alex@unq.gbl.spaces', null, shown),
    ).toEqual({ send: false, owned: [] });
    expect(
      await handlers.teamsAction?.({
        accountKey: 'sandbox-teams-work',
        attempt: 'a',
        action: { kind: 'send', conversation: '19:anna-alex@unq.gbl.spaces', body: 'Hi', mentions: [], files: [] },
      } as never),
    ).toBe('refused');
  });

  it('saves a new chat draft at the next revision and refuses a stale save', async () => {
    const { handlers } = open();
    const account = 'sandbox-teams-work';
    expect(await handlers.getNewTeamsChatDraft?.({ account })).toBeNull();
    const first = await handlers.saveNewTeamsChatDraft!({
      account,
      id: null,
      revision: 0,
      body: 'Hello both',
      recipients: [{ id: 'anna', name: 'Anna Lopez' }],
    });
    expect(first).toMatchObject({ revision: 1, body: 'Hello both' });
    expect(await handlers.getNewTeamsChatDraft?.({ id: first.id! })).toEqual(first);
    const second = await handlers.saveNewTeamsChatDraft!({ ...first, body: 'Hello all' });
    expect(await handlers.getNewTeamsChatDraft?.({ account })).toEqual(second);
    expect(() => handlers.saveNewTeamsChatDraft!({ ...first, body: 'stale' })).toThrow('teams-draft-stale');
  });

  it('opens an earlier Teams link at its held conversation and message', async () => {
    const { handlers, workspace } = open();
    const link = { accountId: 'sandbox-teams-work', nativeConversationId: '19:launch-rollout@thread.tacv2' };
    const message = 'sandbox-teams-rollout-reply';
    expect(workspace.conversationMessages[`teams:${link.accountId}:${link.nativeConversationId}`]).toContain(message);
    expect(await handlers.chatTeamsLink?.({ ...link, message })).toEqual({
      conversation: { source: 'teams', ...link },
      messageId: message,
      accountKey: 'sandbox-teams-work',
    });
    expect(await handlers.chatTeamsLink?.({ ...link, message: 'absent' })).toMatchObject({ messageId: null });
    expect(await handlers.chatTeamsLink?.({ ...link, nativeConversationId: 'absent', message: null })).toBeNull();
  });
});
