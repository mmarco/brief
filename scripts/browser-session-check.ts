/**
 * The opt-in real-account check of the browser session (add-browser-session-sources D10, D17, tasks 2.8 and 12.3).
 *
 *   npx tsx scripts/browser-session-check.ts --profile <dir> --source <identity | source kind> [options]
 *   npx tsx scripts/browser-session-check.ts --profile <dir> --sign-in <provider>:<count>[,...]
 *   npx tsx scripts/browser-session-check.ts --profile <dir> --source apple [--diagnose]
 *   npx tsx scripts/browser-session-check.ts --profile <dir> --source teams-identity [--diagnose]
 *
 * Source kinds: gmail, google-calendar, google-contacts, google-drive, outlook-mail, slack, whatsapp. The Apple source
 * kinds are added with groups 10 and 11 (`lib/browserSessionCheck/sources.ts`).
 *
 * Providers of `--sign-in`: google, microsoft, slack, whatsapp and apple. `apple:1` opens 1 tab on iCloud for the 1
 * Apple Account of the profile (D2, D12); the Apple identity comes from the iCloud app's session check.
 *
 * `--source apple` is the Apple structure probe (`lib/browserSessionCheck/appleProbe.ts`): it loads iCloud read-only,
 * runs the identity read and counts what the page holds. With `--diagnose` it also prints the masked structure of the
 * page, its frames and its data requests, so that the next pass can learn the real page. It takes no other option.
 *
 * `--source apple-links` is the iCloud item-link probe (`lib/browserSessionCheck/appleLinks.ts`): for Mail, Notes,
 * Contacts and Calendar it records whether the app's address names a selected item and whether a fresh load of that
 * address, or of a deep link built from an id that Brief stores, shows that item. Every page has a request guard that
 * lets out reads only; Mail never selects a message that is not read. With `--diagnose` it prints masked address shapes
 * and DOM counts. It takes no other option; `BRIEF_CHECK_LINKS_APPS` and `BRIEF_CHECK_LINKS_SELECT` choose the apps.
 *
 * Options of a source check:
 *   --accounts <n>       check the first n signed-in accounts of the provider (default 1)
 *   --account <value>    check this account: an address, a Slack team (`T…` or `slack:<team>:<user>`) or a number;
 *                        give it once for each account
 *   --diagnose           on a failed operation, print its structure to stderr (`diagnose <json>`)
 *   --observe <seconds>  load the source's app page and list the requests the web app makes (1 JSON line)
 *   --report <file>      also write the counts to this file
 *   --write <file>       run the write proof of gmail, outlook-mail, slack or whatsapp, only to a recipient that this
 *                        approved recipients file lists (`lib/browserSessionCheck/write.ts`); without it no write runs
 *   --to <recipient>     the recipient of the write proof; it must be in the file (default: the first of its kind)
 *   --soak               the daily identity check of the session soak (group 16)
 *
 * Every mode runs only on a profile folder outside every real Brief data folder: a folder inside one, the real
 * `browser-profile` folder, a folder that holds a real data folder and a missing `--profile` are refused with exit
 * code 2. Chrome runs hidden except in `--sign-in`. A check prints 1 line of JSON with counts only: numbers and
 * booleans, never a name, an address, a subject or a session value. `--diagnose` and `--observe` print structures
 * only: key names, value types, array lengths, tag and attribute names, masked paths and statuses. Results go to
 * `docs/validation/browser-session-sources.md`. The runner writes nothing on disk except the `--report` file.
 */
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { isEntryModule } from './lib/entryModule';
import { BROWSER_PROVIDERS } from '../src/shared/web/browserSession';
import type { ProviderOriginSet } from '../src/shared/node/browser-session/providerOrigins';
import { attachBrowser } from '../src/shared/node/browser-session/attach';
import type { BrowserProvider } from '../src/shared/web/browserSession';
import { findChrome, systemChromeDiscoveryEnv } from '../src/main/browser-session/chromeDiscovery';
import { createBrowserSession, type BrowserRuntimePort, type BrowserSession } from '../src/main/browser-session/index';
import type { BrowserRuntime } from '../src/main/browser-session/runtime';
import { readSignedInIdentity } from '../src/main/browser-session/identity';
import { CheckRefusedError } from './lib/browserSessionCheck/refusal';
import {
  CHECK_SOURCE_KINDS,
  SOURCE_CHECKS,
  RunEndedError,
  Tally,
  chooseAccounts,
  createSourceRun,
  discoverAccounts,
  errorFacts,
  isCheckProvider,
  type CheckAccount,
  type CheckProvider,
  type CheckSourceKind,
} from './lib/browserSessionCheck/sources';
import { runSignInSession, type SignInRequest, type SignInSessionOptions } from './lib/browserSessionCheck/signIn';
import { observePage, recordExchanges } from './lib/browserSessionCheck/network';
import { prepareWrite, WRITE_PROOFS, type WritePlan } from './lib/browserSessionCheck/write';
import { withKeepNamesHelper } from './lib/browserSessionCheck/keepNames';
import { probeApplePage } from './lib/browserSessionCheck/appleProbe';
import { APPLE_LINK_APPS, probeAppleLinks, type AppleLinkApp } from './lib/browserSessionCheck/appleLinks';

