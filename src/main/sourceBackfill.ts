/**
 * How main drives a source run: the lazily forked backfill worker, the one
 * backfill entry point every Connect, boot resume, scheduled check and file
 * batch goes through, the in-process arm (BRIEF_BACKFILL_IN_PROCESS=1) and the
 * debounced source-change announcement. Moved out of index.ts (task 15.1); the
 * state here (the worker client and the pending announcements) is owned by the
 * object createSourceBackfill returns, and main reads the database through the
 * accessor it passes.
 *
 * `import.meta.url` resolves the worker next to out/main/index.js only because
 * index.ts alone imports this module, so it is bundled into that file.
 */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../db/index.js';
import { getSourceConnection, sourceAccountIds } from '../db/source/sourceAccounts.js';
import { accountImporting } from '../db/source/accountImporting.js';
import { throttledReporter, withRunActivity } from '../shared/node/runActivity.js';
import type { ImportProgressReport } from '../shared/web/importProgress.js';
import type { SourceKind } from '../source/kinds.js';
import { ImportProgressStore } from './importProgressStore.js';
import type { SourceDataChange } from '../shared/web/sourceDataChange.js';
import { BackfillClient, defaultWorkerPath, type BackfillClientOptions } from './workers/backfill-client.js';
import { specWindowStartMs, type BackfillSpec, type RunBackfillResult } from './workers/backfill-protocol.js';
import { connectorStateDir, dbPath, phoneRegion } from './env.js';
import { sendToWindows } from './ipc/events.js';
import {
  refreshIsCurrent,
  runSourceSpec,
  runTrackedSourceSpec,
  specChangesRecords,
  specPhase,
  type SourceDispatchEnv,
} from './sourceDispatch.js';
import { backfillExecutionKey, type RunIntent, type SourceSyncCoordinator } from './sourceSyncCoordinator.js';
import { recordExplicitGmailSyncFailure, recordExplicitSyncResult } from './sourceSyncRuntime.js';
import { describeSyncError } from './sourceSyncErrors.js';
import { googleConnection } from './sources/google/group.js';
import { safeLoadNative } from './sources/apple-contacts/module.js';
import { safeLoadCalendarNative, type CalendarDiscovery } from './sources/apple-calendar/module.js';

export interface SourceBackfillDeps {
  /** The open database, or undefined before boot and after quit. */
  db(): Db | undefined;
  coordinator: SourceSyncCoordinator;
  /** Observe coalesced committed account changes for local receipt checks. */
  onSourceDataChanged?(accountId: string): void;
  /**
   * Observe every coalesced announcement, removals and Contact changes included (refresh-people-and-suggest-groups
   * D5: Group suggestions cannot rely on arrivals alone).
   */
  onAnyChange?(accountId: string, removal: boolean): void;
  /** What each import has done so far, for Settings (show-import-progress D2); the runtime shares its one store. */
  importProgress?: ImportProgressStore;
  /** Tests: build the worker client. */
  createClient?: (options: BackfillClientOptions) => BackfillClient;
}

export interface SourceBackfill {
  /** The backfill worker's client, forked on first use. */
  client(): BackfillClient;
  /** The client if one was forked, for quit to dispose. */
  forked(): BackfillClient | null;
  /** SourceContext.backfill: run a spec through the coordinator, in the worker or in process. */
  run(
    spec: BackfillSpec,
    signal?: AbortSignal,
    priority?: RunIntent['priority'],
    maxCommittedPages?: number,
  ): Promise<RunBackfillResult>;
  /** Apple Calendar's account discovery, on the same worker-or-in-process choice. */
  listCalendarAccounts(): Promise<CalendarDiscovery>;
  /** Tell open views an account's data changed (debounced 150 ms). */
  announceSourceChange(accountId: string, options?: { removal?: boolean }): void;
  announceChatCatalog(kind: 'catalog' | 'names', accountIds?: string[]): void;
}

/**
 * Should this backfill run in the worker, or in-process? In the worker,
 * fixtures included: every fixture is a file or a spawned stub the worker
 * opens itself. BRIEF_BACKFILL_IN_PROCESS=1 is the escape hatch that puts a
 * source back on main without a rebuild; Apple Contacts ignores it, because its
 * snapshot publication belongs to the worker.
 */
