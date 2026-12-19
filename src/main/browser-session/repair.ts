/**
 * Repair sign-ins (add-browser-session-sources D17): 1 visible session with 1 tab for each account that needs sign-in.
 * The user does every step and Brief types nothing. The visible Chrome has no DevTools endpoint, so Brief cannot see
 * the tabs: the user signs in and closes the window. After Chrome runs hidden again, Brief reads every signed-in
 * identity of each provider (`readSignedInIdentities`) and compares it with the identities before the window opened:
 *
 * - An account whose identity is signed in becomes `connected` and resumes its imports when the hold ends
 *   (`repaired`). Brief binds an identity only to its own account.
 * - An account that is not signed in while another identity of its provider was signed in during the session keeps
 *   its state (`wrong-account`). Brief removes the provider's site data when no connected account of that provider
 *   uses it (D3, D11), after the window closed and after the repaired accounts are bound.
 * - Any other account stays as it was (`still-needed`).
 * - A provider with a limit of 1 (D2) gets 1 tab for all its accounts. The held account whose identity signed in is
 *   bound; the others get the limit refusal of `accountLimit` and keep their state.
 *
 * Closing the window is never an error. Cancel ends the window and changes no account.
 */
import type { Db } from '../../db/index';
import { setBrowserAccountState } from '../../db/browser/browserAccounts';
import type {
  BrowserAccountKey,
  BrowserProvider,
  BrowserRepairProgress,
  BrowserRepairResult,
  BrowserSignInOutcome,
  BrowserSignInPhase,
} from '../../shared/web/browserSession';
import type { AttachedBrowser } from '../../shared/node/browser-session/attach';
import type { SignedInIdentity } from './identity';
import { ChromeUnavailableError, type BrowserSession } from './index';
import { ACCOUNT_LIMITS, accountLimit } from './limits';
import { newIdentities } from './signedInIdentities';
import { identitiesBefore, markSessionUnusable, recordSignedIn } from './signedInRecord';
import { providerSessionStillNeeded, readIdentityListHidden, signInUrl, signInWindowTiming } from './signIn';
import type { VisibleSessionEnd } from './visibility';

/** What a repair uses of the browser session. */
export type RepairSession = Pick<BrowserSession, 'visibility' | 'origins' | 'removeSiteData'>;

export interface BrowserRepairDeps {
  db: Db;
  now(): number;
  profileExists?(): boolean;
  log?(line: string): void;
  monotonic?(): number;
  /** The browser session. Rejects with `ChromeUnavailableError` while Chrome is unavailable. */
  session(): Promise<RepairSession>;
  /** How long one identity read of a loaded app page waits for its signals. */
  probeTimeoutMs?: number;
  /** Cancel: ends the visible window. */
  signal?: AbortSignal;
  /**
   * The phase of the repair session (clarify-source-connection-settings D1): `opening` first, `open` and `checking`
   * from the visible session, and `done` in a `finally` with 1 outcome for each account, also when the repair throws.
   */
  onPhase?(phase: BrowserSignInPhase, results?: BrowserRepairOutcomes): void;
}

/**
 * The outcome of each account of a repair session. `label`: for `limit`, the label of the connected account that holds
 * the limit; else null, because the repair knows the accounts by key only.
 */
export type BrowserRepairOutcomes = ReadonlyArray<{
  account: BrowserAccountKey;
  label: string | null;
  outcome: BrowserSignInOutcome;
}>;

/** The outcome of 1 account from its repair state and how the window ended (D2). */
function repairOutcome(entry: BrowserRepairProgress[number], ended: VisibleSessionEnd): BrowserSignInOutcome {
  if (entry.state === 'repaired') return 'connected';
  if (entry.state === 'wrong-account') return 'wrong-account';
  if (entry.limit) return 'limit';
  return ended === 'cancelled' ? 'cancelled' : ended === 'timeout' ? 'timeout' : 'nobody-signed-in';
}

type Entry = BrowserRepairProgress[number];