export { CheckRefusedError };

export interface CheckArgs {
  profile: string;
  /** `identity` or a source kind. Null in sign-in mode. */
  source: string | null;
  soak: boolean;
  /** The sign-in session's tabs. Null outside sign-in mode. */
  signIn: SignInRequest[] | null;
  /** How many accounts of the provider to check. Null: 1, or the count of `--account` values. */
  accounts: number | null;
  account: string[];
  diagnose: boolean;
  /** Seconds of an observation. Null outside observe mode. */
  observe: number | null;
  report: string | null;
  /** The approved recipients file of a write proof. Null: no write runs. */
  write: string | null;
  /** The one recipient of a write proof; it must be in the file. Null: the first of its kind. */
  to: string | null;
}

/** What a check reports: counts and yes-or-no facts only. */
export const CHECK_OUTPUT = z.record(z.string(), z.union([z.number().finite(), z.boolean()]));
export type CheckCounts = z.infer<typeof CHECK_OUTPUT>;

export interface CheckContext {
  profile: string;
  soak: boolean;
  signal: AbortSignal;
  args: CheckArgs;
  /** How the check starts the browser. */
  launch: () => Promise<CheckLaunch>;
  /** A line for stderr: a diagnosis. */
  diagnostic: (line: string) => void;
  /** A line for stdout before the counts: an observation. */
  output: (line: string) => void;
  /** The checked recipients of a write proof. Only with `--write`. */
  write?: WritePlan;
}

export type CheckSource = (context: CheckContext) => Promise<CheckCounts>;

/** How a check starts the browser: the installed Chrome and the provider origins, or a test Chromium and fixtures. */
export interface CheckLaunch {
  executablePath: string;
  extraArgs?: readonly string[];
  origins?(provider: BrowserProvider): ProviderOriginSet;
  /** Tests keep the visible session of `--sign-in` headless. */
  runtimeAdapter?(runtime: BrowserRuntime): BrowserRuntimePort;
}

async function installedChrome(): Promise<CheckLaunch> {
  const chrome = findChrome(systemChromeDiscoveryEnv());
  if (chrome.kind !== 'found') throw new CheckRefusedError(`Google Chrome is necessary (${chrome.reason})`);
  return { executablePath: chrome.path };
}

/**
 * The runner's browser session. Every page it hands out, the sign-in tabs included, has the `__name` helper that the
 * runner's `tsx`-compiled in-page functions call (`keepNames.ts`).
 */
function sessionFor(profile: string, launch: CheckLaunch): BrowserSession {
  return createBrowserSession({
    userData: profile,
    executablePath: launch.executablePath,
    attach: withKeepNamesHelper(attachBrowser),
    ...(launch.extraArgs ? { extraArgs: launch.extraArgs } : {}),
    ...(launch.origins ? { origins: launch.origins } : {}),
    ...(launch.runtimeAdapter ? { runtimeAdapter: launch.runtimeAdapter } : {}),
    isUsable: () => true,
  });
}

/**
 * The `identity` check: for each provider, whether the profile's Brief-owned browser is signed in, and whether the
 * provider's page has changed. It reports yes-or-no facts only, never the identity.
 */