function useBackfillWorker(spec: BackfillSpec): boolean {
  return spec.kind === 'apple-contacts' || process.env.BRIEF_BACKFILL_IN_PROCESS !== '1';
}

/** The account a spec runs, or null for a store-wide run whose reports name their accounts. */
function specAccountId(spec: Exclude<BackfillSpec, { kind: 'apple-calendar-accounts' }>): string | null {
  if (spec.kind === 'apple-mail' || spec.kind === 'apple-notes') return null;
  if (spec.kind === 'apple-contacts') return spec.sourceModel.accountId;
  return spec.sourceAccount.id;
}

/**
 * The accounts whose import a dispatch may advance, with their generations.
 * None for a files batch, Apple Calendar's discovery, or Slack's sign-in
 * catalog and picker suggestions, which import no history.
 */
function importAccounts(db: Db, spec: BackfillSpec): { source: SourceKind; id: string; generation: number }[] {
  if (spec.kind === 'apple-calendar-accounts' || specPhase(spec) === 'files') return [];
  if (spec.kind === 'slack' && (spec.step === 'catalog' || spec.step === 'suggest')) return [];
  const id = specAccountId(spec);
  const ids = id === null ? sourceAccountIds(db, spec.kind) : [id];
  return ids.map((accountId) => ({
    source: spec.kind,
    id: accountId,
    generation: getSourceConnection(db, accountId).generation,
  }));
}

const isAbort = (err: unknown, signal?: AbortSignal): boolean =>
  signal?.aborted === true || (err instanceof Error && err.name === 'AbortError');

