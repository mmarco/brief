/**
 * The table rules of the sample step (add-personal-test-profiles design D4). Every table of the profile database has
 * exactly one rule, and the sampler stops before it changes anything when a table with rows has none. A test compares
 * this map with the tables of `LATEST_SCHEMA_VERSION`.
 *
 * The root of the sample is `source_records`: the sampler keeps the records of the chosen conversations and deletes
 * the others. Then it removes, until nothing changes, each row that refers to a removed row:
 * - by a declared foreign key (always, for every table: SET NULL keys are cleared, all other keys remove the row);
 * - by a `match` of the rule: a reference that the schema does not declare (a record, an account, a Contact, an
 *   identity), or a container that stays only while a kept row uses it (a chat, a thread, a calendar series);
 * - by the custom statements of the rule (conversation marks, Contacts, Ask chats).
 *
 * Rule kinds:
 * - `follow`: declared foreign keys are enough; the rows are account state or children of a record.
 * - `keep`: the whole table stays: settings, singletons and global progress, which refer to no conversation.
 * - `empty`: the sampler deletes every row. These table families are not sampled:
 *   - derived data, which group 5 or the app builds again: the search index (`rag_*`, `rag_vec`), the file index of
 *     images and PDF pages with its settings and request count (`file_index_*`), row summaries and priority
 *     answers (`inbox_priority_*` caches), group suggestions (`contact_group_suggestion_*`), progress of derived work;
 *   - send history and send work (`imessage_send_*`, `whatsapp_send_*`, `slack_send_*`, `message_reaction_requests`,
 *     `chat_send_dismissals`, `teams_attempts`): their rows name conversations inside JSON snapshots, and a fixture
 *     keeps no send in flight;
 *   - queues and jobs that name files or native keys (`*_file_cleanup`, `source_file_relocations`,
 *     `source_record_purges`, `source_snapshot_*`, `source_batch_receipts`, `chat_mark_read_*`);
 *   - `app_launch_location`, which can name a removed item.
 * - `shadow`: managed by its virtual table (an FTS5 or vec0 table); the sampler never writes it.
 */

export type RuleKind = 'follow' | 'keep' | 'empty' | 'shadow';

/**
 * A row of the table stays only when a row of `table` matches it: column `columns[i]` equals `table.to[i]`. When
 * `nullable`, a row with a NULL in `columns` stays. `where` qualifies the rows of the table (alias `t`) or of the
 * matched table (alias `p`).
 */
export interface Match {
  columns: readonly string[];
  table: string;
  to: readonly string[];
  nullable?: boolean;
  where?: string;
}

export interface TableRule {
  kind: RuleKind;
  match?: readonly Match[];
  /** Custom DELETE or UPDATE statements; each runs on every pass. */
  sql?: readonly string[];
  /** For `empty`: the statements that empty the table, when a plain DELETE cannot. */
  emptySql?: readonly string[];
  /** The table exists only at run time (not made by a migration). */
  runtime?: boolean;
}

const follow: TableRule = { kind: 'follow' };
const keep: TableRule = { kind: 'keep' };
const empty: TableRule = { kind: 'empty' };
const shadow: TableRule = { kind: 'shadow' };

const record = (column: string, nullable = true): Match => ({
  columns: [column],
  table: 'source_records',
  to: ['id'],
  nullable,
});
const account = (column: string): Match => ({
  columns: [column],
  table: 'source_accounts',
  to: ['id'],
  nullable: true,
});
const contact = (column: string): Match => ({ columns: [column], table: 'contacts', to: ['id'], nullable: true });
const identity = (kind: string, value: string): Match => ({
  columns: [kind, value],
  table: 'contact_identities',
  to: ['identity_kind', 'identity_value'],
});

/** The Inbox sources: their message table and native conversation column (src/db/inbox/inboxIdentity.ts). */
export interface ConversationSource {
  source: string;
  table: string;
  native: string;
}

/**
 * Rows keyed by (source, account_key, identity_kind, native_conversation_id), as conversationDone.ts and
 * attentionConversationRules.ts match them: a row stays while a kept message of its conversation exists.
 */
