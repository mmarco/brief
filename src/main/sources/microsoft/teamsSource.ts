import type { Db } from '../../../db/index';
import { microsoftAccount, microsoftAccounts } from '../../../db/microsoft/microsoftAccounts';
import { enabledSourceAccountWithKey, sourceAccountKey } from '../../../db/source/sourceAccounts';
import { getTeamsImportSettings } from '../../../db/teams/teamsImportSettings';
import {
  connectTeamsAccount,
  disconnectTeamsAccount,
  enabledTeamsSourceStates,
  failTeamsAccount,
  finishTeamsAccount,
  pauseTeamsAccount,
  teamsSourceGenerationCurrent,
  teamsSourceState,
  type TeamsSourceState,
} from '../../../db/teams/teamsSourceAccounts';
import type { BrowserSessionSpec, TeamsHistoryWork } from '../../workers/backfill-protocol';
import type { BrowserSignInRequest, BrowserSignInResult } from '../../browser-session/signIn';
import { microsoftBrowserAccount } from './browserOutlook';
import type { SourceModule } from '../module';

export interface TeamsSourceRuntimeDeps {
  db(): Db | undefined;
  browser: {
    state(accountKey: string): string | null;
    spec(accountKey: string): Promise<BrowserSessionSpec>;
    signIn?(request: BrowserSignInRequest): Promise<BrowserSignInResult>;
  };
  runHistory(work: TeamsHistoryWork, signal: AbortSignal): Promise<{ complete: boolean; errorCode?: string }>;
  statusChanged(): void;
  historyReady?(): boolean;
  browserCatalog?: boolean;
  releaseBrowserSession?(accountKey: string): Promise<void>;
}

