/**
 * The WhatsApp reaction work in the backfill worker (add-emoji-reactions-and-picker D4, D5). Main's writer
 * (src/main/sources/whatsapp/reacting.ts) checks the request and hands it to BackfillClient.whatsappReact, which runs
 * this work in the account's WhatsApp lane: `outbound` for `react`, `status` for the reads. So a reaction waits for a
 * running check, never runs beside one, and the helper holds the store's exclusive lease. This file:
 *
 * 1. reads the journal row again, checks the account binding and the target, then claims the row (`accepted` to
 *    `dispatching`): a row that is not `accepted`, or whose account generation changed, is never sent;
 * 2. runs `wacli brief execute` kind `reaction` one time: the journal `id` is the helper `operationId`, the journal
 *    `authorization_id` is the helper `authorizationId`, and the protocol digest is computed here over the canonical
 *    request (the journal's `request_digest` is Brief's own binding digest);
 * 3. on an acknowledgement whose own reaction row is stored, reads the exact message again from the helper store,
 *    maps it with its folded reactions (as a check maps it, whatever the backfill window) and ingests it through
 *    SourceIngestion as source data, then settles the journal.
 *
 * A write is never repeated. After a lost response only `brief operation-status` runs, one time. After that, only the
 * next completed check of the account settles a not-confirmed request (`settle`), by the user's own folded reaction.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../../db/index';
import { fixtureHelperOptions } from '../devFixturePort.js';
import { WacliClient, wacliSupportsReactions } from '../../connectors/whatsapp/wacli-client';
import {
  buildBriefReactionRequest,
  type BriefSendRequest,
  type WhatsappHelperOutcome,
  type WhatsappOperationLookup,
} from '../../connectors/whatsapp/send-protocol';
import { WacliStoreReader } from '../../connectors/whatsapp/store-reader';
import { mapWhatsappStoreMessage } from '../../connectors/whatsapp/source-connector';
import { whatsappRepository } from '../../db/whatsapp/whatsapp';
import { whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import { prepareWhatsappReaction } from '../../db/whatsapp/whatsappReplyTarget';
import {
  claimReactionRequest,
  reactionRequest,
  settleReactionRequest,
  type ReactionRequestRow,
} from '../../db/reactions/reactionRequests';
import { beginSourceOperation, getSourceConnection } from '../../db/source/sourceAccounts';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { SourcePayloads } from '../../source/contract';
import { withoutVariationSelector as bare, type ReactionReason } from '../../shared/web/messageReactions';
import { createWhatsappStoreOwnership } from './whatsappWorkOwnership';
import type { WhatsappWorkKind } from './whatsappWork';
import type { WhatsappReactionContext, WhatsappReactionResult, WhatsappReactionWork } from './backfill-protocol';
export type { WhatsappReactionContext, WhatsappReactionResult, WhatsappReactionWork } from './backfill-protocol';

type Payload = SourcePayloads['whatsapp'];

/** The account lane of a reaction work: a write is outbound, the reads are status work. */
export function whatsappReactionLane(action: WhatsappReactionWork['action']): WhatsappWorkKind {
  return action === 'react' ? 'outbound' : 'status';
}

/**
 * The helper's refusal before dispatch, as Brief's reason: the helper store does not hold the target live (or it is
 * itself a reaction) is `target-unavailable`; every other refusal before dispatch is `not-dispatched`.
 */
export function whatsappReactionReason(reason: string | undefined): ReactionReason {
  return reason === 'target-unavailable' ? 'target-unavailable' : 'not-dispatched';
}

