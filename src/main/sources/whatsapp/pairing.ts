import { fixtureHelperOptions } from '../../devFixturePort.js';
/**
 * Linking a WhatsApp account (add-whatsapp-source), in main.
 *
 *   new private store ─▶ wacli auth --events ─▶ each qr_code ─▶ a module matrix
 *   to the window ─▶ connected ─┬▶ auth status: which number? ─▶ bind and enable that account
 *                               └▶ bootstrap sync until idle (ceiling)
 *
 * The account is bound while the bootstrap sync runs, so Settings shows it
 * importing at once. A refused link stops the helper; its store is deleted
 * only after the helper has exited.
 *
 * Every link pairs a FRESH store, Link again included: the number is known only
 * after the scan, and a phone on another number must never pair into an
 * account's store (its mirror would mix two accounts). A store whose number
 * does not match is unlinked and deleted; the account keeps its records and
 * its binding. The raw pairing code stays in this module: the window gets a
 * matrix, and nothing is logged but codes.
 */
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Db } from '../../../db/index.js';
import type { WhatsappExecutionContext } from '../../workers/whatsappSendWorker.js';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts.js';
import {
  activateWhatsapp,
  createPairingStore,
  forgetWhatsappStore,
  whatsappAccountByKey,
  whatsappAccountKey,
  whatsappNumber,
  whatsappStoreFor,
  type WhatsappSourceAccount,
  type WhatsappStoreRow,
} from '../../../db/whatsapp/whatsappAccounts.js';
import { WacliClient, WacliError, type WacliSpawnFn } from '../../../connectors/whatsapp/wacli-client.js';
import { toE164 } from '../../../shared/node/phone.js';
import type { WhatsappPairError, WhatsappPairingEvent } from '../../../shared/web/whatsappPairing.js';
import { qrModules } from './qr.js';
import { disposeStore, clearReleasedStoreMarker } from './storeDisposal.js';
import { whatsappAcceptedStoreOwner, whatsappReleaseProof } from '../../../db/whatsapp/whatsappStoreReleaseProofs.js';
import { whatsappStoreOwnership } from '../../workers/whatsappWorkOwnership.js';
export { disposeStore } from './storeDisposal.js';

export const SCAN_TIMEOUT_MS = 3 * 60_000;
export const BOOTSTRAP_CEILING_MS = 10 * 60_000;
/** Unlinking reaches WhatsApp or gives up after this; the store is deleted either way. */

export interface WhatsappHelperDeps {
  db?: Db;
  binaryPath: string;
  /** `<userData>/whatsapp/stores`: one private directory per store. */
  storesRoot: string;
  spawnFn?: WacliSpawnFn;
  /** Dev fixture knobs (WACLI_STUB_*), only in fixture mode. */
  fixtureEnv?: Record<string, string>;
  releaseStore?(input: {
    storesRoot: string;
    storeDir: string;
    binaryPath: string;
    unlink: boolean;
    retention: 'keep' | 'delete';
    context?: WhatsappExecutionContext;
    fixtureEnv?: Record<string, string>;
  }): Promise<{ confirmed: boolean }>;
}
export interface PairingDeps extends WhatsappHelperDeps {
  db: Db;
  now(): number;
  emit(event: WhatsappPairingEvent): void;
  scanTimeoutMs?: number;
  bootstrapCeilingMs?: number;
  log?(line: string): void;
  /** Record the window this number imports with, before its account is activated. */
  recordWindow?(accountKey: string, days: number): void;
  /** False once a Disconnect of this source started after this Connect: the link must not re-enable anything. */
  isCurrent?(): boolean;
  preserveStore?(accountId: string, generation: number): Promise<void>;
  preservationContext?(accountId: string, generation: number): WhatsappExecutionContext | null;
  /** The account is bound and enabled; the helper still holds its new store for the first history sync. */
  onBound?(account: WhatsappSourceAccount): void;
}
export interface PairRequest {
  pairingId: string;
  signal: AbortSignal;
  /** Link again: the account key the phone must match. */
  expectedKey?: string;
  backfillDays: number;
}
export type PairOutcome =
  /** `bootstrapComplete` is false when WhatsApp's first sync failed after the scan: the store may hold nothing yet. */
  | { ok: true; account: WhatsappSourceAccount; store: WhatsappStoreRow; number: string; bootstrapComplete: boolean }
  | { ok: false; error: WhatsappPairError | 'cancelled'; expectedNumber?: string };

