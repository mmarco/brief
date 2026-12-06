/**
 * The slacrawl.db schema the pinned slacrawl fork (slacrawl.lock.json)
 * produces, and the columns Brief's reader relies on (add-slack-source, D115).
 * Two versions are pinned: upstream slacrawl's `PRAGMA user_version` and the
 * fork's own `brief_ext.version`, so an upstream merge and a fork change are
 * detected apart. A store at any other version, or missing any of these
 * columns, is refused before a row is read (`slack-schema-drift`).
 *
 * Upgrading the fork: bump slacrawl.lock.json, run
 * `node scripts/capture-slacrawl-schema.mjs`, set both versions to what it
 * prints, and make schema.test.ts pass against __fixtures__/schema-shapes.json.
 */
export const SLACRAWL_SCHEMA_VERSION = 8;
/**
 * 1: catalog, sections, prefs, counts, suggestions. 2: brief_threads (the
 * followed-threads view) and brief_sweep_hits / brief_sweep_state (the
 * per-conversation thread-reply sweep). 3: brief_thread_counts and
 * brief_thread_counts_by_channel (client.counts' threads section). 4: brief_send_ledger (durable text sends). 5:
 * brief_erasures (Delete from Brief's offline local erase, brief-v0.2.6; erase-helper-cached-records). 6: brief_emoji
 * (the workspace's custom emoji list, brief-v0.2.8; add-slack-custom-emoji-images). 7: no new table; the commands
 * `react` and `reaction-status` (brief-v0.2.9; add-emoji-reactions-and-picker D3).
 */
export const SLACK_EXT_VERSION = 7;
/**
 * The oldest extension whose helper has the reaction commands. A store below it was written by a helper without them
 * (the Windows build stays at 5): Brief reads it and sends text as before, and reports reactions as unavailable.
 */
export const SLACK_REACTIONS_EXT_VERSION = 7;
/**
 * The oldest extension the reader still opens. The Windows helper is a separate pinned source build
 * (resources/windows-helpers/slacrawl.build.lock.json) that can lag the macOS release: a store it wrote stays at 5,
 * has no brief_emoji, and reads as before with no custom emoji.
 */
export const SLACK_EXT_MIN_VERSION = 5;
/** Tables that exist only from an extension version on; the reader requires them only at or after it. */
export const SLACRAWL_TABLE_SINCE_EXT: Readonly<Record<string, number>> = { brief_emoji: 6 };

export const SLACRAWL_REQUIRED_COLUMNS = {
  channels: ['id', 'workspace_id', 'name', 'kind', 'is_private', 'is_archived', 'raw_json'],
  users: [
    'id',
    'workspace_id',
    'name',
    'real_name',
    'display_name',
    'title',
    'is_bot',
    'is_deleted',
    'raw_json',
    'updated_at',
  ],
  messages: [
    'channel_id',
    'ts',
    'workspace_id',
    'user_id',
    'subtype',
    'thread_ts',
    'text',
    'reply_count',
    'latest_reply',
    'edited_ts',
    'deleted_ts',
    'raw_json',
  ],
  message_files: [
    'channel_id',
    'ts',
    'file_id',
    'name',
    'title',
    'mimetype',
    'mode',
    'size',
    'url_private',
    'url_private_download',
    'deleted_at',
  ],
  message_mentions: ['channel_id', 'ts', 'mention_type', 'target_id', 'deleted_at'],
  brief_ext: ['id', 'version'],
  brief_self: ['team_id', 'team_name', 'team_domain', 'team_url', 'enterprise_id', 'user_id', 'user_name'],
  brief_catalog: [
    'conversation_id',
    'kind',
    'name',
    'user_id',
    'is_member',
    'is_archived',
    'starred',
    'muted',
    'priority',
    'member_count',
  ],
  brief_sections: ['section_id', 'name', 'emoji', 'type', 'position'],
  brief_section_members: ['section_id', 'conversation_id'],
  brief_prefs: ['key', 'value'],
  brief_counts: ['conversation_id', 'kind', 'last_read', 'latest', 'mention_count', 'has_unreads'],
  brief_suggestions: ['conversation_id', 'from_me', 'mentions', 'last_ts'],
  brief_threads: ['conversation_id', 'thread_ts', 'latest_reply', 'last_read', 'reply_count', 'subscribed'],
  brief_sweep_hits: ['conversation_id', 'reply_ts', 'thread_ts'],
  brief_sweep_state: ['conversation_id', 'status', 'error_code', 'newest_hit_ts', 'pages'],
  brief_thread_counts: ['id', 'has_unreads', 'mention_count'],
  brief_thread_counts_by_channel: ['conversation_id', 'unread_count', 'mention_count'],
  brief_emoji: ['team_id', 'name', 'url', 'alias_for', 'updated_at'],
  brief_send_ledger: [
    'client_message_id',
    'attempt_id',
    'payload_digest',
    'team_id',
    'self_id',
    'conversation_id',
    'thread_ts',
    'authorization_id',
    'dispatched_at',
    'state',
    'code',
    'retry_after',
    'ts',
    'raw_message',
    'updated_at',
  ],
} as const satisfies Record<string, readonly string[]>;
