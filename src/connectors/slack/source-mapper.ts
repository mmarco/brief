/**
 * slacrawl.db rows → the `slack` source payload (add-slack-source, D117).
 *
 * Pure: every lookup (names, conversations, files) is handed in by the
 * connector. With store-reader.ts and schema.ts this is the only code that
 * knows slacrawl's shapes.
 *
 *   message row ──▶ sender (user, bot or app) ──▶ participants, direction
 *               ──▶ Slack mrkdwn → text with names (slackText) ──▶ files, reactions
 *   user row    ──▶ profile card: handle, email, phone (shared/node/phone.ts)
 *
 * Every Slack record is `work` (gstack-shortcut(dec-slack-work-context): a
 * community workspace's records read as work until a per-workspace choice
 * exists; TODOS.md).
 */
import { toE164 } from '../../shared/node/phone.js';
import {
  slackExternalLink,
  slackHandle,
  slackMessageKey,
  slackProfileKey,
  type SlackAttachment,
  type SlackConversationKind,
  type SlackParticipant,
  type SlackParty,
  type SlackReaction,
  type SourcePayloads,
} from '../../source/contract.js';
import type { SlackFileRow, SlackMessageRow, SlackUserRow } from './store-reader.js';

type Payload = SourcePayloads['slack'];

/** Subtypes that are about the conversation, not said in it. */
const SYSTEM_SUBTYPES = new Set([
  'channel_join',
  'channel_leave',
  'channel_topic',
  'channel_purpose',
  'channel_name',
  'channel_archive',
  'channel_unarchive',
  'group_join',
  'group_leave',
  'group_topic',
  'group_purpose',
  'group_name',
  'group_archive',
  'group_unarchive',
  'pinned_item',
  'unpinned_item',
  'bot_add',
  'bot_remove',
  'channel_convert_to_private',
  'channel_convert_to_public',
  'reminder_add',
  'channel_canvas_updated',
  'huddle_thread',
]);

/** Slack's "seconds.micros" timestamp as epoch milliseconds. */
export function slackTsMs(ts: string): number {
  const [whole = '0', frac = ''] = ts.split('.');
  return Number(whole) * 1000 + Math.floor(Number(frac.padEnd(6, '0').slice(0, 6)) / 1000);
}

/**
 * A link that opens a message in its thread pane (a reply in its parent's thread) in Slack's web client. The
 * workspace's own /archives/ permalink stops on Slack's "open the desktop app" page instead.
 */
export function slackPermalink(
  teamId: string,
  conversationId: string,
  ts: string,
  threadTs: string | null,
): string | undefined {
  const thread = threadTs ?? ts;
  if (!/^[A-Z][A-Z0-9]+$/.test(teamId) || !/^[A-Z][A-Z0-9]+$/.test(conversationId)) return undefined;
  if (!/^\d+\.\d+$/.test(thread)) return undefined;
  return `https://app.slack.com/client/${teamId}/${conversationId}/thread/${conversationId}-${thread}`;
}

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };

/**
 * A user mention waits as `U+E000 index U+E001` (private-use characters)
 * until the bold spans and the code are known. Meanwhile a U+E000 that the
 * message holds is written as `U+E000 U+E002`, so it never reads as a mention.
 */
const MENTION = /\uE000(\d{1,6})\uE001/g;
const HELD = /\uE000(?:(\d{1,6})\uE001|\uE002)/y;
/** Slack's bold and strike: no space just inside either edge. Bounded classes only. */
const BOLD = /(^|[\s(])\*([^*\s](?:[^*\n]{0,498}[^*\s])?)\*(?=$|[\s).,!?:;])/g;
const STRIKE = /(^|[\s(])~([^~\s](?:[^~\n]{0,498}[^~\s])?)~(?=$|[\s).,!?:;])/g;

/**
 * Write each held mention: in bold (preserve-source-formatting D7), but
 * plain inside a code span or a code block, and restore each held U+E000.
 */
