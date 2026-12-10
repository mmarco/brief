/** Shared state and ports for the WhatsApp source collaborators. */
import { app } from 'electron';
import { join } from 'node:path';
import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import { whatsappMessageCount } from '../../../db/whatsapp/whatsappInspection.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import {
  enabledWhatsappAccounts,
  whatsappAccountCoverage,
  whatsappAccounts,
  whatsappStoreFor,
  type WhatsappSourceAccount,
  type WhatsappStoreRow,
} from '../../../db/whatsapp/whatsappAccounts.js';
import { readWhatsappConfig, whatsappWindowDays } from '../../../connectors/whatsapp/config.js';
import { connectorStateDir } from '../../env.js';
import type { WhatsappSourceSpec } from '../../whatsappSourceDriver.js';
import type { SourceContext } from '../context.js';
import type { WhatsappExecutionContext } from '../../workers/whatsappSendWorker.js';
import type { BrowserAccountState } from '../../../shared/web/browserSession.js';
import type { BrowserSignInRequest, BrowserSignInResult } from '../../browser-session/signIn.js';
import type { BrowserSessionSpec } from '../../workers/backfill-protocol.js';
import { scheduledBrowserRunAllowed } from '../../browser-session/checkRuns.js';

/**
 * What WhatsApp uses of main's browser session (add-browser-session-sources task 9.2). Add WhatsApp account pairs in
 * the visible Brief-owned window (D3) and every run, send and reaction uses the account's WhatsApp Web page in the one
 * Brief-owned Chrome (D1, D5). Only a `connected` account gets a run.
 */
export interface WhatsappBrowserPort {
  /** Connect or Reconnect a number in the visible window (D3). */
  signIn(request: BrowserSignInRequest): Promise<BrowserSignInResult>;
  /** The browser part of a run spec for the account. */
  spec(accountKey: string): Promise<BrowserSessionSpec>;
  /** The account's browser state, or null for an account with no browser session. */
  state(accountKey: string): BrowserAccountState | null;
  /**
   * The browser part of a send or reaction context, known without starting Chrome (task 9.5). The worker's lease
   * names the page. Null while the origins are not known yet (fixture mode before the browser session started).
   */
  contextSpec(accountKey: string): BrowserSessionSpec | null;
}

export const WHATSAPP_ID = 'whatsapp';
export const PAIR_SLOT = 'whatsapp:pair';
export const slot = (accountId: string): string => `whatsapp:${accountId}`;
export const filesSlot = (accountId: string): string => `whatsapp:files:${accountId}`;

/** `<userData>/whatsapp/stores`: one private folder for each account, its runs' work folder. */
export function whatsappStoresRoot(): string {
  return join(app.getPath('userData'), 'whatsapp', 'stores');
}

export interface WhatsappSourceDeps {
  /** Main's browser session for WhatsApp (add-browser-session-sources task 9.2). */
  browser: WhatsappBrowserPort;
  /** The folder of the accounts' folders; `whatsappStoresRoot()` by default (tests set it). */
  storesRoot?: string;
  recoverAccount?(
    context: WhatsappExecutionContext,
    input: {
      cutoff: number;
      highWater: number;
      batchLimit: 50;
      networkChecksPerAccount: 4;
    },
  ): Promise<unknown>;
  /** The reaction writers' registry (add-emoji-reactions-and-picker D1): the WhatsApp writer registers here. */
  reactionWriters?: import('../../reactions/reactionWriters').ReactionWriterRegistry;
  /** One WhatsApp reaction work on the backfill worker, in the account's lane (D4); without it no reaction. */
  reactWork?(
    work: import('../../workers/backfill-protocol').WhatsappReactionWork,
    context: import('../../workers/backfill-protocol').WhatsappReactionContext,
    signal: AbortSignal,
  ): Promise<import('../../workers/backfill-protocol').WhatsappReactionResult>;
  /** The account's source data changed outside a check (a reaction's read-back). */
  announceSourceChange?(accountId: string): void;
}

