/**
 * The WhatsApp reaction work in the backfill worker (add-emoji-reactions-and-picker D4, D5; add-browser-session-sources
 * task 9.5). Main's writer (src/main/sources/whatsapp/reacting.ts) checks the request and hands it to
 * BackfillClient.whatsappReact, which runs this work in the account's WhatsApp lane: `outbound` for `react`, `status`
 * for the reads. So a reaction waits for a running check and never runs beside one. The work runs in the account's
 * WhatsApp Web page under its lease. This file:
 *
 * 1. reads the journal row again, checks the account binding and the target, then claims the row (`accepted` to
 *    `dispatching`): a row that is not `accepted`, or whose account generation changed, is never sent;
 * 2. reacts in the page one time: the journal `id` is the request's `operationId`, the journal `authorization_id` is
 *    its `authorizationId`, and the protocol digest is computed here over the canonical request (the journal's
 *    `request_digest` is Brief's own binding digest);
 * 3. on an acknowledgement, reads the exact message again from the page, maps it with its folded reactions (as a
 *    check maps it, whatever the backfill window) and ingests it through SourceIngestion as source data, then settles
 *    the journal.
 *
 * A write is never repeated. After a lost response only one status read runs. After that, only the next completed
 * check of the account settles a not-confirmed request (`settle`), by the user's own folded reaction.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index';
import {
  buildBriefReactionRequest,
  type BriefSendRequest,
  type WhatsappHelperOutcome,
  type WhatsappOperationLookup,
} from '../../connectors/whatsapp/send-protocol';
import { mapWhatsappStoreMessage } from '../../connectors/whatsapp/source-connector';
import { createWhatsappBrowserPort, type WhatsappBrowserPort } from '../../connectors/whatsapp/browser/port';
import { forgetHeldWhatsappChat } from '../../connectors/whatsapp/browser/client';
import type { Page } from '../../shared/node/browser-session/attach';
import { createPacer, PACING } from '../../shared/node/browser-session/pacing';
import { systemClock } from '../../shared/node/browser-session/clock';
import { withWorkerAccountPage } from './browserLeaseClient';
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
import type { WhatsappWorkKind } from './whatsappWork';
import type { WhatsappReactionContext, WhatsappReactionResult, WhatsappReactionWork } from './backfill-protocol';
export type { WhatsappReactionContext, WhatsappReactionResult, WhatsappReactionWork } from './backfill-protocol';

type Payload = SourcePayloads['whatsapp'];

/** The account lane of a reaction work: a write is outbound, the reads are status work. */
export function whatsappReactionLane(action: WhatsappReactionWork['action']): WhatsappWorkKind {
  return action === 'react' ? 'outbound' : 'status';
}

/**
 * The page's refusal before dispatch, as Brief's reason: the page does not show the target live (or it is itself a
 * reaction) is `target-unavailable`; every other refusal before dispatch is `not-dispatched`.
 */
export function whatsappReactionReason(reason: string | undefined): ReactionReason {
  return reason === 'target-unavailable' ? 'target-unavailable' : 'not-dispatched';
}