export function conversationMarkSql(table: string, sources: readonly ConversationSource[]): string {
  const kept = sources
    .map(
      ({ source, table: messages, native }) => `(t.source='${source}' AND EXISTS(SELECT 1 FROM source_accounts sa
        JOIN ${messages} m ON m.account_id=sa.id WHERE sa.source=t.source AND sa.account_key=t.account_key
        AND ((t.identity_kind='native' AND m.${native}=t.native_conversation_id)
          OR (t.identity_kind='record' AND m.record_id=t.native_conversation_id))))`,
    )
    .join(' OR ');
  return `DELETE FROM ${table} AS t WHERE NOT (${kept})`;
}

/** Rows keyed by (account_id, source, `column`): a row stays while a kept message of that conversation exists. */
export function accountConversationSql(
  table: string,
  column: string,
  sources: readonly ConversationSource[],
  nullable = false,
): string {
  const kept = sources
    .map(
      ({ source, table: messages, native }) =>
        `(t.source='${source}' AND EXISTS(SELECT 1 FROM ${messages} m WHERE m.account_id=t.account_id AND m.${native}=t.${column}))`,
    )
    .join(' OR ');
  return `DELETE FROM ${table} AS t WHERE ${nullable ? `t.${column} IS NOT NULL AND ` : ''}NOT (${kept})`;
}

/** Mail stars keyed by a record or by the native thread (inboxMailStars.ts). */
function mailStarSql(sources: readonly ConversationSource[]): string {
  const kept = sources
    .map(
      ({ source, table: messages, native }) => `(t.source='${source}' AND EXISTS(SELECT 1 FROM ${messages} m
        WHERE m.account_id=t.account_id AND ((t.identity_kind='record' AND m.record_id=t.identity_id)
          OR (t.identity_kind='native' AND m.${native}=t.identity_id))))`,
    )
    .join(' OR ');
  return `DELETE FROM inbox_mail_stars AS t WHERE NOT (${kept})`;
}

const RECORD_MISSING = (column: string): string =>
  `${column} IS NOT NULL AND NOT EXISTS(SELECT 1 FROM source_records r WHERE r.id=${column})`;

/** An Ask chat stays only when every record that it refers to is kept. Its children follow by foreign key. */
const ASK_CHATS_SQL = `DELETE FROM chats WHERE
  EXISTS(SELECT 1 FROM chat_context_items x WHERE x.chat_id=chats.id AND (${RECORD_MISSING('x.source_record_id')}))
  OR EXISTS(SELECT 1 FROM ask_source_version_refs x WHERE x.chat_id=chats.id AND (${RECORD_MISSING('x.record_id')}))
  OR EXISTS(SELECT 1 FROM chat_tool_calls c JOIN ask_tool_result_manifests x ON x.tool_call_id=c.id
    WHERE c.chat_id=chats.id AND (${RECORD_MISSING('x.record_id')}))
  OR EXISTS(SELECT 1 FROM chat_tool_calls c JOIN ask_tool_result_segment_owners x ON x.tool_call_id=c.id
    WHERE c.chat_id=chats.id AND (${RECORD_MISSING('x.record_id')}))
  OR EXISTS(SELECT 1 FROM chat_tool_calls c JOIN ask_file_evidence x ON x.tool_call_id=c.id
    WHERE c.chat_id=chats.id AND (${RECORD_MISSING('x.record_id')}))
  OR EXISTS(SELECT 1 FROM chat_tool_calls c,
    json_each(CASE WHEN json_valid(c.record_ids_json) AND json_type(c.record_ids_json)='array' THEN c.record_ids_json ELSE '[]' END) j
    WHERE c.chat_id=chats.id AND (${RECORD_MISSING('j.value')}))`;

/**
 * A Contact stays while a kept row refers to it: a kept record's participant, a kept card or card identifier, or a
 * holder of a kept participant's identity (the evidence kinds of liveIdentitySql in contactIdentities.ts).
 */