export function identityCheck(o: { launch?: () => Promise<CheckLaunch>; timeoutMs?: number } = {}): CheckSource {
  return async (context) => {
    const launch = await (o.launch ?? context.launch ?? installedChrome)();
    const session = sessionFor(context.profile, launch);
    const counts: CheckCounts = {};
    try {
      for (const provider of BROWSER_PROVIDERS) {
        const read = await session.withAccountPage(
          { provider, accountKey: 'identity-check' },
          (page) =>
            readSignedInIdentity(page, provider, session.origins(provider), {
              ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
            }),
          context.signal,
        );
        counts[`${provider}_signed_in`] = read.kind === 'signed-in';
        counts[`${provider}_needs_update`] = read.kind === 'needs-update';
      }
    } finally {
      await session.shutdown();
    }
    return counts;
  };
}

/** The hosts whose paths `--diagnose` and `--observe` print: the provider's site-data domains and app hosts. */
function providerDomains(origins: ProviderOriginSet): string[] {
  const hosts = [origins.signIn, ...Object.values(origins.app)].flatMap((origin) => {
    try {
      return [new URL(origin).hostname];
    } catch {
      return [];
    }
  });
  return [...new Set([...origins.siteDataDomains, ...hosts])];
}

/** The read check of a source kind (task 12.3): its browser client, read-only, in each chosen account's page. */
export function sourceCheck(kind: CheckSourceKind): CheckSource {
  return async (context) => {
    const definition = SOURCE_CHECKS[kind];
    const provider: CheckProvider = definition.provider;
    const { args, signal } = context;
    const want = args.accounts ?? Math.max(1, args.account.length);
    const session = sessionFor(context.profile, await context.launch());
    const origins = session.origins(provider);
    const domains = providerDomains(origins);
    const tally = new Tally();
    try {
      // An address names a Google or Microsoft account and a number names a WhatsApp account without a read. A Slack
      // workspace needs the signed-in user id, which only its client holds.
      const discover = args.account.length === 0 || provider === 'slack';
      const discovered = discover
        ? await session.withAccountPage(
            { provider, accountKey: 'check-discovery' },
            (page) => discoverAccounts(page, provider, origins, args.account.length > 0 ? 50 : want),
            signal,
          )
        : [];
      const { accounts, unresolved } = chooseAccounts(provider, args.account, discovered, want);
      tally.set('accounts_requested', want);
      tally.set('accounts_found', accounts.length);
      if (unresolved > 0) tally.set('accounts_unresolved', unresolved);
      for (const [index, account] of accounts.entries()) {
        const scoped = accounts.length > 1 ? tally.scoped(`a${index}_`) : tally;
        await session.withAccountPage(
          { provider, accountKey: account.accountKey },
          (page) => checkAccount(page, account, index, scoped),
          signal,
        );
      }
    } finally {
      await session.shutdown();
    }
    return tally.counts;

    async function checkAccount(
      page: Parameters<typeof definition.read>[0],
      account: CheckAccount,
      index: number,
      scoped: Tally,
    ): Promise<void> {
      if (args.observe !== null) {
        const observation = await observePage(page, {
          url: definition.entry(account, origins),
          seconds: args.observe,
          domains,
          signal,
        });
        context.output(JSON.stringify({ observe: { source: kind, account: index, ...observation } }));
        scoped.add('observed_requests', observation.requests.length);
        scoped.add('observed_sockets', observation.sockets.length);
        return;
      }
      const recorder = args.diagnose ? recordExchanges(page, domains) : undefined;
      const run = createSourceRun({
        page,
        origins,
        signal,
        tally: scoped,
        source: kind,
        ...(recorder ? { recorder } : {}),
        ...(args.diagnose
          ? {
              diagnose: (diagnosis) =>
                context.diagnostic(`diagnose ${JSON.stringify({ source: kind, account: index, ...diagnosis })}`),
            }
          : {}),
        ...(definition.pageDriven ? { pageDriven: true } : {}),
        ...(args.diagnose
          ? {
              structure: (name: string, facts: unknown) =>
                context.diagnostic(`structure ${JSON.stringify({ source: kind, account: index, name, facts })}`),
            }
          : {}),
      });
      try {
        const proof = context.write ? WRITE_PROOFS[kind] : undefined;
        if (context.write) {
          // Never a read in place of a write: a source without a write proof was refused before Chrome started.
          if (!proof) throw new CheckRefusedError('this source has no write proof');
          scoped.set('recipient_approved', true);
          await proof(page, account, run, context.write);
        } else await definition.read(page, account, run);
        scoped.set('run_ok', true);
      } catch (error) {
        if (signal.aborted || error instanceof CheckRefusedError) throw error;
        scoped.set('run_ok', false);
        if (!(error instanceof RunEndedError) && args.diagnose)
          context.diagnostic(
            `diagnose ${JSON.stringify({ source: kind, account: index, operation: 'run', ...errorFacts(error), requests: [] })}`,
          );
      } finally {
        recorder?.stop();
      }
    }
  };
}