export function storeDirFor(deps: Pick<WhatsappHelperDeps, 'storesRoot'>, storeId: string): string {
  return join(deps.storesRoot, storeId);
}
export function helperFor(deps: WhatsappHelperDeps, storeDir: string, stallMs?: number): WacliClient {
  return new WacliClient({
    ...fixtureHelperOptions('wacli'),
    binaryPath: deps.binaryPath,
    storeDir,
    ownership: whatsappStoreOwnership,
    ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
    ...(deps.fixtureEnv ? { fixtureEnv: deps.fixtureEnv } : {}),
    ...(stallMs === undefined ? {} : { stallMs }),
  });
}

/**
 * Unlink a store's device (best effort, bounded) and delete the whole store:
 * session keys, mirror and media. Returns whether WhatsApp confirmed the unlink.
 */

export async function releaseStore(
  deps: WhatsappHelperDeps,
  storeDir: string,
  unlink: boolean,
  retention: 'keep' | 'delete',
  context?: WhatsappExecutionContext | null,
  beforeRemove?: () => Promise<void>,
): Promise<boolean> {
  const proof = deps.db ? whatsappReleaseProof(deps.db, basename(storeDir)) : undefined;
  const preservedContext =
    context &&
    proof?.store_epoch === context.storeBinding &&
    proof.account_id === context.accountId &&
    proof.retention === retention &&
    proof.account_generation !== null
      ? { ...context, accountGeneration: proof.account_generation }
      : context;
  if (!deps.releaseStore) {
    if (!deps.db) throw new Error('whatsapp-store-release-db');
    const { releaseWhatsappStore } = await import('../../workers/whatsappStoreRelease.js');
    const result = await releaseWhatsappStore(
      deps.db,
      {
        storesRoot: deps.storesRoot,
        storeDir,
        binaryPath: deps.binaryPath,
        unlink,
        retention,
        ...(preservedContext ? { context: preservedContext } : {}),
        ...(deps.fixtureEnv ? { fixtureEnv: deps.fixtureEnv } : {}),
      },
      {
        dispose: (preserve) => disposeStore(deps, storeDir, unlink, preserve),
        mirror: async () => beforeRemove?.(),
      },
    );
    return result.confirmed;
  }
  const result = await deps.releaseStore({
    storesRoot: deps.storesRoot,
    storeDir,
    binaryPath: deps.binaryPath,
    unlink,
    retention,
    ...(preservedContext ? { context: preservedContext } : {}),
    ...(deps.fixtureEnv ? { fixtureEnv: deps.fixtureEnv } : {}),
  });
  return result.confirmed;
}

function pairError(e: unknown): WhatsappPairError {
  const code = e instanceof WacliError ? e.code : undefined;
  if (code === 'whatsapp-helper-missing') return 'helper-missing';
  if (code === 'whatsapp-passkey-required') return 'passkey-required';
  if (code === 'whatsapp-unreachable') return 'network';
  return 'failed';
}

