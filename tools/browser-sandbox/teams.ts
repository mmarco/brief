import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import { DEFAULT_BACKFILL_DAYS } from '../../src/shared/web/backfillWindow';
import type { TeamsSourceState } from '../../src/shared/web/teamsSource';
import type { NewTeamsChatDraft } from '../../src/shared/web/teamsDraft';
import type { TeamsImportSettings } from '../../src/shared/web/teamsView';
import type { SandboxRuntime } from './runtime';
import type { SandboxWorkspace } from './workspace';

/**
 * Microsoft Teams in the sandbox. Its conversations and messages are ordinary workspace records (workspace.ts), read
 * through the shared Chat and Inbox handlers; the earlier Teams view reads stay empty. Drafts, choices and the source
 * state are kept in the sandbox runtime. Teams never sends from the sandbox: every action is refused and no
 * permission grants a send, an edit, a delete or a reaction.
 */
export function teamsHandlers(workspace: SandboxWorkspace, rt: SandboxRuntime): PreviewHandlers {
  const settings = (accountKey: string): TeamsImportSettings =>
    rt.read('teamsImport:' + accountKey, { windowDays: DEFAULT_BACKFILL_DAYS, selected: [] });
  const draftKey = (account: string, conversation: string, root: string | null) =>
    'teamsDraft:' + JSON.stringify([account, conversation, root]);
  const states = (): TeamsSourceState[] => rt.read<TeamsSourceState[]>('teamsSources', []);
  const setState = (accountKey: string, patch: Partial<TeamsSourceState>): TeamsSourceState => {
    const held = states().find((row) => row.accountKey === accountKey);
    const next: TeamsSourceState = {
      accountKey,
      state: 'off',
      generation: 0,
      enabled: false,
      lastSuccessAt: null,
      errorCode: null,
      conversationCount: 0,
      messageCount: 0,
      historyReady: false,
      ...held,
      selectedCount: settings(accountKey).selected.length,
      ...patch,
    };
    rt.write('teamsSources', [...states().filter((row) => row.accountKey !== accountKey), next]);
    return next;
  };
  // A new chat's drafts, newest last; each save moves its draft to the end.
  const newChatDrafts = () => rt.read<NewTeamsChatDraft[]>('teamsNewChatDrafts', []);
  return {
    readTeamsView: () => ({ accounts: [], conversations: [], more: false, messages: [], older: false }),
    getTeamsDraft: ({ account, conversation, root }) =>
      rt.read(draftKey(account, conversation, root), {
        account,
        conversation,
        root,
        body: '',
        version: 0,
        generation: 0,
      }),
    saveTeamsDraft: ({ account, conversation, root, body, version, generation }) =>
      rt.write(draftKey(account, conversation, root), {
        account,
        conversation,
        root,
        body,
        version: version + 1,
        generation,
      }),
    getNewTeamsChatDraft: (query) =>
      ('id' in query
        ? newChatDrafts().find((draft) => draft.id === query.id)
        : newChatDrafts()
            .filter((draft) => draft.account === query.account)
            .at(-1)) ?? null,
    // The same revision fence as main (saveNewTeamsChatDraft): a save from an older revision is refused.
    saveNewTeamsChatDraft: (draft) => {
      const held = draft.id ? newChatDrafts().find((item) => item.id === draft.id) : undefined;
      if (draft.id ? held?.account !== draft.account || held.revision !== draft.revision : draft.revision !== 0)
        throw new Error('teams-draft-stale');
      const saved = { ...draft, id: draft.id ?? crypto.randomUUID(), revision: draft.revision + 1 };
      rt.write('teamsNewChatDrafts', [...newChatDrafts().filter((item) => item.id !== saved.id), saved]);
      return saved;
    },
    // An earlier Teams link opens the shared conversation the workspace holds, and its message when it is held.
    chatTeamsLink: ({ accountId, nativeConversationId, message }) => {
      const account = workspace.accounts.find((item) => item.source === 'teams' && item.id === accountId);
      const key = account ? `teams:${account.id}:${nativeConversationId}` : '';
      const held = workspace.conversationMessages[key];
      if (!account || !held) return null;
      return {
        conversation: { source: 'teams', accountId: account.id, nativeConversationId },
        messageId: message !== null && held.includes(message) ? message : null,
        accountKey: account.id,
      };
    },
    // No grant that writes to Teams: no send, and no edit, delete or reaction of any shown message.
    teamsMessagePermissions: () => ({ send: false, owned: [] }),
    getTeamsImportSettings: settings,
    setTeamsImportWindow: (accountKey, windowDays) =>
      rt.write('teamsImport:' + accountKey, { ...settings(accountKey), windowDays }),
    setTeamsImportChoice: (accountKey, conversation, checked) => {
      const selected = settings(accountKey).selected.filter((id) => id !== conversation);
      return rt.write('teamsImport:' + accountKey, {
        ...settings(accountKey),
        selected: checked ? [...selected, conversation] : selected,
      });
    },
    getTeamsSourceStates: states,
    connectTeamsSource: (accountKey) => setState(accountKey, { state: 'connected', enabled: true, historyReady: true }),
    pauseTeamsSource: (accountKey) => setState(accountKey, { state: 'paused', enabled: false }),
    disconnectTeamsSource: (accountKey, data) =>
      setState(accountKey, { state: data === 'keep' ? 'disconnected-retained' : 'off', enabled: false }),
    setTeamsAttention: () => undefined,
    getTeamsRecipients: () => [],
    pickTeamsFiles: () => [],
    previewTeamsFile: () => null,
    teamsAction: () => 'refused',
  };
}
