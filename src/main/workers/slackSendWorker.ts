import type { Db } from '../../db';
import type { SlackWriteClient } from '../../connectors/slack/write-client';
import {
  claimSlackSend,
  getSlackSendAttempt,
  recoverSlackSendAttempt,
  settleSlackSend,
  slackSendDispatchedAt,
  retainSlackSendProviderMessage,
  slackSendProviderMessage,
} from '../../db/slack/slackSendAttempts';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import type { SlackSendAttempt } from '../../shared/web/slackSend';
import { SLACK_SEND_DEADLINE_MS } from '../../shared/web/slackSend';
import type { SlackSourceSpec, SlackSendWork } from './backfill-protocol';
export type { SlackSendWork } from './backfill-protocol';
import { runSlackWork, runSlackHelperTurn } from '../slackWorkQueue';
import { publishSlackSend, verifiedSlackSendMessage } from './slackSendPublication';
import type { Page } from '../../shared/node/browser-session/attach';
import { createPacer, PACING } from '../../shared/node/browser-session/pacing';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createSlackBrowserWriteClient } from '../../connectors/slack/browser/writeClient';
import { heldSlackWorkspace } from '../../connectors/slack/browser/workspaceSource';
import { slackAccount } from '../../db/slack/slackAccounts';
import { withWorkerAccountPage } from './browserLeaseClient';

export type SlackSendWorkerContext = SlackSourceSpec;
interface Options {
  changed?: (state: import('../../shared/web/slackSend').SlackSendState) => void;
  signal: AbortSignal;
  /** The write seam (D14): the browser write client in the workspace's leased page by default; tests inject a fake. */
  client?: Pick<SlackWriteClient, 'sendText' | 'sendStatus'>;
  publish?: (db: Db, attempt: SlackSendAttempt, spec: SlackSourceSpec, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  /** The lease port and attach (D1); tests inject them. */
  lease?: Parameters<typeof withWorkerAccountPage>[3];
  /** The write client for the leased page; tests inject one. */
  browserClient?: (page: Page) => SlackBrowserSendClient;
}

/** The browser write client as the send worker uses it: the seam, and the provider's own message of a confirmed send. */
type SlackBrowserSendClient = Pick<SlackWriteClient, 'sendText' | 'sendStatus'> & {
  providerMessage(clientMessageId: string): unknown;
};

/** The browser write client in the account's leased page (D1, D6), with the worker's held workspace. */
function browserSendClient(db: Db, spec: SlackSourceSpec, page: Page, signal: AbortSignal): SlackBrowserSendClient {
  const row = slackAccount(db, spec.sourceAccount.id);
  if (!row) throw new Error('slack-send-disconnected');
  return createSlackBrowserWriteClient(page, {
    origins: spec.browser.origins,
    pacer: createPacer({ ...PACING.slack, clock: systemClock }),
    signal,
    team: row.team_id,
    user: row.user_id,
    held: heldSlackWorkspace(spec.sourceAccount.id, spec.sourceAccount.generation),
  });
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
  const first = initial;
  return runSlackWork(initial.accountId, work.action === 'execute' ? 'send' : 'check', o.signal, async () => {
    o.signal.throwIfAborted();
    if (o.client) return sendWork(o.client);
    // The workspace's page under its lease (add-browser-session-sources task 8.6). A lease is granted only for a
    // connected account, so a Disconnect fences the waiting work before any claim.
    return withWorkerAccountPage(
      { ...spec.browser, feature: 'slack.send' },
      (page) => sendWork(o.browserClient?.(page) ?? browserSendClient(db, spec, page, o.signal)),
      o.signal,
      o.lease ?? {},
    );
  });

  /** The send work with its client: the browser write client, or an injected one. */
  async function sendWork(
    client: Pick<SlackWriteClient, 'sendText' | 'sendStatus'> & { providerMessage?(clientMessageId: string): unknown },
  ): Promise<SlackSendAttempt> {
    const connection = getSourceConnection(db, first.accountId);
    if (!connection.enabled || connection.phase !== 'idle' || connection.generation !== spec.sourceAccount.generation)
      throw new Error('slack-send-disconnected');
    let attempt = getSlackSendAttempt(db, first.id)!;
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
    if (attempt.state === 'acknowledged' && !attempt.published && client.providerMessage) {
      // The write client keeps the provider's own message of the confirmed send in memory.
      const mirror = () => {
        const raw = client.providerMessage?.(attempt.clientMessageId) ?? null;
        if (raw !== null) retainSlackSendProviderMessage(db, attempt.id, raw);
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
  }
}
