/**
 * The repair state of main (add-browser-session-sources D17): which accounts Repair sign-ins offers, the one call that
 * starts a repair, and the events Settings and the Inbox Sources popover follow.
 *
 * - A candidate is a connected account in Settings whose browser state is `sign-in-needed` or `sign-in-again`. An
 *   account counts as connected while an enabled source of its provider holds its key, as for Disconnect.
 * - A worker failure of the category `sign-in-needed` or `needs-update` moves a `connected` account to that state
 *   (D7) and sends a candidates change. Nothing opens: only `start`, which the user's Repair sign-ins calls, shows
 *   the browser.
 * - The renderer gets accounts, labels, states and progress only: never an endpoint, a cookie or a token.
 */
import type { Db } from '../../db/index';
import { browserAccounts, browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { enabledSourceAccountWithKey, sourceAccountKey } from '../../db/source/sourceAccounts';
import type { SourceKind } from '../../source/kinds';
import { BRAND_IDS } from '../../shared/web/sourceBrands';
import {
  BROWSER_SOURCE_PROVIDER,
  type BrowserAccountKey,
  type BrowserRepairCandidate,
  type BrowserRepairProgress,
  type BrowserRepairResult,
  type BrowserSignInPhase,
} from '../../shared/web/browserSession';
import type { SyncErrorCategory } from '../sourceSyncErrors';
import { browserStateOfError } from './accountStatus';
import { providerSources } from './disconnect';
import { browserAccountLabel } from './limits';
import { runBrowserRepair, type BrowserRepairOutcomes, type RepairSession } from './repair';
import { SIGN_IN_SOURCE, type SignInProgress, type SignInProgressOwner } from './signInProgress';

const rank = (provider: string): number => (BRAND_IDS as readonly string[]).indexOf(provider);

/** Every account that Repair sign-ins offers, in Settings order. */
export function repairCandidates(db: Db): readonly BrowserRepairCandidate[] {
  const candidates: BrowserRepairCandidate[] = [];
  for (const row of browserAccounts(db)) {
    if (row.state !== 'sign-in-needed' && row.state !== 'sign-in-again') continue;
    if (!enabledSourceAccountWithKey(db, providerSources(row.account.provider), row.account.accountKey)) continue;
    candidates.push({ account: row.account, label: browserAccountLabel(row.account, row.label), state: row.state });
  }
  return candidates.sort((a, b) => rank(a.account.provider) - rank(b.account.provider));
}

/**
 * A run of a browser-session account failed with `category`. A lost session or a changed web app moves a connected
 * account to that state (D7). Returns true when the state changed.
 */
export function recordBrowserFailure(
  db: Db,
  account: BrowserAccountKey,
  category: SyncErrorCategory,
  now: number,
): boolean {
  const state = browserStateOfError(category);
  if (!state || browserAccountState(db, account) !== 'connected') return false;
  setBrowserAccountState(db, account, state, now);
  return true;
}

/** The browser account of a run of `source` for `accountId`, or null when that source does not use the browser path. */
export function browserAccountOfRun(db: Db, source: SourceKind, accountId: string): BrowserAccountKey | null {
  const provider = BROWSER_SOURCE_PROVIDER[source];
  if (!provider) return null;
  const accountKey = sourceAccountKey(db, accountId);
  return accountKey === undefined ? null : { provider, accountKey };
}

export type BrowserRepairEvent = 'onBrowserRepairProgress' | 'onBrowserRepairCandidatesChanged';

export interface BrowserRepairOwnerDeps {
  db(): Db | undefined;
  now(): number;
  profileExists?(): boolean;
  /** The browser session. Rejects with `ChromeUnavailableError` while Chrome is unavailable. */
  session(): Promise<RepairSession>;
  /** Sends a repair event to every window: the progress, or a change of the candidates. */
  send(event: BrowserRepairEvent, progress?: BrowserRepairProgress): void;
  /** An account that the repair bound: its enabled apps resume from their committed checkpoints. */
  repaired?(account: BrowserAccountKey): void;
  /**
   * The sign-in progress owner (clarify-source-connection-settings D1). Each provider of the repair session gets the
   * session's phase, and at `done` 1 result for each of its accounts.
   */
  signInProgress?: Pick<SignInProgress, 'report' | 'owner'> & Partial<Pick<SignInProgress, 'begin'>>;
}

export interface BrowserRepairOwner {
  candidates(): { count: number; candidates: readonly BrowserRepairCandidate[] };
  /** Repair sign-ins: the only call that opens the browser for the candidates. */
  start(requestId?: string): Promise<BrowserRepairResult>;
  /** A run of `account` failed with `category`. Opens nothing. */
  runFailed(account: BrowserAccountKey, category: SyncErrorCategory): void;
}

/** Reports 1 phase of a repair session to each provider of the session, with the results of its accounts at `done`. */
function reportRepairPhase(
  progress: Pick<SignInProgress, 'report'>,
  owner: SignInProgressOwner,
  candidates: readonly BrowserRepairCandidate[],
  phase: BrowserSignInPhase,
  results: BrowserRepairOutcomes | undefined,
  attemptId: number | undefined,
  requestId: string | undefined,
): void {
  const providers = [...new Set(candidates.map((candidate) => candidate.account.provider))];
  for (const provider of providers)
    progress.report(
      {
        provider,
        ...(attemptId === undefined ? {} : { attemptId, repairAccountCount: candidates.length }),
        ...(requestId ? { requestId } : {}),
        source: SIGN_IN_SOURCE[provider],
        mode: 'repair',
        accountKey: null,
        phase,
        results:
          phase === 'done'
            ? (results ?? [])
                .filter((entry) => entry.account.provider === provider)
                .map((entry) => ({
                  accountKey: entry.account.accountKey,
                  label:
                    entry.label ??
                    candidates.find(
                      (candidate) =>
                        candidate.account.provider === provider &&
                        candidate.account.accountKey === entry.account.accountKey,
                    )?.label ??
                    null,
                  outcome: entry.outcome,
                }))
            : null,
      },
      owner,
    );
}

export function createBrowserRepair(deps: BrowserRepairOwnerDeps): BrowserRepairOwner {
  return {
    candidates() {
      const db = deps.db();
      const candidates = db ? repairCandidates(db) : [];
      return { count: candidates.length, candidates };
    },
    async start(requestId) {
      const db = deps.db();
      const candidates = db ? repairCandidates(db) : [];
      const accounts = candidates.map((candidate) => candidate.account);
      if (!db || accounts.length === 0) return { kind: 'closed', progress: [] };
      const progress = deps.signInProgress;
      const attempt = progress?.begin?.();
      // The session reports as 1 owner: a busy session does not hide a sign-in that runs.
      const owner = progress?.owner();
      const onPhase =
        progress && owner
          ? (phase: BrowserSignInPhase, results?: BrowserRepairOutcomes) => {
              if (phase === 'checking' || phase === 'done') attempt?.finish();
              reportRepairPhase(progress, owner, candidates, phase, results, attempt?.id, requestId);
            }
          : undefined;
      try {
        const result = await runBrowserRepair(
          { accounts },
          {
            db,
            now: deps.now,
            session: deps.session,
            ...(attempt ? { signal: attempt.signal } : {}),
            ...(deps.profileExists ? { profileExists: deps.profileExists } : {}),
            ...(onPhase ? { onPhase } : {}),
          },
          (progress) => deps.send('onBrowserRepairProgress', progress),
        );
        if (result.kind === 'closed') {
          deps.send('onBrowserRepairCandidatesChanged');
          // The window is closed and the leases are free again: the repaired accounts' imports resume.
          for (const entry of result.progress) if (entry.state === 'repaired') deps.repaired?.(entry.account);
        }
        return result;
      } finally {
        attempt?.finish();
      }
    },
    runFailed(account, category) {
      const db = deps.db();
      if (db && recordBrowserFailure(db, account, category, deps.now())) deps.send('onBrowserRepairCandidatesChanged');
    },
  };
}