function placeMentions(text: string, mentions: readonly string[]): string {
  const out: string[] = [];
  let copied = 0;
  let block = false;
  let span = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '`') {
      if (text.startsWith('```', i)) {
        if (!span) block = !block;
        i += 2;
      } else if (!block) span = !span;
    } else if (char === '\n') span = false;
    else if (char === '\uE000') {
      HELD.lastIndex = i;
      const held = HELD.exec(text);
      if (!held) continue;
      const name = held[1] === undefined ? undefined : mentions[Number(held[1])];
      // A label is read after the hold, so it can hold U+E000 U+E002 too.
      const shown = name?.replaceAll('\uE000\uE002', '\uE000');
      out.push(text.slice(copied, i), shown === undefined ? '\uE000' : block || span ? shown : `**${shown}**`);
      copied = i + held[0].length;
      i = copied - 1;
    }
  }
  out.push(text.slice(copied));
  return out.join('');
}

/**
 * Slack mrkdwn → plain text that reads as Markdown: user, channel and group
 * mentions become names (a user mention in bold, `**@Name**`, but plain
 * inside a bold span or code), `<url|label>` becomes `[label](url)`, Slack's
 * `*bold*` and `~strike~` become Markdown's. Bounded patterns only.
 * Known limit: a name is written as it is. Markdown can read a `*`, `_` or
 * `~` in a name as a mark. Names are not escaped, because the stored text
 * must not hold backslashes.
 */
export function slackText(
  text: string,
  names: { user(id: string): string | null; channel(id: string): string | null },
): string {
  const mentions: string[] = [];
  const tokens = text.replace(/\uE000/g, '\uE000\uE002').replace(/<([^<>\n]{1,2000})>/g, (_all, inner: string) => {
    const [target = '', label] = inner.split('|', 2) as [string, string | undefined];
    if (target.startsWith('@')) {
      const id = target.slice(1);
      mentions.push(`@${label ?? names.user(id) ?? id}`);
      return `\uE000${mentions.length - 1}\uE001`;
    }
    if (target.startsWith('#')) {
      const id = target.slice(1);
      return `#${label ?? names.channel(id) ?? id}`;
    }
    if (target.startsWith('!subteam^')) return label ?? '@group';
    if (target.startsWith('!date^')) return label ?? '';
    if (target.startsWith('!')) return `@${target.slice(1)}`;
    if (/^(https?|mailto):/i.test(target)) {
      const shown = label ?? target.replace(/^mailto:/i, '');
      return shown === target ? target : `[${shown}](${target})`;
    }
    return label ?? target;
  });
  const marked = tokens
    .replace(/&(lt|gt|amp);/g, (e) => ENTITIES[e] ?? e)
    .replace(
      BOLD,
      (_all, lead: string, inner: string) =>
        `${lead}**${inner.replace(MENTION, (held: string, index: string) => mentions[Number(index)] ?? held)}**`,
    )
    .replace(STRIKE, '$1~~$2~~');
  return placeMentions(marked, mentions);
}

export interface SlackMapContext {
  teamId: string;
  selfId: string;
  conversationId: string;
  conversationKind: SlackConversationKind;
  /** `#name` for channels, else the DM/group DM's own name (derived when empty). */
  conversationName: string;
  /** Members of a DM or group DM (the user included or not); empty for channels. */
  members: readonly string[];
  /** The name the profile shows for a user (display name, else real name), or null. */
  userName(id: string): string | null;
  isBot(id: string): boolean;
  channelName(id: string): string | null;
  files: readonly SlackFileRow[];
}

function party(ctx: SlackMapContext, userId: string): SlackParty {
  return {
    userId,
    value: slackHandle(ctx.teamId, userId),
    name: userId === ctx.selfId ? null : ctx.userName(userId),
    bot: ctx.isBot(userId),
  };
}