/** Teams has its own generation and health while Outlook owns its separate source account. */
export function createTeamsSourceRuntime(deps: TeamsSourceRuntimeDeps) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const nextChecks = new Map<string, number>();
  const runs = new Map<string, AbortController>();
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('DB not open');
    return db;
  };
  const permitted = () => deps.historyReady?.() !== false;
  const visible = (key: string): TeamsSourceState => {
    const state = teamsSourceState(need(), key);
    const browserSignInNeeded = deps.browser.state(key) !== 'connected';
    const withReadiness = {
      ...state,
      historyReady: deps.historyReady?.() ?? true,
      ...(deps.browserCatalog ? { browserCatalog: true } : {}),
      ...(nextChecks.has(key) ? { nextCheckAt: nextChecks.get(key)! } : {}),
      ...(browserSignInNeeded ? { browserSignInNeeded } : {}),
    };
    if (state.enabled && browserSignInNeeded) return { ...withReadiness, state: 'reconnect-needed' };
    if (state.enabled && runs.has(key)) return { ...withReadiness, state: 'importing' };
    return withReadiness;
  };
  const stop = (key: string): void => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    nextChecks.delete(key);
    runs.get(key)?.abort();
    runs.delete(key);
  };
  async function start(key: string, generation: number, importAll = false): Promise<void> {
    if (!permitted()) throw new Error('teams-read-safety-unverified');
    const db = need();
    const account = microsoftAccount(db, key);
    if (!account || account.type !== 'work') throw new Error('teams-work-account-required');
    if (deps.browser.state(key) !== 'connected') throw new Error('teams-sign-in-needed');
    const choices = getTeamsImportSettings(db, key);
    if (!choices.selected.length && !importAll) throw new Error('teams-selection-required');
    const controller = new AbortController();
    stop(key);
    runs.set(key, controller);
    const interrupted = (code: string, stage: 'history' | 'session') => {
      if (!failTeamsAccount(need(), key, generation, code)) return;
      if (code === 'teams-partial' || code === 'teams-waiting') return;
      const reason = [
        'teams-import-stopped',
        'teams-history-interrupted',
        'teams-stale-selection',
        'teams-unverified-account',
        'teams-read-safety-unverified',
        'teams-history-shared-profile',
        'teams-incomplete-page',
        'teams-throttled',
        'teams-stale-account',
        'teams-wrong-destination',
      ].includes(code)
        ? code
        : 'teams-import-incomplete';
      console.warn(`[source-import] source=teams stage=${stage} code=${reason}`);
    };
    try {
      const browser = await deps.browser.spec(key);
      if (!teamsSourceGenerationCurrent(need(), key, generation) || controller.signal.aborted) return;
      const work: TeamsHistoryWork = {
        accountKey: key,
        address: account.address,
        tenant: account.tenantId,
        generation,
        windowDays: choices.windowDays,
        selected: choices.selected,
        ...(importAll ? { importAll: true } : {}),
        browser,
      };
      const current = () => {
        if (runs.get(key) !== controller || controller.signal.aborted || !deps.db()) return false;
        if (!teamsSourceGenerationCurrent(need(), key, generation)) return false;
        const latest = getTeamsImportSettings(need(), key);
        return (
          latest.windowDays === choices.windowDays &&
          latest.selected.length === choices.selected.length &&
          latest.selected.every((id) => choices.selected.includes(id))
        );
      };
      deps.statusChanged();
      void deps
        .runHistory(work, controller.signal)
        .then(
          (result) => {
            if (!current()) return;
            if (result.complete) finishTeamsAccount(need(), key, generation, Date.now());
            else interrupted(result.errorCode ?? 'teams-import-incomplete', 'history');
            deps.statusChanged();
          },
          () => {
            if (!current()) return;
            interrupted('teams-import-stopped', 'history');
            deps.statusChanged();
          },
        )
        .finally(() => {
          if (runs.get(key) !== controller) return;
          runs.delete(key);
          deps.statusChanged();
          if (
            deps.browserCatalog &&
            deps.db() &&
            teamsSourceGenerationCurrent(need(), key, generation) &&
            teamsSourceState(need(), key).selectedCount
          ) {
            nextChecks.set(key, Date.now() + 300000);
            const timer = setTimeout(() => {
              timers.delete(key);
              nextChecks.delete(key);
              if (
                deps.db() &&
                teamsSourceGenerationCurrent(need(), key, generation) &&
                deps.browser.state(key) === 'connected' &&
                teamsSourceState(need(), key).selectedCount
              )
                void start(key, generation).catch(() => deps.statusChanged());
            }, 300000);
            timer.unref();
            timers.set(key, timer);
            deps.statusChanged();
          }
        });
    } catch (error) {
      if (!controller.signal.aborted) interrupted('teams-import-stopped', 'session');
      if (runs.get(key) === controller) runs.delete(key);
      deps.statusChanged();
      throw error;
    }
  }
  return {
    refresh(key: string) {
      if (!deps.browserCatalog || !deps.db() || runs.has(key)) return;
      const state = teamsSourceState(need(), key);
      if (state.enabled && state.selectedCount && deps.browser.state(key) === 'connected')
        void start(key, state.generation).catch(() => deps.statusChanged());
    },
    state: visible,
    states: () => microsoftAccounts(need()).map((account) => visible(account.key)),
    async connect(key: string) {
      const db = need();
      const account = microsoftAccount(db, key);
      if (!account || account.type !== 'work') throw new Error('teams-work-account-required');
      const importAll = deps.browserCatalog === true && !getTeamsImportSettings(db, key).selected.length;
      if (!importAll && !teamsSourceState(db, key).selectedCount) throw new Error('teams-selection-required');
      if (!permitted()) throw new Error('teams-read-safety-unverified');
      if (deps.browser.state(key) !== 'connected') {
        if (!deps.browser.signIn) throw new Error('teams-sign-in-needed');
        const result = await deps.browser.signIn({
          provider: 'microsoft',
          mode: 'reconnect',
          expected: microsoftBrowserAccount(key),
          signal: new AbortController().signal,
        });
        if (result.kind === 'closed') return visible(key);
        if (result.kind !== 'signed-in') throw new Error('teams-sign-in-needed');
        if (result.identity.accountKey !== key) throw new Error('teams-identity-changed');
        if (deps.browser.state(key) !== 'connected') throw new Error('teams-sign-in-needed');
      }
      const state = connectTeamsAccount(db, key);
      deps.statusChanged();
      await start(key, state.generation, importAll);
      return visible(key);
    },
    async pause(key: string) {
      stop(key);
      const state = pauseTeamsAccount(need(), key);
      deps.statusChanged();
      return state;
    },
    async disconnect(key: string, retention: 'keep' | 'delete') {
      stop(key);
      const db = need();
      const state = disconnectTeamsAccount(db, key, retention);
      deps.statusChanged();
      if (!enabledSourceAccountWithKey(db, ['outlook-mail'], key)) await deps.releaseBrowserSession?.(key);
      return state;
    },
    async resume() {
      for (const state of enabledTeamsSourceStates(need())) {
        if (!permitted()) {
          failTeamsAccount(need(), state.accountKey, state.generation, 'teams-read-safety-unverified');
          deps.statusChanged();
          continue;
        }
        if (!state.selectedCount) continue;
        if (deps.browser.state(state.accountKey) === 'connected') await start(state.accountKey, state.generation);
      }
    },
    stop: () => {
      for (const key of new Set([...runs.keys(), ...timers.keys()])) stop(key);
    },
    /**
     * Teams as a source kind (unify-teams-shared-surfaces D2). Connect, pause and the history runs stay on the Teams
     * routes above; this module gives the shared scheduler and the shared keep/delete Disconnect their Teams part.
     * It adds no Settings account row: the Teams row of each Microsoft account remains the Teams control.
     */
    module: {
      kind: 'teams',
      connect: async () => {
        throw new Error('teams-connect-from-microsoft-account');
      },
      // A scheduled check only refreshes a connected account's selected conversations, as the Teams timer does.
      runScheduled: async (accountId) => {
        const key = deps.db() ? sourceAccountKey(need(), accountId) : undefined;
        if (key !== undefined && deps.browserCatalog && !runs.has(key)) {
          const state = teamsSourceState(need(), key);
          if (state.enabled && state.selectedCount && deps.browser.state(key) === 'connected')
            void start(key, state.generation).catch(() => deps.statusChanged());
        }
        // The worker settles later. Scheduling it is not evidence of a successful history pass.
        return { state: 'deferred' as const, notBefore: Date.now() + 300000 };
      },
      retention: {
        quiesce: async (accountId) => {
          if (accountId === undefined) {
            for (const key of new Set([...runs.keys(), ...timers.keys()])) stop(key);
            return;
          }
          const key = deps.db() ? sourceAccountKey(need(), accountId) : undefined;
          if (key !== undefined) stop(key);
        },
        // The browser session is shared with Outlook Mail: the shared Disconnect releases it only when no Microsoft
        // source still uses it.
        release: () => undefined,
        // Teams keeps no Brief-owned file copies.
        cleanupFiles: async () => undefined,
      },
    } satisfies SourceModule,
  };
}

export type TeamsSourceRuntime = ReturnType<typeof createTeamsSourceRuntime>;
