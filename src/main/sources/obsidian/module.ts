/**
 * Obsidian vaults in main (add-obsidian-source): the folder picker and vault
 * validation, the first import, the scheduled check, the per-vault privacy
 * context (D100) and the per-source part of the shared keep/delete
 * Disconnect. One account per connected vault folder, each under its own
 * `obsidian:<id>` run slot; vaults run and disconnect independently.
 *
 * Brief reads the folder directly (D93) and never writes to it, holds no
 * credential and keeps no private file copy of it (D104), so Disconnect
 * releases nothing and has no files to clean up. The renderer never names a
 * path: main shows the picker and keeps the path.
 */
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, sep } from 'node:path';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { ContentContext } from '../../../shared/web/context.js';
import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { activateAccount } from '../../../db/source/sourceRepositoryHelpers.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import {
  bindObsidianVault,
  obsidianAccountState,
  obsidianHasStaleNoteContext,
  obsidianLiveNoteCount,
  setObsidianVaultContext,
  obsidianVault,
  obsidianVaults,
  setObsidianAccountState,
} from '../../../db/obsidian/obsidian.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { describeSyncError, safeSyncError } from '../../sourceSyncErrors.js';
import { runScheduledCheck, settleBounded, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import { devFixtures } from '../../devFixturePort.js';

export const OBSIDIAN_ID = 'obsidian';
/** Run slots: `obsidian:<accountId>` for each vault's checks, imports and relabels. */
export const OBSIDIAN_SLOT_PREFIX = 'obsidian:';
const slot = (accountId: string): string => `${OBSIDIAN_SLOT_PREFIX}${accountId}`;
/** Full Disk Access, or macOS's folder grant, covers a vault in ~/Documents, ~/Desktop or iCloud Drive. */
export const OBSIDIAN_PRIVACY_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';

export const OBSIDIAN_MESSAGES = {
  notAVault: "That folder is not an Obsidian vault: it has no .obsidian folder. Choose the vault's own folder.",
  missing: 'That folder could not be opened.',
  overlap: (name: string): string =>
    `That folder is inside, or contains, the vault "${name}", which is already connected.`,
  cleanupPending: "This vault's earlier deletion has not finished. Retry it in Settings, then connect again.",
  permission:
    'macOS is not letting Brief read this vault. Give Brief Full Disk Access, or access to that folder, in System Settings. Imported notes stay readable.',
  unavailable: 'The vault folder is missing, moved or on a disk that is not connected. Brief checks again on its own.',
  replaced: "A different folder is now at this vault's path. Choose Reimport to read it.",
} as const;

export interface ObsidianSourceDeps {
  /** Show the macOS folder picker; the chosen folder, or null when dismissed. */
  pickFolder(): Promise<string | null>;
  now?: () => number;
}

/**
 * The fixture vault a dev build connects instead of showing the picker
 * (BRIEF_OBSIDIAN_FIXTURE); null in any other build, where no fixtures are installed.
 */
export function obsidianFixtureVault(): string | null {
  return devFixtures()?.obsidianVault() ?? null;
}

/** Whether `inner` is `outer` or lies inside it. */
const within = (inner: string, outer: string): boolean =>
  inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : `${outer}${sep}`);