/**
 * The Apple structure probe (`--source apple [--diagnose]`, task 12.3): the iCloud page read-only in a hidden page, for
 * the 1 Apple Account of the profile. Counts only; with `--diagnose`, masked structures on stderr.
 */
export function appleProbeCheck(o: { settleMs?: number; identityTimeoutMs?: number } = {}): CheckSource {
  return async (context) => {
    const session = sessionFor(context.profile, await context.launch());
    const origins = session.origins('apple');
    try {
      return await session.withAccountPage(
        { provider: 'apple', accountKey: 'apple-probe' },
        (page) =>
          probeApplePage({
            page,
            origins,
            domains: providerDomains(origins),
            diagnose: context.args.diagnose,
            diagnostic: context.diagnostic,
            ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
            ...(o.identityTimeoutMs !== undefined ? { identityTimeoutMs: o.identityTimeoutMs } : {}),
          }),
        context.signal,
      );
    } finally {
      await session.shutdown();
    }
  };
}

/** The iCloud apps named in an environment value (`mail,notes`), or `fallback` when it is not set. */
export function linkApps(value: string | undefined, fallback: readonly AppleLinkApp[]): AppleLinkApp[] {
  if (value === undefined) return [...fallback];
  const named = value.split(',').map((v) => v.trim());
  return APPLE_LINK_APPS.filter((app) => named.includes(app));
}

/**
 * The iCloud item-link probe (`--source apple-links [--diagnose]`): the 4 iCloud apps read-only in hidden pages of the
 * 1 Apple Account. Counts only; with `--diagnose`, masked shapes on stderr.
 */
export function appleLinksCheck(): CheckSource {
  return async (context) => {
    const session = sessionFor(context.profile, await context.launch());
    const origins = session.origins('apple');
    try {
      return await probeAppleLinks({
        origins,
        domains: providerDomains(origins),
        signal: context.signal,
        withPage: (key, run) => session.withAccountPage({ provider: 'apple', accountKey: key }, run, context.signal),
        diagnose: context.args.diagnose,
        diagnostic: context.diagnostic,
        apps: linkApps(process.env.BRIEF_CHECK_LINKS_APPS, APPLE_LINK_APPS),
        select: linkApps(process.env.BRIEF_CHECK_LINKS_SELECT, ['notes', 'contacts', 'calendar']),
      });
    } finally {
      await session.shutdown();
    }
  };
}

/** Check sources that are not a source kind: they take `--diagnose` and no other option. */
const PROBES: ReadonlySet<string> = new Set(['apple', 'apple-links', 'teams-identity', 'teams-positions']);

/** Compare identities without opening a conversation unless the self-chat check is explicitly enabled. */
export const teamsIdentityCheck =
  (verify?: import('./lib/browserSessionCheck/teams').VerifySample): CheckSource =>
  async (context) => {
    const session = sessionFor(context.profile, await context.launch());
    const origins = session.origins('microsoft');
    try {
      if (!origins.app.teams) throw new CheckRefusedError('Teams origin unavailable');
      const { checkTeamsSession } = await import('./lib/browserSessionCheck/teams');
      return await checkTeamsSession(
        session,
        context.signal,
        context.args.diagnose && process.env.BRIEF_TEAMS_SELF_CHECK === '1',
        verify,
      );
    } finally {
      await session.shutdown();
    }
  };