export function createSourceBackfill({
  db,
  coordinator,
  onSourceDataChanged,
  onAnyChange,
  importProgress = new ImportProgressStore(),
  createClient = (options) => new BackfillClient(options),
}: SourceBackfillDeps): SourceBackfill {
  /**
   * Lazily-forked backfill worker. Null until the first production backfill.
   */
  let backfillClientSingleton: BackfillClient | null = null;
  let catalogSequence = 0;
  const catalogPending = new Set<string>();
  let namesPending = false;
  let catalogTimer: ReturnType<typeof setTimeout> | null = null;
  function announceChatCatalog(kind: 'catalog' | 'names', accountIds: string[] = []): void {
    if (kind === 'names') namesPending = true;
    else for (const id of accountIds) catalogPending.add(id);
    if (catalogTimer !== null) return;
    catalogTimer = setTimeout(() => {
      catalogTimer = null;
      if (namesPending)
        sendToWindows('onChatCatalogChanged', { sequence: ++catalogSequence, kind: 'names', accountIds: [] });
      if (catalogPending.size)
        sendToWindows('onChatCatalogChanged', {
          sequence: ++catalogSequence,
          kind: 'catalog',
          accountIds: [...catalogPending],
        });
      namesPending = false;
      catalogPending.clear();
    }, 150);
  }
  let sourceChangeSequence = 0;
  // Accounts announced in this 150 ms window, each with whether any announcement for it was a removal.
  const sourceChangePending = new Map<string, boolean>();
  let sourceChangeTimer: ReturnType<typeof setTimeout> | null = null;
  function announceSourceChange(accountId: string, options?: { removal?: boolean }): void {
    if (accountId === 'contacts') announceChatCatalog('names');
    sourceChangePending.set(accountId, sourceChangePending.get(accountId) === true || options?.removal === true);
    if (sourceChangeTimer) return;
    sourceChangeTimer = setTimeout(() => {
      sourceChangeTimer = null;
      for (const [accountId, removal] of sourceChangePending) {
        const event: SourceDataChange = {
          accountId,
          sequence: ++sourceChangeSequence,
          ...(removal ? { removal: true as const } : {}),
        };
        sendToWindows('onSourceDataChanged', event);
        if (!removal && accountId !== 'contacts') onSourceDataChanged?.(accountId);
        onAnyChange?.(accountId, removal);
      }
      sourceChangePending.clear();
    }, 150);
  }
  /**
   * Tell open views which accounts a run changed. The run reports them
   * (runTrackedSourceSpec, task 14.8), on its result or, when it failed, on its
   * error; only an error without them (a crashed worker) announces every
   * account of the source, since it may have committed pages.
   */
  function announceRunChanges(spec: BackfillSpec, changed: readonly string[] | undefined): void {
    const open = db();
    if (!open || spec.kind === 'apple-calendar-accounts') return;
    const accounts = changed ?? sourceAccountIds(open, spec.kind);
    for (const accountId of accounts) announceSourceChange(accountId);
  }
  function backfillClient(): BackfillClient {
    backfillClientSingleton ??= createClient({
      workerPath: defaultWorkerPath(dirname(fileURLToPath(import.meta.url))),
      paths: {
        dbPath: dbPath(),
        stateDir: connectorStateDir(),
      },
      onGoogleTokens: ({ source, tokens, basis, account }) => {
        const open = db();
        if (!open || !account) return;
        // safeStorage lives here, and this is the only path by which a token
        // refreshed inside the worker reaches disk: behind the refresh fence.
        const stored = googleConnection().acceptRefresh({
          key: account.key,
          current: refreshIsCurrent(open, account),
          basis,
          tokens,
        });
        if (!stored)
          console.warn(
            `[google] refreshed credential from ${source} not stored (stale operation or replaced credential)`,
          );
      },
      onSourceProgress: ({ spec, imports }) => {
        if (imports) reportProgress(spec, imports);
      },
    });
    return backfillClientSingleton;
  }

  /**
   * The ONE place a connector backfill is driven from. Every Connect, boot
   * resume, scheduled check and file batch goes through here, so the sync
   * coordinator, the worker-or-in-process choice (useBackfillWorker) and the
   * source-change announcement each have one call site. Both arms run the same
   * dispatch, runSourceSpec (src/main/sourceDispatch.ts).
   */
  async function backfillConnector(
    spec: BackfillSpec,
    signal?: AbortSignal,
    priority: RunIntent['priority'] = 'manual',
    maxCommittedPages?: number,
  ): Promise<RunBackfillResult> {
    const { key, lane } = backfillExecutionKey(spec);
    const phase = specPhase(spec);
    let result: RunBackfillResult;
    let attemptedAt: number | undefined;
    try {
      result = await coordinator.run(key, lane, { priority, phase, ...(signal ? { signal } : {}) }, () => {
        attemptedAt = Date.now();
        return executeBackfillConnector(spec, signal, maxCommittedPages);
      });
    } catch (err) {
      if (priority === 'automatic' && spec.kind === 'gmail' && spec.step === 'metadata' && !signal?.aborted)
        console.warn('[gmail] failure:', describeSyncError(err));
      const open = db();
      if (open && priority !== 'automatic' && attemptedAt !== undefined && !signal?.aborted)
        recordExplicitGmailSyncFailure(open, spec, err, attemptedAt, Date.now());
      const changed =
        err !== null && typeof err === 'object' && 'changedAccounts' in err && Array.isArray(err.changedAccounts)
          ? (err.changedAccounts as string[])
          : undefined;
      if (
        err !== null &&
        typeof err === 'object' &&
        'chatCatalogAccounts' in err &&
        Array.isArray(err.chatCatalogAccounts) &&
        err.chatCatalogAccounts.length
      )
        announceChatCatalog('catalog', err.chatCatalogAccounts);
      if (specChangesRecords(spec)) announceRunChanges(spec, changed);
      throw err;
    }
    if (result.chatCatalogAccounts?.length) announceChatCatalog('catalog', result.chatCatalogAccounts);
    if (specChangesRecords(spec)) announceRunChanges(spec, result.changedAccounts ?? []);
    const open = db();
    if (open && priority !== 'automatic') recordExplicitSyncResult(open, spec, result, Date.now());
    return result;
  }

  /** A run's import reports reach the store; a files batch never changes an import's entry. */
  function reportProgress(spec: BackfillSpec, imports: ImportProgressReport[]): void {
    if (spec.kind === 'apple-calendar-accounts' || specPhase(spec) === 'files') return;
    importProgress.report(spec.kind, specAccountId(spec), imports);
  }

  /**
   * One dispatch's life in the import progress store: it opens or continues
   * the entry of each account still importing, and after it settles the
   * account's durable state says whether reading is done.
   */
  async function executeBackfillConnector(
    spec: BackfillSpec,
    signal?: AbortSignal,
    maxCommittedPages?: number,
  ): Promise<RunBackfillResult> {
    const open = db();
    if (!open) throw new Error('DB not open');
    const accounts = importAccounts(open, spec);
    const windowStartMs = spec.kind === 'apple-calendar-accounts' ? null : specWindowStartMs(spec);
    for (const a of accounts)
      importProgress.begin({
        source: a.source,
        accountId: a.id,
        generation: a.generation,
        windowStartMs: windowStartMs ?? null,
        importing: accountImporting(open, a.source, a.id),
      });
    try {
      const result = await dispatchBackfill(open, spec, signal, maxCommittedPages);
      const after = db();
      // Reading is done only when the run did not yield and the account's durable state no longer imports. A source
      // that records its completion after the dispatch (Gmail) is finished by the status read's reconcile.
      for (const a of accounts) {
        const outcome = result.accountOutcomes?.find((o) => o.accountId === a.id)?.state;
        const yielded = result.yielded === true || outcome === 'yielded';
        importProgress.settle(
          a.source,
          a.id,
          outcome === 'failed'
            ? 'failed'
            : yielded || (after && accountImporting(after, a.source, a.id))
              ? 'yielded'
              : 'reading-done',
        );
      }
      return result;
    } catch (err) {
      for (const a of accounts)
        if (isAbort(err, signal)) importProgress.clear(a.source, a.id);
        else importProgress.settle(a.source, a.id, 'failed');
      throw err;
    }
  }

  async function dispatchBackfill(
    open: Db,
    spec: BackfillSpec,
    signal?: AbortSignal,
    maxCommittedPages?: number,
  ): Promise<RunBackfillResult> {
    // ONE window for both arms, derived from the spec the user's config built.
    const windowStartMs = specWindowStartMs(spec);
    if (useBackfillWorker(spec)) {
      return backfillClient().run(spec, {
        windowStartMs,
        phoneRegion: phoneRegion(),
        ...(signal ? { signal } : {}),
        ...(maxCommittedPages ? { maxCommittedPages } : {}),
      });
    }
    // The in-process arm notes progress the same way the worker does.
    const report = throttledReporter((imports) => {
      if (imports) reportProgress(spec, imports);
    });
    try {
      const outcome = await withRunActivity(report, () =>
        runTrackedSourceSpec(
          open,
          dbPath(),
          spec,
          inProcessEnv(signal ?? new AbortController().signal, maxCommittedPages),
        ),
      );
      if (outcome.type !== 'backfill') throw new Error(`${spec.kind} is not a backfill`);
      return outcome.result;
    } finally {
      report.flush();
    }
  }

  /** What the in-process arm (BRIEF_BACKFILL_IN_PROCESS=1) gives runSourceSpec. */
  function inProcessEnv(signal: AbortSignal, maxCommittedPages?: number): SourceDispatchEnv {
    return {
      signal,
      phoneRegion: phoneRegion(),
      ...(maxCommittedPages ? { maxCommittedPages } : {}),
      // The same refresh fence the worker's tokens-updated goes through, plus this run's own abort.
      onTokens: (_source, account, basis, tokens) => {
        const open = db();
        if (!open) return;
        googleConnection().acceptRefresh({
          key: account.key,
          current: refreshIsCurrent(open, account, signal.aborted),
          basis,
          tokens,
        });
      },
      fetchFor: () => fetch,
      loadCalendarNative: () => {
        const native = safeLoadCalendarNative();
        if (!native) throw new Error('apple-calendar native binding unavailable');
        return native;
      },
      loadContactsNative: () => {
        const native = safeLoadNative();
        if (!native) throw new Error('apple-contacts native binding unavailable');
        return native;
      },
    };
  }

  async function listCalendarAccounts(): Promise<CalendarDiscovery> {
    if (process.env.BRIEF_BACKFILL_IN_PROCESS !== '1')
      return backfillClient().run({ kind: 'apple-calendar-accounts' }) as unknown as Promise<CalendarDiscovery>;
    const outcome = await runSourceSpec(
      db()!,
      dbPath(),
      { kind: 'apple-calendar-accounts' },
      inProcessEnv(new AbortController().signal),
    );
    if (outcome.type !== 'calendar-accounts') throw new Error('apple-calendar-accounts is not a discovery');
    return { status: outcome.status, accounts: outcome.accounts };
  }

  return {
    client: backfillClient,
    forked: () => backfillClientSingleton,
    run: backfillConnector,
    listCalendarAccounts,
    announceSourceChange,
    announceChatCatalog,
  };
}