/** Reactions folded by emoji, with who reacted as workspace handles (Slack may list fewer people than its count). */
function reactions(raw: string | null, selfId: string, teamId: string): SlackReaction[] {
  if (!raw) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: SlackReaction[] = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const { name, count, users } = r as { name?: unknown; count?: unknown; users?: unknown };
    if (typeof name !== 'string' || !name) continue;
    const ids = Array.isArray(users)
      ? [...new Set(users.filter((u): u is string => typeof u === 'string' && /^[UWB][A-Z0-9]+$/.test(u)))]
      : [];
    const listed = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : ids.length;
    const n = Math.max(listed, ids.length);
    if (n <= 0) continue;
    out.push({ emoji: name, count: n, self: ids.includes(selfId), users: ids.map((id) => slackHandle(teamId, id)) });
  }
  return out;
}

function attachment(f: SlackFileRow): SlackAttachment {
  return {
    key: f.file_id,
    name: f.name || null,
    title: f.title || null,
    mimeType: f.mimetype || null,
    size: Number.isSafeInteger(f.size) && f.size > 0 ? f.size : null,
    mode: f.mode || 'hosted',
    downloadable: f.downloadable === 1,
    // Only a file without bytes keeps a link: the document the person shared, never a Slack file address.
    externalUrl: f.downloadable === 1 ? null : slackExternalLink(f.external_url),
  };
}

/** The name of a DM or group DM from its members, when Slack gave none. */
export function derivedConversationName(
  kind: SlackConversationKind,
  members: readonly string[],
  selfId: string,
  userName: (id: string) => string | null,
): string {
  const others = members.filter((m) => m !== selfId);
  if (kind === 'im') return others[0] ? (userName(others[0]) ?? others[0]) : '';
  const first = others.slice(0, 3).map((m) => (userName(m) ?? m).split(/\s+/)[0] ?? m);
  return others.length > 3 ? `${first.join(', ')} +${others.length - 3}` : first.join(', ');
}

/**
 * A conversation's name and DM members as a message maps them: the other person of a DM, a group DM's listed
 * members, none for a channel. Acquisition and a confirmed send both map through it, so a sent message has the
 * parties an acquired one in the same conversation has.
 */
export function slackConversationContext(
  target: { kind: SlackConversationKind; name: string; conversationId: string },
  stored: { name?: string | null; dm_user: string | null; members: string | null } | null,
  selfId: string,
  userName: (id: string) => string | null,
): { name: string; members: string[] } {
  let members: string[] = [];
  if (target.kind === 'im') {
    const other = stored?.dm_user ?? null;
    members = other ? [other] : [];
  } else if (target.kind === 'mpim' && stored?.members) {
    try {
      const list: unknown = JSON.parse(stored.members);
      if (Array.isArray(list)) members = list.filter((x): x is string => typeof x === 'string');
    } catch {
      /* none */
    }
  }
  const name =
    target.kind === 'channel' || target.kind === 'private'
      ? `#${(target.name || stored?.name || target.conversationId).replace(/^#/, '')}`
      : target.name && !target.name.startsWith('mpdm-')
        ? target.name
        : derivedConversationName(target.kind, members, selfId, userName);
  return { name, members };
}

