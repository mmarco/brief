/**
 * The Slack reaction work in the backfill worker (add-emoji-reactions-and-picker D3, D5). Main's writer
 * (src/main/sources/slack/reacting.ts) checks the request and hands it here. This file:
 *
 * 1. waits for the account's Slack work queue (`runSlackWork`, kind `send` for a write and `check` for a read), so a
 *    reaction never runs beside acquisition, which could write older `raw_json` after the mirror write;
 * 2. checks the account and the message again, then claims the request (`accepted` to `dispatching`): a request that
 *    is not `accepted`, or whose account generation changed, is never sent;
 * 3. runs `slacrawl brief react` one time in the account's helper turn (`runSlackHelperTurn`);
 * 4. reads the one message from the helper store through the store reader and the source mapper, ingests it through
 *    `SourceIngestion` as source data, and settles the request.
 *
 * A write is never repeated. After uncertainty (a lost answer, or a confirmed write with a stale mirror) only
 * `reaction-status` runs, one time here, and again later on main's request.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../../db';
import { fixtureHelperOptions } from '../devFixturePort.js';
import {
  SlacrawlClient,
  type SlackReactionOutcome,
  type SlackReactionRequest,
  type SlackReactionStatus,
  type SlacrawlSpawnFn,
} from '../../connectors/slack/slacrawl-client';
import { SlackStoreReader, type SlackMessageRow } from '../../connectors/slack/store-reader';
import { mapSlackMessage } from '../../connectors/slack/source-mapper';
import { slackRepository } from '../../db/slack/slack';
import {
  slackReactionAccountRefusal,
  slackReactionTarget,
  slackReactionTargetRefusal,
  type SlackReactionTarget,
} from '../../db/slack/slackReactions';
import {
  claimReactionRequest,
  reactionRequest,
  settleReactionRequest,
  type ReactionRequestRow,
} from '../../db/reactions/reactionRequests';
import { beginSourceOperation, getSourceConnection } from '../../db/source/sourceAccounts';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { ReactionReason } from '../../shared/web/messageReactions';
import { SLACK_SEND_DEADLINE_MS } from '../../shared/web/slackSend';
import { runSlackHelperTurn, runSlackWork } from '../slackWorkQueue';
import type { SlackReactionResult, SlackReactionWork, SlackSourceSpec } from './backfill-protocol';
export type { SlackReactionResult, SlackReactionWork } from './backfill-protocol';

/**
 * Slack's refusals of a reaction and Brief's reasons for them. Every other Slack code, and every helper or Brief code
 * before dispatch (kebab-case), is `not-dispatched`, except a lost session and a helper without the commands.
 */
const REASONS: Readonly<Record<string, ReactionReason>> = {
  too_many_reactions: 'reaction-limit',
  too_many_emoji: 'reaction-limit',
  invalid_name: 'unknown-emoji',
  message_not_found: 'target-unavailable',
  channel_not_found: 'target-unavailable',
  is_archived: 'archived',
  not_in_channel: 'not-member',
  not_reactable: 'target-unavailable',
  ratelimited: 'rate-limited',
  'invalid-auth': 'account-unavailable',
  'reactions-unsupported': 'reactions-unsupported',
};
export function slackReactionReason(code: string): ReactionReason {
  return Object.hasOwn(REASONS, code) ? REASONS[code]! : 'not-dispatched';
}

interface Options {
  signal: AbortSignal;
  spawnFn?: SlacrawlSpawnFn;
  /** Tests inject the helper client. */
  client?: Pick<SlacrawlClient, 'react' | 'reactionStatus'>;
  now?: () => number;
}

const UNCHANGED: SlackReactionResult = { outcome: 'unchanged', ingested: false };

