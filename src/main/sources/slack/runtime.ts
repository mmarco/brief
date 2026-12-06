import { app } from 'electron';
import { join } from 'node:path';
import type { Db } from '../../../db/index.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import { type SlackSignInEvent } from '../../../shared/web/slack.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { clearSourceSyncBlock } from '../../../db/source/sourceSyncSchedule.js';
import { enabledSlackAccounts, slackAccount, type SlackSourceAccount } from '../../../db/slack/slackAccounts.js';
import { type SlacrawlSpawnFn } from '../../../connectors/slack/slacrawl-client.js';
import { connectorStateDir } from '../../env.js';
import { slackEmojiRoot } from '../../storage/slackEmojiStore.js';
import { type SlackSourceSpec } from '../../slackSourceDriver.js';
import { type SourceContext } from '../context.js';
import { resolveSlacrawlBinaryPath, slackFixtureOn } from './binary.js';
import {
  loadSlackCredential,
  SlackSessionUnreadableError,
  type SlackCipher,
  type SlackSessionOrigin,
} from './credential.js';
import { type SignInSurface } from './signIn.js';
import type { WebAuth } from './webAuth.js';
export const SLACK_ID = 'slack';
export const SIGN_IN_SLOT = 'slack:sign-in';
export const slot = (accountId: string): string => `slack:${accountId}`;
export const filesSlot = (accountId: string): string => `slack:files:${accountId}`;
/** The run slot of a workspace's custom emoji runs (add-slack-custom-emoji-images D5). */
export const emojiSlot = (accountId: string): string => `slack:emoji:${accountId}`;
/** `<userData>/slack-emoji`: saved custom emoji images, one directory for each account. */
export function slackEmojiDir(): string {
  return slackEmojiRoot(app.getPath('userData'));
}
/** `<userData>/slack/stores`: every Brief-owned slacrawl store, one private directory each. */
export function slackStoresRoot(): string {
  return join(app.getPath('userData'), 'slack', 'stores');
}

export interface SlackSourceDeps {
  mirrorSendReceipts?(context: import('../../workers/slackSendWorker').SlackSendMirrorContext): Promise<void>;
  sendWork?(
    request: import('../../workers/slackSendWorker').SlackSendWork,
    context: import('../../workers/slackSendWorker').SlackSendWorkerContext,
    signal: AbortSignal,
    changed?: (state: import('../../../shared/web/slackSend').SlackSendState) => void,
  ): Promise<import('../../../shared/web/slackSend').SlackSendAttempt>;
  sendChanged?(event: import('../../../shared/web/slackSend').SlackSendChange): void;
  /** The reaction writers' registry (add-emoji-reactions-and-picker D1): the Slack writer registers here. */
  reactionWriters?: import('../../reactions/reactionWriters').ReactionWriterRegistry;
  /** One Slack reaction work on the backfill worker (D3); without it Slack takes no reaction. */
  reactWork?(
    work: import('../../workers/backfill-protocol').SlackReactionWork,
    context: import('../../slackSourceDriver').SlackSourceSpec,
    signal: AbortSignal,
  ): Promise<import('../../workers/backfill-protocol').SlackReactionResult>;
  announceSent?(accountId: string): void;
  /** Delete from Brief's helper erase of one message, on the backfill worker (erase-helper-cached-records). */
  eraseMessage?(
    work: import('../../workers/helperErase').SlackEraseWork,
    signal: AbortSignal,
  ): Promise<{ erased: boolean }>;
  sendAttempts?(
    accountId: string,
    cursor?: string,
  ): Promise<{ items: import('../../../shared/web/slackSend').SlackSendAttempt[]; nextCursor: string | null }>;
  /** Relay sign-in progress to the window (src/main/ipc/events.ts). */
  sendSignIn(event: SlackSignInEvent): void;
  /** Open Brief's sign-in window (signInWindow.ts), hidden with `show: false`; tests inject a surface. */
  openWindow(o?: { show?: boolean }): { surface: SignInSurface; navigate(url: string): void };
  /** macOS's sign-in sheet (webAuth.ts), or null when it is unavailable; tests inject a fake. */
  webAuth?(): WebAuth | null;
  /** The native handle of the window the sheet attaches to, if any. */
  webAuthAnchor?(): Buffer | undefined;
  /** How long the hidden window may take to redeem a browser hand-off (default 90 s); tests shorten it. */
  redeemTimeoutMs?: number;
  /** safeStorage (async) in the app; the identity cipher in fixtures and e2e; null when encryption is unavailable. */
  cipher(): SlackCipher | null;
  /** The proxy Electron resolves for https://slack.com, if any. */
  resolveProxy(): Promise<string | undefined>;
  /** Tests inject the helper process; production spawns the pinned binary. */
  spawnFn?: SlacrawlSpawnFn;
  storesRoot?(): string;
  binaryPath?(): string;
  /** The clock (tests inject the one the driver uses). */
  now?(): number;
}

