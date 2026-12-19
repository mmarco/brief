import { teamsAccountId, teamsSourceState, teamsSourceGenerationCurrent } from '../../db/teams/teamsSourceAccounts';
import { requestConversationImport } from '../conversationImport';
import { teamsUpload, heldTeamsFile } from '../../db/teams/teamsMedia';
import { uploadTeamsFiles } from '../sources/microsoft/teamsMedia';
import type { TeamsActionCapability } from '../sources/microsoft/teamsCapability';
import {
  getTeamsDraft,
  newTeamsChatDraftMatches,
  newTeamsChatPending,
  removeNewTeamsChatDraft,
} from '../../db/teams/teamsDrafts';
import type { Db } from '../../db';
import { TeamsStore } from '../../db/teams/store';
import { teamsScope } from '../../db/teams/teamsReads';
import { teamsActionSchema, type TeamsAction } from '../../shared/web/teamsActions';
import { performTeamsAction, type TeamsActionPort } from '../sources/microsoft/teamsActions';
import { pendingTeamsChange, withoutPendingChanges } from '../sources/microsoft/teamsAccess';
import type { DomainHandlers } from './registry';
import { liveTestActionRefusal, liveTestSendRefusal } from '../liveTestGuard';
import { GROUP_AUDIENCE, teamsDirectAudience } from '../liveTestRecipients';

type NativePort = Omit<TeamsActionPort, 'journal'>;
/** The Teams chat that holds the account's notes to self. */
const TEAMS_NOTES_CHAT = '48:notes';