export function createWhatsappRuntime(ctx: SourceContext, deps: WhatsappSourceDeps) {
  const { runs, connectorStatus, setStatus } = ctx;
  /** An account's browser state, or null for an account with no browser session. */
  const browserState = (accountKey: string): BrowserAccountState | null => deps.browser.state(accountKey);
  /** An account's Brief-owned work folder, named by the account. */
  const storeDirFor = (accountId: string): string => join(deps.storesRoot ?? whatsappStoresRoot(), accountId);

  function account(accountId: string): WhatsappSourceAccount {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const stored = getSourceAccount(db, accountId);
    return { id: stored.id, key: stored.account_key, generation: getSourceConnection(db, accountId).generation };
  }

  async function spec(
    a: WhatsappSourceAccount,
    step: WhatsappSourceSpec['step'],
    extra: Partial<WhatsappSourceSpec> = {},
  ): Promise<WhatsappSourceSpec | null> {
    const db = ctx.db;
    if (!db) return null;
    const store = whatsappStoreFor(db, a.id);
    if (!store || !store.own_jid) return null;
    // The account's page; the account's folder is only the run's work folder. A needs-update account gets a spec only
    // for the recovery check of the source that stopped it (D7).
    if (!scheduledBrowserRunAllowed(browserState(a.key), a.id)) return null;
    return {
      kind: 'whatsapp',
      sourceAccount: a,
      storeDir: storeDirFor(store.account_id),
      storeEpoch: store.epoch,
      ownJid: store.own_jid,
      ownLid: store.own_lid,
      backfillDays: whatsappWindowDays(readWhatsappConfig(connectorStateDir()), a.key),
      step,
      ...extra,
      browser: await deps.browser.spec(a.key),
    };
  }

  function sendingContext(
    accountId: string,
    mode: 'active' | 'preserve',
    generation?: number,
    oldStore?: WhatsappStoreRow,
  ): WhatsappExecutionContext | null {
    const db = ctx.db;
    if (!db) return null;
    const account = getSourceAccount(db, accountId);
    const connection = getSourceConnection(db, accountId);
    const store = oldStore ?? whatsappStoreFor(db, accountId);
    if (account.source !== 'whatsapp' || !store?.own_jid) return null;
    if (mode === 'active' && (!connection.enabled || connection.phase !== 'idle' || store.link_state !== 'linked'))
      return null;
    // Only a connected session sends or reacts, through the account's page (task 9.5).
    const browser = deps.browser.contextSpec(account.account_key);
    if (mode === 'active' && (browserState(account.account_key) !== 'connected' || !browser)) return null;
    return {
      accountId,
      accountJid: store.own_jid,
      accountGeneration: generation ?? connection.generation,
      storeBinding: store.epoch,
      storeDir: storeDirFor(store.account_id),
      draftFileRoot: join(app.getPath('userData'), 'chat-draft-files'),
      ...(browser && mode === 'active' ? { browser } : {}),
    };
  }

  /** The row: connected while any account imports; a message for what needs the user. */
  function settle(message?: string): ConnectorState {
    const db = ctx.db;
    const imports = !!db && enabledWhatsappAccounts(db).length > 0;
    return setStatus(WHATSAPP_ID, imports ? 'connected' : 'not-connected', message);
  }

  /** Settings' per-account rows. */
  function accountRows(facts?: SourceStatusFacts): NonNullable<ConnectorState['accounts']> {
    const db = ctx.db;
    if (!db) return [];
    return whatsappAccounts(db).map((a) => {
      const connection = getSourceConnection(db, a.id);
      const coverage = whatsappAccountCoverage(db, a.id);
      const count = facts ? statusRecordCount(facts, a.id) : whatsappMessageCount(db, a.id);
      const running = runs.running(slot(a.id)) !== null;
      // The account's session state (task 9.2).
      const session = browserState(a.account_key) ?? 'sign-in-needed';
      const state: NonNullable<ConnectorState['accounts']>[number]['state'] =
        connection.phase === 'deleting'
          ? 'cleanup-pending'
          : !connection.enabled
            ? 'disconnected-retained'
            : session !== 'connected'
              ? session
              : running || !coverage?.walk_completed_at
                ? 'importing'
                : 'connected';
      return { id: a.id, key: a.account_key, label: a.label ?? a.account_key, count, state };
    });
  }

  return {
    ctx,
    deps,
    runs,
    connectorStatus,
    setStatus,
    storeDirFor,
    account,
    spec,
    sendingContext,
    settle,
    accountRows,
    browserState,
  };
}
export type WhatsappRuntime = ReturnType<typeof createWhatsappRuntime>;