const CONTACTS_SQL = `DELETE FROM contacts WHERE id NOT IN (
  SELECT ci.contact_id FROM contact_identities ci WHERE ci.contact_id IS NOT NULL AND (
    (ci.identity_kind='card' AND EXISTS(SELECT 1 FROM contact_source_cards a WHERE a.record_id=ci.identity_value))
    OR EXISTS(SELECT 1 FROM source_participant_identifiers p
      WHERE p.identity_kind=ci.identity_kind AND p.identity_value=ci.identity_value)
    OR EXISTS(SELECT 1 FROM contact_card_identifiers k
      WHERE k.kind=ci.identity_kind AND k.normalized_value=ci.identity_value))
  UNION SELECT contact_id FROM contact_source_cards WHERE contact_id IS NOT NULL
  UNION SELECT h.contact_id FROM contact_identity_holders h WHERE EXISTS(SELECT 1 FROM source_participant_identifiers p
    WHERE p.identity_kind=h.identity_kind AND p.identity_value=h.identity_value))`;

/** A star names a record (`note`, `drive`, `attachment`) or a Brief-added file (`added`), knowledgeStorage.ts. */
const KNOWLEDGE_STARS_SQL = `DELETE FROM knowledge_stars WHERE
  (kind<>'added' AND NOT EXISTS(SELECT 1 FROM source_records r WHERE r.id=knowledge_stars.item_id))
  OR (kind='added' AND NOT EXISTS(SELECT 1 FROM knowledge_added_files f WHERE f.id=knowledge_stars.item_id))`;

/** The attachment tables by source (RECORD_FILE_OWNERS of src/db/source/sourceRecordFiles.ts). */
export function sourceFileNamesSql(owners: Readonly<Record<string, string>>): string {
  const kept = Object.entries(owners)
    .map(
      ([source, attachments]) =>
        `(t.source='${source}' AND EXISTS(SELECT 1 FROM ${attachments} a WHERE a.id=t.attachment_id))`,
    )
    .join(' OR ');
  return `DELETE FROM source_file_names AS t WHERE t.attachment_id IS NOT NULL AND NOT (${kept})`;
}

