import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata';
import { appleCalendarEventCount } from '../../../db/apple/appleCalendarInspection';
/**
 * Apple Calendar on source storage (master increment 6, Apple portion):
 * discovery, per-account Connect, boot resume, the scheduled check and the
 * per-source part of the shared keep/delete Disconnect, moved out of
 * src/main/index.ts (task 11.3). An account is ONE EventKit source, keyed
 * `calendar-account:<sourceIdentifier>`; accounts run and disconnect
 * independently, each under its own `apple-calendar:<id>` run slot.
 */
import { sourceCapabilities } from '../../platform/capabilities';
import { shell } from 'electron';
import {
  loadNative as loadCalendarNative,
  type NativeCalendar,
} from '../../../connectors/apple-calendar/native/index.js';
import { requestCalendarAccess } from '../../../connectors/apple-calendar/permission.js';
import {
  activateAppleCalendarAccount,
  appleCalendarAccounts as readAppleCalendarAccounts,
  appleCalendarAccountState,
  enabledAppleCalendarAccounts,
  recordDiscoveredAppleCalendarAccounts,
  type AppleCalendarSourceAccount,
} from '../../../db/apple/appleCalendarAccounts.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import {
  appleCalendarFailure,
  appleCalendarRowState,
  calendarAccessMessage,
  NO_CALENDAR_ACCOUNT_READABLE,
  type CalendarAccessStatus,
} from './status.js';
import { NATIVE_BINDING_UNAVAILABLE } from '../status.js';
import { prefsPath, workDomainsFromEnv } from '../../env.js';
import { updatePrefs } from '../../prefs-store.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { runScheduledCheck, settleBounded, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';

let cachedCalendarNative: NativeCalendar | null = null;
/**
 * Resolve the calendar native binding: the real EventKit binding, always.
 * There is no Calendar fixture — Apple Calendar's evidence is a real-store
 * run against the user's own calendars (openspec change
 * apple-calendar-source-storage, D11), so nothing here can fake an event.
 *
 * Returns null on a load failure; the Settings status pill shows
 * "Native binding unavailable; rebuild required."
 */
export function safeLoadCalendarNative(platform: string = process.platform): NativeCalendar | null {
  if (!sourceCapabilities(platform).nativeApple) return null;
  if (cachedCalendarNative) return cachedCalendarNative;
  try {
    cachedCalendarNative = loadCalendarNative();
    return cachedCalendarNative;
  } catch (err) {
    console.warn('[main] apple-calendar native binding unavailable:', (err as Error).message);
    return null;
  }
}

export interface CalendarDiscovery {
  status: CalendarAccessStatus;
  accounts: Array<{ sourceIdentifier: string; title: string; calendars: number }>;
}

const accountKey = (sourceIdentifier: string): string => `calendar-account:${sourceIdentifier}`;

