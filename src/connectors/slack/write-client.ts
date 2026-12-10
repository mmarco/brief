/**
 * The Slack write seam (add-browser-session-sources D1, D14). The backfill worker sends text and adds or removes the
 * user's own reaction only through this interface (src/main/workers/slackSendWorker.ts, slackReactionWorker.ts).
 * The browser write client (browser/writeClient.ts) implements it with the reviewed Slack methods in the workspace's
 * signed-in page.
 *
 * The outcomes keep their meaning in every implementation: a definite non-dispatch is `rejected`, a dispatch that
 * may have reached Slack without proof is `uncertain`, and nothing here repeats a write.
 */
import type {
  SlackDeliveryCheck,
  SlackDeliveryResult,
  SlackSendExecution,
  SlackSendOutcome,
} from '../../shared/web/slackSend';

/** One reaction request: the user's own `name` on one message, by its conversation and timestamp. */
export interface SlackReactionRequest {
  teamId: string;
  selfId: string;
  conversationId: string;
  messageTs: string;
  /** A standard or custom Slack name, with an optional `::skin-tone-N`; never colons around it. */
  name: string;
  action: 'add' | 'remove';
  requestId: string;
  authorizationId: string;
}
/**
 * What a reaction write reports. `confirmed` carries the state of the message's read-back: `fresh` (it holds Slack's
 * reactions now), `absent` (no such message was read) or `stale` (the read-back failed). `rejected` is a definite
 * non-dispatch or refusal: a Slack code (snake_case) or a code of Brief before dispatch (kebab-case). `retryAfter` is
 * in seconds. `uncertain`: the write may have reached Slack.
 */
export type SlackReactionOutcome =
  | { state: 'confirmed'; mirror: 'fresh' | 'absent' | 'stale' }
  | { state: 'rejected'; code: string; retryAfter?: number }
  | { state: 'uncertain' };
/** The read of one message's reactions into the mirror: `read` with the mirror's state, or `unavailable`. */
export type SlackReactionStatus = { state: 'read'; mirror: 'fresh' | 'absent' } | { state: 'unavailable' };

/** Options of one write or check: the attempt's abort signal, which also carries its deadline. */
export interface SlackWriteOptions {
  signal?: AbortSignal;
}

export interface SlackWriteClient {
  /** Dispatches one already-authorized immutable text snapshot to an existing conversation, at most once. */
  sendText(input: SlackSendExecution, o?: SlackWriteOptions): Promise<SlackSendOutcome>;
  /** Checks the delivery of a send by its exact identity. A miss never authorizes another post. */
  sendStatus(input: SlackDeliveryCheck, o?: SlackWriteOptions): Promise<SlackDeliveryResult>;
  /** Adds or removes the user's own reaction on one message, then reads the message's reactions back. */
  react(input: SlackReactionRequest, o?: SlackWriteOptions): Promise<SlackReactionOutcome>;
  /** Reads one message's current reactions, with no write method. */
  reactionStatus(input: SlackReactionRequest, o?: SlackWriteOptions): Promise<SlackReactionStatus>;
}
