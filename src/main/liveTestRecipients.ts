/**
 * The conversation of a chat send or action as the live test send guard (./liveTestGuard.ts) checks it. The guard
 * allows only a direct conversation, so these functions give the other party of a direct conversation, and `group` for
 * every other conversation: a group, a channel, and a conversation whose kind or members are unknown. A stored member
 * list of a group can be stale (the live database is a copy), so no group member list is read.
 */
import type { Db } from '../db/index';
import { slackConversation } from '../db/slack/slackConversations';
import { slackAccount } from '../db/slack/slackAccounts';
import { whatsappStoreFor } from '../db/whatsapp/whatsappAccounts';
import { slackReactionTarget } from '../db/slack/slackReactions';
import { prepareWhatsappReaction } from '../db/whatsapp/whatsappReplyTarget';
import type { ImessageSendTarget } from '../shared/web/imessageSend';
import type { LiveTestSend } from './liveTestGuard';

/** The part of a guard request that names the conversation. */
export type LiveTestAudience = Pick<LiveTestSend, 'conversation' | 'recipients'>;

/** A group conversation, or one whose members are unknown: the guard refuses it. */
export const GROUP_AUDIENCE: LiveTestAudience = Object.freeze({ conversation: 'group', recipients: [] });

function direct(recipients: string[]): LiveTestAudience {
  return { conversation: 'direct', recipients };
}

/** The other member of a Slack direct message (`im`); every other conversation is a group. */
export function slackConversationAudience(db: Db, accountId: string, conversationId: string): LiveTestAudience {
  const row = slackConversation(db, accountId, conversationId);
  return row?.kind === 'im' && row.dm_user_id ? direct([row.dm_user_id]) : GROUP_AUDIENCE;
}

/** The Slack account's own member id, when the account is known. */
export function slackSelf(db: Db, accountId: string): string[] {
  const own = slackAccount(db, accountId)?.user_id;
  return own ? [own] : [];
}

/** A WhatsApp user chat: a phone number JID or a linked id (`@lid`). Groups, broadcasts and channels are not. */
const WHATSAPP_DIRECT = /@(?:s\.whatsapp\.net|c\.us|lid)$/i;

/** The other party of a WhatsApp direct chat; a group, a broadcast, a channel or no chat is a group. */
export function whatsappChatAudience(chatJid: string | null): LiveTestAudience {
  return chatJid !== null && WHATSAPP_DIRECT.test(chatJid.trim()) ? direct([chatJid]) : GROUP_AUDIENCE;
}

/** The WhatsApp account's own JIDs, when its store is known. */
export function whatsappSelf(db: Db, accountId: string): string[] {
  const store = whatsappStoreFor(db, accountId);
  return [store?.own_jid, store?.own_lid].filter((jid): jid is string => !!jid);
}

/**
 * The other party of an iMessage target: a typed direct address, or an existing conversation that is marked as not a
 * group and has exactly one member. Every other conversation is a group.
 */
export function imessageTargetAudience(target: ImessageSendTarget): LiveTestAudience {
  if (target.kind === 'direct') return direct([target.address]);
  const member = target.isGroup === false && target.members?.length === 1 ? target.members[0]?.handle : undefined;
  return typeof member === 'string' && member.trim() ? direct([member]) : GROUP_AUDIENCE;
}

/**
 * A Teams direct chat by its stored members: the account and the other party, exactly two. Any other count is
 * refused, because a list with the account alone would look like the account's own conversation.
 */
export function teamsDirectAudience(members: readonly string[]): LiveTestAudience {
  return members.length === 2 && members.every((member) => typeof member === 'string' && member.trim())
    ? direct([...members])
    : GROUP_AUDIENCE;
}

/** The conversation of a Slack or WhatsApp message, for an action on it (a reaction) that its members see. */
export function messageAudience(
  db: Db,
  source: 'slack' | 'whatsapp',
  recordId: string,
  accountId: string,
): LiveTestSend {
  if (source === 'slack') {
    const target = slackReactionTarget(db, recordId);
    return {
      sourceKind: 'slack',
      ...(target ? slackConversationAudience(db, target.accountId, target.conversationId) : GROUP_AUDIENCE),
      self: slackSelf(db, accountId),
    };
  }
  const target = prepareWhatsappReaction(db, recordId);
  return {
    sourceKind: 'whatsapp',
    ...('refused' in target ? GROUP_AUDIENCE : whatsappChatAudience(target.chatJid)),
    self: whatsappSelf(db, accountId),
  };
}
