/**
 * Group requests (add-contact-management, D127): the user's groups, their
 * rank and level, the two built-in levels and membership. Every write runs on
 * main in its own transaction and tells every view that Contacts changed, so
 * People goes back to page 1. Group changes never re-run clustering.
 */
import type { Db } from '../../db/index.js';
import {
  addToGroup,
  createGroup,
  deleteGroup,
  removeFromGroup,
  renameGroup,
  setDefaultLevels,
  setGroupLevel,
} from '../../db/contacts/contactGroups.js';
import { setContactAttention } from '../../db/contacts/contactProfiles';
import {
  acceptContactGroupSuggestion,
  dismissContactGroupSuggestion,
  saveContactGroupSuggestionDraft,
} from '../../db/contacts/contactGroupSuggestions.js';
import { readPrefs, updateGroupSuggestionSettings } from '../prefs-store.js';
import { groupSuggestionRouteFingerprint } from '../../ask/groupSuggestions.js';
import {
  DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS,
  DEFAULT_GROUP_SUGGESTION_SETTINGS,
  type GroupSuggestionSettingsView,
  type GroupSuggestionStatus,
} from '../../shared/web/contactGroupSuggestions.js';
import { DEFAULT_LLM_SETTINGS } from '../../shared/web/types.js';
import type { GroupSuggestionRetryResult } from '../contacts/groupSuggestionScheduler.js';
import { setMessageAttention } from '../../db/inbox/inboxAttention';
import type { ReaderPort } from '../workers/reader-protocol.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type ContactGroupsRequest = keyof ReturnType<typeof createContactGroupsIpc>;

export interface ContactGroupsIpcDeps {
  db: () => Db | null | undefined;
  reader: () => ReaderPort;
  announceContactsChanged: () => void;
  now?: () => number;
  /** Preferences: People's Group suggestion settings and the Ask selection they use. */
  prefsPath: () => string;
  /** The runtime's scheduler (refresh-people-and-suggest-groups D5), or null before it starts. */
  groupSuggestions: () => {
    status(): GroupSuggestionStatus;
    retry(): GroupSuggestionRetryResult;
    settingsChanged(): void;
  } | null;
}

export function createContactGroupsIpc(deps: ContactGroupsIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('DB not open');
    return db;
  };
  const changed = <T>(value: T): T => {
    deps.announceContactsChanged();
    return value;
  };
  const prefs = () => readPrefs(deps.prefsPath());
  /** The saved Group suggestion settings with the current Ask selection they would use. */
  const settingsView = (): GroupSuggestionSettingsView => {
    const saved = prefs();
    const ask = saved.llm?.ask ?? DEFAULT_LLM_SETTINGS.ask;
    const modelId = ask.models[ask.backend];
    return {
      ...(saved.people?.groupSuggestions ?? DEFAULT_GROUP_SUGGESTION_SETTINGS),
      defaultInstructions: DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS,
      backend: ask.backend,
      modelId,
      routeFingerprint: groupSuggestionRouteFingerprint(ask.backend, modelId),
    };
  };
  const promptRevision = () =>
    (prefs().people?.groupSuggestions ?? DEFAULT_GROUP_SUGGESTION_SETTINGS).instructionsRevision;
  return {
    setMessageAttention: (_e, type, source, level) => {
      setMessageAttention(need(), type, source, level);
      changed(undefined);
    },
    setContactAttention: (_e, id, level) => changed({ contactId: setContactAttention(need(), id, level, now()) }),
    createContactGroup: (_e, name, level) => changed(createGroup(need(), name, now(), level)),
    renameContactGroup: (_e, id, name) => {
      renameGroup(need(), id, name, now());
      changed(undefined);
    },
    deleteContactGroup: (_e, id) => {
      deleteGroup(need(), id);
      changed(undefined);
    },
    setContactGroupLevel: (_e, id, level) => {
      setGroupLevel(need(), id, level, now());
      changed(undefined);
    },
    setContactLevelDefaults: (_e, levels) => {
      setDefaultLevels(need(), levels, now());
      changed(undefined);
    },
    addContactToGroup: (_e, groupId, contactId) => {
      addToGroup(need(), groupId, contactId, now());
      changed(undefined);
    },
    removeContactFromGroup: (_e, groupId, contactId) => {
      removeFromGroup(need(), groupId, contactId);
      changed(undefined);
    },
    // D10: review reads carry the current prompt revision, so older suggestions say "previous instructions".
    listContactGroupSuggestions: (_e, opts) => {
      need();
      return deps.reader().read('listContactGroupSuggestions', { ...opts, currentPromptRevision: promptRevision() });
    },
    getContactGroupSuggestion: (_e, opts) => {
      need();
      return deps.reader().read('getContactGroupSuggestion', { ...opts, currentPromptRevision: promptRevision() });
    },
    saveContactGroupSuggestionDraft: (_e, request) => saveContactGroupSuggestionDraft(need(), request, now()),
    // D8: one transaction; the new Group's level applies through the existing attention owner, announced as any
    // Group change is.
    acceptContactGroupSuggestion: (_e, request) => changed(acceptContactGroupSuggestion(need(), request, now())),
    dismissContactGroupSuggestion: (_e, request) => {
      dismissContactGroupSuggestion(need(), request, now());
    },
    getContactGroupSuggestionStatus: () => {
      const scheduler = deps.groupSuggestions();
      if (scheduler) return scheduler.status();
      const view = settingsView();
      return {
        enabled: view.enabled,
        readiness: view.enabled ? 'consent-required' : 'off',
        run: 'idle',
        failure: null,
        paused: false,
        lastRunAt: null,
        nextRunAt: null,
        coverage: null,
        backend: view.backend,
        modelId: view.modelId,
      };
    },
    retryContactGroupSuggestions: () => deps.groupSuggestions()?.retry() ?? { started: false, reason: 'unavailable' },
    // D3: Settings › People. Enabling binds consent to the Ask selection current at this save.
    getGroupSuggestionSettings: () => settingsView(),
    saveGroupSuggestionSettings: (_e, { expectedRoute, ...save }) => {
      // Consent binds to the route the user was shown: a different current route is refused (D3).
      const route = settingsView().routeFingerprint;
      if (save.enabled === true && expectedRoute !== route) throw new Error('route-changed');
      updateGroupSuggestionSettings(deps.prefsPath(), {
        ...save,
        ...(save.enabled === true ? { consentedRoute: route } : {}),
      });
      deps.groupSuggestions()?.settingsChanged();
      return settingsView();
    },
  } satisfies DomainHandlers;
}
