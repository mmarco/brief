import type { SlackComposition } from './slackCompose';

export type SlackSendState = 'prepared' | 'waiting' | 'dispatching' | 'acknowledged' | 'rejected' | 'uncertain';
export interface SlackSendChange {
  accountId: string;
  attemptId: string;
  sequence: number;
  state: SlackSendState;
}
export type SlackSendAction =
  | { action: 'send'; draftId: string; revision: number; requestId: string }
  | { action: 'retry'; attemptId: string; requestId: string }
  | { action: 'check'; attemptId: string }
  | {
      action: 'resend';
      attemptId: string;
      draftId: string;
      revision: number;
      requestId: string;
      acknowledgeDuplicateRisk: true;
    }
  | { action: 'cancel'; attemptId: string };

export interface SlackSendReceipt {
  teamId: string;
  selfId: string;
  conversationId: string;
  threadTs: string | null;
  ts: string;
  clientMessageId: string;
}
export interface SlackSendAttempt {
  id: string;
  accountId: string;
  generation: number;
  teamId: string;
  selfId: string;
  draftId: string;
  draftRevision: number;
  predecessorId: string | null;
  nativeConversationId: string;
  parentId: string | null;
  body: string;
  composition: SlackComposition | null;
  payload: string;
  payloadDigest: string;
  clientMessageId: string;
  state: SlackSendState;
  error: string | null;
  retryAfter: number | null;
  receipt: SlackSendReceipt | null;
  published: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface SlackSendExecution extends SlackSendAttempt {
  authorizationId: string;
  dispatchedAt: number;
}
export type SlackSendOutcome =
  | { state: 'acknowledged'; receipt: SlackSendReceipt }
  | { state: 'rejected'; code: string; retryAfter?: number }
  | { state: 'uncertain'; code: string };
export interface SlackMentionSuggestion {
  userId: string;
  label: string;
  handle: string | null;
}
export interface SlackDeliveryCheck {
  hydrate?: boolean;
  teamId: string;
  selfId: string;
  conversationId: string;
  threadTs: string | null;
  clientMessageId: string;
  ts: string | null;
  dispatchedAt: number;
}
export type SlackDeliveryResult =
  { state: 'confirmed'; receipt: SlackSendReceipt } | { state: 'not-found' } | { state: 'unavailable'; code: string };

export const SLACK_SEND_INPUT_BYTES = 256 * 1024;
export const SLACK_SEND_DEADLINE_MS = 45_000;
export const SLACK_SEND_HTTP_DEADLINE_MS = 30_000;
