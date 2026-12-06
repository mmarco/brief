/** slack source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import {
  requireSource,
  object,
  text,
  key,
  date,
  optionalDate,
  nullableText,
  list,
  type PayloadFields,
} from '../checks';
import type { BasePayload } from './base';
/**
 * One Slack user as Brief stores them on a message (add-slack-source, D117).
 * `value` is the handle identity `slack:<team>:<user>`; `name` is the name the
 * profile showed when the message was imported (an observed record name; the
 * profile card's real name is what verifies a Contact's name).
 */
export interface SlackParty {
  userId: string;
  value: string;
  name: string | null;
  bot: boolean;
}
export interface SlackParticipant {
  role: 'sender' | 'to';
  self: boolean;
  party: SlackParty;
}
export const SLACK_CONVERSATION_KINDS = ['channel', 'private', 'im', 'mpim'] as const;
export type SlackConversationKind = (typeof SLACK_CONVERSATION_KINDS)[number];
/** One file of a message, as Slack listed it. Bytes are fetched later, one at a time. */
export interface SlackAttachment {
  /** Slack's file id; stable within its message. */
  key: string;
  name: string | null;
  title: string | null;
  mimeType: string | null;
  size: number | null;
  /** Slack's file mode: hosted, external, snippet, post, tombstone… */
  mode: string;
  /** Slack serves bytes for it (a hosted file that is not a tombstone). */
  downloadable: boolean;
  /**
   * A linked document's own https address, as the person who shared it gave
   * it (slackExternalLink), for a file without bytes; null for every file
   * Slack hosts. Never a Slack file URL: those need the session.
   */
  externalUrl: string | null;
}
export interface SlackReaction {
  emoji: string;
  count: number;
  /** Whether the user is among the reactors. */
  self: boolean;
  /** Who reacted, as `slack:<team>:<user>` handles, as far as Slack listed them (it can list fewer than `count`). */
  users: string[];
}
export interface SlackMessageFields {
  type: 'message';
  teamId: string;
  conversationId: string;
  conversation: { kind: SlackConversationKind; name: string; members: SlackParty[] };
  /** Slack's message timestamp, its identity within the conversation. */
  ts: string;
  /** The thread parent's ts for a reply, or this message's own ts for a parent with replies. */
  threadTs: string | null;
  replyCount: number;
  sender: SlackParty | null;
  participants: SlackParticipant[];
  direction: 'incoming' | 'outgoing';
  /** Join, leave, topic and similar messages: never the user's conversation. */
  system: boolean;
  subtype: string | null;
  /** Mentions the user directly (`<@me>`), never @here/@channel/@everyone. */
  mentionsSelf: boolean;
  editedAt: number | null;
  attachments: SlackAttachment[];
  reactions: SlackReaction[];
}
/**
 * One Slack profile seen in an imported conversation: a card (D117). Its
 * handle, email and phone are one card's identities; its real name verifies
 * a Contact's name after Apple and Google card names.
 */
export interface SlackProfileFields {
  type: 'profile';
  teamId: string;
  userId: string;
  handle: string;
  realName: string | null;
  displayName: string | null;
  jobTitle: string | null;
  email: string | null;
  /** E.164 from shared/node/phone.ts, or null when the profile phone does not normalize. */
  phone: string | null;
  bot: boolean;
  deactivated: boolean;
  /** From another organization (Slack Connect). */
  external: boolean;
  self: boolean;
}
/**
 * One Slack record (add-slack-source, D117): a message (`message:<conversation>:<ts>`)
 * or a profile card (`profile:<user>`). Every Slack record is `work`.
 */
export type SlackPayload = BasePayload & { source: 'slack' } & (SlackMessageFields | SlackProfileFields);
/** A Slack message's native key: Slack ids and timestamps hold no colon. */
export function slackMessageKey(conversationId: string, ts: string): string {
  return `message:${conversationId}:${ts}`;
}
/** The prefix of a Slack profile card's native key; a message's starts with `message:` (cardRecords.ts tells them apart by it). */
export const SLACK_PROFILE_KEY_PREFIX = 'profile:';
export function slackProfileKey(userId: string): string {
  return `${SLACK_PROFILE_KEY_PREFIX}${userId}`;
}
/** The handle identity of a Slack user: `slack:<team>:<user>`. */
export function slackHandle(teamId: string, userId: string): string {
  return `slack:${teamId}:${userId}`;
}
/** Hosts whose addresses are Slack's own (file downloads, previews, redirects): never stored as a shared link. */
const SLACK_HOSTS = [
  'slack.com',
  'slack-edge.com',
  'slack-files.com',
  'slack-imgs.com',
  'slack-redir.net',
  'slackb.com',
];
/**
 * A linked document's address, or null: https only, at most 2,048
 * characters, no user name or password, not on a Slack host and carrying no
 * Slack token (`xox…`). The ONE rule for which external link a Slack file
 * keeps; the mapper applies it and validation re-checks it.
 */
/**
 * Whether a link holds a Slack token, also when percent-encoded (once or
 * more): each decoding pass is checked, up to three. A link that does not
 * decode counts as carrying one, so it is refused.
 */
