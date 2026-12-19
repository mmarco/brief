/**
 * Connect and Reconnect through the visible window (add-browser-session-sources D3). Brief shows the one Chrome on
 * the provider's own sign-in page and the user does every step. The visible Chrome has no DevTools endpoint, so Brief
 * types into no field, reads none and cannot see the window. The user signs in and closes the window. After Chrome
 * runs hidden again, Brief reads the signed-in identities from the provider's app pages (`readSignedInIdentities`)
 * and compares them with the identities that were signed in before the window opened.
 *
 * - Connect binds the identity that the user signed in (a new identity). It refuses an identity that is already
 *   connected (`already-connected`). When no identity is new, Connect decides by what the read finds, not by the window
 *   closing (owner decision of 2026-12-08): when exactly 1 signed-in identity of the provider is not a connected
 *   account (a session signed in before the window opened), Connect binds it. When 2 or more are not connected, it
 *   binds none and gives `several-signed-in` with those identities: the signed-in chooser offers them.
 * - Reconnect binds the expected account when it is signed in. When only another identity signed in, it refuses it
 *   (`wrong-account`), keeps the account's state and does not use the session. If no other connected account of that
 *   provider needs the provider's site data, Brief removes it (D11), after the window closed. Otherwise the refused
 *   session stays unused until the last account of that provider is disconnected.
 * - A window that closes with no new sign-in and no unconnected session is not an error: `closed`, and no account
 *   changes. Cancel and the session
 *   timeout end the window too. Cancel changes no account; a timeout reads the identities as a close does.
 * - Choose binds 1 session that the user chose in Settings after a Connect gave `several-signed-in`. It opens no
 *   window: in the hidden Chrome it reads the signed-in identities again and binds the chosen identity only when it is
 *   still signed in and not connected (else `already-connected` or `closed`).
 * - One visible session runs at a time for all providers: a second request gets `busy`.
 * - A second WhatsApp number or Apple Account gets `limit` before any window opens (D2, `accountLimit`).
 */
