import { fixtureHelperOptions } from '../../devFixturePort.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConnectorState } from '../../../shared/web/types.js';
import { normalizeSlackSession, type SlackSignInError, type SlackSignInEvent } from '../../../shared/web/slack.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { retentionOperations } from '../../../db/source/sourceRetentionOperations.js';
import {
  activateSlack,
  parseSlackAccountKey,
  slackAccount,
  slackAccountByKey,
  slackAccountKey,
  slackAccounts,
  slackSelfProfile,
  type SlackSourceAccount,
} from '../../../db/slack/slackAccounts.js';
import { slackSelectionConfirmed } from '../../../db/slack/slackConversations.js';
import { readSlackConfig, setSlackAccountWindow, slackWindowDays } from '../../../connectors/slack/config.js';
import { SlacrawlClient, SlacrawlError, SlackSessionLostError } from '../../../connectors/slack/slacrawl-client.js';
import { SourceContractError } from '../../../source/contract.js';
import { connectorStateDir } from '../../env.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import type { ConnectOptions } from '../module.js';
import { devFixtures } from '../../devFixturePort.js';
import { prepareSlackCredential, type SlackSessionOrigin } from './credential.js';
import {
  isSlackLink,
  runSlackSignIn,
  SLACK_BROWSER_SIGN_IN_URL,
  SLACK_HANDOFF_SCHEME,
  slackHandoff,
  slackRedeemUrl,
  type SignInResult,
} from './signIn.js';
import type { WebAuth, WebAuthResult } from './webAuth.js';
import type { SlackRuntime } from './runtime.js';
import { SIGN_IN_SLOT, SLACK_ID } from './runtime.js';

function emit(r: SlackRuntime, event: SlackSignInEvent): void {
  r.deps.sendSignIn(event);
}

/** The helper's auth test with a fresh session, in a throwaway HOME inside the stores root. */
async function verify(r: SlackRuntime, session: { token: string; cookie: string }, signal: AbortSignal) {
  const { deps, storesRoot, fixtureEnv, binaryPath } = r;
  const scratch = join(storesRoot(), `.signin-${randomUUID()}`);
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  try {
    const proxy = await deps.resolveProxy();
    const env = fixtureEnv();
    const client = new SlacrawlClient({
      ...fixtureHelperOptions('slacrawl'),
      binaryPath: binaryPath(),
      storeDir: scratch,
      session,
      ...(proxy ? { proxy } : {}),
      ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
      ...(env ? { fixtureEnv: env } : {}),
    });
    return await client.authTest({ signal });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
/**
 * Whether a finished sign-in may still save and enable `key`: 'current' when
 * it was not cancelled, the caller's epoch holds, the workspace's generation
 * is the one the sign-in began with (a Disconnect moves it) and no
 * Disconnect of it is pending; 'pending' when one is; 'cancelled' when the
 * user cancelled or a Disconnect happened meanwhile.
 */
function signInFence(
  r: SlackRuntime,
  key: string,
  startedAt: ReadonlyMap<string, number>,
  isCurrent: (() => boolean) | undefined,
  signal: AbortSignal,
): 'current' | 'pending' | 'cancelled' {
  const { db } = r;
  // Cancel aborts the run without moving the epoch: checked here, in the same turn as the commit.
  if (signal.aborted) return 'cancelled';
  const d = db();
  const stored = slackAccountByKey(d, key);
  if (
    stored &&
    retentionOperations(d).some((op) => op.source === 'slack' && (op.allAccounts || op.accountIds.includes(stored.id)))
  )
    return 'pending';
  if (isCurrent && !isCurrent()) return 'cancelled';
  const began = stored ? startedAt.get(stored.id) : undefined;
  return stored && began !== undefined && began !== getSourceConnection(d, stored.id).generation
    ? 'cancelled'
    : 'current';
}
/** Whom Sign in again expected: the row's workspace and user (the own profile's email or name, else the Slack user id). */
function expectedAccount(r: SlackRuntime, accountKey: string): { workspace: string; user: string } | null {
  const { db } = r;
  const d = db();
  const stored = slackAccountByKey(d, accountKey);
  const parsed = parseSlackAccountKey(accountKey);
  if (!stored || !parsed) return null;
  const self = slackSelfProfile(d, stored.id, parsed.userId);
  return {
    workspace: slackAccount(d, stored.id)?.team_name ?? stored.label ?? parsed.teamId,
    user: self?.email || self?.realName || self?.displayName || parsed.userId,
  };
}
function signInError(e: unknown): SlackSignInError {
  if (e instanceof SlackSessionLostError) return 'verify-failed';
  if (e instanceof SlacrawlError)
    return e.code === 'slack-helper-missing'
      ? 'helper-missing'
      : e.code === 'slack-offline'
        ? 'offline'
        : 'verify-failed';
  // A deletion still running, or any unfinished Disconnect of this workspace.
  if (
    e instanceof SourceContractError &&
    (e.code === 'slack-cleanup-pending' || e.code.startsWith('disconnect-pending'))
  )
    return 'cleanup-pending';
  if (e instanceof Error && e.name === 'SlackEncryptionUnavailableError') return 'encryption-unavailable';
  return 'verify-failed';
}
/** The browser sign-in's own bound, as long as a window sign-in's (D5). */
const SHEET_TIMEOUT_MS = 15 * 60_000;
/** The hidden window's bound: nothing there waits on the user, so a hand-off that hangs fails fast. */
const REDEEM_TIMEOUT_MS = 90_000;

/** macOS's sign-in sheet until it ends; abort or the bound cancels it, and a later result is ignored. */
function openSlackSheet(
  webAuth: WebAuth,
  start: Parameters<WebAuth['start']>[0],
  signal: AbortSignal,
): Promise<WebAuthResult | 'timed-out'> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: WebAuthResult | 'timed-out'): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = (): void => {
      webAuth.cancel();
      done({ kind: 'cancelled' });
    };
    const timer = setTimeout(() => {
      webAuth.cancel();
      done('timed-out');
    }, SHEET_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    webAuth.start(start).then(done, () => done({ kind: 'failed', code: 'unknown' }));
  });
}