export async function pairWhatsapp(deps: PairingDeps, req: PairRequest): Promise<PairOutcome> {
  const { db } = deps;
  const log = deps.log ?? (() => undefined);
  const store = createPairingStore(db, deps.now());
  const storeDir = storeDirFor(deps, store.store_id);
  await mkdir(deps.storesRoot, { recursive: true, mode: 0o700 });
  await mkdir(storeDir, { recursive: true, mode: 0o700 });
  const abandon = async (unlink: boolean): Promise<void> => {
    await releaseStore(deps, storeDir, unlink, 'delete');
    forgetWhatsappStore(db, store.store_id);
    await clearReleasedStoreMarker(storeDir);
  };
  const fail = async (
    error: WhatsappPairError | 'cancelled',
    unlink: boolean,
    extra: { expectedNumber?: string } = {},
  ): Promise<PairOutcome> => {
    await abandon(unlink);
    log(`[whatsapp] pairing ended: ${error}`);
    deps.emit(
      error === 'cancelled'
        ? { pairingId: req.pairingId, state: 'cancelled' }
        : { pairingId: req.pairingId, state: 'failed', error, ...extra },
    );
    return { ok: false, error, ...extra };
  };
  deps.emit({ pairingId: req.pairingId, state: 'starting' });

  const abort = new AbortController();
  let phase = 'waiting' as 'waiting' | 'connected';
  // Once a code was shown, a phone may have linked just before a cancel, timeout or crash: always try to unlink then.
  let codeShown = false;
  let reason = undefined as 'timeout' | 'ceiling' | 'cancelled' | 'refused' | undefined;
  const stop = (why: 'timeout' | 'ceiling' | 'cancelled' | 'refused'): void => {
    reason ??= why;
    abort.abort();
  };
  // Started on `connected`, while the helper's first history sync runs on.
  let binding: Promise<Binding> | undefined;
  const onCancel = (): void => stop('cancelled');
  req.signal.addEventListener('abort', onCancel, { once: true });
  if (req.signal.aborted) stop('cancelled');
  let scanTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    if (phase === 'waiting') stop('timeout');
  }, deps.scanTimeoutMs ?? SCAN_TIMEOUT_MS);
  let ceilingTimer: ReturnType<typeof setTimeout> | undefined;
  const client = helperFor(deps, storeDir, 0);
  let helperError: unknown;
  try {
    await client.pair({
      signal: abort.signal,
      onEvent: (event) => {
        if (event.event === 'qr_code' && phase === 'waiting' && typeof event.data?.code === 'string') {
          codeShown = true;
          deps.emit({ pairingId: req.pairingId, state: 'code', modules: qrModules(event.data.code) });
        } else if (event.event === 'connected' && phase === 'waiting') {
          phase = 'connected';
          if (scanTimer) {
            clearTimeout(scanTimer);
            scanTimer = undefined;
          }
          deps.emit({ pairingId: req.pairingId, state: 'connected' });
          // The phone linked: the bootstrap sync runs on, bounded; scheduled checks continue it.
          ceilingTimer = setTimeout(() => stop('ceiling'), deps.bootstrapCeilingMs ?? BOOTSTRAP_CEILING_MS);
          // Bind the account now, not after the sync, so its row shows importing instead of the old link's state.
          // A refusal stops the helper; the new store is unlinked and deleted only once the helper has let it go.
          binding = bindLinked(deps, req, store, client)
            .catch((): Binding => ({ ok: false, error: 'failed' }))
            .then((b) => {
              if (!b.ok) stop('refused');
              return b;
            });
        }
      },
    });
  } catch (e) {
    helperError = e;
  } finally {
    if (scanTimer) clearTimeout(scanTimer);
    if (ceilingTimer) clearTimeout(ceilingTimer);
    req.signal.removeEventListener('abort', onCancel);
  }
  if (!binding) {
    if (reason === 'cancelled') return fail('cancelled', codeShown);
    return fail(reason === 'timeout' ? 'timeout' : pairError(helperError), codeShown);
  }
  const bound = await binding;
  if (!bound.ok) return fail(bound.error, true, bound.expectedNumber ? { expectedNumber: bound.expectedNumber } : {});
  // Once bound, a cancel or a Disconnect only ends the first sync early; a helper error after the link is not fatal.
  if (reason !== 'ceiling' && (reason || helperError))
    log(`[whatsapp] bootstrap sync ended early: ${reason ?? (helperError as { code?: string }).code ?? 'error'}`);
  const bootstrapComplete = reason === 'ceiling' || (!reason && !helperError);
  return { ...bound, bootstrapComplete };
}

