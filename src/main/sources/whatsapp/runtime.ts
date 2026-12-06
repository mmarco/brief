/** Shared state and ports for the WhatsApp source collaborators. */
import { app } from 'electron';
import { join } from 'node:path';
import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { WhatsappPairingEvent } from '../../../shared/web/whatsappPairing.js';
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
import { safeSyncError } from '../../sourceSyncErrors.js';
import type { SourceContext } from '../context.js';
import { resolveWacliBinaryPath, wacliFixtureEnv } from './binary.js';
import { storeDirFor, type WhatsappHelperDeps } from './pairing.js';
import { WHATSAPP_LINK_LOST, WHATSAPP_UNLINK_UNCONFIRMED } from './status.js';
import type { WhatsappExecutionContext } from '../../workers/whatsappSendWorker.js';

export const WHATSAPP_ID = 'whatsapp';
export const PAIR_SLOT = 'whatsapp:pair';
export const slot = (accountId: string): string => `whatsapp:${accountId}`;
export const filesSlot = (accountId: string): string => `whatsapp:files:${accountId}`;

/** `<userData>/whatsapp/stores`: every Brief-owned wacli store, one private directory each. */
export function whatsappStoresRoot(): string {
  return join(app.getPath('userData'), 'whatsapp', 'stores');
}

export interface WhatsappSourceDeps {
  /** Relay pairing progress to the window (src/main/ipc/events.ts). */
  sendPairing(event: WhatsappPairingEvent): void;
  /** Tests inject the helper; production resolves the pinned binary. */
  helper?(): WhatsappHelperDeps;
  mirrorReceipts?(context: WhatsappExecutionContext): Promise<unknown>;
  /** Delete from Brief's helper erase of one message, on the backfill worker (erase-helper-cached-records). */
  eraseMessage?(work: import('../../workers/helperErase').WhatsappEraseWork): Promise<{ erased: boolean }>;
  recoverAccount?(
    context: WhatsappExecutionContext,
    input: {
      cutoff: number;
      highWater: number;
      batchLimit: 50;
      networkChecksPerAccount: 4;
    },
  ): Promise<unknown>;
  releaseStore?: WhatsappHelperDeps['releaseStore'];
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

export const isLinkLost = (e: unknown): boolean => {
  const code = safeSyncError(e).code;
  return code === 'whatsapp-link-lost' || code === 'whatsapp-not-linked';
};

export function createWhatsappRuntime(ctx: SourceContext, deps: WhatsappSourceDeps) {
  const { runs, connectorStatus, setStatus } = ctx;
  /** Accounts whose unlink WhatsApp did not confirm at Disconnect (the phone may still list Brief). */
  const unlinkUnconfirmed = new Set<string>();
  /** Accounts bound to a store the pairing helper still holds for WhatsApp's first history sync. */
  const bootstrapping = new Set<string>();

  function helper(): WhatsappHelperDeps {
    if (deps.helper) {
      const injected = deps.helper();
      if (!ctx.db && !deps.releaseStore) return injected;
      return {
        ...injected,
        ...(ctx.db ? { db: ctx.db } : {}),
        ...(deps.releaseStore ? { releaseStore: deps.releaseStore } : {}),
      };
    }
    const fixtureEnv = wacliFixtureEnv();
    return {
      binaryPath: resolveWacliBinaryPath(),
      storesRoot: whatsappStoresRoot(),
      ...(ctx.db ? { db: ctx.db } : {}),
      ...(deps.releaseStore ? { releaseStore: deps.releaseStore } : {}),
      ...(fixtureEnv ? { fixtureEnv } : {}),
    };
  }

  function account(accountId: string): WhatsappSourceAccount {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const stored = getSourceAccount(db, accountId);
    return { id: stored.id, key: stored.account_key, generation: getSourceConnection(db, accountId).generation };
  }

  function spec(
    a: WhatsappSourceAccount,
    step: WhatsappSourceSpec['step'],
    extra: Partial<WhatsappSourceSpec> = {},
  ): WhatsappSourceSpec | null {
    const db = ctx.db;
    if (!db) return null;
    const store = whatsappStoreFor(db, a.id);
    if (!store || !store.own_jid) return null;
    const h = helper();
    return {
      kind: 'whatsapp',
      sourceAccount: a,
      binaryPath: h.binaryPath,
      storeDir: storeDirFor(h, store.store_id),
      storeEpoch: store.store_epoch,
      ownJid: store.own_jid,
      ownLid: store.own_lid,
      backfillDays: whatsappWindowDays(readWhatsappConfig(connectorStateDir()), a.key),
      step,
      ...(h.fixtureEnv ? { fixtureEnv: h.fixtureEnv } : {}),
      ...extra,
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
    const h = helper();
    return {
      accountId,
      accountJid: store.own_jid,
      accountGeneration: generation ?? connection.generation,
      storeBinding: store.store_epoch,
      storeDir: storeDirFor(h, store.store_id),
      binaryPath: h.binaryPath,
      draftFileRoot: join(app.getPath('userData'), 'chat-draft-files'),
      ...(h.fixtureEnv ? { fixtureEnv: h.fixtureEnv } : {}),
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
      const store = whatsappStoreFor(db, a.id);
      const coverage = whatsappAccountCoverage(db, a.id);
      const count = facts ? statusRecordCount(facts, a.id) : whatsappMessageCount(db, a.id);
      const running = runs.running(slot(a.id)) !== null || bootstrapping.has(a.id);
      const state: NonNullable<ConnectorState['accounts']>[number]['state'] =
        connection.phase === 'deleting'
          ? 'cleanup-pending'
          : !connection.enabled
            ? 'disconnected-retained'
            : store?.link_state === 'logged-out'
              ? 'link-lost'
              : running || !coverage?.walk_completed_at
                ? 'importing'
                : 'connected';
      const message =
        state === 'link-lost'
          ? WHATSAPP_LINK_LOST
          : unlinkUnconfirmed.has(a.id) && !connection.enabled
            ? WHATSAPP_UNLINK_UNCONFIRMED
            : undefined;
      return {
        id: a.id,
        key: a.account_key,
        label: a.label ?? a.account_key,
        count,
        state,
        ...(message ? { message } : {}),
      };
    });
  }

  return {
    ctx,
    deps,
    runs,
    connectorStatus,
    setStatus,
    unlinkUnconfirmed,
    bootstrapping,
    helper,
    account,
    spec,
    sendingContext,
    settle,
    accountRows,
  };
}
export type WhatsappRuntime = ReturnType<typeof createWhatsappRuntime>;
