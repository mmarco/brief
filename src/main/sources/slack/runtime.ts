import { app } from 'electron';
import { join } from 'node:path';
import type { Db } from '../../../db/index.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import { type SlackSignInEvent } from '../../../shared/web/slack.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { enabledSlackAccounts, slackAccount, type SlackSourceAccount } from '../../../db/slack/slackAccounts.js';
import { slackEmojiRoot } from '../../storage/slackEmojiStore.js';
import { type SlackSourceSpec } from '../../slackSourceDriver.js';
import { type SourceContext } from '../context.js';
import type { BrowserAccountState } from '../../../shared/web/browserSession.js';
import type { BrowserSignInRequest, BrowserSignInResult } from '../../browser-session/signIn.js';
import type { BrowserSessionSpec } from '../../workers/backfill-protocol.js';
import { scheduledBrowserRunAllowed } from '../../browser-session/checkRuns.js';

/**
 * What Slack uses of main's browser session (add-browser-session-sources tasks 8.5 to 8.7, 17.5). Add Slack workspace
 * signs in through the visible browser window (D3), and every run, send and reaction uses the workspace's page in the
 * one Brief-owned Chrome (D1, D5). No token, no credential file and no helper is used. Only a `connected` workspace gets
 * a run.
 */
export interface SlackBrowserPort {
  /** Connect or Reconnect a workspace in the visible window (D3). */
  signIn(request: BrowserSignInRequest): Promise<BrowserSignInResult>;
  /** The browser part of a run spec for the workspace. */
  spec(accountKey: string): Promise<BrowserSessionSpec>;
  /** The workspace's browser state, or null for a workspace with no browser session. */
  state(accountKey: string): BrowserAccountState | null;
}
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
/** `<userData>/slack/stores`: each workspace's run work folder (the yield signal, emoji staging), one private directory each. */
export function slackStoresRoot(): string {
  return join(app.getPath('userData'), 'slack', 'stores');
}

export interface SlackSourceDeps {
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
  sendAttempts?(
    accountId: string,
    cursor?: string,
  ): Promise<{ items: import('../../../shared/web/slackSend').SlackSendAttempt[]; nextCursor: string | null }>;
  /** Relay sign-in progress to the window (src/main/ipc/events.ts). */
  sendSignIn(event: SlackSignInEvent): void;
  storesRoot?(): string;
  /** The clock (tests inject the one the driver uses). */
  now?(): number;
  /** Main's browser session for Slack workspaces (add-browser-session-sources task 8.7). */
  browser: SlackBrowserPort;
}

function buildSlackRuntime(ctx: SourceContext, deps: SlackSourceDeps) {
  const { runs, connectorStatus, setStatus } = ctx;
  /** The picker's read in flight per workspace, and when each workspace's last catalog read and suggestion search began. */
  const pickerReads = new Map<string, 'catalog' | 'suggest'>();
  const catalogStarted = new Map<string, number>();
  const suggestStarted = new Map<string, number>();
  /** Workspaces whose confirmed Free up space is running: no new download pass starts meanwhile. */
  const freeing = new Set<string>();
  /** A sign-in holds its slot from the moment it starts until it has saved (or dropped) everything it wrote. */
  const signingIn = (): boolean => runs.controller(SIGN_IN_SLOT) !== null || runs.running(SIGN_IN_SLOT) !== null;
  const now = (): number => deps.now?.() ?? Date.now();
  const storesRoot = (): string => deps.storesRoot?.() ?? slackStoresRoot();
  /** An account's work folder, named by the account. */
  const storeDir = (accountId: string): string => join(storesRoot(), accountId);
  /** A workspace's browser state, or null for a workspace with no browser session. */
  const browserState = (accountKey: string): BrowserAccountState | null => deps.browser.state(accountKey);

  function db(): Db {
    if (!ctx.db) throw new Error('DB not open');
    return ctx.db;
  }
  function account(accountId: string): SlackSourceAccount {
    const stored = getSourceAccount(db(), accountId);
    return { id: stored.id, key: stored.account_key, generation: getSourceConnection(db(), accountId).generation };
  }

  /**
   * A run spec for the workspace's page, or null for a workspace whose page is not `connected` (a needs-update
   * workspace only during its recovery check, D7). No token and no helper: the work folder only holds the run's yield
   * signal and the emoji staging.
   */
  async function spec(
    a: SlackSourceAccount,
    step: SlackSourceSpec['step'],
    extra: Partial<SlackSourceSpec> = {},
  ): Promise<SlackSourceSpec | null> {
    const row = slackAccount(db(), a.id);
    if (!row || !scheduledBrowserRunAllowed(deps.browser.state(a.key), a.id)) return null;
    return {
      kind: 'slack',
      sourceAccount: a,
      storeDir: storeDir(row.account_id),
      storeEpoch: row.epoch,
      step,
      browser: await deps.browser.spec(a.key),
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
    pickerReads,
    catalogStarted,
    suggestStarted,
    freeing,
    signingIn,
    now,
    storesRoot,
    storeDir,
    db,
    account,
    spec,
    settle,
    browserState,
  };
}
export type SlackRuntime = ReturnType<typeof buildSlackRuntime>;
export const createSlackRuntime: (ctx: SourceContext, deps: SlackSourceDeps) => SlackRuntime = buildSlackRuntime;