export function createTeamsIpc(deps: {
  mediaAuthority?: ReturnType<typeof import('./media').createMediaAuthority>;
  contentMedia?: Pick<import('../media/contentMedia').ContentMedia, 'previewTeams' | 'release'>;
  db: () => Db | null | undefined;
  capability?: TeamsActionCapability;
}) {
  return {
    getTeamsRecipients: (_event: unknown, account: string) => {
      const db = deps.db();
      if (!db || !teamsSourceState(db, account).enabled || !teamsScope(db).some((row) => row.key === account))
        return [];
      const rows = deps.capability?.recipients?.(account) ?? [];
      const unique = new Map<string, string>();
      for (const row of rows) {
        if (!row.id || !row.name || unique.has(row.id)) return [];
        unique.set(row.id, row.name);
      }
      return [...unique].map(([id, name]) => ({ id, name }));
    },
    teamsMessagePermissions: (
      _event: unknown,
      account: string,
      conversation: string,
      root: string | null,
      messages: ReadonlyArray<{ id: string; revision: number }>,
    ) => {
      const db = deps.db();
      const none = { send: false, owned: [] };
      if (!db || !teamsScope(db).some((row) => row.key === account)) return none;
      const held = deps.capability?.permissions?.(account, conversation, root, messages);
      return held ? withoutPendingChanges(db, account, conversation, held, messages) : none;
    },
    previewTeamsFile: async (
      event: Parameters<import('./registry').Impl<'previewTeamsFile'>>[0],
      account: string,
      conversation: string,
      message: string,
      id: string,
    ) => {
      const db = deps.db();
      const media = deps.capability?.media;
      const frame = deps.mediaAuthority?.(event);
      if (!db || !media || !frame || !deps.contentMedia) throw Error('teams-file-unavailable');
      const epoch = teamsSourceState(db, account).generation;
      const generation = teamsScope(db).find((row) => row.key === account)?.updated;
      const held = heldTeamsFile(db, account, conversation, message, id);
      if (generation === undefined || !held) throw Error('teams-file-unavailable');
      const current = () =>
        frame.alive() &&
        deps.db() === db &&
        teamsSourceGenerationCurrent(db, account, epoch) &&
        teamsScope(db).some((row) => row.key === account && row.updated === generation) &&
        !!deps.capability
          ?.permissions?.(account, conversation, held.parent)
          ?.previewFiles?.some((f) => f.message === message && f.fileId === id) &&
        heldTeamsFile(db, account, conversation, message, id)?.revision === held.revision;
      if (!current()) throw Error('teams-file-unavailable');
      const source = await media.preview(held, current);
      const grant = await deps.contentMedia.previewTeams(frame.owner, held.name, current, source);
      if (!current()) {
        if (grant) deps.contentMedia.release(frame.owner, grant.grantId);
        throw Error('teams-file-unavailable');
      }
      return grant;
    },
    pickTeamsFiles: async (_event: unknown, account: string, conversation: string, root: string | null) => {
      const db = deps.db();
      const capability = deps.capability;
      if (!db || !capability?.media || !capability.permissions?.(account, conversation, root)?.files)
        throw Error('teams-file-unavailable');
      const epoch = teamsSourceState(db, account);
      if (!epoch.enabled) throw Error('teams-account-unavailable');
      const draft = getTeamsDraft(db, { account, conversation, root });
      if (draft.pending) throw Error('teams-send-pending');
      const source = capability.port?.(account);
      if (!source || source.accountKey !== account) throw Error('teams-file-unavailable');
      const target = Object.freeze({ account, conversation, root, generation: draft.generation });
      const current = () => {
        if (
          deps.db() !== db ||
          !teamsSourceGenerationCurrent(db, account, epoch.generation) ||
          !capability.permissions?.(account, conversation, root)?.files
        )
          return false;
        const latest = getTeamsDraft(db, target);
        return latest.generation === target.generation && !latest.pending;
      };
      return uploadTeamsFiles(db, target, capability.media, source, current);
    },
    teamsAction: async (
      _event: unknown,
      request: {
        accountKey: string;
        attempt: string;
        draft?: { version: number; generation: number } | undefined;
        /** A new chat's saved draft (unify-teams-shared-surfaces 5.11): its first send must still be that draft. */
        newChat?: { id: string; revision: number } | undefined;
        action: TeamsAction;
      },
    ) => {
      const db = deps.db();
      if (!db || !deps.capability) throw new Error('teams-action-unavailable');
      const action = teamsActionSchema.parse(request.action);
      const accountKey = request.accountKey;
      const permittedIds = (ids: string[]) => {
        const options = deps.capability?.recipients?.(accountKey) ?? [];
        return ids.every((id) => options.filter((p) => p.id === id).length === 1);
      };
      const matchesPeople = () =>
        (action.kind !== 'start' || (action.recipients.length > 0 && permittedIds(action.recipients))) &&
        (!('mentions' in action) || permittedIds(action.mentions));
      const matchesFiles = () =>
        !('files' in action) ||
        !action.files.length ||
        (action.kind === 'send' &&
          !!deps.capability?.media &&
          !!deps.capability.permissions?.(accountKey, action.conversation, action.root)?.files &&
          !!request.draft &&
          action.files.every(
            (file) =>
              teamsUpload(
                db,
                {
                  account: accountKey,
                  conversation: action.conversation,
                  root: action.root,
                  generation: request.draft!.generation,
                },
                { file },
              )?.state === 'confirmed',
          ));
      if (!matchesFiles()) throw Error('teams-file-unavailable');
      if (!matchesPeople()) throw Error('teams-recipients-unavailable');
      for (const value of Object.values(action)) if (Array.isArray(value)) Object.freeze(value);
      Object.freeze(action);
      const account = teamsScope(db).find((row) => row.key === request.accountKey);
      const sourceState = teamsSourceState(db, accountKey);
      if (!account || !sourceState.enabled) throw new Error('teams-account-unavailable');
      const matchesDraft = (beforeDispatch = false) => {
        if (action.kind === 'start') {
          // A start to these people with an attempt in flight or uncertain is never sent again
          // (newTeamsChatPending: the people are the key that ties a start attempt to its draft).
          if (beforeDispatch && newTeamsChatPending(db, accountKey, action.recipients))
            throw Error('teams-send-pending');
          return !!request.newChat && newTeamsChatDraftMatches(db, request.newChat, accountKey, action);
        }
        if (action.kind !== 'send') return true;
        const current = getTeamsDraft(db, {
          account: request.accountKey,
          conversation: action.conversation,
          root: action.root,
        });
        if (beforeDispatch && current.pending) throw Error('teams-send-pending');
        return (
          request.draft?.version === current.version &&
          request.draft.generation === current.generation &&
          action.body === current.body
        );
      };
      if (!matchesDraft(true)) throw new Error('teams-draft-stale');
      // A change of a message with an edit, delete or reaction in flight or uncertain is refused: it is never sent again.
      if ('message' in action && pendingTeamsChange(db, accountKey, action.conversation)(action.message))
        throw new Error('teams-action-pending');
      const held = () =>
        deps.db() === db &&
        teamsSourceGenerationCurrent(db, accountKey, sourceState.generation) &&
        teamsScope(db).some((row) => row.key === request.accountKey && row.updated === account.updated) &&
        matchesPeople() &&
        matchesFiles() &&
        matchesDraft();
      if (!(await deps.capability.authorize(request.accountKey, action)))
        throw new Error('teams-action-not-authorized');
      if (!held()) throw new Error('teams-account-unavailable');
      const journal = new TeamsStore(db, request.accountKey);
      const matchesHeld = () =>
        !('message' in action) ||
        'teamId' in action ||
        journal.heldChatMessage(action.conversation, action.message, action.revision);
      if (!matchesHeld()) throw new Error('teams-target-mismatch');
      // The live test send guard (add-personal-test-profiles D12), before the Teams page is touched. Only a direct
      // conversation passes: a new chat with one person, the notes-to-self chat (the account's own conversation), or a
      // stored direct chat. A group, a meeting chat and a channel are refused. A send counts against the run's limit;
      // an edit, delete, reaction or read mark, which the members see, does not.
      const audience =
        action.kind === 'start'
          ? action.recipients.length === 1
            ? { conversation: 'direct' as const, recipients: [...action.recipients] }
            : GROUP_AUDIENCE
          : action.conversation === TEAMS_NOTES_CHAT
            ? { conversation: 'direct' as const, recipients: [TEAMS_NOTES_CHAT] }
            : journal.writableChat(action.conversation) === 'direct'
              ? teamsDirectAudience(journal.conversationMembers(action.conversation))
              : GROUP_AUDIENCE;
      const guarded = { sourceKind: 'teams' as const, ...audience, self: [TEAMS_NOTES_CHAT] };
      const refusal =
        action.kind === 'start' || action.kind === 'send'
          ? liveTestSendRefusal(guarded)
          : liveTestActionRefusal(guarded);
      if (refusal) throw new Error(refusal);
      const run = async (source: NativePort) => {
        if (!held() || !matchesHeld()) throw Error('teams-account-unavailable');
        if (source.accountKey !== accountKey) throw Error('teams-action-unavailable');
        const result = await performTeamsAction(
          { ...source, journal, current: () => held() && source.current() && matchesHeld() },
          request.attempt,
          action,
          request.draft,
        );
        // A new chat's draft stays until Teams confirms its first send; a refused or uncertain send keeps it. A
        // confirmed start can answer with its exact evidence instead of the string.
        const confirmed = typeof result === 'string' ? result === 'confirmed' : result.state === 'confirmed';
        if (confirmed && action.kind === 'start' && request.newChat && deps.db() === db)
          removeNewTeamsChatDraft(db, request.newChat.id);
        // A confirmed send imports at once (messaging-polish D6): Teams runs its ordinary check.
        if (confirmed && action.kind === 'send' && deps.db() === db) {
          const accountId = teamsAccountId(db, accountKey);
          if (accountId)
            requestConversationImport({
              accountId,
              generation: sourceState.generation,
              source: 'teams',
              nativeConversationId: action.conversation,
            });
        }
        return result;
      };
      if (deps.capability.withPort)
        return deps.capability.withPort(accountKey, action, () => held() && matchesHeld(), run, request.attempt);
      const source = deps.capability.port?.(accountKey);
      if (!source) throw Error('teams-action-unavailable');
      return run(source);
    },
  } satisfies DomainHandlers;
}