/**
 * The Teams history diagnosis (import-full-teams-history tasks 1.1 to 1.4, `lib/browserSessionCheck/teamsHistoryDiagnose.ts`).
 * It runs only with an open gate (`teamsHistoryDiagnoseGate`: the test profile, `BRIEF_TEAMS_SELF_CHECK=1` and
 * `BRIEF_TEAMS_HISTORY_DIAGNOSE`) and `--diagnose`. Otherwise it is refused before Chrome starts. It is not in
 * `CHECK_SOURCES`: `tests/teamsSelfRead.test.ts` runs it.
 */
export const teamsHistoryDiagnoseCheck =
  (
    gate: {
      profile: string;
      report: string;
      step?: 'request-census' | 'cold-census' | 'cold-census-no-chat' | 'cold-page-read' | 'cold-store-drift';
    } | null,
  ): CheckSource =>
  async (context) => {
    if (gate === null || !context.args.diagnose)
      throw new CheckRefusedError('the Teams history diagnosis needs its opt-in gate and --diagnose');
    if (resolve(gate.profile) !== context.profile)
      throw new CheckRefusedError('the Teams history diagnosis runs only on the gate profile');
    refuseRealProfile(gate.report, realBriefDataFolders());
    // The cold censuses, the cold page read and the cold store drift clear the Teams client stores of the profile: the
    // gate's isolated test profile only.
    if (
      gate.step === 'cold-census' ||
      gate.step === 'cold-census-no-chat' ||
      gate.step === 'cold-page-read' ||
      gate.step === 'cold-store-drift'
    )
      refuseRealProfile(gate.profile, realBriefDataFolders());
    const session = sessionFor(context.profile, await context.launch());
    try {
      if (!session.origins('microsoft').app.teams) throw new CheckRefusedError('Teams origin unavailable');
      const { diagnoseTeamsSession } = await import('./lib/browserSessionCheck/teamsHistoryDiagnose');
      return await diagnoseTeamsSession(session, context.signal, gate.report, gate.step ? { only: gate.step } : {});
    } finally {
      await session.shutdown();
    }
  };

/** The check sources by name: the identity check, the read check of each source kind and the Apple probes. */
export const CHECK_SOURCES: Readonly<Record<string, CheckSource>> = {
  'teams-identity': teamsIdentityCheck(),
  'teams-positions': async (context) => {
    const session = sessionFor(context.profile, await context.launch());
    try {
      const { diagnoseReadPositions } = await import('./lib/browserSessionCheck/teamsHistoryDiagnose');
      return await diagnoseReadPositions(session, context.signal);
    } finally {
      await session.shutdown();
    }
  },
  identity: identityCheck(),
  ...Object.fromEntries(CHECK_SOURCE_KINDS.map((kind) => [kind, sourceCheck(kind)])),
  apple: appleProbeCheck(),
  'apple-links': appleLinksCheck(),
};

const MAX_ACCOUNTS = 10;
const MAX_SIGN_IN_TABS = 10;
const MAX_OBSERVE_SECONDS = 600;

/** `google:2,microsoft:2,slack:1`: each provider once, each count from 1. */
export function parseSignIn(value: string): SignInRequest[] {
  const requests: SignInRequest[] = [];
  for (const part of value.split(',')) {
    const m = /^([a-z]+):(\d{1,2})$/.exec(part.trim());
    if (!m) throw new CheckRefusedError('--sign-in needs <provider>:<count>[,...]');
    const provider = m[1]!;
    const count = Number(m[2]);
    if (!isCheckProvider(provider))
      throw new CheckRefusedError('--sign-in names a provider that the runner does not know');
    if (count < 1) throw new CheckRefusedError('--sign-in needs a count of 1 or more');
    // The one profile holds 1 Apple Account (D2): a second tab cannot sign in a second one.
    if (provider === 'apple' && count > 1) throw new CheckRefusedError('--sign-in opens 1 tab for the 1 Apple Account');
    if (requests.some((r) => r.provider === provider)) throw new CheckRefusedError('--sign-in names a provider twice');
    requests.push({ provider, count });
  }
  if (requests.reduce((sum, r) => sum + r.count, 0) > MAX_SIGN_IN_TABS)
    throw new CheckRefusedError(`--sign-in opens at most ${MAX_SIGN_IN_TABS} tabs`);
  return requests;
}