/** One tab: its provider and the accounts it can bind (1, or every account of a provider with a limit of 1). */
interface TabPlan {
  provider: BrowserProvider;
  accounts: BrowserAccountKey[];
}

const keyOf = (account: BrowserAccountKey): string => `${account.provider}\u0000${account.accountKey}`;

function planTabs(
  db: Db,
  accounts: readonly BrowserAccountKey[],
  refuse: (account: BrowserAccountKey, label: string) => void,
): TabPlan[] {
  const plans: TabPlan[] = [];
  const providers = [...new Set(accounts.map((account) => account.provider))];
  for (const provider of providers) {
    const own = accounts.filter((account) => account.provider === provider);
    if (ACCOUNT_LIMITS[provider] !== 1) {
      for (const account of own) plans.push({ provider, accounts: [account] });
      continue;
    }
    const limit = accountLimit(db, provider, own[0]);
    if (limit.kind === 'limit') for (const account of own) refuse(account, limit.connectedLabel);
    else plans.push({ provider, accounts: own });
  }
  return plans;
}

type Identities = Map<BrowserProvider, SignedInIdentity[]>;

export async function runBrowserRepair(
  request: { accounts: readonly BrowserAccountKey[] },
  deps: BrowserRepairDeps,
  onProgress: (progress: BrowserRepairProgress) => void,
): Promise<BrowserRepairResult> {
  const timing = signInWindowTiming(deps);
  // `opening` comes first: the start of the browser session can take time.
  deps.onPhase?.('opening');
  const accounts = [...new Map(request.accounts.map((account) => [keyOf(account), account])).values()];
  let results: BrowserRepairOutcomes = accounts.map((account) => ({ account, label: null, outcome: 'failed' }));
  try {
    const { result, ended } = await repair(accounts, deps, onProgress, timing);
    results =
      result.kind === 'closed'
        ? result.progress.map((entry) => ({
            account: entry.account,
            label: entry.state === 'still-needed' ? (entry.limit?.connectedLabel ?? null) : null,
            outcome: repairOutcome(entry, ended ?? 'closed'),
          }))
        : accounts.map((account) => ({
            account,
            label: null,
            outcome: result.kind === 'busy' ? 'busy' : 'browser-missing',
          }));
    return result;
  } finally {
    timing.write();
    deps.onPhase?.('done', results);
  }
}

