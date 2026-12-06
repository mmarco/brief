import { fixtureHelperOptions } from '../devFixturePort.js';
import type { Db } from '../../db';
import { SlacrawlClient } from '../../connectors/slack/slacrawl-client';
import { SlackStoreReader } from '../../connectors/slack/store-reader';
import {
  claimSlackSend,
  getSlackSendAttempt,
  recoverSlackSendAttempt,
  settleSlackSend,
  slackSendDispatchedAt,
  retainSlackSendProviderMessage,
  slackSendProviderMessage,
  slackSendAttemptForClient,
} from '../../db/slack/slackSendAttempts';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import type { SlackSendAttempt } from '../../shared/web/slackSend';
import { SLACK_SEND_DEADLINE_MS } from '../../shared/web/slackSend';
import type { SlackSourceSpec, SlackSendWork } from './backfill-protocol';
export type { SlackSendWork } from './backfill-protocol';
import { runSlackWork, runSlackHelperTurn } from '../slackWorkQueue';
import { publishSlackSend, verifiedSlackSendMessage } from './slackSendPublication';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type SlackSendWorkerContext = SlackSourceSpec;
export interface SlackSendMirrorContext {
  accountId: string;
  storeDir: string;
}
export async function mirrorSlackSendReceipts(db: Db, context: SlackSendMirrorContext): Promise<number> {
  if (!existsSync(join(context.storeDir, 'slacrawl.db'))) return 0;
  const reader = SlackStoreReader.open(context.storeDir);
  let cursor: string | null = null,
    mirrored = 0;
  try {
    do {
      const page = reader.sendReceipts(cursor, 50);
      for (const held of page) {
        const owner = slackSendAttemptForClient(db, context.accountId, held.receipt.clientMessageId);
        if (owner) {
          settleSlackSend(db, owner, { state: 'acknowledged', receipt: held.receipt }, Date.now());
          retainSlackSendProviderMessage(db, owner, held.rawMessage);
          mirrored++;
        }
      }
      cursor = page.length === 50 ? page.at(-1)!.receipt.clientMessageId : null;
      await new Promise<void>((resolve) => setImmediate(resolve));
    } while (cursor);
    return mirrored;
  } finally {
    reader.close();
  }
}
interface Options {
  spawnFn?: import('../../connectors/slack/slacrawl-client').SlacrawlSpawnFn;
  changed?: (state: import('../../shared/web/slackSend').SlackSendState) => void;
  signal: AbortSignal;
  client?: Pick<SlacrawlClient, 'sendText' | 'sendStatus'>;
  publish?: (db: Db, attempt: SlackSendAttempt, spec: SlackSourceSpec, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}
export async function runSlackSendWorker(
  db: Db,
  work: SlackSendWork,
  spec: SlackSourceSpec,
  o: Options,
): Promise<SlackSendAttempt> {
  const now = o.now ?? Date.now;
  const initial = getSlackSendAttempt(db, work.attemptId);
  if (!initial || initial.accountId !== spec.sourceAccount.id) throw new Error('slack-send-account-mismatch');
  return runSlackWork(initial.accountId, work.action === 'execute' ? 'send' : 'check', o.signal, async () => {
    o.signal.throwIfAborted();
    const connection = getSourceConnection(db, initial.accountId);
    if (!connection.enabled || connection.phase !== 'idle' || connection.generation !== spec.sourceAccount.generation)
      throw new Error('slack-send-disconnected');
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
    let attempt = getSlackSendAttempt(db, initial.id)!;
    if (work.action === 'execute') {
      if (!work.authorizationId) throw new Error('slack-send-authorization-required');
      const execution = claimSlackSend(db, attempt.id, work.authorizationId, now());
      o.changed?.('dispatching');
      try {
        const signal = AbortSignal.any([o.signal, AbortSignal.timeout(SLACK_SEND_DEADLINE_MS)]);
        const outcome = await runSlackHelperTurn(attempt.accountId, signal, () =>
          client.sendText(execution, { signal }),
        );
        attempt = settleSlackSend(db, attempt.id, outcome, now());
      } catch {
        attempt = settleSlackSend(db, attempt.id, { state: 'uncertain', code: 'slack-send-response-lost' }, now());
      }
    } else {
      if (work.action === 'recover') recoverSlackSendAttempt(db, attempt.id, work.recoveryCutoff ?? 0, now());
      attempt = getSlackSendAttempt(db, attempt.id)!;
      // Local ledger recovery has no network side effect and never obtains a dispatch authorization.
      if (!o.client) {
        const reader = SlackStoreReader.open(spec.storeDir);
        try {
          const held = reader.sendReceipt(attempt.clientMessageId);
          if (held) attempt = settleSlackSend(db, attempt.id, { state: 'acknowledged', receipt: held.receipt }, now());
        } finally {
          reader.close();
        }
      }
      if ((work.action === 'check' || work.networkCheck === true) && attempt.state === 'uncertain') {
        const signal = AbortSignal.any([o.signal, AbortSignal.timeout(SLACK_SEND_DEADLINE_MS)]);
        const result = await runSlackHelperTurn(attempt.accountId, signal, () =>
          client.sendStatus(
            {
              teamId: attempt.teamId,
              selfId: attempt.selfId,
              conversationId: attempt.nativeConversationId,
              threadTs: attempt.parentId,
              clientMessageId: attempt.clientMessageId,
              ts: attempt.receipt?.ts ?? null,
              dispatchedAt: slackSendDispatchedAt(db, attempt.id) ?? attempt.createdAt,
            },
            { signal },
          ),
        );
        if (result.state === 'confirmed')
          attempt = settleSlackSend(db, attempt.id, { state: 'acknowledged', receipt: result.receipt }, now());
      }
    }
    if (attempt.state === 'acknowledged' && !attempt.published && !o.client) {
      const mirror = () => {
        const reader = SlackStoreReader.open(spec.storeDir);
        try {
          const held = reader.sendReceipt(attempt.clientMessageId);
          if (held) retainSlackSendProviderMessage(db, attempt.id, held.rawMessage);
        } finally {
          reader.close();
        }
      };
      try {
        mirror();
      } catch {
        /* A durable acknowledgement remains Sent when local storage is unavailable. */
      }
      if (
        attempt.receipt &&
        !verifiedSlackSendMessage(slackSendProviderMessage(db, attempt.id), attempt.receipt) &&
        (work.action === 'execute' || work.action === 'check' || work.networkCheck === true)
      ) {
        try {
          const signal = AbortSignal.any([o.signal, AbortSignal.timeout(SLACK_SEND_DEADLINE_MS)]);
          const result = await runSlackHelperTurn(attempt.accountId, signal, () =>
            client.sendStatus(
              {
                teamId: attempt.teamId,
                selfId: attempt.selfId,
                conversationId: attempt.nativeConversationId,
                threadTs: attempt.parentId,
                clientMessageId: attempt.clientMessageId,
                ts: attempt.receipt!.ts,
                dispatchedAt: slackSendDispatchedAt(db, attempt.id) ?? attempt.createdAt,
                hydrate: true,
              },
              { signal },
            ),
          );
          if (result.state === 'confirmed') {
            attempt = settleSlackSend(db, attempt.id, { state: 'acknowledged', receipt: result.receipt }, now());
            mirror();
          }
        } catch {
          /* Bounded read failure leaves synchronization pending. */
        }
      }
    }
    if (attempt.state === 'acknowledged' && !attempt.published) {
      try {
        await (o.publish ?? publishSlackSend)(db, attempt, spec, o.signal);
      } catch {
        /* Receipt stays durable; next recovery may publish. */
      }
    }
    return getSlackSendAttempt(db, attempt.id)!;
  });
}