import type { Page } from 'playwright-core';
import type { Db } from '../../db/index';
import { browserAccounts, browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import type {
  BrowserAccountKey,
  BrowserProvider,
  BrowserSignInOutcome,
  BrowserSignInPhase,
  BrowserSignInResultEntry,
} from '../../shared/web/browserSession';
import type { AttachedBrowser } from '../../shared/node/browser-session/attach';
import type { ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import { ChromeUnavailableError, type BrowserSession } from './index';
import { identityUrl, type SignedInIdentity } from './identity';
import { accountLimit } from './limits';
import { newIdentities, readSignedInIdentityList, signedInLast } from './signedInIdentities';
import { identitiesBefore, markSessionUnusable, recordSignedIn } from './signedInRecord';
import { removeProviderSiteData } from './siteData';
import type { VisibleSessionEnd } from './visibility';

export interface BrowserSignInRequest {
  provider: BrowserProvider;
  mode: 'connect' | 'reconnect' | 'choose';
  /** The account that Reconnect signs in again, or the session that Choose binds. Necessary for both. */
  expected?: BrowserAccountKey;
  /** Cancel: ends the visible window. No account changes. */
  signal?: AbortSignal;
}

export type BrowserSignInResult =
  | { kind: 'signed-in'; identity: SignedInIdentity }
  | { kind: 'closed' }
  | { kind: 'wrong-account'; identity: SignedInIdentity }
  | { kind: 'already-connected'; identity: SignedInIdentity }
  /** Connect: no identity is new, and 2 or more signed-in identities are not connected accounts. None is bound. */
  | { kind: 'several-signed-in'; identities: SignedInIdentity[] }
  | { kind: 'busy' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'limit'; connectedLabel: string };

/** What sign-in uses of the browser session. */
export type SignInSession = Pick<BrowserSession, 'visibility' | 'origins' | 'siteDataDeps'>;

export interface BrowserSignInDeps {
  db: Db;
  now(): number;
  profileExists?(): boolean;
  log?(line: string): void;
  monotonic?(): number;
  /** The browser session. Rejects with `ChromeUnavailableError` while Chrome is unavailable. */
  session(): Promise<SignInSession>;
  /** How long one identity read of a loaded app page waits for its signals. */
  probeTimeoutMs?: number;
  /**
   * The phase of the sign-in (clarify-source-connection-settings D1): `opening` first, `open` and `checking` from the
   * visible session, and `done` with the result in a `finally`, also when the sign-in throws.
   */
  onPhase?(phase: BrowserSignInPhase, result?: BrowserSignInResultEntry): void;
}

/**
 * The outcome of a sign-in (D2): the result, and how the visible session ended. A window that closed with no account
 * bound is `nobody-signed-in`, unless Cancel or the time limit ended it.
 */
export function browserSignInOutcome(result: BrowserSignInResult, ended?: VisibleSessionEnd): BrowserSignInOutcome {
  switch (result.kind) {
    case 'signed-in':
      return 'connected';
    case 'closed':
      return ended === 'cancelled' ? 'cancelled' : ended === 'timeout' ? 'timeout' : 'nobody-signed-in';
    case 'unavailable':
      return 'browser-missing';
    default:
      return result.kind;
  }
}

/** The result entry of a sign-in for the progress (D1). `limit` holds the label of the connected account. */
export function browserSignInResultEntry(
  request: Pick<BrowserSignInRequest, 'expected'>,
  result: BrowserSignInResult,
  ended?: VisibleSessionEnd,
): BrowserSignInResultEntry {
  const outcome = browserSignInOutcome(result, ended);
  const expected = request.expected?.accountKey ?? null;
  switch (result.kind) {
    case 'signed-in':
    case 'already-connected':
      return { accountKey: result.identity.accountKey, label: result.identity.label, outcome };
    case 'limit':
      return { accountKey: expected, label: result.connectedLabel, outcome };
    default:
      return { accountKey: expected, label: null, outcome };
  }
}

/** The provider's own sign-in page for a request. Google adds an account to its own multi-account sign-in (D2). */
export function signInUrl(request: Omit<BrowserSignInRequest, 'signal'>, origins: ProviderOriginSet): string {
  const app = identityUrl(request.provider, origins);
  switch (request.provider) {
    case 'google': {
      const continueTo = encodeURIComponent(app);
      return request.mode === 'reconnect' && request.expected
        ? `${origins.signIn}/ServiceLogin?Email=${encodeURIComponent(request.expected.accountKey)}&continue=${continueTo}`
        : `${origins.signIn}/AddSession?continue=${continueTo}`;
    }
    case 'slack':
      return `${origins.signIn}/signin`;
    case 'microsoft':
      // Fixture design, confirmed by task 15.x: Connect opens Microsoft's account picker, so a second account can sign
      // in beside a held one. Reconnect opens the account's own mailbox, which sends a signed-out account to sign in.
      return request.mode === 'reconnect' && request.expected
        ? `${app}?login_hint=${encodeURIComponent(request.expected.accountKey.slice(request.expected.accountKey.indexOf(':') + 1))}`
        : `${origins.signIn}/?prompt=select_account`;
    case 'whatsapp':
    case 'apple':
      // The app sends a signed-out visitor to the sign-in page, or shows it on its own origin.
      return app;
  }
}

/** Keep shared site data for accounts outside this failed sign-in, including accounts that need repair. */
export function providerSessionStillNeeded(
  db: Db,
  provider: BrowserProvider,
  wrongAccounts: readonly BrowserAccountKey[],
): boolean {
  return browserAccounts(db, provider).some(
    ({ account, state }) =>
      state === 'connected' ||
      !wrongAccounts.some((wrong) => wrong.provider === provider && wrong.accountKey === account.accountKey),
  );
}

/** Reads every signed-in identity of `provider` in a new hidden page, and closes the page. */
export async function readIdentitiesHidden(
  browser: AttachedBrowser,
  provider: BrowserProvider,
  origins: ProviderOriginSet,
  o: { probeTimeoutMs?: number } = {},
): Promise<SignedInIdentity[]> {
  return (await readIdentityListHidden(browser, provider, origins, o)).identities;
}

export async function readIdentityListHidden(
  browser: AttachedBrowser,
  provider: BrowserProvider,
  origins: ProviderOriginSet,
  o: { probeTimeoutMs?: number } = {},
): ReturnType<typeof readSignedInIdentityList> {
  const { page } = await browser.newPage();
  try {
    return await readSignedInIdentityList(page as Page, provider, origins, {
      ...(o.probeTimeoutMs !== undefined ? { timeoutMs: o.probeTimeoutMs } : {}),
    });
  } finally {
    await page.close().catch(() => undefined);
  }
}

/**
 * Applies the identity rule of D3 to the identities after the window closed, inside the visible session's hold.
 * Returns the result and writes `connected` only for the matching account.
 */
export async function bindSignedInIdentities(
  request: BrowserSignInRequest,
  identities: { before: readonly SignedInIdentity[]; after: readonly SignedInIdentity[] },
  context: { db: Db; now: number; session: SignInSession; browser: AttachedBrowser },
): Promise<BrowserSignInResult> {
  const { db, now } = context;
  const bind = (identity: SignedInIdentity): BrowserSignInResult => {
    setBrowserAccountState(db, { provider: identity.provider, accountKey: identity.accountKey }, 'connected', now, {
      label: identity.label,
      signedInAt: now,
    });
    return { kind: 'signed-in', identity };
  };
  const added = newIdentities(identities.before, identities.after);
  if (request.mode === 'reconnect' && request.expected) {
    const own = identities.after.find((identity) => identity.accountKey === request.expected!.accountKey);
    if (own) return bind(own);
    const other = signedInLast(request.provider, added);
    if (!other) return { kind: 'closed' };
    if (!providerSessionStillNeeded(db, request.provider, [request.expected]))
      await removeProviderSiteData(
        request.provider,
        context.session.siteDataDeps(async (run) => run(context.browser)),
      );
    return { kind: 'wrong-account', identity: other };
  }
  const connected = (identity: SignedInIdentity): boolean =>
    browserAccountState(db, { provider: identity.provider, accountKey: identity.accountKey }) === 'connected';
  const identity = signedInLast(request.provider, added);
  if (identity) return connected(identity) ? { kind: 'already-connected', identity } : bind(identity);
  // No identity is new: a session that was signed in before the window opened (a window closed early, a crash, or the
  // kept session of a disconnected account). Brief decides by what the read finds, not by the window closing (owner
  // decision of 2026-12-08, which reverses review 14.1 finding 10 for this case). Exactly 1 unconnected session: the
  // user asked for this Connect, so it binds at once. 2 or more: Brief does not choose; the signed-in chooser offers
  // them, and the user's click binds one (`choose`).
  const unconnected = identities.after.filter((each) => !connected(each));
  if (unconnected.length === 1) return bind(unconnected[0]!);
  if (unconnected.length > 1) return { kind: 'several-signed-in', identities: unconnected };
  return { kind: 'closed' };
}

export function signInWindowTiming({
  log = console.log,
  monotonic = () => performance.now(),
}: Pick<BrowserSignInDeps, 'log' | 'monotonic'>) {
  const start = monotonic();
  const elapsed = () => Math.round(monotonic() - start);
  let session = 0;
  let line: string | undefined;
  return {
    sessionReady: () => {
      session = elapsed();
    },
    shown: (details: string) => {
      line = `[browser-session] ${details} session=${session}ms shown=${elapsed()}ms`;
    },
    write: () => {
      if (line) log(line);
    },
  };
}

export async function runBrowserSignIn(
  request: BrowserSignInRequest,
  deps: BrowserSignInDeps,
): Promise<BrowserSignInResult> {
  const timing = signInWindowTiming(deps);
  // `opening` comes first: the account-limit read and the start of the browser session can take time.
  deps.onPhase?.('opening');
  let entry: BrowserSignInResultEntry = {
    accountKey: request.expected?.accountKey ?? null,
    label: null,
    outcome: 'failed',
  };
  try {
    const { result, ended } = await signIn(request, deps, timing);
    entry = browserSignInResultEntry(request, result, ended);
    return result;
  } finally {
    timing.write();
    deps.onPhase?.('done', entry);
  }
}

async function signIn(
  request: BrowserSignInRequest,
  deps: BrowserSignInDeps,
  timing: ReturnType<typeof signInWindowTiming>,
): Promise<{ result: BrowserSignInResult; ended?: VisibleSessionEnd }> {
  if (request.mode !== 'connect' && request.expected?.provider !== request.provider)
    throw new Error('Reconnect and Choose need the account of the same provider');
  const limit = accountLimit(deps.db, request.provider, request.mode === 'reconnect' ? request.expected : undefined);
  if (limit.kind === 'limit') return { result: limit };
  let session: SignInSession;
  try {
    session = await deps.session();
    timing.sessionReady();
  } catch (error) {
    if (error instanceof ChromeUnavailableError) return { result: { kind: 'unavailable', reason: error.reason } };
    throw error;
  }
  const origins = session.origins(request.provider);
  const read = (browser: AttachedBrowser) =>
    readIdentityListHidden(browser, request.provider, origins, {
      ...(deps.probeTimeoutMs !== undefined ? { probeTimeoutMs: deps.probeTimeoutMs } : {}),
    });
  if (request.mode === 'choose') {
    const chosen = request.expected!;
    try {
      const result = await session.visibility.readHidden(async (browser): Promise<BrowserSignInResult> => {
        const { identities, complete } = await read(browser);
        const now = deps.now();
        if (complete) recordSignedIn(deps.db, request.provider, identities, now);
        const identity = identities.find((each) => each.accountKey === chosen.accountKey);
        if (!identity) return { kind: 'closed' };
        if (browserAccountState(deps.db, chosen) === 'connected') return { kind: 'already-connected', identity };
        setBrowserAccountState(deps.db, chosen, 'connected', now, { label: identity.label, signedInAt: now });
        return { kind: 'signed-in', identity };
      });
      return { result };
    } catch (error) {
      if (error instanceof ChromeUnavailableError) return { result: { kind: 'unavailable', reason: error.reason } };
      throw error;
    }
  }
  const initial = identitiesBefore(deps.db, request.provider, deps.profileExists?.() ?? true);
  try {
    const shown = await session.visibility.openSession<SignedInIdentity[], BrowserSignInResult>({
      urls: [signInUrl(request, origins)],
      ...(request.signal ? { signal: request.signal } : {}),
      ...(deps.onPhase ? { onPhase: deps.onPhase } : {}),
      ...(initial.source === 'live'
        ? { before: async (browser: AttachedBrowser) => (await read(browser)).identities }
        : {}),
      shown: () => {
        timing.shown(`sign-in window provider=${request.provider} mode=${request.mode} before=${initial.source}`);
        markSessionUnusable(deps.db, [request.provider]);
      },
      after: async (browser, { before, ended }) => {
        if (ended === 'cancelled') return { kind: 'closed' };
        const { identities: after, complete } = await read(browser);
        const now = deps.now();
        if (complete) recordSignedIn(deps.db, request.provider, after, now);
        return bindSignedInIdentities(
          request,
          { before: initial.source === 'live' ? (before ?? []) : initial.identities, after },
          { db: deps.db, now, session, browser },
        );
      },
    });
    return shown.kind === 'busy' ? { result: shown } : { result: shown.value, ended: shown.ended };
  } catch (error) {
    if (error instanceof ChromeUnavailableError) return { result: { kind: 'unavailable', reason: error.reason } };
    throw error;
  }
}