export function createObsidianSource(ctx: SourceContext, deps: ObsidianSourceDeps) {
  const { runs, setStatus, connectorStatus } = ctx;
  const now = deps.now ?? Date.now;

  function settle(message?: string): ConnectorState {
    const db = ctx.db;
    const imports = !!db && obsidianVaults(db).some((v) => getSourceConnection(db, v.account_id).enabled);
    return setStatus(OBSIDIAN_ID, imports ? 'connected' : 'not-connected', message);
  }

  function spec(accountId: string, step: 'check' | 'relabel') {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const account = getSourceAccount(db, accountId);
    return {
      kind: 'obsidian' as const,
      sourceAccount: {
        id: account.id,
        key: account.account_key,
        generation: getSourceConnection(db, accountId).generation,
      },
      step,
    };
  }

  /** One vault's check through the worker; a second request joins the one running. */
  function run(accountId: string, step: 'check' | 'relabel'): Promise<void> {
    const key = step === 'check' ? slot(accountId) : `${slot(accountId)}:relabel`;
    const joined = runs.running<void>(key);
    if (joined) return joined;
    const abort = new AbortController();
    runs.hold(key, abort);
    const work = (async (): Promise<void> => {
      try {
        await ctx.backfill(spec(accountId, step), abort.signal);
      } catch (e) {
        if (!abort.signal.aborted) console.warn(`[obsidian] ${step} failed:`, describeSyncError(e));
      } finally {
        runs.drop(key, abort);
        ctx.statusChanged?.();
        if (step === 'check') relabelIfStale(accountId);
      }
    })();
    return runs.track(key, work);
  }

  /**
   * Relabel when a stored note is under another context than its vault's
   * (D100). A relabel asked for while a check holds the vault is refused, and
   * that check wrote the context it started with, so every check ends here.
   * A disabled vault is being disconnected (Disconnect disables it first).
   */
  function relabelIfStale(accountId: string): void {
    const db = ctx.db;
    const vault = db ? obsidianVault(db, accountId) : undefined;
    if (!db || !vault || !getSourceConnection(db, accountId).enabled) return;
    const stale = obsidianHasStaleNoteContext(db, accountId, vault.context);
    if (stale) void run(accountId, 'relabel');
  }

  /** Settings' per-vault rows (D100: each shows its context). */
  function accountRows(facts?: SourceStatusFacts): NonNullable<ConnectorState['accounts']> {
    const db = ctx.db;
    if (!db) return [];
    return obsidianVaults(db).map((v) => {
      const connection = getSourceConnection(db, v.account_id);
      const access = obsidianAccountState(db, v.account_id);
      const count = facts ? statusRecordCount(facts, v.account_id, true) : obsidianLiveNoteCount(db, v.account_id);
      const running = runs.running(slot(v.account_id)) !== null;
      const state: NonNullable<ConnectorState['accounts']>[number]['state'] =
        connection.phase === 'deleting'
          ? 'cleanup-pending'
          : !connection.enabled
            ? 'disconnected-retained'
            : access?.access_state === 'permission-needed'
              ? 'permission-denied'
              : access?.access_state === 'unavailable'
                ? 'unavailable'
                : access?.access_state === 'replaced'
                  ? 'replaced'
                  : running || !access?.last_walk_at
                    ? 'importing'
                    : 'connected';
      const message =
        state === 'permission-denied'
          ? OBSIDIAN_MESSAGES.permission
          : state === 'unavailable'
            ? OBSIDIAN_MESSAGES.unavailable
            : state === 'replaced'
              ? OBSIDIAN_MESSAGES.replaced
              : undefined;
      return {
        id: v.account_id,
        key: getSourceAccount(db, v.account_id).account_key,
        label: v.name,
        count,
        state,
        context: v.context,
        lastCheck: access?.last_walk_at ?? null,
        ...(message ? { message } : {}),
        ...(state === 'permission-denied' ? { settingsUrl: OBSIDIAN_PRIVACY_URL } : {}),
      };
    });
  }

  /** Change one vault's context (D100): stored, then the worker relabels its notes without reading the vault. */
  async function setContext(accountId: string, context: ContentContext): Promise<ConnectorState> {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const vault = obsidianVault(db, accountId);
    if (!vault) throw new Error('obsidian-vault-unbound');
    setObsidianVaultContext(db, accountId, context);
    if (vault.context !== context) void run(accountId, 'relabel');
    ctx.statusChanged?.();
    return settle();
  }

  const module: SourceModule = {
    kind: 'obsidian',

    /**
     * Add Obsidian vault: main shows the folder picker and keeps the path.
     * The folder must directly contain `.obsidian/` and must not overlap a
     * connected vault; the same vault again reconnects its account. Connect
     * returns once the vault is bound; the first import runs in the background.
     */
    async connect(options) {
      const db = ctx.db;
      if (!db) throw new Error('DB not open');
      const chosen = await deps.pickFolder();
      if (!chosen) return connectorStatus.get(OBSIDIAN_ID) ?? settle();
      let path: string;
      try {
        path = process.platform === 'win32' ? realpathSync.native(chosen) : realpathSync(chosen);
      } catch {
        return settle(OBSIDIAN_MESSAGES.missing);
      }
      try {
        if (!lstatSync(`${path}${sep}.obsidian`).isDirectory()) return settle(OBSIDIAN_MESSAGES.notAVault);
      } catch {
        return settle(OBSIDIAN_MESSAGES.notAVault);
      }
      for (const v of obsidianVaults(db)) {
        if (v.path === path) continue;
        const c = getSourceConnection(db, v.account_id);
        if ((c.enabled || c.phase === 'deleting') && (within(path, v.path) || within(v.path, path)))
          return settle(OBSIDIAN_MESSAGES.overlap(v.name));
      }
      if (options?.isCurrent && !options.isCurrent()) return connectorStatus.get(OBSIDIAN_ID) ?? settle();
      const stat = statSync(path, { bigint: true });
      const name = basename(path);
      let bound: { accountId: string; relabel: boolean };
      try {
        bound = db
          .transaction(() => {
            const { account } = activateAccount(db, 'obsidian', `obsidian:${path}`, name, 'obsidian-cleanup-pending');
            const before = obsidianVault(db, account.id)?.context;
            bindObsidianVault(
              db,
              account.id,
              {
                path,
                device: String(stat.dev),
                inode: String(stat.ino),
                name,
                ...(options?.context ? { context: options.context } : {}),
              },
              now(),
            );
            setObsidianAccountState(db, account.id, { access_state: 'connected', error_code: null }, now());
            // A reconnect that changes the context relabels the notes already stored.
            return { accountId: account.id, relabel: !!before && !!options?.context && before !== options.context };
          })
          .immediate();
      } catch (e) {
        return settle(
          safeSyncError(e).code === 'obsidian-cleanup-pending'
            ? OBSIDIAN_MESSAGES.cleanupPending
            : 'Could not connect this vault.',
        );
      }
      const state = settle();
      if (bound.relabel) void run(bound.accountId, 'relabel');
      void run(bound.accountId, 'check');
      return state;
    },

    /** Stop a vault's check (it stays enabled). */
    cancel(accountId) {
      runs.abortPrefix(accountId === undefined ? OBSIDIAN_SLOT_PREFIX : slot(accountId));
      return connectorStatus.get(OBSIDIAN_ID) ?? settle();
    },

    /**
     * One scheduled check. A missing or refused vault is retried with backoff
     * and recovers on its own; a replaced one waits for Reimport.
     */
    runScheduled(accountId, generation, executionKey) {
      return runScheduledCheck(ctx, executionKey, async (signal) => {
        const s = {
          ...spec(accountId, 'check'),
          sourceAccount: { ...spec(accountId, 'check').sourceAccount, generation },
        };
        try {
          const result = await ctx.backfill(s, signal, 'automatic', SCHEDULED_COMMITTED_PAGES);
          return {
            state: result.yielded ? 'yielded' : 'completed',
            ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
          };
        } catch (e) {
          const code = safeSyncError(e).code;
          const reported =
            e !== null && typeof e === 'object' && 'accountOutcomes' in e
              ? (e as { accountOutcomes?: unknown }).accountOutcomes
              : undefined;
          const accountOutcomes = Array.isArray(reported) ? { accountOutcomes: reported } : {};
          ctx.statusChanged?.();
          if (code === 'obsidian-vault-replaced')
            return { state: 'blocked', reason: 'reconnect-required', errorCode: code, ...accountOutcomes };
          if (code === 'obsidian-vault-unavailable' || code === 'obsidian-permission-needed')
            return { state: 'failed', errorCode: code, ...accountOutcomes };
          throw e;
        } finally {
          relabelIfStale(accountId);
        }
      });
    },

    statusExtras: (facts) => ({ accounts: accountRows(facts) }),

    retention: {
      async quiesce(accountId) {
        const prefix = accountId === undefined ? OBSIDIAN_SLOT_PREFIX : slot(accountId);
        runs.abortPrefix(prefix);
        for (const key of runs.keys(prefix)) await settleBounded(runs.running(key));
      },
      // No helper, credential or grant of Brief's own to release; the vault is never touched.
      release() {},
      // No private copies: embedded media is displayed from the vault (D104).
      async cleanupFiles() {},
    },
  };
  return { module, setContext, checkNow: (accountId: string) => run(accountId, 'check') };
}
