/**
 * The Slack browser write client (add-browser-session-sources D1, D6, D14): the write seam (`SlackWriteClient`) with
 * the reviewed Slack write methods in the workspace's signed-in page, in the backfill worker under the workspace's
 * page lease. Only explicit user actions reach it: a text send to an existing conversation and the user's own
 * reaction on one message.
 *
 * Each write goes through `runWriteStep` with a `conversation` target: Brief reads the conversation back from Slack
 * (`conversations.info`) and refuses a different conversation, an archived one or one the user cannot post in before
 * any dispatch. The write is sent once (`postOnce`): never again after a throttle, a server failure or a lost answer.
 * Slack's refusal and a rate limit are definite non-dispatch (`rejected`). Anything else after the dispatch began is
 * `uncertain`, and only Slack's state confirms a write: the message in the conversation's history or thread, or the
 * user's own reaction in the message's reactions.
 *
 * Fixture design, confirmed by tasks 15.x: `conversations.info`, `chat.postMessage` with `client_msg_id`,
 * `reactions.add`, `reactions.remove` and `reactions.get` as Slack's public web API documents them.
 */
import type { z } from 'zod';
import type { Page } from '../../../shared/node/browser-session/attach';
import type { Clock } from '../../../shared/node/browser-session/clock';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseShape } from '../../../shared/node/browser-session/shape';
import { runWriteStep, type WriteStepOutcome } from '../../../shared/node/browser-session/writeStep';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { SlackSendReceipt } from '../../../shared/web/slackSend';
import { SlackHeldWorkspace } from '../held-workspace';
import { SlackError } from '../errors';
import type { SlackReactionRequest, SlackWriteClient } from '../write-client';
import {
  createSlackAppSession,
  SLACK_API_PATH,
  SLACK_CLIENT_PAGE,
  SlackApiRefusedError,
  SlackWriteRateLimitedError,
} from './app';
import {
  slackConversationInfoShape,
  slackHistoryShape,
  slackPostShape,
  slackReactionsGetShape,
  type SlackMessageJson,
} from './shapes';
import { slackMessageRow } from './workspaceSource';

/**
 * The reviewed methods of the write client: verify the session, read the conversation back, post one text message,
 * add or remove the user's own reaction, and the bounded exact-identity reads that confirm a write.
 */
export const SLACK_WRITE_METHODS = Object.freeze([
  'auth.test',
  'conversations.info',
  'chat.postMessage',
  'conversations.history',
  'conversations.replies',
  'reactions.add',
  'reactions.remove',
  'reactions.get',
] as const);

const WRITE_METHODS: ReadonlySet<string> = new Set(SLACK_WRITE_METHODS);

export function isSlackWriteCall(method: string, pathWithQuery: string): boolean {
  if (method === 'GET') return SLACK_CLIENT_PAGE.test(pathWithQuery);
  const api = SLACK_API_PATH.exec(pathWithQuery);
  return method === 'POST' && !!api && WRITE_METHODS.has(api[1]!);
}

export function assertSlackWriteCall(method: string, pathWithQuery: string): void {
  if (!isSlackWriteCall(method, pathWithQuery)) throw new SlackError('slack-command-refused');
}

/** How long a write waits for Slack's state to show it. */
export const SLACK_WRITE_CONFIRM_MS = 15_000;
/** A delivery check without a timestamp reads this many messages from the dispatch time on, newest first. */
const DELIVERY_SCAN = '100';

export interface SlackBrowserWriteOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  team: string;
  user: string;
  /** The account's browser state: a write runs only while it is `connected`. */
  sessionState?: () => BrowserAccountState;
  /** What this worker holds of the workspace: confirmed messages go there, for the read-back import. */
  held?: SlackHeldWorkspace;
  clock?: Clock;
  confirmTimeoutMs?: number;
  observeTimeoutMs?: number;
  /** The time limit of 1 call in the page. Default `IN_PAGE_CALL_TIMEOUT_MS` (60 s). A write past it is uncertain. */
  callTimeoutMs?: number;
  /**
   * A more narrow check of the conversation that Slack reads back before each write. False stops the write before
   * dispatch as a conversation mismatch. The real-account check uses it to allow only the DM with Slackbot.
   */
  acceptConversation?: (channel: SlackConversationInfo) => boolean;
}