export async function runSlackReactionWorker(
  db: Db,
  work: SlackReactionWork,
  spec: SlackSourceSpec,
  o: Options,
): Promise<SlackReactionResult> {
  const now = o.now ?? Date.now;
  const first = reactionRequest(db, work.requestId);
  if (!first || first.source !== 'slack' || first.account_id !== spec.sourceAccount.id) return UNCHANGED;
  const accountId = first.account_id;
  return runSlackWork(accountId, work.action === 'react' ? 'send' : 'check', o.signal, async () => {
    o.signal.throwIfAborted();
    const row = reactionRequest(db, work.requestId);
    if (!row) return UNCHANGED;
    const client =
      o.client ??
      new SlacrawlClient({
        ...fixtureHelperOptions('slacrawl'),
        ...(o.spawnFn ? { spawnFn: o.spawnFn } : {}),
        binaryPath: spec.binaryPath,
        storeDir: spec.storeDir,
        session: spec.session,
        ...(spec.proxy ? { proxy: spec.proxy } : {}),
        ...(spec.fixtureEnv ? { fixtureEnv: spec.fixtureEnv } : {}),
      });
    const settle = (outcome: Parameters<typeof settleReactionRequest>[2]) =>
      settleReactionRequest(db, row.id, outcome, now());
    const failed = (reason: ReactionReason, ingested = false): SlackReactionResult => {
      settle({ failed: reason });
      return { outcome: 'failed', reason, ingested };
    };
    const target = slackReactionTarget(db, row.record_id);
    const connection = getSourceConnection(db, accountId);
    const sameGeneration =
      connection.generation === row.generation && connection.generation === spec.sourceAccount.generation;

    if (work.action === 'react') {
      // Only an accepted row is ever sent: a claimed, uncertain or settled one is not sent again (D5).
      if (row.state !== 'accepted') return UNCHANGED;
      const refusal = !sameGeneration
        ? 'not-dispatched'
        : (slackReactionAccountRefusal(db, accountId, now()) ?? slackReactionTargetRefusal(target));
      if (refusal || !target) return failed(refusal ?? 'target-unavailable');
      if (!claimReactionRequest(db, row.id, connection.generation, now())) return UNCHANGED;
      let outcome: SlackReactionOutcome;
      let started = false;
      try {
        const signal = AbortSignal.any([o.signal, AbortSignal.timeout(SLACK_SEND_DEADLINE_MS)]);
        outcome = await runSlackHelperTurn(accountId, signal, () => {
          started = true;
          return client.react(request(row, target), { signal });
        });
      } catch {
        // Cut while it waited for the helper turn: nothing was sent. Cut after it started: the write may have
        // reached Slack.
        outcome = started ? { state: 'uncertain' } : { state: 'rejected', code: 'not-started' };
      }
      if (outcome.state === 'rejected') return failed(slackReactionReason(outcome.code));
      if (outcome.state === 'confirmed' && outcome.mirror === 'absent') {
        // The helper store holds no row for the message: Slack confirmed the write, and there is nothing to read.
        settle('confirmed');
        return { outcome: 'confirmed', ingested: false };
      }
      if (outcome.state === 'confirmed' && outcome.mirror === 'fresh') {
        const stored = ingestMessage(db, spec, row, target);
        // Confirmed only once Brief holds the source's data for it; a record Brief no longer holds keeps no mark.
        if (stored === 'not-stored') {
          settle('unconfirmed');
          return { outcome: 'unconfirmed', ingested: false };
        }
        settle('confirmed');
        return { outcome: 'confirmed', ingested: stored !== 'no-record' };
      }
      // A lost answer, or a write whose read-back failed: not confirmed until a read of Slack settles it.
      settle('unconfirmed');
      return readBack(row, target, outcome.state === 'confirmed');
    }

    // A status read: for a request that may have reached Slack, never a write.
    if (row.state !== 'dispatching' && row.state !== 'unconfirmed') return UNCHANGED;
    if (!sameGeneration || !target) return UNCHANGED;
    if (row.state === 'dispatching') settle('unconfirmed');
    return readBack(row, target, false);

    /**
     * One `reaction-status`. `written`: Slack confirmed the write, so a fresh read confirms it; else the read decides:
     * confirmed when Slack holds the requested result, failed when it does not. A read that cannot run, a message the
     * helper store does not hold, or a read Brief cannot store leaves the request not confirmed; main reads again after
     * later work. A record Brief no longer holds deletes the request: there is nothing left to show it on.
     */
    async function readBack(
      current: ReactionRequestRow,
      held: SlackReactionTarget,
      written: boolean,
    ): Promise<SlackReactionResult> {
      let status: SlackReactionStatus;
      try {
        const signal = AbortSignal.any([o.signal, AbortSignal.timeout(SLACK_SEND_DEADLINE_MS)]);
        status = await runSlackHelperTurn(accountId, signal, () =>
          client.reactionStatus(request(current, held), { signal }),
        );
      } catch {
        status = { state: 'unavailable' };
      }
      if (status.state === 'unavailable') return { outcome: 'unconfirmed', ingested: false };
      if (status.mirror === 'absent') {
        if (!written) return { outcome: 'unconfirmed', ingested: false };
        settle('confirmed');
        return { outcome: 'confirmed', ingested: false };
      }
      const stored = ingestMessage(db, spec, current, held);
      if (stored === 'not-stored') return { outcome: 'unconfirmed', ingested: false };
      if (stored === 'no-record') {
        settle('confirmed');
        return { outcome: 'confirmed', ingested: false };
      }
      if (written || holdsResult(stored, current, held.selfId)) {
        settle('confirmed');
        return { outcome: 'confirmed', ingested: true };
      }
      return failed('not-confirmed', true);
    }
  });
}