export function mapSlackMessage(row: SlackMessageRow, ctx: SlackMapContext): Payload | null {
  if (!/^\d{9,11}\.\d{6}$/.test(row.ts)) return null;
  const senderId = row.user_id ?? row.bot_id;
  const sender = senderId && /^[UWB][A-Z0-9]+$/.test(senderId) ? party(ctx, senderId) : null;
  const outgoing = sender?.userId === ctx.selfId;
  const dm = ctx.conversationKind === 'im' || ctx.conversationKind === 'mpim';
  const self = party(ctx, ctx.selfId);
  const members: SlackParty[] = [];
  const seen = new Set<string>();
  for (const id of dm ? ctx.members : []) {
    if (id === ctx.selfId || seen.has(id) || !/^[UWB][A-Z0-9]+$/.test(id)) continue;
    seen.add(id);
    members.push(party(ctx, id));
  }
  let participants: SlackParticipant[];
  if (outgoing) {
    participants = [
      { role: 'sender', self: true, party: self },
      ...members.map((p): SlackParticipant => ({ role: 'to', self: false, party: p })),
    ];
  } else {
    participants = [
      ...(sender ? [{ role: 'sender' as const, self: false, party: sender }] : []),
      ...(dm ? [{ role: 'to' as const, self: true, party: self }] : []),
      ...members
        .filter((p) => p.userId !== sender?.userId)
        .map((p): SlackParticipant => ({ role: 'to', self: false, party: p })),
    ];
  }
  const files = ctx.files.map(attachment);
  const body = slackText(row.text ?? '', { user: ctx.userName, channel: ctx.channelName }).trim();
  const threadTs = row.thread_ts && /^\d{9,11}\.\d{6}$/.test(row.thread_ts) ? row.thread_ts : null;
  const deepLink = slackPermalink(ctx.teamId, ctx.conversationId, row.ts, threadTs);
  return {
    source: 'slack',
    type: 'message',
    nativeKey: slackMessageKey(ctx.conversationId, row.ts),
    teamId: ctx.teamId,
    conversationId: ctx.conversationId,
    conversation: { kind: ctx.conversationKind, name: ctx.conversationName, members },
    ts: row.ts,
    threadTs,
    replyCount: Number.isSafeInteger(row.reply_count) && row.reply_count > 0 ? row.reply_count : 0,
    sender,
    participants,
    direction: outgoing ? 'outgoing' : 'incoming',
    system: row.subtype !== null && SYSTEM_SUBTYPES.has(row.subtype),
    subtype: row.subtype,
    mentionsSelf: row.mentions_self === 1,
    editedAt: row.edited_ts && /^\d{9,11}\.\d{1,6}$/.test(row.edited_ts) ? slackTsMs(row.edited_ts) : null,
    attachments: files,
    reactions: reactions(row.reactions, ctx.selfId, ctx.teamId),
    context: 'work',
    title: null,
    timestamp: slackTsMs(row.ts),
    body,
    bodyFormat: 'text',
    bodyStatus: body ? 'ok' : 'source-empty',
    ...(deepLink ? { deepLink } : {}),
  };
}

export function mapSlackProfile(
  user: SlackUserRow,
  ctx: { teamId: string; selfId: string; region: string },
): Payload | null {
  if (!/^[UWB][A-Z0-9]+$/.test(user.id)) return null;
  const email = user.email && /^[^@\s]+@[^@\s]+$/.test(user.email.trim()) ? user.email.trim().toLowerCase() : null;
  const phone = user.phone ? toE164(user.phone, ctx.region) : null;
  const realName = user.real_name?.trim() || null;
  const displayName = user.display_name?.trim() || null;
  const jobTitle = user.title?.trim() || null;
  return {
    source: 'slack',
    type: 'profile',
    nativeKey: slackProfileKey(user.id),
    teamId: ctx.teamId,
    userId: user.id,
    handle: slackHandle(ctx.teamId, user.id),
    realName,
    displayName,
    jobTitle,
    email,
    phone,
    bot: user.is_bot === 1 || user.is_app === 1 || user.id.startsWith('B'),
    deactivated: user.is_deleted === 1,
    external: user.team_id !== null && user.team_id !== ctx.teamId && !user.team_id.startsWith('E'),
    self: user.id === ctx.selfId,
    context: 'work',
    title: realName ?? displayName ?? user.name,
    timestamp: null,
    body: jobTitle ?? '',
    bodyFormat: 'text',
    bodyStatus: jobTitle ? 'ok' : 'source-empty',
  };
}