export type SlackConversationInfo = z.infer<typeof slackConversationInfoShape>['channel'];

const ID = /^[A-Z0-9]{2,40}$/;
const TS = /^\d{1,12}\.\d{1,6}$/;
const REACTION_NAME = /^[\p{L}\p{M}\p{N}_+\-'.]{1,100}(?:::skin-tone-[2-6])?$/u;

/** The code of a write that the read-back stopped before any dispatch. */
const NOT_SENT: Record<Extract<WriteStepOutcome, { kind: 'not-sent' }>['reason'], string> = {
  'sign-in-needed': 'invalid-auth',
  mismatch: 'browser-conversation-mismatch',
  'extra-recipient': 'browser-conversation-mismatch',
  uncommitted: 'browser-conversation-mismatch',
  'send-disabled': 'browser-send-disabled',
  'needs-update': 'browser-needs-update',
};

/** A code for a failure before any dispatch: Slack's own code, or a fixed label. */
function codeOf(error: unknown): string {
  if (error instanceof SlackApiRefusedError) return error.slackCode;
  if (error instanceof BrowserSignInNeededError) return 'invalid-auth';
  if (error instanceof BrowserNeedsUpdateError) return 'browser-needs-update';
  if (error instanceof SlackError) return error.code;
  return 'not-started';
}

export function createSlackBrowserWriteClient(
  page: Page,
  o: SlackBrowserWriteOptions,
): SlackWriteClient & { providerMessage(clientMessageId: string): unknown } {
  const held = o.held ?? new SlackHeldWorkspace();
  const clock = o.clock ?? systemClock;
  const app = createSlackAppSession(page, {
    origins: o.origins,
    pacer: o.pacer,
    signal: o.signal,
    team: o.team,
    user: o.user,
    assertCall: assertSlackWriteCall,
    // A write session sends once (D6): no request repeats.
    maxAttempts: 1,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    ...(o.callTimeoutMs ? { callTimeoutMs: o.callTimeoutMs } : {}),
  });
  /** The provider's own message of each confirmed send, by client message id, for the send's publication. */
  const posted = new Map<string, SlackMessageJson>();
  const sessionState = (): BrowserAccountState => o.sessionState?.() ?? 'connected';
  const ours = (teamId: string, selfId: string): boolean => teamId === o.team && selfId === o.user;

  /** Slack's conversation, read back before a write. */
  async function readBack(conversationId: string) {
    const info = parseShape(
      slackConversationInfoShape,
      await app.api('conversations.info', { channel: conversationId }),
      'slack.conversation',
    );
    // A conversation that the narrow check refuses reads back as no conversation: a mismatch, before any dispatch.
    const accepted = o.acceptConversation ? o.acceptConversation(info.channel) : true;
    return {
      target: { kind: 'conversation' as const, id: accepted ? info.channel.id : '' },
      sendEnabled: !info.channel.is_archived && info.channel.is_member !== false && !info.channel.is_read_only,
      uncommitted: [],
    };
  }

  /** The message at `ts` of a conversation or thread, as Slack holds it now, or null. */
  async function messageAt(
    conversationId: string,
    threadTs: string | null,
    ts: string,
  ): Promise<SlackMessageJson | null> {
    const page = parseShape(
      slackHistoryShape,
      threadTs
        ? await app.api('conversations.replies', {
            channel: conversationId,
            ts: threadTs,
            oldest: ts,
            latest: ts,
            inclusive: 'true',
            limit: '2',
          })
        : await app.api('conversations.history', {
            channel: conversationId,
            oldest: ts,
            latest: ts,
            inclusive: 'true',
            limit: '1',
          }),
      'slack.history',
    );
    return page.messages.find((m) => m.ts === ts) ?? null;
  }

  /** Whether a message is this send's own: the user's, with the send's client message id when Slack shows one. */
  const isOwnSend = (m: SlackMessageJson, clientMessageId: string): boolean =>
    m.user === o.user && (m.client_msg_id === undefined || m.client_msg_id === clientMessageId);

  const receiptOf = (
    input: { conversationId: string; threadTs: string | null; clientMessageId: string },
    ts: string,
  ): SlackSendReceipt => ({
    teamId: o.team,
    selfId: o.user,
    conversationId: input.conversationId,
    threadTs: input.threadTs,
    ts,
    clientMessageId: input.clientMessageId,
  });

  return {
    providerMessage: (clientMessageId) => posted.get(clientMessageId) ?? null,

    async sendText(input, wo = {}) {
      if (!ours(input.teamId, input.selfId)) return { state: 'rejected', code: 'account-mismatch' };
      const length = [...input.payload].length;
      if (length === 0 || length > 40_000 || !ID.test(input.nativeConversationId))
        return { state: 'rejected', code: 'usage' };
      if (input.parentId !== null && !TS.test(input.parentId)) return { state: 'rejected', code: 'usage' };
      const signal = wo.signal ?? o.signal;
      let dispatched = false;
      /** The dispatch got no answer: it can have reached Slack. */
      let lost = false;
      let ts: string | null = null;
      let refused: { code: string; retryAfter?: number } | null = null;
      let outcome: WriteStepOutcome;
      try {
        outcome = await runWriteStep(
          {
            sessionState,
            expected: { kind: 'conversation', id: input.nativeConversationId },
            readBack: () => readBack(input.nativeConversationId),
            async dispatch() {
              dispatched = true;
              try {
                const answer = await app.postOnce(
                  'chat.postMessage',
                  {
                    channel: input.nativeConversationId,
                    text: input.payload,
                    client_msg_id: input.clientMessageId,
                    ...(input.parentId ? { thread_ts: input.parentId } : {}),
                  },
                  { signal },
                );
                const sent = parseShape(slackPostShape, answer, 'slack.post');
                ts = sent.ts;
                posted.set(input.clientMessageId, sent.message);
              } catch (error) {
                // Slack's answer that it posted nothing: a definite non-dispatch.
                if (error instanceof SlackApiRefusedError) refused = { code: error.slackCode };
                // The attempt keeps the time before which Retry is refused (ms), as its retry check reads it.
                else if (error instanceof SlackWriteRateLimitedError)
                  refused = {
                    code: 'ratelimited',
                    ...(error.retryAfterSeconds === undefined
                      ? {}
                      : { retryAfter: clock.now() + error.retryAfterSeconds * 1000 }),
                  };
                else if (error instanceof BrowserSignInNeededError) refused = { code: 'invalid_auth' };
                else {
                  lost = true;
                  throw error;
                }
              }
            },
            async confirm() {
              if (refused) return true;
              if (!ts) return false;
              const found = await messageAt(input.nativeConversationId, input.parentId, ts);
              if (!found || !isOwnSend(found, input.clientMessageId)) return false;
              posted.set(input.clientMessageId, found);
              return true;
            },
          },
          { confirmTimeoutMs: o.confirmTimeoutMs ?? SLACK_WRITE_CONFIRM_MS, clock, signal },
        );
      } catch (error) {
        // A failure of the read-back, before any dispatch: nothing was sent.
        if (!dispatched) return { state: 'rejected', code: codeOf(error) };
        return { state: 'uncertain', code: 'slack-send-response-lost' };
      }
      const refusal = refused as { code: string; retryAfter?: number } | null;
      if (refusal) return { state: 'rejected', ...refusal };
      if (outcome.kind === 'not-sent') return { state: 'rejected', code: NOT_SENT[outcome.reason] };
      if (outcome.kind === 'unknown' || ts === null)
        return { state: 'uncertain', code: lost ? 'slack-send-response-lost' : 'slack-send-unconfirmed' };
      return {
        state: 'acknowledged',
        receipt: receiptOf(
          {
            conversationId: input.nativeConversationId,
            threadTs: input.parentId,
            clientMessageId: input.clientMessageId,
          },
          ts,
        ),
      };
    },

    async sendStatus(input) {
      if (!ours(input.teamId, input.selfId) || !ID.test(input.conversationId))
        return { state: 'unavailable', code: 'account-mismatch' };
      try {
        let found: SlackMessageJson | null = null;
        if (input.ts) {
          const at = await messageAt(input.conversationId, input.threadTs, input.ts);
          found = at && isOwnSend(at, input.clientMessageId) ? at : null;
        } else {
          // A lost answer: one bounded read from the dispatch time on, by the send's exact client message id.
          const oldest = `${Math.max(0, Math.floor(input.dispatchedAt / 1000) - 60)}.000000`;
          const page = parseShape(
            slackHistoryShape,
            input.threadTs
              ? await app.api('conversations.replies', {
                  channel: input.conversationId,
                  ts: input.threadTs,
                  oldest,
                  inclusive: 'true',
                  limit: DELIVERY_SCAN,
                })
              : await app.api('conversations.history', {
                  channel: input.conversationId,
                  oldest,
                  inclusive: 'true',
                  limit: DELIVERY_SCAN,
                }),
            'slack.history',
          );
          found = page.messages.find((m) => m.user === o.user && m.client_msg_id === input.clientMessageId) ?? null;
        }
        if (!found) return { state: 'not-found' };
        posted.set(input.clientMessageId, found);
        return { state: 'confirmed', receipt: receiptOf(input, found.ts) };
      } catch (error) {
        return { state: 'unavailable', code: codeOf(error) };
      }
    },

    async react(input, wo = {}) {
      if (!validReaction(input) || !ours(input.teamId, input.selfId)) return { state: 'rejected', code: 'usage' };
      const signal = wo.signal ?? o.signal;
      let dispatched = false;
      let refused: string | null = null;
      let outcome: WriteStepOutcome;
      try {
        outcome = await runWriteStep(
          {
            sessionState,
            expected: { kind: 'conversation', id: input.conversationId },
            readBack: () => readBack(input.conversationId),
            async dispatch() {
              dispatched = true;
              try {
                await app.postOnce(
                  `reactions.${input.action}`,
                  { channel: input.conversationId, timestamp: input.messageTs, name: input.name },
                  { signal },
                );
              } catch (error) {
                // Already in the wanted state: Slack's reactions confirm it below.
                if (
                  error instanceof SlackApiRefusedError &&
                  (error.slackCode === 'already_reacted' || error.slackCode === 'no_reaction')
                )
                  return;
                if (error instanceof SlackApiRefusedError) refused = error.slackCode;
                else if (error instanceof SlackWriteRateLimitedError) refused = 'ratelimited';
                else if (error instanceof BrowserSignInNeededError) refused = 'invalid-auth';
                else throw error;
              }
            },
            async confirm() {
              if (refused) return true;
              const own = await ownReaction(input);
              return own === (input.action === 'add');
            },
          },
          { confirmTimeoutMs: o.confirmTimeoutMs ?? SLACK_WRITE_CONFIRM_MS, clock, signal },
        );
      } catch (error) {
        if (!dispatched) return { state: 'rejected', code: codeOf(error) };
        return { state: 'uncertain' };
      }
      const refusal = refused as string | null;
      if (refusal) return { state: 'rejected', code: refusal };
      if (outcome.kind === 'not-sent')
        return {
          state: 'rejected',
          code: outcome.reason === 'needs-update' ? 'reactions-unsupported' : NOT_SENT[outcome.reason],
        };
      if (outcome.kind === 'unknown') return { state: 'uncertain' };
      return { state: 'confirmed', mirror: 'fresh' };
    },

    async reactionStatus(input) {
      if (!validReaction(input) || !ours(input.teamId, input.selfId)) return { state: 'unavailable' };
      try {
        await ownReaction(input);
        return { state: 'read', mirror: 'fresh' };
      } catch {
        return { state: 'unavailable' };
      }
    },
  };

  /** Whether the message holds the user's own reaction now. Keeps the message as Slack holds it. */
  async function ownReaction(input: SlackReactionRequest): Promise<boolean> {
    const got = parseShape(
      slackReactionsGetShape,
      await app.api('reactions.get', { channel: input.conversationId, timestamp: input.messageTs, full: 'true' }),
      'slack.reactions',
    );
    if (got.message.ts !== input.messageTs) throw new BrowserNeedsUpdateError('slack.reactions');
    held.putMessage(slackMessageRow(o.team, input.conversationId, got.message, o.user));
    return (got.message.reactions ?? []).some((r) => r.name === input.name && r.users.includes(o.user));
  }
}

function validReaction(r: SlackReactionRequest): boolean {
  return (
    ID.test(r.teamId) &&
    ID.test(r.selfId) &&
    ID.test(r.conversationId) &&
    TS.test(r.messageTs) &&
    REACTION_NAME.test(r.name) &&
    (r.action === 'add' || r.action === 'remove')
  );
}
