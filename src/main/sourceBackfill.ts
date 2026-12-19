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
import { GMAIL_MAILBOX_PAGE, WHATSAPP_SYNC } from '../shared/node/sourceReadTrace';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../db/index.js';
import { setAutomaticDownloadPolicy } from '../shared/web/messageAttachmentSize.js';
import {
  enabledSourceAccountIds,
  getSourceAccount,
  getSourceConnection,
  sourceAccountIds,
} from '../db/source/sourceAccounts.js';
import { accountImporting } from '../db/source/accountImporting.js';
import { throttledReporter, withRunActivity } from '../shared/node/runActivity.js';
import { withAuthenticatedRead } from '../shared/node/authenticatedRead.js';
import type { ImportProgressReport } from '../shared/web/importProgress.js';
import type { SourceKind } from '../source/kinds.js';
import { ImportProgressStore } from './importProgressStore.js';
import type { SourceDataChange } from '../shared/web/sourceDataChange.js';
import { BackfillClient, defaultWorkerPath, type BackfillClientOptions } from './workers/backfill-client.js';
import { createLocalLeasePort, setBrowserLeasePort, type BrowserLeaseSource } from './workers/browserLeaseClient.js';
import {
  specWindowStartMs,
  type AccountSyncOutcome,
  type BackfillSpec,
  type RunBackfillResult,
} from './workers/backfill-protocol.js';
import { connectorStateDir, dbPath, phoneRegion } from './env.js';
import { sendToWindows } from './ipc/events.js';
import { runTrackedSourceSpec, specChangesRecords, specPhase, type SourceDispatchEnv } from './sourceDispatch.js';
import { backfillExecutionKey, type RunIntent, type SourceSyncCoordinator } from './sourceSyncCoordinator.js';
import { recordExplicitSyncFailure, recordExplicitSyncResult } from './sourceSyncRuntime.js';
import { sourceSyncHealth } from '../db/source/sourceSyncSchedule.js';
import { describeSyncError } from './sourceSyncErrors.js';
import { browserAccountInCheck, withBrowserCheckPurpose } from './browser-session/checkRuns.js';

export interface SourceBackfillDeps {
  automaticDownloads?: () => import('../shared/web/messageAttachmentSize.js').AutomaticDownloadOverrides;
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
  /** Observe only exact-identity live provider reads from browser acquisition. */
  onAuthenticatedRead?(source: SourceKind, accountId: string, generation: number, completedAt: number): void;
  /** What each import has done so far, for Settings (show-import-progress D2); the runtime shares its one store. */
  importProgress?: ImportProgressStore;
  /** Tests: build the worker client. */
  createClient?: (options: BackfillClientOptions) => BackfillClient;
  /**
   * Main's browser session, for the page leases of browser-session sources (add-browser-session-sources D1). The
   * worker asks for leases through the backfill protocol; the in-process arm takes them through the same lease port.
   */
  browserLeases?: () => BrowserLeaseSource | Promise<BrowserLeaseSource>;
  /**
   * A run of one account failed and was not cancelled (add-browser-session-sources D7, D17): main moves a browser
   * account whose session ended to "Sign-in needed". It never opens a window.
   */
  onRunFailure?(source: SourceKind, accountId: string, generation: number, error: unknown): void;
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
  /** Tell open views an account's data changed (debounced 150 ms). */
  announceSourceChange(accountId: string, options?: { removal?: boolean }): void;
  announceChatCatalog(kind: 'catalog' | 'names', accountIds?: string[]): void;
}

/**
 * Should this backfill run in the worker, or in-process? In the worker,
 * fixtures included: every fixture is a file or a spawned stub the worker
 * opens itself. BRIEF_BACKFILL_IN_PROCESS=1 is the escape hatch that puts a
 * source back on main without a rebuild.
 */
function useBackfillWorker(): boolean {
  return process.env.BRIEF_BACKFILL_IN_PROCESS !== '1';
}