export function createAppleCalendarSource(ctx: SourceContext, worker: { listAccounts(): Promise<CalendarDiscovery> }) {
  const { runs, setStatus } = ctx;
  let discovery: CalendarDiscovery = { status: 'notDetermined', accounts: [] };

  function failed(err: unknown): ConnectorState {
    const failure = appleCalendarFailure(err);
    return setStatus('apple-calendar', failure.kind === 'access' ? 'permission-denied' : 'error', failure.message);
  }

  /**
   * Ask the worker (or, in process, runSourceSpec) which calendar accounts exist.
   * Metadata only: titles and counts, never an event. Discovery records the
   * accounts so Settings can offer them; it never enables one.
   */
  async function discover(): Promise<CalendarDiscovery> {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    discovery = await worker.listAccounts();
    // Recording is not activation: a new account appears as available to connect.
    recordDiscoveredAppleCalendarAccounts(db, discovery.accounts);
    return discovery;
  }

  const present = (key: string): boolean => discovery.accounts.some((a) => accountKey(a.sourceIdentifier) === key);

  /** Run one account's walk, fenced by its generation. Never two at once for one account. */
  async function runAccount(account: AppleCalendarSourceAccount): Promise<void> {
    const key = `apple-calendar:${account.id}`;
    const running = runs.running<void>(key);
    if (running) return running;
    const abort = new AbortController();
    runs.hold(key, abort);
    const run = runs.track(
      key,
      (async () => {
        await ctx.backfill(
          { kind: 'apple-calendar', sourceAccount: account, workDomains: workDomainsFromEnv(), selfEmail: null },
          abort.signal,
        );
      })(),
    );
    try {
      await run;
    } finally {
      runs.drop(key, abort);
    }
  }

  /** The accounts Settings shows for Apple Calendar, with each one's own state. */
  function accountRows(facts?: SourceStatusFacts): NonNullable<ConnectorState['accounts']> {
    const db = ctx.db;
    if (!db) return [];
    const stored = readAppleCalendarAccounts(db).map((account) => {
      const connection = getSourceConnection(db, account.id);
      const state = appleCalendarAccountState(db, account.id);
      const count = facts ? statusRecordCount(facts, account.id) : appleCalendarEventCount(db, account.id);
      return {
        id: account.id,
        key: account.account_key,
        label: account.label ?? account.account_key,
        count,
        state: appleCalendarRowState({
          present: present(account.account_key),
          enabled: !!connection.enabled,
          deleting: connection.phase === 'deleting',
          running: runs.running(`apple-calendar:${account.id}`) !== null,
          firstWalkComplete: state.first_walk_complete === 1,
          hasRecords: count > 0,
          access: discovery.status,
        }),
      };
    });
    const known = new Set(stored.map((a) => a.key));
    // Accounts this Mac has that Brief has never been asked to import.
    for (const account of discovery.accounts) {
      const key = accountKey(account.sourceIdentifier);
      if (known.has(key)) continue;
      stored.push({
        id: '',
        key,
        label: account.title || key,
        count: 0,
        state: discovery.status === 'fullAccess' ? 'available' : 'permission-denied',
      });
    }
    return stored.sort((a, b) => a.label.localeCompare(b.label));
  }

  const module: SourceModule = {
    kind: 'apple-calendar',
    boot: 'planned',

    /**
     * Connect or Reimport Calendar. With no account named, every account this Mac
     * exposes is connected; with one named, only that account. The macOS prompt
     * comes first, and only full access proceeds: EventKit answers a process
     * without access with an empty list, never an error.
     */
    async connect(options) {
      const db = ctx.db;
      if (!db) throw new Error('DB not open');
      const native = safeLoadCalendarNative();
      if (!native) return setStatus('apple-calendar', 'error', NATIVE_BINDING_UNAVAILABLE);
      const { state, status } = await requestCalendarAccess({
        native,
        writePerms: (s) => updatePrefs(prefsPath(), { permissions: { calendars: s } }),
        openExternal: (url) => {
          void shell.openExternal(url);
        },
      });
      if (options?.isCurrent && !options.isCurrent()) return setStatus('apple-calendar', 'not-connected');
      if (state !== 'granted') return setStatus('apple-calendar', 'permission-denied', calendarAccessMessage(status));
      let accounts;
      try {
        ({ accounts } = await discover());
      } catch (err) {
        return failed(err);
      }
      const wanted =
        options?.accountKey === undefined
          ? accounts
          : accounts.filter((a) => accountKey(a.sourceIdentifier) === options.accountKey);
      if (wanted.length === 0) return setStatus('apple-calendar', 'error', NO_CALENDAR_ACCOUNT_READABLE);
      try {
        for (const discovered of wanted) {
          if (options?.isCurrent && !options.isCurrent()) return setStatus('apple-calendar', 'not-connected');
          const account = activateAppleCalendarAccount(db, discovered.sourceIdentifier, discovered.title);
          await runAccount(account);
        }
      } catch (err) {
        // Codes and counts only; never a title, an attendee or a calendar name.
        console.warn('[calendar] connect failed:', (err as Error).name, (err as Error).message);
        return failed(err);
      }
      return setStatus('apple-calendar', 'connected');
    },

    /** Boot: resume every enabled account whose EventKit account this launch exposes. */
    async resume(plan) {
      const db = ctx.db;
      if (!db || !plan.includes('apple-calendar')) return;
      if (!safeLoadCalendarNative()) {
        setStatus('apple-calendar', 'error', NATIVE_BINDING_UNAVAILABLE);
        return;
      }
      try {
        await discover();
      } catch (err) {
        failed(err);
        return;
      }
      if (discovery.status !== 'fullAccess') {
        failed(new Error(`apple-calendar-access-denied (${discovery.status})`));
        return;
      }
      let resumed = 0;
      for (const account of enabledAppleCalendarAccounts(db)) {
        if (!present(account.account_key)) continue;
        const connection = getSourceConnection(db, account.id);
        try {
          await runAccount({
            id: account.id,
            key: account.account_key,
            label: account.label,
            generation: connection.generation,
          });
          resumed += 1;
        } catch (err) {
          failed(err);
          return;
        }
      }
      if (resumed > 0) setStatus('apple-calendar', 'connected');
    },

    runScheduled(accountId, generation, executionKey) {
      return runScheduledCheck(ctx, executionKey, async (signal) => {
        const db = ctx.db;
        if (!db) throw new Error('DB not open');
        const account = getSourceAccount(db, accountId);
        // The boot snapshot can miss an account (or a grant) that appeared since; discovery is local and cheap.
        if (discovery.status !== 'fullAccess' || !present(account.account_key)) await discover();
        if (discovery.status !== 'fullAccess')
          return { state: 'blocked', reason: 'permission-required', errorCode: 'apple-calendar-access-denied' };
        if (!present(account.account_key))
          return { state: 'blocked', reason: 'unavailable', errorCode: 'apple-calendar-account-unavailable' };
        const result = await ctx.backfill(
          {
            kind: 'apple-calendar',
            sourceAccount: { id: account.id, key: account.account_key, label: account.label, generation },
            workDomains: workDomainsFromEnv(),
            selfEmail: null,
          },
          signal,
          'automatic',
          SCHEDULED_COMMITTED_PAGES,
        );
        return {
          state: result.yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
        };
      });
    },

    statusExtras: (facts) => ({ accounts: accountRows(facts) }),
    retention: {
      async quiesce(accountId) {
        // One account's run, or every account's when the whole source goes.
        const prefix = accountId === undefined ? 'apple-calendar:' : `apple-calendar:${accountId}`;
        runs.abortPrefix(prefix);
        for (const key of runs.keys(prefix)) await settleBounded(runs.running(key));
      },
      release() {
        /* No credential; a macOS grant is the user's to revoke. */
      },
      async cleanupFiles() {
        /* EventKit gives no bytes to copy. */
      },
    },
  };

  return { module, accountRows };
}
