/**
 * What a Contact's conversation shows about one record (redesign-contact-page,
 * D105): who sent it, the chat it belongs to, a calendar occurrence's facts, a
 * readable excerpt and its attachment facts. The ONE owner of the sender rule;
 * the reply channels and the renderer read it from here.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../index.js';
import type { RetrievalRead } from '../../shared/web/sourceRetrieval.js';
import type {
  ContactInteraction,
  ConversationEvent,
  ConversationParty,
  ConversationSender,
  ConversationThread,
} from '../../shared/web/types.js';
import { conversationFileDownloads, readAttachmentFacts } from '../source/sourceAttachments.js';
import { assertNever } from '../../shared/web/assertNever.js';
import { slackRecordEmoji } from '../slack/slackEmoji';

/** How much of a body a conversation row carries; "Open" shows the rest (D105). */
export const CONVERSATION_EXCERPT_CHARS = 2000;

const NONE: ConversationSender = { kind: 'none', name: null, identity: null };

function senderOf(party: ConversationParty | undefined): ConversationSender {
  if (!party) return NONE;
  if (party.self) return { kind: 'self', name: null, identity: party.value };
  return { kind: party.matchedHere ? 'contact' : 'other', name: party.name ?? party.value, identity: party.value };
}

/**
 * Messaging sources say which way a message went: an outgoing iMessage's
 * sender party is never reliable (imsg v0.8.1), so `direction` decides. Mail
 * is sent by its sender party. Events, notes and cards have no sender.
 */
export function conversationSender(
  read: Pick<RetrievalRead, 'metadata'>,
  parties: readonly ConversationParty[],
): ConversationSender {
  const m = read.metadata;
  switch (m.source) {
    case 'imessage':
    case 'whatsapp':
      if (m.direction === 'outgoing') return { kind: 'self', name: null, identity: null };
      return senderOf(parties.find((p) => p.role === 'sender' && !p.self && !p.resource));
    case 'slack':
      if (m.record !== 'message') return NONE;
      if (m.direction === 'outgoing') return { kind: 'self', name: null, identity: null };
      return senderOf(parties.find((p) => p.role === 'sender' && !p.self && !p.resource));
    // A Teams record names no parties (its member ids are not verified addresses); only its direction is known.
    case 'teams':
      return m.direction === 'outgoing' ? { kind: 'self', name: null, identity: null } : NONE;
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
      return senderOf(parties.find((p) => p.role === 'sender' && !p.resource));
    case 'apple-notes':
    case 'obsidian':
    case 'apple-calendar':
    case 'google-calendar':
    case 'google-drive':
    case 'apple-contacts':
    case 'google-contacts':
      return NONE;
    default:
      return assertNever(m);
  }
}

export function conversationThread(
  read: Pick<RetrievalRead, 'metadata'>,
  parties: readonly ConversationParty[],
): ConversationThread | null {
  const m = read.metadata;
  const others = new Set(parties.filter((p) => !p.self && !p.resource).map((p) => p.value));
  const memberCount = others.size + 1;
  // A Slack channel is a group conversation; only a DM is direct.
  let kind: ConversationThread['kind'];
  switch (m.source) {
    case 'whatsapp':
      kind = m.chatKind;
      break;
    case 'slack':
      if (m.record !== 'message') return null;
      kind = m.chatKind === 'im' ? 'direct' : 'group';
      break;
    // A meeting chat and a channel are group conversations, as in the Chat adapter (design D3).
    case 'teams':
      kind = m.chatKind === 'direct' ? 'direct' : 'group';
      break;
    case 'imessage':
      kind = memberCount > 2 ? 'group' : 'direct';
      break;
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
    case 'apple-notes':
    case 'obsidian':
    case 'apple-calendar':
    case 'google-calendar':
    case 'google-drive':
    case 'apple-contacts':
    case 'google-contacts':
      return null;
    default:
      return assertNever(m);
  }
  return {
    key: createHash('sha256').update(m.chatKey).digest('hex').slice(0, 16),
    name: m.chatName,
    kind,
    memberCount,
  };
}

export function conversationEvent(
  read: RetrievalRead,
  parties: readonly ConversationParty[],
): ConversationEvent | null {
  const m = read.metadata;
  if (m.source !== 'apple-calendar' && m.source !== 'google-calendar') return null;
  const people = parties.filter((p) => !p.resource);
  const organizerParty = people.find((p) => p.role === 'organizer') ?? people.find((p) => p.role === 'creator');
  const organizer = senderOf(organizerParty);
  const others = new Set(people.filter((p) => !p.self && p.value !== organizerParty?.value).map((p) => p.value));
  return {
    start: m.start.instant,
    end: m.end.instant,
    allDay: m.allDay,
    canceled: m.cancelled,
    removed: m.source === 'apple-calendar' && m.removed,
    organizer,
    selfAttends: people.some((p) => p.self),
    others: others.size,
  };
}

/** The body up to the excerpt limit, never splitting a surrogate pair; empty when there is no body to show. */
export function conversationExcerpt(body: string): { excerpt: string; excerptTruncated: boolean } {
  if (body.length <= CONVERSATION_EXCERPT_CHARS) return { excerpt: body, excerptTruncated: false };
  let end = CONVERSATION_EXCERPT_CHARS;
  const code = body.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return { excerpt: body.slice(0, end), excerptTruncated: true };
}

/** Everything a conversation row adds to the history's record facts. */
export function conversationFacts(
  db: Db,
  read: RetrievalRead,
  parties: ConversationParty[],
): Pick<
  ContactInteraction,
  | 'sender'
  | 'excerpt'
  | 'excerptTruncated'
  | 'emoji'
  | 'bodyStatus'
  | 'bodyFormat'
  | 'conversation'
  | 'event'
  | 'attachments'
  | 'fileDownloads'
> {
  const excerpt = conversationExcerpt(read.body);
  const attachments = readAttachmentFacts(db, read.source, read.recordId);
  const source = read.source;
  const mail = source === 'gmail' || source === 'outlook-mail' || source === 'apple-mail';
  const fileDownloads =
    mail && attachments.attachments.length > 0 ? conversationFileDownloads(db, source, read.recordId) : [];
  // A Slack row's saved custom emoji (add-slack-custom-emoji-images D4): only the codes that the excerpt shows.
  const emoji = read.source === 'slack' ? slackRecordEmoji(db, read.accountId, excerpt.excerpt) : undefined;
  return {
    sender: conversationSender(read, parties),
    ...excerpt,
    ...(emoji ? { emoji } : {}),
    bodyStatus: read.bodyStatus,
    bodyFormat: read.bodyFormat,
    conversation: conversationThread(read, parties),
    event: conversationEvent(read, parties),
    attachments,
    ...(fileDownloads.length ? { fileDownloads } : {}),
  };
}