/** The account a spec runs, or null for a store-wide run whose reports name their accounts. */
function specAccountId(spec: BackfillSpec): string | null {
  if (spec.kind === 'apple-mail' || spec.kind === 'apple-notes') return null;
  if (spec.kind === 'apple-contacts') return spec.sourceModel.accountId;
  return spec.sourceAccount.id;
}

/**
 * The accounts whose import a dispatch may advance, with their generations.
 * None for a files batch, or Slack's sign-in catalog and picker suggestions,
 * which import no history.
 */
function importAccounts(db: Db, spec: BackfillSpec): { source: SourceKind; id: string; generation: number }[] {
  if (specPhase(spec) === 'files') return [];
  if (spec.kind === 'slack' && (spec.step === 'catalog' || spec.step === 'suggest')) return [];
  const id = specAccountId(spec);
  const ids =
    id === null
      ? sourceAccountIds(db, spec.kind).filter(
          (accountId) =>
            !('browser' in spec) || getSourceAccount(db, accountId).account_key === spec.browser.account.accountKey,
        )
      : [id];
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
  onAuthenticatedRead,
  importProgress = new ImportProgressStore(),
  createClient = (options) => new BackfillClient(options),
  browserLeases,
  onRunFailure,
  automaticDownloads = () => ({}),
}: SourceBackfillDeps): SourceBackfill {
  setAutomaticDownloadPolicy(automaticDownloads());
  // The in-process arm runs collectors in main: they take the page lease from main's leases directly.
  if (browserLeases) setBrowserLeasePort(createLocalLeasePort(browserLeases, { checking: browserAccountInCheck }));
  /**
   * Lazily-forked backfill worker. Null until the first production backfill.
   */
  let backfillClientSingleton: BackfillClient | null = null;
  const readAccounts = new WeakMap<BackfillSpec, Array<{ id: string; generation: number }>>();
  const progressOperations = new WeakMap<BackfillSpec, string>();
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
    if (!open) return;
    const accounts = changed ?? sourceAccountIds(open, spec.kind);
    for (const accountId of accounts) announceSourceChange(accountId);
  }
  function backfillClient(): BackfillClient {
    backfillClientSingleton ??= createClient({
      automaticDownloads,
      workerPath: defaultWorkerPath(dirname(fileURLToPath(import.meta.url))),
      paths: {
        dbPath: dbPath(),
        stateDir: connectorStateDir(),
      },
      onSourceProgress: ({ spec, imports, authenticatedReadAt }) => {
        if (imports) reportProgress(spec, imports);
        if (authenticatedReadAt !== undefined) reportAuthenticatedRead(spec, authenticatedReadAt);
      },
      ...(browserLeases ? { browserLeases } : {}),
    });
    return backfillClientSingleton;
  }

  function reportAuthenticatedRead(spec: BackfillSpec, completedAt: number): void {
    if (!('browser' in spec) || spec.browser.purpose === 'check') return;
    const accounts =
      readAccounts.get(spec) ??
      ('sourceAccount' in spec
        ? [spec.sourceAccount]
        : spec.kind === 'apple-contacts'
          ? [{ id: spec.sourceModel.accountId, generation: spec.sourceModel.generation }]
          : []);
    for (const account of accounts) onAuthenticatedRead?.(spec.kind, account.id, account.generation, completedAt);
  }

  function captureReadAccounts(open: Db, spec: BackfillSpec): Array<{ id: string; generation: number }> {
    if (!('browser' in spec) || spec.browser.purpose === 'check') return [];
    if ('sourceAccount' in spec) return [{ id: spec.sourceAccount.id, generation: spec.sourceAccount.generation }];
    if (spec.kind === 'apple-contacts')
      return [{ id: spec.sourceModel.accountId, generation: spec.sourceModel.generation }];
    // Mail and Notes run store-wide. Only one enabled source account bound to this browser identity is unambiguous.
    const ids = enabledSourceAccountIds(open, spec.kind).filter(
      (id) => getSourceAccount(open, id).account_key === spec.browser.account.accountKey,
    );
    return ids.length === 1 ? [{ id: ids[0]!, generation: getSourceConnection(open, ids[0]!).generation }] : [];
  }

  /**
   * The ONE place a connector backfill is driven from. Every Connect, boot
   * resume, scheduled check and file batch goes through here, so the sync
   * coordinator, the worker-or-in-process choice (useBackfillWorker) and the
   * source-change announcement each have one call site. Both arms run the same
   * dispatch, runSourceSpec (src/main/sourceDispatch.ts).
   */
  async function backfillConnector(
    built: BackfillSpec,
    signal?: AbortSignal,
    priority: RunIntent['priority'] = 'manual',
    maxCommittedPages?: number,
  ): Promise<RunBackfillResult> {
    // The run of a source whose account's recovery check runs now asks for check leases (D7).
    const spec = withBrowserCheckPurpose(built);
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
      // Connect, Reimport and the launch resume record their failure as a scheduled check does (D10).
      const open = db();
      if (open && priority !== 'automatic' && attemptedAt !== undefined && !signal?.aborted)
        recordExplicitSyncFailure(
          open,
          spec,
          err,
          attemptedAt,
          Date.now(),
          Math.random,
          'browser' in spec
            ? (readAccounts.get(spec) ?? []).map((a) => ({ accountId: a.id, generation: a.generation }))
            : undefined,
        );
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
      if (!signal?.aborted) {
        const captured = readAccounts.get(spec) ?? [];
        const raw =
          err !== null && typeof err === 'object' && 'accountOutcomes' in err ? err.accountOutcomes : undefined;
        const failed = Array.isArray(raw)
          ? captured.filter((a) =>
              raw.some(
                (o: unknown) =>
                  o !== null &&
                  typeof o === 'object' &&
                  (o as { accountId?: unknown }).accountId === a.id &&
                  (o as { generation?: unknown }).generation === a.generation &&
                  (o as { state?: unknown }).state === 'failed',
              ),
            )
          : captured;
        for (const account of failed) onRunFailure?.(spec.kind, account.id, account.generation, err);
      }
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
    if (specPhase(spec) === 'files') return;
    importProgress.report(spec.kind, specAccountId(spec), imports, progressOperations.get(spec));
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
    const operationId = randomUUID();
    progressOperations.set(spec, operationId);
    readAccounts.set(spec, captureReadAccounts(open, spec));
    const accounts = importAccounts(open, spec);
    const warnings = new Map(
      accounts.flatMap((account) => {
        const row = sourceSyncHealth(open, account.id, account.generation);
        return row &&
          (row.error_code === 'needs-update' ||
            (row.error_code === 'source-needs-update' && row.recovery_operation !== null))
          ? [[account.id, row] as const]
          : [];
      }),
    );
    const windowStartMs = specWindowStartMs(spec);
    for (const a of accounts)
      importProgress.begin({
        source: a.source,
        accountId: a.id,
        generation: a.generation,
        windowStartMs,
        importing: accountImporting(open, a.source, a.id),
        operationId,
      });
    try {
      // Gmail's anchor is free. Allow one due-item batch and one mailbox page to prove the legacy stop.
      const checkingGmail = spec.kind === 'gmail' && spec.browser?.purpose === 'check';
      const budget = checkingGmail ? Math.min(maxCommittedPages ?? 2, 2) : maxCommittedPages;
      const dispatched = await dispatchBackfill(open, spec, signal, budget);
      const readOperations = new Set(
        (dispatched.readOperations ?? []).filter((operation) => /^[A-Za-z][\w.-]{0,63}$/.test(operation)),
      );
      const existingOutcomes = dispatched.accountOutcomes ?? [];
      const outcomes = [
        ...existingOutcomes,
        ...accounts
          .filter(
            (account) =>
              !existingOutcomes.some(
                (outcome) =>
                  outcome.accountId === account.id &&
                  outcome.generation === account.generation &&
                  outcome.state !== 'committed',
              ),
          )
          .map((account) => ({
            accountId: account.id,
            generation: account.generation,
            state: dispatched.yielded ? ('yielded' as const) : ('completed' as const),
          })),
      ];
      const result =
        accounts.length === 1 && readOperations.size && specPhase(spec) === 'metadata'
          ? {
              ...dispatched,
              accountOutcomes: outcomes.map((outcome) => {
                const warning = warnings.get(outcome.accountId);
                const settled: AccountSyncOutcome = { ...outcome };
                if (dispatched.yielded && settled.state === 'completed') {
                  settled.state = 'yielded';
                  delete settled.checkedAt;
                }
                if (
                  spec.kind === 'whatsapp' &&
                  spec.step === 'messages' &&
                  spec.browser?.purpose === 'check' &&
                  warning?.error_code === 'needs-update' &&
                  warning.generation === outcome.generation &&
                  settled.state === 'yielded' &&
                  dispatched.batchesProcessed > 0 &&
                  readOperations.has(WHATSAPP_SYNC)
                )
                  return { ...settled, recoveryOperation: WHATSAPP_SYNC };
                if (
                  checkingGmail &&
                  warning?.error_code === 'needs-update' &&
                  warning.generation === outcome.generation &&
                  settled.state === 'yielded' &&
                  dispatched.batchesProcessed > 1 &&
                  readOperations.has(GMAIL_MAILBOX_PAGE)
                )
                  return { ...settled, recoveryOperation: GMAIL_MAILBOX_PAGE };
                if (
                  warning?.error_code === 'needs-update' &&
                  warning.generation === outcome.generation &&
                  settled.state === 'completed'
                ) {
                  const [operation] = readOperations;
                  if (operation) return { ...settled, recoveryOperation: operation };
                }
                return (settled.state === 'completed' || settled.state === 'yielded') &&
                  warning?.generation === outcome.generation &&
                  warning.error_code === 'source-needs-update' &&
                  warning.recovery_operation !== null &&
                  warning.failed_at !== null &&
                  readOperations.has(warning.recovery_operation)
                  ? {
                      ...settled,
                      recoveryOperation: warning.recovery_operation,
                      recoveryFailedAt: warning.failed_at,
                      verifiedAt: Date.now(),
                    }
                  : settled;
              }),
            }
          : dispatched;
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
          operationId,
        );
      }
      progressOperations.delete(spec);
      return result;
    } catch (err) {
      for (const a of accounts)
        if (isAbort(err, signal)) importProgress.clear(a.source, a.id, operationId);
        else importProgress.settle(a.source, a.id, 'failed', operationId);
      progressOperations.delete(spec);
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
    if (useBackfillWorker()) {
      return backfillClient().run(spec, {
        windowStartMs,
        phoneRegion: phoneRegion(),
        ...(signal ? { signal } : {}),
        ...(maxCommittedPages ? { maxCommittedPages } : {}),
      });
    }
    // The in-process arm notes progress the same way the worker does.
    setAutomaticDownloadPolicy(automaticDownloads());
    const report = throttledReporter((imports) => {
      if (imports) reportProgress(spec, imports);
    });
    try {
      const outcome = await withAuthenticatedRead(
        (completedAt) => reportAuthenticatedRead(spec, completedAt),
        () =>
          withRunActivity(report, () =>
            runTrackedSourceSpec(
              open,
              dbPath(),
              spec,
              inProcessEnv(signal ?? new AbortController().signal, maxCommittedPages),
            ),
          ),
      );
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
    };
  }

  return {
    client: backfillClient,
    forked: () => backfillClientSingleton,
    run: backfillConnector,
    announceSourceChange,
    announceChatCatalog,
  };
}