async function repair(
  accounts: readonly BrowserAccountKey[],
  deps: BrowserRepairDeps,
  onProgress: (progress: BrowserRepairProgress) => void,
  timing: ReturnType<typeof signInWindowTiming>,
): Promise<{ result: BrowserRepairResult; ended?: VisibleSessionEnd }> {
  const { db } = deps;
  const entries = new Map<string, Entry>(
    accounts.map((account) => [keyOf(account), { account, state: 'still-needed' }]),
  );
  const snapshot = (): BrowserRepairProgress => accounts.map((account) => entries.get(keyOf(account))!);
  const set = (account: BrowserAccountKey, entry: Omit<Entry, 'account'>): void =>
    void entries.set(keyOf(account), { account, ...entry });
  const plans = planTabs(db, accounts, (account, connectedLabel) =>
    set(account, { state: 'still-needed', limit: { connectedLabel } }),
  );
  const providers = [...new Set(plans.map((plan) => plan.provider))];

  let session: RepairSession;
  try {
    session = await deps.session();
    timing.sessionReady();
  } catch (error) {
    if (error instanceof ChromeUnavailableError) return { result: { kind: 'unavailable', reason: error.reason } };
    throw error;
  }
  const urls = plans.map((plan) => {
    const single = plan.accounts.length === 1 ? plan.accounts[0] : undefined;
    const signIn = single
      ? ({ provider: plan.provider, mode: 'reconnect', expected: single } as const)
      : ({ provider: plan.provider, mode: 'connect' } as const);
    return signInUrl(signIn, session.origins(plan.provider));
  });
  const profileExists = deps.profileExists?.() ?? true;
  const remembered: Identities = new Map();
  const live: BrowserProvider[] = [];
  const sources = providers.map((provider) => {
    const initial = identitiesBefore(db, provider, profileExists);
    if (initial.source === 'live') live.push(provider);
    else remembered.set(provider, initial.identities);
    return initial.source;
  });
  const read = (browser: AttachedBrowser, provider: BrowserProvider) =>
    readIdentityListHidden(browser, provider, session.origins(provider), {
      ...(deps.probeTimeoutMs !== undefined ? { probeTimeoutMs: deps.probeTimeoutMs } : {}),
    });
  const readBefore = async (browser: AttachedBrowser): Promise<Identities> => {
    const before = new Map(remembered);
    for (const provider of live) before.set(provider, (await read(browser, provider)).identities);
    return before;
  };

  /** Binds each plan's account whose identity is signed in. Returns the providers of a wrong sign-in. */
  const bind = (before: Identities, after: Identities): Set<BrowserProvider> => {
    const wrong = new Set<BrowserProvider>();
    for (const plan of plans) {
      const signedIn = after.get(plan.provider) ?? [];
      const match = plan.accounts.find((account) => signedIn.some((i) => i.accountKey === account.accountKey));
      if (match) {
        const identity = signedIn.find((i) => i.accountKey === match.accountKey)!;
        const now = deps.now();
        setBrowserAccountState(db, match, 'connected', now, { label: identity.label, signedInAt: now });
        set(match, { state: 'repaired' });
        for (const other of plan.accounts.filter((account) => account !== match)) {
          const limit = accountLimit(db, plan.provider, other);
          set(
            other,
            limit.kind === 'limit'
              ? { state: 'still-needed', limit: { connectedLabel: limit.connectedLabel } }
              : { state: 'still-needed' },
          );
        }
        continue;
      }
      // Another identity of this provider signed in during the session, and none of the requested accounts.
      const requested = new Set(accounts.map(keyOf));
      const others = newIdentities(before.get(plan.provider) ?? [], signedIn).filter(
        (i) => !requested.has(keyOf({ provider: plan.provider, accountKey: i.accountKey })),
      );
      if (others.length === 0) continue;
      for (const account of plan.accounts) set(account, { state: 'wrong-account' });
      wrong.add(plan.provider);
    }
    return wrong;
  };

  onProgress(snapshot());
  let wrong = new Set<BrowserProvider>();
  let ended: VisibleSessionEnd;
  try {
    const shown = await session.visibility.openSession<Identities, void>({
      urls,
      ...(deps.signal ? { signal: deps.signal } : {}),
      ...(deps.onPhase ? { onPhase: deps.onPhase } : {}),
      ...(live.length > 0 ? { before: readBefore } : {}),
      shown: () => {
        timing.shown(`repair window providers=${providers.join(',')} before=${sources.join(',')}`);
        markSessionUnusable(db, providers);
      },
      after: async (browser, { before, ended }) => {
        if (ended === 'cancelled') return;
        const after: Identities = new Map();
        for (const provider of providers) {
          const { identities, complete } = await read(browser, provider);
          if (complete) recordSignedIn(db, provider, identities, deps.now());
          after.set(provider, identities);
        }
        wrong = bind(before ?? remembered, after);
      },
    });
    if (shown.kind === 'busy') return { result: { kind: 'busy' } };
    ended = shown.ended;
  } catch (error) {
    if (error instanceof ChromeUnavailableError) return { result: { kind: 'unavailable', reason: error.reason } };
    throw error;
  }
  onProgress(snapshot());
  const wrongAccounts = snapshot()
    .filter((entry) => entry.state === 'wrong-account')
    .map((entry) => entry.account);
  for (const provider of wrong)
    if (!providerSessionStillNeeded(db, provider, wrongAccounts))
      // Journaled first: a removal that fails here completes at the next start.
      await session.removeSiteData(provider).catch(() => undefined);
  return { result: { kind: 'closed', progress: snapshot() }, ended };
}