/**
 * The browser sign-in (slack-sign-in-macos-sheet, D5): macOS's sheet on Slack's
 * desktop hand-off page, then Slack's one-time hand-off redeemed in a hidden
 * sign-in window. The hand-off stays in this function: never logged, emitted
 * or stored. The hidden window is not `state.openSignIn`, so a pasted link
 * cannot navigate it.
 */
async function browserSignIn(
  r: SlackRuntime,
  signal: AbortSignal,
  onRedeeming: () => void,
): Promise<SignInResult | { state: 'failed'; error: 'browser-unavailable' }> {
  const fixture = devFixtures()?.slackWebAuth();
  const webAuth = fixture !== undefined ? fixture : (r.deps.webAuth?.() ?? null);
  if (!webAuth) return { state: 'failed', error: 'browser-unavailable' };
  const windowHandle = r.deps.webAuthAnchor?.();
  const sheet = await openSlackSheet(
    webAuth,
    {
      url: SLACK_BROWSER_SIGN_IN_URL,
      callbackScheme: SLACK_HANDOFF_SCHEME,
      prefersEphemeral: false,
      ...(windowHandle ? { windowHandle } : {}),
    },
    signal,
  );
  if (sheet === 'timed-out') return { state: 'failed', error: 'timed-out' };
  if (signal.aborted || sheet.kind === 'cancelled') return { state: 'cancelled' };
  if (sheet.kind === 'failed') return { state: 'failed', error: 'browser-unavailable' };
  const handoff = slackHandoff(sheet.url);
  if (!handoff) return { state: 'failed', error: 'handoff-refused' };
  // The sheet has closed: the dialog moves on from "finish signing in" while the hidden window works.
  onRedeeming();
  const window = r.deps.openWindow({ show: false });
  return runSlackSignIn(window.surface, {
    signal,
    timeoutMs: r.deps.redeemTimeoutMs ?? REDEEM_TIMEOUT_MS,
    redeem: { url: slackRedeemUrl(handoff), teamId: handoff.teamId },
  });
}

