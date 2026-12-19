/** Microsoft Teams source payloads and their validator (unify-teams-shared-surfaces D2, D3). */
import { requireSource, key, object, type PayloadFields } from '../checks';
import { teamsMessageSchema } from '../teamsBatch';
import type { BasePayload } from './base';
import type { z } from 'zod';

export const TEAMS_CONVERSATION_KINDS = ['direct', 'group', 'meeting', 'channel'] as const;
export type TeamsConversationKind = (typeof TEAMS_CONVERSATION_KINDS)[number];
/** One Teams message as the connector delivered it (`TeamsBatch.messages`). */
export type TeamsMessage = z.infer<typeof teamsMessageSchema>;

export interface TeamsMessageFields {
  type: 'message';
  conversationId: string;
  conversation: { kind: TeamsConversationKind; teamId: string | null; name: string };
  messageId: string;
  /** The root message of a channel reply, or null. */
  parent: string | null;
  /** The provider revision of `message`, which the Teams action fences compare. */
  teamsRevision: number;
  direction: 'incoming' | 'outgoing';
  mentionsSelf: boolean;
  /** The acquired message, unchanged. Only a live message has a payload; a deletion is the record's state. */
  message: TeamsMessage;
}
/** One Teams message record. Every Teams record is `work`: Teams is held only for Microsoft work accounts. */
export type TeamsPayload = BasePayload & { source: 'teams' } & TeamsMessageFields;

/**
 * A Teams message's native key. Teams ids hold colons and `@`, so the pair is a JSON array. Migration 127 builds the
 * same text with SQLite `json_array`, which escapes the same way for the ids Teams uses.
 */
export function teamsMessageKey(conversationId: string, messageId: string): string {
  return `message:${JSON.stringify([conversationId, messageId])}`;
}

/** The payload of a live Teams message in its conversation. */
export function teamsSourcePayload(
  conversation: { id: string; kind: TeamsConversationKind; teamId: string | null; name: string },
  message: TeamsMessage,
): TeamsPayload {
  requireSource(conversation.id === message.conversation && !message.deleted, 'invalid-teams-message');
  return {
    source: 'teams',
    nativeKey: teamsMessageKey(message.conversation, message.id),
    context: 'work',
    title: null,
    timestamp: message.sentAt,
    body: message.body,
    bodyFormat: 'text',
    bodyStatus: message.body.trim() ? 'ok' : 'source-empty',
    providerRevision: String(message.revision),
    type: 'message',
    conversationId: conversation.id,
    conversation: { kind: conversation.kind, teamId: conversation.teamId, name: conversation.name },
    messageId: message.id,
    parent: message.parent,
    teamsRevision: message.revision,
    direction: message.own === true ? 'outgoing' : 'incoming',
    mentionsSelf: message.mentionsSelf === true,
    message,
  };
}

/** The `teams` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateTeamsPayload(value: PayloadFields): asserts value is PayloadFields & TeamsPayload {
  requireSource(value.type === 'message', 'invalid-teams-type');
  requireSource(value.context === 'work', 'teams-context');
  requireSource(value.bodyFormat === 'text', 'invalid-format');
  key(value.conversationId);
  key(value.messageId);
  object(value.conversation);
  requireSource(
    TEAMS_CONVERSATION_KINDS.some((kind) => kind === (value.conversation as Record<string, unknown>).kind),
    'invalid-teams-conversation',
  );
  const parsed = teamsMessageSchema.safeParse(value.message);
  requireSource(parsed.success, 'invalid-teams-message');
  const message = parsed.data;
  requireSource(!message.deleted, 'invalid-teams-message');
  requireSource(
    message.id === value.messageId &&
      message.conversation === value.conversationId &&
      message.parent === value.parent &&
      message.revision === value.teamsRevision &&
      message.sentAt === value.timestamp &&
      message.body === value.body,
    'invalid-teams-message',
  );
  requireSource(
    value.nativeKey === teamsMessageKey(value.conversationId as string, value.messageId as string),
    'teams-native-key',
  );
  requireSource(value.direction === (message.own === true ? 'outgoing' : 'incoming'), 'invalid-direction');
  requireSource(value.mentionsSelf === (message.mentionsSelf === true), 'invalid-teams-message');
}
