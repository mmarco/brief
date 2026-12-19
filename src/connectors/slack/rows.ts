/**
 * The value types of a Slack workspace's reads (add-slack-source; add-browser-session-sources D14): what the workspace
 * source's view returns and what the mapper takes. Timestamps stay Slack's "seconds.micros" strings here; the mapper
 * converts.
 */

export interface SlackSelfRow {
  team_id: string;
  team_name: string;
  team_domain: string;
  team_url: string;
  enterprise_id: string;
  user_id: string;
  user_name: string;
}

export interface SlackCatalogRow {
  conversation_id: string;
  kind: 'channel' | 'private' | 'im' | 'mpim';
  name: string;
  /** The other person of a DM. */
  user_id: string;
  member_ids: string[] | null;
  is_member: number;
  is_archived: number;
  starred: number;
  muted: number;
  priority: number | null;
  member_count: number | null;
  section_id: string | null;
  section_name: string | null;
  /** From client.counts; null when the conversation was not in the last read. */
  last_read: string | null;
  latest: string | null;
  mention_count: number | null;
  has_unreads: number | null;
  /** From the suggestion search; null when the search never saw it. */
  from_me: number | null;
  mentions: number | null;
  last_ts: string | null;
}

export interface SlackMessageRow {
  channel_id: string;
  ts: string;
  workspace_id: string;
  user_id: string | null;
  bot_id: string | null;
  subtype: string | null;
  thread_ts: string | null;
  text: string;
  incomplete?: boolean;
  structured?: boolean;
  reply_count: number;
  latest_reply: string | null;
  edited_ts: string | null;
  /** JSON array of Slack reactions ([{name, users, count}]), or null. */
  reactions: string | null;
  /** A thread parent's read point and whether the user follows it (user-token reads only). */
  thread_last_read: string | null;
  thread_subscribed: number | null;
  mentions_self: number;
}

export interface SlackFileRow {
  channel_id: string;
  ts: string;
  file_id: string;
  name: string;
  title: string;
  mimetype: string | null;
  mode: string | null;
  size: number;
  downloadable: number;
  /**
   * An external file's own address: Slack's `external_url`, else the address
   * an `external` file points at. A candidate only: the mapper keeps it only
   * through slackExternalLink (https, never a Slack host or token).
   */
  external_url: string | null;
}

export interface SlackUserRow {
  id: string;
  name: string;
  real_name: string | null;
  display_name: string | null;
  title: string | null;
  is_bot: number;
  is_deleted: number;
  is_app: number;
  email: string | null;
  phone: string | null;
  team_id: string | null;
}

/** One thread of the followed-threads view, as the last read of it held it. */
export interface SlackFollowedThreadRow {
  conversation_id: string;
  thread_ts: string;
  latest_reply: string;
  last_read: string;
  reply_count: number;
  subscribed: number;
}

/** One conversation's last thread-reply search. */
export interface SlackSweepStateRow {
  conversation_id: string;
  status: 'ok' | 'unsupported' | 'error';
  error_code: string;
  newest_hit_ts: string;
  pages: number;
}

/** client.counts' threads section: followed threads have unread replies, and in which conversations. */
export interface SlackThreadCountsRow {
  has_unreads: number;
  mention_count: number;
  channels: Array<{ conversation_id: string; unread_count: number; mention_count: number }>;
}

/** A thread reply the search found: no text, only where it is. */
export interface SlackSweepHitRow {
  conversation_id: string;
  reply_ts: string;
  thread_ts: string;
}

export interface SlackConversationRow {
  id: string;
  name: string;
  kind: string;
  is_private: number;
  is_archived: number;
  /** JSON array of member user ids (group DMs). */
  members: string | null;
  /** The other person of a DM. */
  dm_user: string | null;
}

/** One listed custom emoji: its image address, or the name it is an alias of. Exactly one of the two is set. */
export interface SlackEmojiRow {
  name: string;
  url: string | null;
  alias_for: string | null;
}