/** Builds the rule map. The conversation sources and the attachment owners come from their code owners. */
export function tableRules(
  sources: readonly ConversationSource[],
  attachmentOwners: Readonly<Record<string, string>>,
): Readonly<Record<string, TableRule>> {
  const chatSources = sources.filter(({ source }) => ['imessage', 'whatsapp', 'slack', 'teams'].includes(source));
  const mailSources = sources.filter(({ source }) => ['gmail', 'apple-mail', 'outlook-mail'].includes(source));
  return {
    // The root. The sampler deletes the records that it does not keep.
    source_records: follow,
    // An account stays while it holds a kept record.
    source_accounts: { kind: 'follow', match: [{ columns: ['id'], table: 'source_records', to: ['account_id'] }] },
    source_kinds: keep,
    schema_migrations: keep,
    source_model_state: keep,
    source_renormalization_progress: keep,
    source_version_backfill_progress: keep,
    source_retention_operations: keep,
    source_record_suppressions: keep,
    source_projection_targets: keep,
    source_projection_work: follow,
    source_connections: follow,
    source_checkpoints: follow,
    source_sync_schedule: follow,
    source_set_aside_items: follow,
    source_participant_identifiers: follow,
    source_evidence_representations: follow,
    source_record_versions: { kind: 'follow', match: [record('record_id', false)] },
    source_record_lifecycle: { kind: 'follow', match: [record('record_id', false)] },
    source_version_attachment_copies: { kind: 'follow', match: [record('record_id', false)] },
    source_file_names: { kind: 'follow', match: [account('account_id')], sql: [sourceFileNamesSql(attachmentOwners)] },
    source_file_relocations: empty,
    source_record_purges: empty,
    source_record_purge_receipts: empty,
    source_snapshot_runs: empty,
    source_snapshot_seen: empty,
    source_batch_receipts: empty,
    record_read_state: follow,
    email_record_opens: follow,
    email_image_uses: follow,
    email_image_cache: {
      kind: 'follow',
      match: [{ columns: ['url_hash'], table: 'email_image_uses', to: ['url_hash'] }],
    },
    message_stars: { kind: 'follow', match: [record('record_id', false)] },
    message_reaction_requests: empty,
    // Dismissals of send parts (messaging-polish D9): the send stores are emptied, so their dismissals go too.
    chat_send_dismissals: empty,

    // Settings and singletons.
    account_mode_kinds: follow,
    account_mode_state: keep,
    app_launch_location: empty,
    chat_navigation_state: keep,
    inbox_navigation_state: keep,
    inbox_attention_policy: keep,
    inbox_attention_accounts: follow,
    inbox_message_attention: keep,
    inbox_priorities: keep,
    inbox_priority_state: keep,
    inbox_priority_answers: empty,
    inbox_priority_decision_cache: empty,
    inbox_priority_ranking_cache: empty,
    inbox_priority_row_summaries: empty,
    inbox_mail_stars: { kind: 'follow', sql: [mailStarSql(mailSources)] },
    inbox_conversation_answered: { kind: 'keep', sql: [conversationMarkSql('inbox_conversation_answered', sources)] },
    inbox_conversation_done: { kind: 'keep', sql: [conversationMarkSql('inbox_conversation_done', sources)] },
    attention_conversation_overrides: {
      kind: 'keep',
      sql: [conversationMarkSql('attention_conversation_overrides', sources)],
    },
    conversation_star_opt_outs: {
      kind: 'follow',
      sql: [accountConversationSql('conversation_star_opt_outs', 'conversation_id', sources)],
    },
    knowledge_added_files: keep,
    knowledge_revision: keep,
    knowledge_stars: { kind: 'keep', sql: [KNOWLEDGE_STARS_SQL] },
    browser_accounts: keep,
    browser_signed_in_records: keep,
    browser_site_data_removals: keep,
    browser_upgrade_steps: keep,
    microsoft_accounts: keep,
    microsoft_account_addresses: follow,

    // Search index and other derived data: group 5 builds them again.
    rag_documents: empty,
    rag_chunks: empty,
    rag_account_state: empty,
    rag_vec_cleanup: empty,
    rag_model_state: keep,
    rag_fts: { kind: 'empty', emptySql: ["INSERT INTO rag_fts(rag_fts) VALUES('delete-all')"] },
    rag_fts_config: shadow,
    rag_fts_data: shadow,
    rag_fts_docsize: shadow,
    rag_fts_idx: shadow,
    // The vector table of the retrieval worker (src/db/rag/schema.ts); the worker makes it again at start.
    rag_vec: { kind: 'empty', runtime: true, emptySql: ['DROP TABLE rag_vec'] },
    // The file index of images and PDF pages (migration 129), its settings and its monthly request count.
    file_index_files: empty,
    file_index_pages: empty,
    file_index_chunks: empty,
    file_index_fts: { kind: 'empty', emptySql: ["INSERT INTO file_index_fts(file_index_fts) VALUES('delete-all')"] },
    file_index_fts_config: shadow,
    file_index_fts_data: shadow,
    file_index_fts_docsize: shadow,
    file_index_fts_idx: shadow,
    file_index_config: empty,
    file_index_usage: empty,

    // Ask chats.
    chats: { kind: 'keep', sql: [ASK_CHATS_SQL] },
    chat_messages: follow,
    chat_tool_calls: follow,
    chat_context_items: { kind: 'follow', match: [account('source_account_id')] },
    chat_contact_links: { kind: 'follow', match: [contact('contact_id')] },
    ask_source_version_refs: follow,
    ask_tool_result_manifests: follow,
    ask_tool_result_segment_owners: follow,
    // A cited file page: its record decides the chat (ASK_CHATS_SQL); an added file stays (knowledge_added_files).
    ask_file_evidence: follow,

    // Chat drafts, favorites and follow choices: they name conversations.
    chat_drafts: { kind: 'follow', sql: [accountConversationSql('chat_drafts', 'conversation_id', chatSources)] },
    chat_draft_recipients: { kind: 'follow', match: [contact('contact_id')] },
    chat_draft_files: follow,
    chat_draft_file_jobs: follow,
    chat_draft_file_cleanup: empty,
    chat_draft_slack_compositions: follow,
    chat_favorites: {
      kind: 'follow',
      match: [contact('contact_id'), contact('search_contact_id')],
      sql: [accountConversationSql('chat_favorites', 'conversation_id', chatSources, true)],
    },
    chat_follow_overrides: {
      kind: 'follow',
      sql: [accountConversationSql('chat_follow_overrides', 'conversation_id', chatSources)],
    },
    chat_mark_read_jobs: empty,
    chat_mark_read_accounts: empty,
    chat_mark_read_records: empty,
    chat_read_observations: follow,
    chat_unread_starts: follow,

    // Contacts: a Contact stays while a kept row refers to it; identity rows follow their Contact.
    contacts: { kind: 'keep', sql: [CONTACTS_SQL] },
    contact_identities: follow,
    contact_id_redirects: follow,
    contact_identity_holders: { kind: 'follow', match: [identity('identity_kind', 'identity_value')] },
    contact_identity_kinds: { kind: 'keep', match: [identity('identity_kind', 'identity_value')] },
    contact_source_cards: follow,
    contact_card_identifiers: follow,
    contact_card_match_keys: follow,
    // A profile lives on its Brief-local identity ('local', local_id): contactIdentities.ts.
    contact_profiles: {
      kind: 'keep',
      match: [
        {
          columns: ['local_id'],
          table: 'contact_identities',
          to: ['identity_value'],
          where: "p.identity_kind='local'",
        },
      ],
    },
    contact_decisions: { kind: 'keep', match: [identity('a_kind', 'a_value'), identity('b_kind', 'b_value')] },
    contact_historical_name_links: {
      kind: 'keep',
      match: [identity('a_kind', 'a_value'), identity('b_kind', 'b_value')],
    },
    contact_name_dismissals: { kind: 'keep', match: [identity('identity_kind', 'identity_value')] },
    contact_name_match_dismissals: keep,
    contact_name_suggestions: { kind: 'keep', match: [identity('identity_kind', 'identity_value')] },
    contact_name_suggestion_evidence: follow,
    contact_name_review_receipts: {
      kind: 'keep',
      match: [contact('contact_id'), identity('identity_kind', 'identity_value')],
    },
    contact_share_labels: { kind: 'keep', match: [identity('identity_kind', 'identity_value')] },
    contact_shares: {
      kind: 'keep',
      match: [identity('identity_kind', 'identity_value'), identity('holder_kind', 'holder_value')],
    },
    contact_recognition_facts: { kind: 'follow', match: [identity('identity_kind', 'identity_value')] },
    contact_recognition_state: keep,
    contact_reply_channels: { kind: 'keep', match: [contact('contact_id'), account('account_id')] },
    contact_favorite_opt_outs: { kind: 'keep', match: [contact('contact_id')] },
    contact_own_addresses: keep,
    contact_priority_defaults: keep,
    contact_cluster_state: keep,
    contact_projection_progress: empty,
    contact_groups: keep,
    contact_group_members: follow,
    contact_group_presentation_local: follow,
    contact_group_presentation_imported: {
      kind: 'keep',
      match: [
        {
          columns: ['source', 'account_key', 'native_group_id'],
          table: 'contact_imported_groups',
          to: ['source', 'account_key', 'native_group_id'],
        },
      ],
    },
    contact_imported_groups: follow,
    contact_imported_group_state: follow,
    // A member names a card by its native key (contactGroups.ts joins it to source_records).
    contact_imported_group_members: {
      kind: 'follow',
      match: [
        { columns: ['account_id', 'native_contact_key'], table: 'source_records', to: ['account_id', 'native_key'] },
      ],
    },
    contact_imported_group_settings: {
      kind: 'keep',
      match: [
        {
          columns: ['source', 'account_key', 'native_group_id'],
          table: 'contact_imported_groups',
          to: ['source', 'account_key', 'native_group_id'],
        },
      ],
    },
    contact_group_suggestion_dismissals: keep,
    contact_group_suggestion_runs: empty,
    contact_group_suggestion_run_inputs: empty,
    contact_group_suggestions: empty,
    contact_group_suggestion_members: empty,
    contact_group_suggestion_evidence: empty,
    contact_group_suggestion_drafts: empty,
    contact_group_suggestion_draft_members: empty,
    contact_group_suggestion_receipts: empty,

    // Mail drafts: a draft that answers or forwards a removed record goes.
    email_compose_drafts: {
      kind: 'follow',
      match: [record('parent_record_id'), record('origin_record_id'), record('reply_parent_record_id')],
    },
    email_compose_attempts: follow,
    email_compose_file_leases: follow,
    email_compose_files: follow,
    email_compose_import_issues: follow,
    email_compose_local_revisions: follow,
    email_compose_native_journal: follow,
    email_compose_operations: follow,
    email_compose_provider_revisions: follow,

    // Gmail.
    gmail_messages: follow,
    gmail_message_headers: follow,
    gmail_message_labels: follow,
    gmail_message_participants: follow,
    gmail_attachments: follow,
    gmail_attachment_downloads: follow,
    gmail_cutover_state: follow,
    gmail_file_cleanup: empty,
    gmail_mute_state: follow,
    gmail_muted_threads: {
      kind: 'follow',
      match: [
        { columns: ['account_id', 'native_thread_id'], table: 'gmail_messages', to: ['account_id', 'thread_id'] },
      ],
    },

    // Apple Mail.
    apple_mail_messages: follow,
    apple_mail_message_headers: follow,
    apple_mail_message_participants: follow,
    apple_mail_attachments: follow,
    apple_mail_attachment_downloads: follow,
    apple_mail_accounts: follow,
    apple_mail_stores: keep,
    apple_mail_control: keep,
    apple_mail_cutover_state: follow,
    apple_mail_disconnect_pending: keep,
    apple_mail_file_cleanup: empty,

    // Outlook mail.
    outlook_mail_messages: follow,
    outlook_mail_message_headers: follow,
    outlook_mail_message_participants: follow,
    outlook_mail_attachments: follow,
    outlook_mail_attachment_downloads: follow,
    outlook_mail_account_state: follow,
    outlook_mail_folders: follow,
    outlook_mail_file_cleanup: empty,

    // Apple Notes, Obsidian, Google Drive: each record is its own unit.
    apple_notes_notes: follow,
    apple_notes_accounts: follow,
    apple_notes_folders: follow,
    apple_notes_stores: keep,
    apple_notes_control: keep,
    apple_notes_cutover_state: follow,
    apple_notes_disconnect_pending: keep,
    obsidian_notes: follow,
    obsidian_note_links: follow,
    obsidian_note_tags: follow,
    obsidian_files: follow,
    obsidian_vaults: follow,
    obsidian_account_state: follow,
    google_drive_files: follow,
    google_drive_account_state: follow,

    // Calendars: the unit is a series; a series row stays while a kept event of it exists.
    apple_calendar_events: follow,
    apple_calendar_event_participants: follow,
    apple_calendar_calendars: follow,
    apple_calendar_account_state: follow,
    apple_calendar_series: {
      kind: 'follow',
      match: [
        { columns: ['account_id', 'series_id'], table: 'apple_calendar_events', to: ['account_id', 'series_id'] },
      ],
    },
    google_calendar_events: follow,
    google_calendar_event_participants: follow,
    google_calendar_attachments: follow,
    google_calendar_calendars: follow,
    google_calendar_series: {
      kind: 'follow',
      match: [
        {
          columns: ['account_id', 'calendar_id', 'series_id'],
          table: 'google_calendar_events',
          to: ['account_id', 'calendar_id', 'series_id'],
        },
      ],
    },

    // Contact cards.
    apple_contacts_cards: follow,
    apple_contacts_card_identifiers: follow,
    apple_contacts_account_state: follow,
    google_contacts_cards: follow,
    google_contacts_card_identifiers: follow,
    google_contacts_account_state: follow,

    // iMessage: a chat stays while a kept message of it exists.
    imessage_messages: follow,
    imessage_message_participants: follow,
    imessage_reactions: follow,
    imessage_attachments: follow,
    imessage_attachment_copies: follow,
    imessage_chats: {
      kind: 'follow',
      match: [{ columns: ['account_id', 'chat_guid'], table: 'imessage_messages', to: ['account_id', 'chat_guid'] }],
    },
    imessage_chat_members: follow,
    imessage_cutover_state: follow,
    imessage_draft_preparations: follow,
    imessage_file_cleanup: empty,
    imessage_send_batches: empty,
    imessage_send_parts: empty,
    imessage_send_authorizations: empty,
    imessage_send_file_leases: empty,
    imessage_send_requests: empty,

    // WhatsApp.
    whatsapp_messages: follow,
    whatsapp_message_participants: follow,
    whatsapp_reactions: follow,
    whatsapp_attachments: follow,
    whatsapp_attachment_downloads: follow,
    whatsapp_chats: {
      kind: 'follow',
      match: [{ columns: ['account_id', 'chat_jid'], table: 'whatsapp_messages', to: ['account_id', 'chat_jid'] }],
    },
    whatsapp_chat_members: follow,
    whatsapp_chat_coverage: {
      kind: 'follow',
      match: [{ columns: ['account_id', 'chat_jid'], table: 'whatsapp_chats', to: ['account_id', 'chat_jid'] }],
    },
    whatsapp_created_group_catalog: {
      kind: 'follow',
      match: [{ columns: ['account_id', 'group_jid'], table: 'whatsapp_chats', to: ['account_id', 'chat_jid'] }],
    },
    whatsapp_starred_messages: {
      kind: 'follow',
      match: [
        {
          columns: ['account_id', 'chat_jid', 'msg_id'],
          table: 'whatsapp_messages',
          to: ['account_id', 'chat_jid', 'message_id'],
        },
      ],
    },
    whatsapp_starred_state: follow,
    whatsapp_account_coverage: follow,
    whatsapp_stores: follow,
    whatsapp_draft_preparations: follow,
    whatsapp_recipient_proofs: follow,
    whatsapp_file_cleanup: empty,
    whatsapp_browser_dispatches: empty,
    whatsapp_send_batches: empty,
    whatsapp_send_operations: empty,
    whatsapp_send_authorizations: empty,
    whatsapp_send_cancellations: empty,
    whatsapp_send_file_leases: empty,
    whatsapp_send_group_resolutions: empty,
    whatsapp_send_receipts: empty,
    whatsapp_send_resumptions: empty,
    whatsapp_send_successors: empty,
    whatsapp_send_upload_facts: empty,
    whatsapp_send_wire_requests: empty,

    // Slack: a conversation stays while a kept message of it exists; its threads follow it.
    slack_messages: follow,
    slack_profiles: follow,
    slack_attachments: follow,
    slack_attachment_downloads: follow,
    slack_accounts: follow,
    slack_conversations: {
      kind: 'follow',
      match: [
        { columns: ['account_id', 'conversation_id'], table: 'slack_messages', to: ['account_id', 'conversation_id'] },
      ],
    },
    slack_threads: {
      kind: 'follow',
      match: [
        {
          columns: ['account_id', 'conversation_id'],
          table: 'slack_conversations',
          to: ['account_id', 'conversation_id'],
        },
      ],
    },
    slack_chat_mentions: follow,
    slack_chat_mention_progress: empty,
    slack_emoji: follow,
    slack_vip_users: {
      kind: 'follow',
      match: [{ columns: ['account_id', 'user_id'], table: 'slack_profiles', to: ['account_id', 'user_id'] }],
    },
    slack_file_cleanup: empty,
    slack_send_attempts: empty,
    slack_send_authorizations: empty,

    // Teams: a conversation stays while a kept message of it exists; its members and choices follow it.
    teams_messages: follow,
    teams_citations: follow,
    teams_conversations: {
      kind: 'follow',
      match: [{ columns: ['account_id', 'conversation'], table: 'teams_messages', to: ['account_id', 'conversation'] }],
    },
    teams_conversation_attention: follow,
    teams_import_choices: follow,
    teams_members: follow,
    teams_verified_emails: follow,
    teams_private_channels: follow,
    teams_account_state: follow,
    teams_checkpoints: follow,
    teams_import_settings: follow,
    teams_attempts: empty,
  };
}

/** Tables that a runtime table owns, by name prefix: the shadow tables of the vec0 table `rag_vec`. */
export const SHADOW_PREFIXES: Readonly<Record<string, string>> = { rag_vec_: 'rag_vec' };