function carriesSlackToken(raw: string): boolean {
  let value = raw;
  for (let pass = 0; pass < 4; pass++) {
    if (/xox[a-z]-/i.test(value)) return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(value.replace(/\+/g, ' '));
    } catch {
      return true;
    }
    if (decoded === value) return false;
    value = decoded;
  }
  return true;
}
export function slackExternalLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || !host.includes('.')) return null;
  if (SLACK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)) || carriesSlackToken(raw)) return null;
  // Stored as the URL parser writes it, so validation's re-check of a stored link is exact.
  return url.toString();
}
/** The `slack` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateSlackPayload(value: PayloadFields): asserts value is PayloadFields & SlackPayload {
  const slackId = (v: unknown, prefix: RegExp): void => {
    key(v);
    requireSource(prefix.test(v as string), 'invalid-slack-id');
  };
  slackId(value.teamId, /^[TE][A-Z0-9]+$/);
  requireSource(value.context === 'work', 'slack-context');
  const party = (p: unknown): void => {
    object(p);
    slackId(p.userId, /^[UWB][A-Z0-9]+$/);
    requireSource(p.value === slackHandle(value.teamId as string, p.userId as string), 'invalid-slack-party');
    nullableText(p.name);
    requireSource(typeof p.bot === 'boolean', 'invalid-slack-party');
  };
  if (value.type === 'profile') {
    slackId(value.userId, /^[UWB][A-Z0-9]+$/);
    requireSource(value.nativeKey === slackProfileKey(value.userId as string), 'slack-native-key');
    requireSource(value.handle === slackHandle(value.teamId as string, value.userId as string), 'invalid-slack-handle');
    for (const field of ['realName', 'displayName', 'jobTitle', 'email', 'phone']) nullableText(value[field]);
    if (value.email !== null) requireSource(/^[^@\s]+@[^@\s]+$/.test(value.email as string), 'invalid-slack-email');
    if (value.phone !== null) requireSource(/^\+[1-9]\d{6,14}$/.test(value.phone as string), 'invalid-slack-phone');
    for (const flag of ['bot', 'deactivated', 'external', 'self'])
      requireSource(typeof value[flag] === 'boolean', 'invalid-slack-profile');
    requireSource(value.timestamp === null, 'slack-profile-timestamp');
    return;
  }
  requireSource(value.type === 'message', 'invalid-slack-type');
  slackId(value.conversationId, /^[CDG][A-Z0-9]+$/);
  const ts = /^\d{9,11}\.\d{6}$/;
  requireSource(typeof value.ts === 'string' && ts.test(value.ts), 'invalid-slack-ts');
  requireSource(
    value.nativeKey === slackMessageKey(value.conversationId as string, value.ts as string),
    'slack-native-key',
  );
  requireSource(
    value.threadTs === null || (typeof value.threadTs === 'string' && ts.test(value.threadTs)),
    'invalid-slack-ts',
  );
  date(value.timestamp);
  object(value.conversation);
  requireSource(
    SLACK_CONVERSATION_KINDS.some((k) => k === (value.conversation as Record<string, unknown>).kind),
    'invalid-slack-conversation',
  );
  text(value.conversation.name);
  list(value.conversation.members);
  value.conversation.members.forEach(party);
  requireSource(
    typeof value.replyCount === 'number' && Number.isSafeInteger(value.replyCount) && value.replyCount >= 0,
    'invalid-slack-replies',
  );
  if (value.sender !== null) party(value.sender);
  const direction = value.direction;
  requireSource(direction === 'incoming' || direction === 'outgoing', 'invalid-direction');
  list(value.participants);
  const seen = new Set<string>();
  let senders = 0,
    selves = 0;
  for (const participant of value.participants) {
    object(participant);
    requireSource(participant.role === 'sender' || participant.role === 'to', 'invalid-role');
    requireSource(typeof participant.self === 'boolean', 'invalid-participant');
    party(participant.party);
    if (participant.role === 'sender') senders++;
    if (participant.self) {
      selves++;
      requireSource(participant.role === (direction === 'outgoing' ? 'sender' : 'to'), 'participant-direction');
    }
    const id = `${participant.role}:${(participant.party as unknown as SlackParty).value}`;
    requireSource(!seen.has(id), 'duplicate-participant');
    seen.add(id);
  }
  requireSource(senders <= 1 && selves <= 1 && (direction === 'incoming' || selves === 1), 'invalid-participants');
  for (const flag of ['system', 'mentionsSelf'])
    requireSource(typeof value[flag] === 'boolean', 'invalid-slack-message');
  nullableText(value.subtype);
  optionalDate(value.editedAt);
  list(value.attachments);
  const keys = new Set<string>();
  for (const a of value.attachments) {
    object(a);
    slackId(a.key, /^F[A-Z0-9]+$/);
    requireSource(!keys.has(a.key as string), 'duplicate-attachment-key');
    keys.add(a.key as string);
    for (const field of ['name', 'title', 'mimeType']) nullableText(a[field]);
    key(a.mode);
    requireSource(
      a.size === null || (typeof a.size === 'number' && Number.isSafeInteger(a.size) && a.size >= 0),
      'invalid-attachment-size',
    );
    requireSource(typeof a.downloadable === 'boolean', 'invalid-attachment');
    requireSource(
      a.externalUrl === null || (!a.downloadable && slackExternalLink(a.externalUrl) === a.externalUrl),
      'invalid-slack-external-link',
    );
  }
  list(value.reactions);
  for (const r of value.reactions) {
    object(r);
    key(r.emoji);
    requireSource(typeof r.count === 'number' && Number.isSafeInteger(r.count) && r.count > 0, 'invalid-reaction');
    requireSource(typeof r.self === 'boolean', 'invalid-reaction');
    list(r.users);
    for (const user of r.users)
      requireSource(
        typeof user === 'string' &&
          /^slack:[TE][A-Z0-9]+:[UWB][A-Z0-9]+$/.test(user) &&
          user.startsWith(`slack:${value.teamId as string}:`),
        'invalid-reaction',
      );
    requireSource(new Set(r.users).size === r.users.length && r.users.length <= r.count, 'invalid-reaction');
  }
}