/** The page calls a reaction uses. */
export interface WhatsappReactionHelper {
  executeOperation(request: BriefSendRequest, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
  operationStatus(lookup: WhatsappOperationLookup, opts?: { signal?: AbortSignal }): Promise<WhatsappHelperOutcome>;
}

export interface WhatsappReactionWorkerOptions {
  signal: AbortSignal;
  /** The account's lease port and attach (D1); tests inject them. */
  lease?: Parameters<typeof withWorkerAccountPage>[3];
  /** The port for the leased page; tests inject one. */
  browserPort?: (page: Page) => WhatsappReactionPagePort;
  now?: () => number;
}

const UNCHANGED: WhatsappReactionResult = { outcome: 'unchanged', ingested: false };
const UNCONFIRMED: WhatsappReactionResult = { outcome: 'unconfirmed', ingested: false };

/** What the reaction work uses of the page port: the writes, and the page's reads for the read-back. */
export type WhatsappReactionPagePort = WhatsappReactionHelper & Pick<WhatsappBrowserPort, 'held' | 'refresh'>;

export async function runWhatsappReactionWorker(
  db: Db,
  work: WhatsappReactionWork,
  context: WhatsappReactionContext,
  o: WhatsappReactionWorkerOptions,
): Promise<WhatsappReactionResult> {
  // The account's page under its lease, the page's reads as the read-back (add-browser-session-sources task 9.5). A
  // lease is granted only for a connected account, so a Disconnect fences waiting work.
  const browser = context.browser;
  if (!browser) throw new Error('whatsapp-react-browser-unavailable');
  return withWorkerAccountPage(
    { ...browser, feature: 'whatsapp.reaction' },
    (page) => {
      const port =
        o.browserPort?.(page) ??
        createWhatsappBrowserPort(page, {
          origins: browser.origins,
          pacer: createPacer({ ...PACING.whatsapp, clock: systemClock }),
          signal: o.signal,
          ownJid: context.accountJid,
        });
      return reactionWork(db, work, context, o, port);
    },
    o.signal,
    o.lease ?? {},
  );
}

async function reactionWork(
  db: Db,
  work: WhatsappReactionWork,
  context: WhatsappReactionContext,
  o: WhatsappReactionWorkerOptions,
  port: WhatsappReactionPagePort,
): Promise<WhatsappReactionResult> {
  const now = o.now ?? Date.now;
  const row = reactionRequest(db, work.requestId);
  if (!row || row.source !== 'whatsapp' || row.account_id !== context.accountId) return UNCHANGED;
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
  const bound = sameGeneration && store?.epoch === context.storeBinding && store.own_jid === context.accountJid;
  // The message as Brief holds it: the chat and the message the request names, and what the source must show.
  const held = heldMessage(db, row);
  const expected = held && { ...held, emoji: row.action === 'add' ? row.emoji : '' };

  if (work.action === 'react') {
    // Only an accepted row is ever sent: a claimed, not-confirmed or settled one is not sent again (D5).
    if (row.state !== 'accepted') return UNCHANGED;
    if (!bound) return failed('not-dispatched');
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
      outcome = await port.executeOperation(request, { signal: o.signal });
    } catch {
      // A lost response: the write may have reached WhatsApp. Not confirmed; the page is read one time.
      settle('unconfirmed');
      return status(request.requestDigest);
    } finally {
      // The page's chat changed: a check's read of it from before the write must not be imported again.
      forgetHeldWhatsappChat(row.account_id, expected.chatJid);
    }
    return observe(outcome, request.requestDigest);
  }

  if (work.action === 'status') {
    // A read of the page for a request that may have reached WhatsApp; never a write.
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
        /* The status answer is matched by its operation ID only. */
      }
    return status(digest);
  }

  // `settle`, after a completed check: the user's own folded reaction in the page decides (D4).
  if (row.state !== 'unconfirmed' || !bound) return UNCHANGED;
  // The message is read in the page first: a read, nothing is sent.
  if (held) await port.refresh(held.chatJid);
  const read = readBack();
  if (!read) return UNCONFIRMED;
  if (holdsResult(read)) {
    settle('confirmed');
    return { outcome: 'confirmed', ingested: true };
  }
  return failed('not-confirmed', true);

  /** One status read. An answer that cannot be read leaves the request not confirmed. */
  async function status(digest: string | null): Promise<WhatsappReactionResult> {
    const lookup: WhatsappOperationLookup = {
      protocolVersion: 1,
      operationId: row!.id,
      accountJid: context.accountJid,
      storeBinding: context.storeBinding,
    };
    let outcome: WhatsappHelperOutcome;
    try {
      outcome = await port.operationStatus(lookup, { signal: o.signal });
    } catch {
      return UNCONFIRMED;
    }
    return observe(outcome, digest);
  }

  /** The page's answer for this request: refused, not confirmed, or acknowledged and read back. */
  function observe(outcome: WhatsappHelperOutcome, digest: string | null): WhatsappReactionResult {
    if (outcome.operationId !== row!.id || (digest !== null && outcome.requestDigest !== digest)) return unconfirmed();
    if (outcome.state === 'failed-before-dispatch') return failed(whatsappReactionReason(outcome.reason));
    if (outcome.state !== 'acknowledged' || !acknowledges(outcome)) return unconfirmed();
    // `stored: false`: WhatsApp has the reaction, the page did not show it yet. The next completed check settles it.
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
   * The exact message read again from the page and stored through SourceIngestion as an import stores it: that write
   * replaces the message's `whatsapp_reactions`. Null when the message, the row or Brief's live record is not there,
   * or the write is refused; nothing is written then.
   */
  function readBack(): Payload | null {
    if (!held) return null;
    const record = getSourceRecord(db, row!.record_id);
    if (!record || record.state !== 'live') return null;
    try {
      const payload = mapWhatsappStoreMessage(port.held, held.chatJid, held.messageId, {
        region: context.region,
        ownJid: context.accountJid,
        ownLid: whatsappStoreFor(db, row!.account_id)?.own_lid ?? null,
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
    }
  }
}

/** The chat and message of the record as Brief stores them, or null. */
function heldMessage(db: Db, row: ReactionRequestRow): { chatJid: string; messageId: string } | null {
  const record = getSourceRecord(db, row.record_id);
  const payload = record ? whatsappRepository.readStored(db, record)?.payload : undefined;
  return payload?.source === 'whatsapp' ? { chatJid: payload.chatKey, messageId: payload.messageId } : null;
}

/** The request for a journal row: the emoji for an add, the empty emoji for a remove. */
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