async function connectSlack(
  r: SlackRuntime,
  startImport: (account: SlackSourceAccount) => void,
  options?: ConnectOptions,
): Promise<ConnectorState> {
  const {
    ctx,
    deps,
    runs,
    connectorStatus,
    setStatus,
    signoutUnconfirmed,
    signoutUnreadable,
    leftSignedIn,
    origins,
    unreadable,
    liftUnreadableBlock,
    catalogStarted,
    suggestStarted,
    state,
    now,
    db,
    account,
    spec,
    settle,
  } = r;

  const d = db();
  // The dialog's own id when it sent one (its events are told apart by it), else one of main's.
  const signInId = options?.signInId ?? randomUUID();
  if (runs.running(SIGN_IN_SLOT)) {
    emit(r, { signInId, state: 'failed', error: 'already-signing-in' });
    return connectorStatus.get(SLACK_ID) ?? settle();
  }
  const abort = new AbortController();
  runs.hold(SIGN_IN_SLOT, abort);
  // Each workspace's generation as the sign-in began: a Disconnect while it runs moves it on.
  const startedAt = new Map(slackAccounts(d).map((a) => [a.id, getSourceConnection(d, a.id).generation]));
  const work = (async (): Promise<ConnectorState> => {
    let session: { token: string; cookie: string } | null;
    let origin: SlackSessionOrigin = 'window';
    if (options?.slackSession) {
      // Pasted: checked and normalized here, the one place main takes it in; never logged or echoed.
      session = normalizeSlackSession(options.slackSession.token, options.slackSession.cookie);
      if (!session) {
        emit(r, { signInId, state: 'failed', error: 'session-invalid' });
        return settle();
      }
      origin = 'pasted';
    } else {
      emit(r, { signInId, state: 'opened' });
      session = devFixtures()?.slackSession() ?? null;
    }
    let verifying = false;
    if (!session && options?.slackBrowser) {
      const result = await browserSignIn(r, abort.signal, () => {
        verifying = true;
        emit(r, { signInId, state: 'verifying' });
      });
      if (result.state === 'cancelled') {
        emit(r, { signInId, state: 'cancelled' });
        return settle();
      }
      if (result.state === 'failed') {
        emit(r, { signInId, state: 'failed', error: result.error });
        return settle();
      }
      session = { token: result.token, cookie: result.cookie };
    }
    if (!session) {
      const window = deps.openWindow();
      state.openSignIn = window;
      try {
        const result = await runSlackSignIn(window.surface, { signal: abort.signal });
        if (result.state === 'cancelled') {
          emit(r, { signInId, state: 'cancelled' });
          return settle();
        }
        if (result.state === 'failed') {
          emit(r, { signInId, state: 'failed', error: result.error });
          return settle();
        }
        session = { token: result.token, cookie: result.cookie };
      } finally {
        state.openSignIn = null;
      }
    }
    if (!verifying) emit(r, { signInId, state: 'verifying' });
    let a: ReturnType<typeof activateSlack>;
    let teamName: string;
    let userName: string;
    try {
      const auth = await verify(r, session, abort.signal);
      userName = auth.user;
      const key = slackAccountKey(auth.teamId, auth.userId);
      if (options?.accountKey && options.accountKey !== key) {
        // The new session is dropped unsaved; the account, its store and its records stay as they were.
        const expected = expectedAccount(r, options.accountKey);
        emit(r, { signInId, state: 'failed', error: 'wrong-account', ...(expected ? { expected } : {}) });
        return settle();
      }
      if (options?.isCurrent && !options.isCurrent()) {
        emit(r, { signInId, state: 'cancelled' });
        return settle();
      }
      const config = readSlackConfig(connectorStateDir());
      const days = options?.backfillDays ?? (options?.accountKey ? slackWindowDays(config, key) : config.backfillDays);
      // The credential first: a failed write must not leave an enabled account without its session.
      const prepared = await prepareSlackCredential(connectorStateDir(), deps.cipher(), {
        accountKey: key,
        teamId: auth.teamId,
        userId: auth.userId,
        ...session,
        origin,
      });
      // From here to activation nothing awaits, so no Disconnect can begin between the check, the
      // commit and an undo. One that began during the sign-in wins: nothing is saved or enabled.
      const fence = signInFence(r, key, startedAt, options?.isCurrent, abort.signal);
      if (fence !== 'current') {
        prepared.discard();
        emit(
          r,
          fence === 'pending'
            ? { signInId, state: 'failed', error: 'cleanup-pending' }
            : { signInId, state: 'cancelled' },
        );
        return settle();
      }
      const undo = prepared.commit();
      try {
        a = activateSlack(d, {
          teamId: auth.teamId,
          userId: auth.userId,
          teamName: auth.team,
          teamUrl: auth.url,
          enterpriseId: auth.enterpriseId || null,
          windowDays: days,
          now: now(),
        });
      } catch (e) {
        undo();
        throw e;
      }
      setSlackAccountWindow(connectorStateDir(), key, days);
      teamName = auth.team;
    } catch (e) {
      if (abort.signal.aborted) {
        emit(r, { signInId, state: 'cancelled' });
        return settle();
      }
      emit(r, { signInId, state: 'failed', error: signInError(e) });
      return settle();
    }
    signoutUnconfirmed.delete(a.id);
    leftSignedIn.delete(a.id);
    // A fresh credential, written with the cipher that just worked: secure storage is asked again, and a check
    // blocked because it would not open the old one is due again.
    unreadable.delete(a.id);
    signoutUnreadable.delete(a.id);
    liftUnreadableBlock(a.id);
    origins.set(a.id, origin);
    setStatus(SLACK_ID, 'connected');
    const reading = { signInId, state: 'reading-catalog' as const, workspace: teamName, user: userName };
    emit(r, reading);
    // The sign-in's catalog read searches suggestions too: both count toward the picker's pacing.
    catalogStarted.set(a.id, now());
    suggestStarted.set(a.id, now());
    // The catalog read's counts reach the dialog as they arrive (show-import-progress D7); no Settings entry opens.
    let sent = '';
    const unwatch = ctx.importProgress?.watch('slack', a.id, (p) => {
      const next = p.catalog ? JSON.stringify(p.catalog) : '';
      if (!p.catalog || next === sent || abort.signal.aborted) return;
      sent = next;
      emit(r, { ...reading, catalog: p.catalog });
    });
    try {
      const s = await spec(account(a.id), 'catalog');
      if (s) await ctx.backfill(s, abort.signal, 'boot');
    } catch (e) {
      // The picker still opens with what the catalog holds; a lost session shows on the row.
      console.warn('[slack] catalog read failed:', describeSyncError(e));
    } finally {
      unwatch?.();
    }
    emit(r, { signInId, state: 'done', workspace: teamName, accountId: a.id });
    // Sign in again: a workspace whose picker was saved before goes on importing.
    if (slackSelectionConfirmed(d, a.id)) startImport(account(a.id));
    return settle();
  })();
  void runs.track(SIGN_IN_SLOT, work); // track returns work itself, awaited next
  try {
    return await work;
  } finally {
    runs.drop(SIGN_IN_SLOT, abort);
  }
}
function signInLink(r: SlackRuntime, url: string): { ok: boolean } {
  const { state } = r;
  if (!state.openSignIn || !isSlackLink(url)) return { ok: false };
  state.openSignIn.navigate(new URL(url.trim()).toString());
  return { ok: true };
}

export function createSlackConnection(r: SlackRuntime, startImport: (account: SlackSourceAccount) => void) {
  return {
    connect: (options?: ConnectOptions) => connectSlack(r, startImport, options),
    signInLink: (url: string) => signInLink(r, url),
  };
}