type Binding =
  | { ok: true; account: WhatsappSourceAccount; store: WhatsappStoreRow; number: string }
  | { ok: false; error: WhatsappPairError | 'cancelled'; expectedNumber?: string };

/**
 * Verify the linked number and bind the new store to its account, enabling it. It runs while the helper's first
 * history sync still holds the new store, so it never touches that store: a refusal is returned for the caller to
 * clean up after the helper exits.
 */
async function bindLinked(
  deps: PairingDeps,
  req: PairRequest,
  store: WhatsappStoreRow,
  client: WacliClient,
): Promise<Binding> {
  const { db } = deps;
  let status;
  try {
    status = await client.status();
  } catch (e) {
    return { ok: false, error: pairError(e) };
  }
  const digits = status.phone ?? status.linkedJid?.split('@')[0];
  const e164 =
    status.authenticated && digits
      ? (toE164(`+${digits}`, '') ?? (/^\d{6,16}$/.test(digits) ? `+${digits}` : null))
      : null;
  if (!e164) return { ok: false, error: 'failed' };
  const key = whatsappAccountKey(e164);
  if (req.expectedKey && key !== req.expectedKey)
    return { ok: false, error: 'account-mismatch', expectedNumber: whatsappNumber(req.expectedKey) };

  const existing = whatsappAccountByKey(db, key);
  const previous = existing ? whatsappStoreFor(db, existing.id) : undefined;
  // A Cancel, or a Disconnect that started while the phone was scanning, wins: the new device is unlinked and nothing
  // is enabled. Checked with no await before activation, so neither can slip in between.
  if (req.signal.aborted || (deps.isCurrent && !deps.isCurrent())) return { ok: false, error: 'cancelled' };
  // Fence the old generation before reading its last helper receipt. Failure leaves the old store
  // retired and the account disabled, without activating the newly paired epoch.
  if (existing && previous && previous.store_id !== store.store_id) {
    const generation = getSourceConnection(db, existing.id).generation;
    setSourceEnabled(db, existing.id, false);
    try {
      const hasAccepted = whatsappAcceptedStoreOwner(db, previous.store_epoch)?.accountId === existing.id;
      if (hasAccepted && !deps.preserveStore) throw new Error('whatsapp-send-mirror-unavailable');
      const preserveContext = deps.preservationContext?.(existing.id, generation);
      if (deps.releaseStore && hasAccepted && !preserveContext) throw new Error('whatsapp-send-mirror-unavailable');
      await releaseStore(
        deps,
        storeDirFor(deps, previous.store_id),
        previous.link_state === 'linked',
        'keep',
        preserveContext,
        () => deps.preserveStore?.(existing.id, generation) ?? Promise.resolve(),
      );
      forgetWhatsappStore(db, previous.store_id);
      await clearReleasedStoreMarker(storeDirFor(deps, previous.store_id));
    } catch {
      return { ok: false, error: 'cleanup-pending' };
    }
  }
  let account: WhatsappSourceAccount;
  try {
    // The window is recorded before the account exists, so a crash in between can never leave coverage claiming a
    // window the config lacks; a failed write unlinks the new device like any other failure here.
    deps.recordWindow?.(key, req.backfillDays);
    account = activateWhatsapp(db, {
      e164,
      storeId: store.store_id,
      ownJid: `${digits}@s.whatsapp.net`,
      lowerBound: deps.now() - req.backfillDays * 86_400_000,
      now: deps.now(),
    });
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    return { ok: false, error: /cleanup|retention|deleting/.test(code) ? 'cleanup-pending' : 'failed' };
  }
  const bound = whatsappStoreFor(db, account.id)!;
  deps.log?.('[whatsapp] linked');
  deps.onBound?.(account);
  deps.emit({ pairingId: req.pairingId, state: 'linked', number: e164 });
  return { ok: true, account, store: bound, number: e164 };
}