/** The helper's request for a journal row: the name exactly as the journal holds it (a stored chip's name too). */
function request(row: ReactionRequestRow, target: SlackReactionTarget): SlackReactionRequest {
  return {
    teamId: target.teamId,
    selfId: target.selfId,
    conversationId: target.conversationId,
    messageTs: target.ts,
    name: row.emoji,
    action: row.action,
    requestId: row.id,
    authorizationId: row.authorization_id,
  };
}

/** Whether Slack's reactions of the message hold the requested result: the own reaction present after an add. */
function holdsResult(native: SlackMessageRow, row: ReactionRequestRow, selfId: string): boolean {
  let list: unknown;
  try {
    list = native.reactions ? JSON.parse(native.reactions) : [];
  } catch {
    return false;
  }
  const own =
    Array.isArray(list) &&
    list.some(
      (r: unknown) =>
        !!r &&
        typeof r === 'object' &&
        (r as { name?: unknown }).name === row.emoji &&
        Array.isArray((r as { users?: unknown }).users) &&
        ((r as { users: unknown[] }).users as unknown[]).includes(selfId),
    );
  return row.action === 'add' ? own : !own;
}

/**
 * The one message read again from the helper store through the store reader and the source mapper, and stored
 * through SourceIngestion as an import stores it: that write replaces `reactions_json`. Returns the store row that
 * was stored; `no-record` when Brief no longer holds a live Slack message record for it; `not-stored` when the store,
 * its row or a matching mapping is not there. Nothing is written in either case.
 */
function ingestMessage(
  db: Db,
  spec: SlackSourceSpec,
  row: ReactionRequestRow,
  target: SlackReactionTarget,
): SlackMessageRow | 'no-record' | 'not-stored' {
  const record = getSourceRecord(db, row.record_id);
  const held = record?.state === 'live' ? slackRepository.readStored(db, record)?.payload : undefined;
  if (!record || held?.source !== 'slack' || held.type !== 'message') return 'no-record';
  if (!existsSync(join(spec.storeDir, 'slacrawl.db'))) return 'not-stored';
  const reader = SlackStoreReader.open(spec.storeDir);
  try {
    const native = reader.chatMentionMessage(target.conversationId, target.ts, target.selfId);
    if (!native) return 'not-stored';
    const name = (id: string): string | null => {
      const u = reader.user(id);
      return u?.display_name ?? u?.real_name ?? u?.name ?? null;
    };
    const payload = mapSlackMessage(native, {
      teamId: target.teamId,
      selfId: target.selfId,
      conversationId: target.conversationId,
      conversationKind: held.conversation.kind,
      conversationName: held.conversation.name,
      members: held.conversation.members.map((m) => m.userId),
      userName: name,
      isBot: (id) => id.startsWith('B') || reader.user(id)?.is_bot === 1 || reader.user(id)?.is_app === 1,
      channelName: (id) => reader.conversation(id)?.name ?? null,
      files: reader.files(target.conversationId, target.ts),
    });
    if (!payload || payload.nativeKey !== record.native_key) return 'not-stored';
    const stream = `slack-reaction:${row.id}`,
      operation = beginSourceOperation(db, row.account_id, stream);
    new SourceIngestion(db, { slack: slackRepository }, { limits: { records: 1, bytes: 1 << 20 } }).accept(
      {
        contractVersion: 1,
        source: 'slack',
        accountId: row.account_id,
        streamId: stream,
        ingestionOperationId: operation.ingestion_operation_id!,
        generation: spec.sourceAccount.generation,
        batchId: randomUUID(),
        sequence: 0,
        checkpoint: null,
        type: 'batch',
        terminal: true,
        mutations: [{ type: 'upsert', payload }],
      },
      'available',
    );
    return native;
  } finally {
    reader.close();
  }
}
