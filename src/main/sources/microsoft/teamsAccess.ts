import type { Db } from '../../../db';
import { TeamsStore } from '../../../db/teams/store';
import { getTeamsImportSettings } from '../../../db/teams/teamsImportSettings';
import { teamsScope } from '../../../db/teams/teamsReads';
import { teamsSourceState } from '../../../db/teams/teamsSourceAccounts';
import type { TeamsPermissions } from '../../../shared/web/teamsView';
import type { TeamsActionCapability } from './teamsCapability';
import type { MicrosoftBrowserPort } from './browserOutlook';
import { withTeamsActionPage } from './teamsBrowser';
import { createTeamsNativeActionPort } from './teamsNativeActions';

const CHANGES = new Set(['edit', 'delete', 'reaction']);

/**
 * Whether a message has an edit, delete or reaction attempt that is in flight or uncertain. Such a message gets no
 * second change until the attempt settles: an uncertain change is never offered or sent again. A pending change
 * whose proof cannot be read could name any message of the account, so it fences them all.
 */
export function pendingTeamsChange(db: Db, account: string, conversation: string): (message: string) => boolean {
  const messages = new Set<string>();
  let all = false;
  for (const row of new TeamsStore(db, account).pending()) {
    if (!CHANGES.has(row.operation)) continue;
    try {
      const proof = JSON.parse(row.proof ?? '') as { conversation?: unknown; message?: unknown };
      if (typeof proof.conversation !== 'string' || typeof proof.message !== 'string') all = true;
      else if (proof.conversation === conversation) messages.add(proof.message);
    } catch {
      all = true;
    }
  }
  return (message) => all || messages.has(message);
}

/** The held grants without any change of a message with a pending change, and the IDs of those messages. */
export function withoutPendingChanges(
  db: Db,
  account: string,
  conversation: string,
  permissions: TeamsPermissions,
  messages: ReadonlyArray<{ id: string }> = [],
): TeamsPermissions {
  const pending = pendingTeamsChange(db, account, conversation);
  const held = [
    ...new Set(
      [
        ...messages.map((m) => m.id),
        ...permissions.owned.map((g) => g.id),
        ...(permissions.reactions ?? []).map((g) => g.id),
      ].filter(pending),
    ),
  ];
  if (!held.length) return permissions;
  return {
    ...permissions,
    owned: permissions.owned.filter((g) => !pending(g.id)),
    ...(permissions.reactions ? { reactions: permissions.reactions.filter((g) => !pending(g.id)) } : {}),
    pending: held,
  };
}

/** Reading a saved row never acquires a page. Native inspection must still prove the exact destination before dispatch. */
export function teamsBrowserCapability(
  db: () => Db | null | undefined,
  browser: Pick<MicrosoftBrowserPort, 'withAccountPage' | 'state'>,
  refresh?: (key: string) => void,
): TeamsActionCapability {
  const destination = (account: string, conversation: string) => {
    const store = db();
    if (
      !store ||
      browser.state(account) !== 'connected' ||
      !teamsScope(store).some((row) => row.key === account) ||
      !teamsSourceState(store, account).enabled ||
      !getTeamsImportSettings(store, account).selected.includes(conversation)
    )
      return null;
    return new TeamsStore(store, account).nativeDestination(conversation);
  };
  const owned = (key: string, conversation: string, id: string, revision: number, root: string | null = null) => {
    const store = db();
    if (!store || !destination(key, conversation)) return null;
    return new TeamsStore(store, key).ownedChatMessage(conversation, id, revision, root);
  };
  const authorize: TeamsActionCapability['authorize'] = (account, action) => {
    if (action.kind === 'start') return false;
    const dest = destination(account, action.conversation),
      store = db();
    if (!store || !dest) return false;
    if ('teamId' in action) {
      if (!new TeamsStore(store, account).channelTarget(action)) return false;
    } else if (dest.kind === 'channel') return false;
    if (action.kind === 'send') return !!action.body.trim() && !action.mentions.length && !action.files.length;
    if (action.kind !== 'delete' && action.kind !== 'edit') return false;
    if (pendingTeamsChange(store, account, action.conversation)(action.message)) return false;
    const row = owned(
      account,
      action.conversation,
      action.message,
      action.revision,
      'teamId' in action ? action.root : null,
    );
    return !!row && (action.kind === 'delete' ? action.confirmed : !row.files.length && !row.mentions.length);
  };
  return {
    permissions: (account, conversation, root, messages = []) => {
      const dest = destination(account, conversation),
        store = db();
      if (!dest || !store) return undefined;
      if (dest.kind === 'channel') {
        if (!dest.teamId || !new TeamsStore(store, account).channelTarget({ teamId: dest.teamId, conversation, root }))
          return undefined;
      } else if (root !== null) return undefined;
      return withoutPendingChanges(
        store,
        account,
        conversation,
        {
          send: true,
          owned: messages.flatMap(({ id, revision }) => {
            if (revision === undefined) return [];
            const row = owned(account, conversation, id, revision, root);
            return row ? [{ id, revision, edit: !row.files.length && !row.mentions.length, delete: true }] : [];
          }),
        },
        messages,
      );
    },
    authorize,
    withPort: (key, action, current, run, attempt) =>
      withTeamsActionPage(
        browser,
        key,
        () => current() && authorize(key, action) === true,
        run,
        (options) => {
          const request = {
            ...options,
            attempt,
            conversationName: (id: string) => {
              const store = db();
              return store ? new TeamsStore(store, key).nativeDestination(id)?.name : undefined;
            },
            heldMessage: (conversation: string, id: string, revision: number) =>
              owned(key, conversation, id, revision, 'teamId' in action ? action.root : null),
            chatKind: (conversation: string) => {
              const dest = destination(key, conversation);
              return dest && dest.kind !== 'channel' ? dest.kind : null;
            },
          };
          return createTeamsNativeActionPort(request);
        },
        action.kind === 'delete' ? 'teams.delete' : action.kind === 'edit' ? 'teams.edit' : 'teams.send',
      ).then((result) => {
        if (result !== 'refused') refresh?.(key);
        return result;
      }),
  };
}