const VALUE_FLAGS = new Set([
  '--profile',
  '--source',
  '--sign-in',
  '--accounts',
  '--account',
  '--observe',
  '--report',
  '--write',
  '--to',
]);

export function parseCheckArgs(argv: readonly string[]): CheckArgs {
  const args: CheckArgs = {
    profile: '',
    source: null,
    soak: false,
    signIn: null,
    accounts: null,
    account: [],
    diagnose: false,
    observe: null,
    report: null,
    write: null,
    to: null,
  };
  let profile: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--soak') args.soak = true;
    else if (arg === '--diagnose') args.diagnose = true;
    else if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value === '' || value.startsWith('--'))
        throw new CheckRefusedError(`${arg} needs a value`);
      switch (arg) {
        case '--profile':
          profile = value;
          break;
        case '--source':
          args.source = value;
          break;
        case '--sign-in':
          args.signIn = parseSignIn(value);
          break;
        case '--accounts': {
          const n = Number(value);
          if (!/^\d{1,2}$/.test(value) || n < 1 || n > MAX_ACCOUNTS)
            throw new CheckRefusedError(`--accounts needs a count from 1 to ${MAX_ACCOUNTS}`);
          args.accounts = n;
          break;
        }
        case '--account':
          args.account.push(value);
          break;
        case '--observe': {
          const n = Number(value);
          if (!/^\d{1,3}$/.test(value) || n < 1 || n > MAX_OBSERVE_SECONDS)
            throw new CheckRefusedError(`--observe needs a time from 1 to ${MAX_OBSERVE_SECONDS} seconds`);
          args.observe = n;
          break;
        }
        case '--report':
          args.report = value;
          break;
        case '--write':
          args.write = value;
          break;
        case '--to':
          args.to = value;
          break;
      }
    } else throw new CheckRefusedError('an unknown argument was given');
  }
  if (!profile)
    throw new CheckRefusedError('--profile is necessary: give a profile folder outside the real Brief data');
  args.profile = profile;
  if (args.source === null && args.signIn === null) throw new CheckRefusedError('--source or --sign-in is necessary');
  if (args.source !== null && args.signIn !== null)
    throw new CheckRefusedError('--source and --sign-in are separate modes');
  const sourceOnly = args.accounts !== null || args.account.length > 0 || args.diagnose || args.observe !== null;
  if (sourceOnly && (args.source === null || args.source === 'identity'))
    throw new CheckRefusedError('--accounts, --account, --diagnose and --observe need a source kind');
  if (
    args.source !== null &&
    PROBES.has(args.source) &&
    (args.accounts !== null || args.account.length > 0 || args.observe !== null || args.write !== null)
  )
    throw new CheckRefusedError('a probe takes --diagnose and no other option');
  if (args.accounts !== null && args.account.length > args.accounts)
    throw new CheckRefusedError('--account is given more times than --accounts');
  if (args.observe !== null && args.diagnose) throw new CheckRefusedError('--observe and --diagnose are separate');
  if (args.to !== null && args.write === null) throw new CheckRefusedError('--to needs --write');
  if (args.write !== null) {
    if (args.source === null || args.source === 'identity')
      throw new CheckRefusedError('--write needs a source kind with a write proof');
    if (args.observe !== null) throw new CheckRefusedError('--write and --observe are separate');
    if ((args.accounts ?? 1) > 1 || args.account.length > 1)
      throw new CheckRefusedError('--write runs on 1 account; name it with --account');
  }
  return args;
}

/** The data folders of the real Brief and of the development app on this platform. */
export function realBriefDataFolders(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const base =
    platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? (env.APPDATA ?? join(home, 'AppData', 'Roaming'))
        : (env.XDG_CONFIG_HOME ?? join(home, '.config'));
  // A development run without a product name uses the package name (`brief`). Linux folders tell upper from lower case,
  // so it is listed too (second review pass 2026-12-07).
  return [join(base, 'Brief'), join(base, 'Brief-Dev'), join(base, 'brief')];
}

/** The path with every link resolved, also for the part that does not exist yet. */
function realPath(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(realPath(parent), basename(absolute));
}