function buildSlackRuntime(ctx: SourceContext, deps: SlackSourceDeps) {
  const { runs, connectorStatus, setStatus } = ctx;
  /** Accounts whose sign-out Slack did not confirm at Disconnect. */
  const signoutUnconfirmed = new Set<string>();
  /**
   * Accounts released while secure storage would not open their credential: Slack was never asked to sign Brief
   * out, so the row says Brief could not read its session, not that Slack could not be reached.
   */
  const signoutUnreadable = new Set<string>();
  /** Accounts released with a pasted session, which Disconnect leaves signed in (D121). */
  const leftSignedIn = new Set<string>();
  /**
   * Where each workspace's session came from, so Disconnect can say whether it
   * signs it out (D121). Known from the sign-in, else read once from the
   * credential; only the origin is kept, never the session.
   */
  const origins = new Map<string, SlackSessionOrigin>();
  /** Workspaces whose credential was read for its origin: once until the next sign-in or release, found or not. */
  const originRead = new Set<string>();
  /**
   * Workspaces whose credential file is there but macOS secure storage would
   * not decrypt (SlackSessionUnreadableError): for the user a lost session, so
   * the row asks to Sign in again and the scheduled check is blocked. Secure
   * storage is not asked again for it until a sign-in writes a fresh credential
   * or a Disconnect releases it. Kept in this process only, never as
   * session_lost_at: that column says Slack ended the session (its row text, and
   * Content's), and a relaunch may open secure storage again, so a new process
   * tries once more.
   */
  const unreadable = new Set<string>();
  function markUnreadable(accountId: string): void {
    if (unreadable.has(accountId)) return;
    unreadable.add(accountId);
    ctx.statusChanged?.();
  }
  /**
   * The session decrypted, or a sign-in just wrote a fresh one: a check blocked for an unreadable session (a
   * persisted block, which the scheduler never re-evaluates by itself, while the mark above is this process's only)
   * is due again. Only that block: any other (Slack refusing the session, a drifted store) stays until its own cause is gone.
   */
  function liftUnreadableBlock(accountId: string): void {
    if (clearSourceSyncBlock(db(), accountId, new SlackSessionUnreadableError().code)) ctx.statusChanged?.();
  }
  function originOf(accountId: string, accountKey: string): SlackSessionOrigin | null {
    const known = origins.get(accountId);
    if (known || originRead.has(accountId) || unreadable.has(accountId)) return known ?? null;
    originRead.add(accountId);
    void loadSlackCredential(connectorStateDir(), deps.cipher(), accountKey)
      .then((credential) => {
        if (credential && !origins.has(accountId)) {
          origins.set(accountId, credential.origin);
          ctx.statusChanged?.();
        }
      })
      .catch((e: unknown) => {
        if (e instanceof SlackSessionUnreadableError) markUnreadable(accountId);
      });
    return null;
  }
  /** The picker's read in flight per workspace, and when each workspace's last catalog read and suggestion search began. */
  const pickerReads = new Map<string, 'catalog' | 'suggest'>();
  const catalogStarted = new Map<string, number>();
  const suggestStarted = new Map<string, number>();
  /** Workspaces whose confirmed Free up space is running: no new download pass starts meanwhile. */
  const freeing = new Set<string>();
  /** A sign-in holds its slot from the moment it starts until it has saved (or dropped) everything it wrote. */
  const signingIn = (): boolean => runs.controller(SIGN_IN_SLOT) !== null || runs.running(SIGN_IN_SLOT) !== null;
  /** The open sign-in window, for a pasted sign-in link. */
  const state: { openSignIn: { navigate(url: string): void } | null } = { openSignIn: null };
  const now = (): number => deps.now?.() ?? Date.now();
  const storesRoot = (): string => deps.storesRoot?.() ?? slackStoresRoot();
  const binaryPath = (): string => deps.binaryPath?.() ?? resolveSlacrawlBinaryPath();
  const fixtureEnv = (): Record<string, string> | undefined =>
    slackFixtureOn()
      ? Object.fromEntries(
          Object.entries(process.env).filter(
            (e): e is [string, string] => /^SLACRAWL_STUB_/.test(e[0]) && typeof e[1] === 'string',
          ),
        )
      : undefined;
  const storeDir = (storeId: string): string => join(storesRoot(), storeId);

  function db(): Db {
    if (!ctx.db) throw new Error('DB not open');
    return ctx.db;
  }
  function account(accountId: string): SlackSourceAccount {
    const stored = getSourceAccount(db(), accountId);
    return { id: stored.id, key: stored.account_key, generation: getSourceConnection(db(), accountId).generation };
  }

  /**
   * A run spec with the session from safeStorage; null without a store or a credential. A credential secure storage
   * cannot decrypt throws (SlackSessionUnreadableError) and marks the workspace unreadable: the run fails, it never
   * runs without a session, and later runs throw at once without asking secure storage again until a sign-in.
   */
  async function spec(
    a: SlackSourceAccount,
    step: SlackSourceSpec['step'],
    extra: Partial<SlackSourceSpec> = {},
  ): Promise<SlackSourceSpec | null> {
    const row = slackAccount(db(), a.id);
    if (!row) return null;
    if (unreadable.has(a.id)) throw new SlackSessionUnreadableError();
    let credential: Awaited<ReturnType<typeof loadSlackCredential>>;
    try {
      credential = await loadSlackCredential(connectorStateDir(), deps.cipher(), a.key);
    } catch (e) {
      if (e instanceof SlackSessionUnreadableError) markUnreadable(a.id);
      throw e;
    }
    if (!credential) return null;
    liftUnreadableBlock(a.id);
    const proxy = await deps.resolveProxy();
    const env = fixtureEnv();
    return {
      kind: 'slack',
      sourceAccount: a,
      binaryPath: binaryPath(),
      storeDir: storeDir(row.store_id),
      storeEpoch: row.store_epoch,
      session: { token: credential.token, cookie: credential.cookie },
      step,
      ...(proxy ? { proxy } : {}),
      ...(env ? { fixtureEnv: env } : {}),
      ...extra,
    };
  }

  /** The row: connected while any workspace imports. */
  function settle(message?: string): ConnectorState {
    const imports = !!ctx.db && enabledSlackAccounts(ctx.db).length > 0;
    return setStatus(SLACK_ID, imports ? 'connected' : 'not-connected', message);
  }

  return {
    ctx,
    deps,
    runs,
    connectorStatus,
    setStatus,
    signoutUnconfirmed,
    signoutUnreadable,
    leftSignedIn,
    origins,
    originRead,
    unreadable,
    markUnreadable,
    liftUnreadableBlock,
    originOf,
    pickerReads,
    catalogStarted,
    suggestStarted,
    freeing,
    signingIn,
    state,
    now,
    storesRoot,
    binaryPath,
    fixtureEnv,
    storeDir,
    db,
    account,
    spec,
    settle,
  };
}
export type SlackRuntime = ReturnType<typeof buildSlackRuntime>;
export const createSlackRuntime: (ctx: SourceContext, deps: SlackSourceDeps) => SlackRuntime = buildSlackRuntime;