/** The helper calls a reaction uses; tests inject them. */
export interface WhatsappReactionHelper {
  executeOperation(request: BriefSendRequest, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
  operationStatus(lookup: WhatsappOperationLookup, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
}

export interface WhatsappReactionWorkerOptions {
  signal: AbortSignal;
  client?: WhatsappReactionHelper;
  now?: () => number;
  /** Whether the pinned helper of this platform has the reaction kind; defaults to wacliSupportsReactions(). */
  supported?: boolean;
}

const UNCHANGED: WhatsappReactionResult = { outcome: 'unchanged', ingested: false };
const UNCONFIRMED: WhatsappReactionResult = { outcome: 'unconfirmed', ingested: false };

export async function runWhatsappReactionWorker(
  db: Db,
  work: WhatsappReactionWork,
  context: WhatsappReactionContext,
  o: WhatsappReactionWorkerOptions,
): Promise<WhatsappReactionResult> {
  const now = o.now ?? Date.now;
  const row = reactionRequest(db, work.requestId);
  if (!row || row.source !== 'whatsapp' || row.account_id !== context.accountId) return UNCHANGED;
  const client: WhatsappReactionHelper =
    o.client ??
    new WacliClient({
      ...fixtureHelperOptions('wacli'),
      binaryPath: context.binaryPath,
      storeDir: context.storeDir,
      ...(context.fixtureEnv ? { fixtureEnv: context.fixtureEnv } : {}),
      ownership: createWhatsappStoreOwnership(),
    });
  const settle = (outcome: Parameters<typeof settleReactionRequest>[2]): void =>
    settleReactionRequest(db, row.id, outcome, now());
  const failed = (reason: ReactionReason, ingested = false): WhatsappReactionResult => {
    settle({ failed: reason });
    return { outcome: 'failed', reason, ingested };
  };
  const unconfirmed = (ingested = false): WhatsappReactionResult => {
    settle('unconfirmed');
    return { outcome: 'unconfirmed', ingested };
  };
  const generation = getSourceConnection(db, row.account_id).generation;
  const sameGeneration = generation === row.generation && generation === context.accountGeneration;
  const store = whatsappStoreFor(db, row.account_id);
  const bound = sameGeneration && store?.store_epoch === context.storeBinding && store.own_jid === context.accountJid;
  // The message as Brief holds it: the chat and the message the request names, and what the source must show.
  const held = heldMessage(db, row);
  const expected = held && { ...held, emoji: row.action === 'add' ? row.emoji : '' };

  if (work.action === 'react') {
    // Only an accepted row is ever sent: a claimed, not-confirmed or settled one is not sent again (D5).
    if (row.state !== 'accepted') return UNCHANGED;
    if (!bound) return failed('not-dispatched');
    if (!(o.supported ?? wacliSupportsReactions())) return failed('reactions-unsupported');
    const target = prepareWhatsappReaction(db, row.record_id);
    if ('refused' in target) return failed(target.refused);
    if (target.accountId !== row.account_id || !expected) return failed('target-unavailable');
    let request: ReturnType<typeof buildBriefReactionRequest>;
    try {
      request = helperRequest(row, target, context);
    } catch {
      return failed('not-dispatched');
    }
    if (!claimReactionRequest(db, row.id, row.generation, now())) return UNCHANGED;
    let outcome: WhatsappHelperOutcome;
    try {
      outcome = await client.executeOperation(request, { signal: o.signal });
    } catch {
      // The helper records the operation in its ledger before it dispatches. No row after the failure: nothing was
      // sent (a refusal before any process, a cut before the helper started, a request the helper refused).
      if (ledgerHolds(context.storeDir, row.id) === false) return failed('not-dispatched');
      // A lost response: the write may have reached WhatsApp. Not confirmed; the ledger is read one time.
      settle('unconfirmed');
      return status(request.requestDigest);
    }
    return observe(outcome, request.requestDigest);
  }

  if (work.action === 'status') {
    // A read of the helper's offline ledger for a request that may have reached WhatsApp; never a write.
    if (row.state !== 'dispatching' && row.state !== 'unconfirmed') return UNCHANGED;
    // A claimed row of an earlier run is not confirmed, also when the account changed since (a new store epoch, a
    // new generation): the user can then dismiss it. A local journal write; it sends nothing.
    if (row.state === 'dispatching') settle('unconfirmed');
    if (!bound) return UNCONFIRMED;
    const target = prepareWhatsappReaction(db, row.record_id);
    let digest: string | null = null;
    if (!('refused' in target))
      try {
        digest = helperRequest(row, target, context).requestDigest;
      } catch {
        /* The ledger answer is matched by its operation ID only. */
      }
    return status(digest);
  }

  // `settle`, after a completed check: the user's own folded reaction in the helper store decides (D4).
  if (row.state !== 'unconfirmed' || !bound) return UNCHANGED;
  const read = readBack();
  if (!read) return UNCONFIRMED;
  if (holdsResult(read)) {
    settle('confirmed');
    return { outcome: 'confirmed', ingested: true };
  }
  return failed('not-confirmed', true);

  /** One `brief operation-status`. An answer that cannot be read leaves the request not confirmed. */
  async function status(digest: string | null): Promise<WhatsappReactionResult> {
    const lookup: WhatsappOperationLookup = {
      protocolVersion: 1,
      operationId: row!.id,
      accountJid: context.accountJid,
      storeBinding: context.storeBinding,
    };
    let outcome: WhatsappHelperOutcome;
    try {
      outcome = await client.operationStatus(lookup, { signal: o.signal });
    } catch {
      return UNCONFIRMED;
    }
    return observe(outcome, digest);
  }

  /** The helper's answer for this request: refused, not confirmed, or acknowledged and read back. */
  function observe(outcome: WhatsappHelperOutcome, digest: string | null): WhatsappReactionResult {
    if (outcome.operationId !== row!.id || (digest !== null && outcome.requestDigest !== digest)) return unconfirmed();
    if (outcome.state === 'failed-before-dispatch') return failed(whatsappReactionReason(outcome.reason));
    if (outcome.state !== 'acknowledged' || !acknowledges(outcome)) return unconfirmed();
    // `stored: false`: WhatsApp has the reaction, the helper store does not. The next completed check settles it.
    if ((outcome.envelope as { stored?: unknown }).stored !== true) return unconfirmed();
    const read = readBack();
    if (read && holdsResult(read)) {
      settle('confirmed');
      return { outcome: 'confirmed', ingested: true };
    }
    return unconfirmed(read !== null);
  }

  /** Whether the acknowledgement names this account, chat, message and emoji. */
  function acknowledges(outcome: WhatsappHelperOutcome): boolean {
    const e = outcome.envelope;
    if (!expected || !e || typeof e !== 'object' || Array.isArray(e)) return false;
    const envelope = e as Record<string, unknown>;
    const reaction = envelope.reaction as Record<string, unknown> | null | undefined;
    return (
      envelope.kind === 'reaction' &&
      envelope.accountJid === context.accountJid &&
      envelope.chatJid === expected.chatJid &&
      envelope.nativeId === outcome.nativeId &&
      !!reaction &&
      typeof reaction === 'object' &&
      reaction.targetMessageId === expected.messageId &&
      reaction.emoji === expected.emoji
    );
  }

  /** Whether the user's own folded reaction is the requested result: the emoji after an add, none after a remove. */
  function holdsResult(payload: Payload): boolean {
    const own = payload.reactions.find((r) => r.self);
    return row!.action === 'add' ? !!own && bare(own.emoji) === bare(row!.emoji) : !own;
  }

  /**
   * The exact message read again from the helper store and stored through SourceIngestion as an import stores it:
   * that write replaces the message's `whatsapp_reactions`. Null when the store, the row or Brief's live record is not
   * there, or the write is refused; nothing is written then.
   */
  function readBack(): Payload | null {
    if (!held || !existsSync(join(context.storeDir, 'wacli.db'))) return null;
    const record = getSourceRecord(db, row!.record_id);
    if (!record || record.state !== 'live') return null;
    let reader: WacliStoreReader;
    try {
      reader = WacliStoreReader.open(context.storeDir);
    } catch {
      return null;
    }
    try {
      const payload = mapWhatsappStoreMessage(reader, held.chatJid, held.messageId, {
        region: context.region,
        ownJid: context.accountJid,
        ownLid: whatsappStoreFor(db, row!.account_id)?.own_lid ?? reader.ownLid(),
      });
      if (!payload || payload.nativeKey !== record.native_key) return null;
      const stream = `whatsapp-reaction:${row!.id}`,
        operation = beginSourceOperation(db, row!.account_id, stream);
      new SourceIngestion(db, { whatsapp: whatsappRepository }, { limits: { records: 1, bytes: 1 << 20 } }).accept(
        {
          contractVersion: 1,
          source: 'whatsapp',
          accountId: row!.account_id,
          streamId: stream,
          ingestionOperationId: operation.ingestion_operation_id!,
          generation: context.accountGeneration,
          batchId: randomUUID(),
          sequence: 0,
          checkpoint: null,
          type: 'batch',
          terminal: true,
          mutations: [{ type: 'upsert', payload }],
        },
        'available',
      );
      return payload;
    } catch (error) {
      // A fixed code only: no JID, message ID or emoji reaches the log.
      console.warn('[whatsapp] reaction read-back not stored:', (error as { code?: string }).code ?? 'error');
      return null;
    } finally {
      reader.close();
    }
  }
}

/**
 * Whether the helper's offline ledger holds the operation: true, false, or null when the ledger cannot be read. The
 * helper process has exited when this runs, so a missing row means the helper never recorded the operation.
 */
function ledgerHolds(storeDir: string, operationId: string): boolean | null {
  let reader: WacliStoreReader;
  try {
    reader = WacliStoreReader.open(storeDir);
  } catch {
    return null;
  }
  try {
    return reader.briefOperation(operationId) !== null;
  } catch {
    return null;
  } finally {
    reader.close();
  }
}

/** The chat and message of the record as Brief stores them, or null. */
function heldMessage(db: Db, row: ReactionRequestRow): { chatJid: string; messageId: string } | null {
  const record = getSourceRecord(db, row.record_id);
  const payload = record ? whatsappRepository.readStored(db, record)?.payload : undefined;
  return payload?.source === 'whatsapp' ? { chatJid: payload.chatKey, messageId: payload.messageId } : null;
}

/** The helper request for a journal row: the emoji for an add, the empty emoji for a remove. */
function helperRequest(
  row: ReactionRequestRow,
  target: { chatJid: string; messageId: string; senderJid: string | null },
  context: WhatsappReactionContext,
): ReturnType<typeof buildBriefReactionRequest> {
  return buildBriefReactionRequest({
    protocolVersion: 1,
    operationId: row.id,
    authorizationId: row.authorization_id,
    accountJid: context.accountJid,
    storeBinding: context.storeBinding,
    targetJid: target.chatJid,
    reaction: {
      messageId: target.messageId,
      senderJid: target.senderJid,
      emoji: row.action === 'add' ? row.emoji : '',
    },
  });
}