/** macOS and Windows folders do not tell upper from lower case by default. */
const comparable = (path: string): string =>
  process.platform === 'darwin' || process.platform === 'win32' ? path.toLowerCase() : path;

const within = (path: string, folder: string): boolean => path === folder || path.startsWith(folder + sep);

/** Throws `CheckRefusedError` for a profile in, at or above a real Brief data folder, also through a link. */
export function refuseRealProfile(profile: string, realDataFolders: readonly string[]): void {
  const candidate = comparable(realPath(profile));
  for (const folder of realDataFolders) {
    const real = comparable(realPath(folder));
    if (within(candidate, real))
      throw new CheckRefusedError('the profile is inside a real Brief data folder; use a separate test profile');
    if (within(real, candidate))
      throw new CheckRefusedError('the profile holds a real Brief data folder; use a separate test profile');
  }
}

export interface CheckDeps {
  realDataFolders?: readonly string[];
  sources?: Readonly<Record<string, CheckSource>>;
  /** How every check starts the browser. Defaults to the installed Google Chrome with the provider origins. */
  launch?: () => Promise<CheckLaunch>;
  /** Options of `--sign-in`. Tests play the owner through `onOpen`. */
  signIn?: SignInSessionOptions;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

/** The sign-in session (task 12.3, D17): 1 visible window, 1 tab for each account, then a hidden restart. */
async function signInCheck(context: CheckContext, requests: SignInRequest[], o: SignInSessionOptions = {}) {
  const session = sessionFor(context.profile, await context.launch());
  try {
    return await runSignInSession(
      session,
      requests,
      async (endpoint) => {
        const browser = await attachBrowser(endpoint);
        try {
          return (await browser.pages()).filter(({ page }) => page.url() !== 'about:blank').length;
        } finally {
          await browser.close().catch(() => undefined);
        }
      },
      o,
    );
  } finally {
    await session.shutdown();
  }
}

/** Runs 1 check and returns the exit code: 0 done, 1 failed, 2 refused. */
export async function runCheck(argv: readonly string[], deps: CheckDeps = {}): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr = deps.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const sources = deps.sources ?? CHECK_SOURCES;
  const realDataFolders = deps.realDataFolders ?? realBriefDataFolders();
  let args: CheckArgs;
  let write: WritePlan | undefined;
  try {
    args = parseCheckArgs(argv);
    refuseRealProfile(args.profile, realDataFolders);
    if (args.report !== null) refuseRealProfile(args.report, realDataFolders);
    if (args.source !== null && !Object.hasOwn(sources, args.source))
      throw new CheckRefusedError('no check exists for this source');
    // The recipients are checked here, before Chrome starts and before any dispatch.
    if (args.write !== null) write = prepareWrite(args.source, args.write, args.to);
  } catch (error) {
    if (!(error instanceof CheckRefusedError)) throw error;
    stderr(`refused: ${error.message}`);
    return 2;
  }
  const context: CheckContext = {
    profile: resolve(args.profile),
    soak: args.soak,
    signal: new AbortController().signal,
    args,
    launch: deps.launch ?? installedChrome,
    diagnostic: stderr,
    output: stdout,
    ...(write ? { write } : {}),
  };
  let result: unknown;
  try {
    if (args.signIn !== null) result = await signInCheck(context, args.signIn, deps.signIn);
    else {
      const check = sources[args.source ?? ''];
      if (!check) return 2;
      result = await check(context);
    }
  } catch (error) {
    if (error instanceof CheckRefusedError) {
      stderr(`refused: ${error.message}`);
      return 2;
    }
    // The class name only: a message can hold provider text.
    stderr(`the check failed: ${error instanceof Error ? error.name : 'Error'}`);
    return 1;
  }
  const counts = CHECK_OUTPUT.safeParse(result);
  if (!counts.success) {
    stderr('the check result holds a value that is not a count; nothing was printed');
    return 1;
  }
  const line = JSON.stringify(counts.data);
  stdout(line);
  if (args.report !== null) writeFileSync(resolve(args.report), `${line}\n`, { mode: 0o600 });
  return 0;
}

if (isEntryModule(import.meta.url, process.argv[1]))
  void runCheck(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`the check failed: ${error instanceof Error ? error.name : 'Error'}\n`);
      process.exitCode = 1;
    },
  );
