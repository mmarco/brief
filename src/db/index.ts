/**
 * SQLite database open + migration runner.
 *
 *   open(path)
 *     ├─▶ Database (better-sqlite3)
 *     └─▶ runMigrations() — apply any unapplied .sql files in order
 *
 * Migrations are .sql files imported as strings (Vite `?raw`). The
 * MIGRATIONS array below is the source of truth for migration order.
 * To add a new migration:
 *
 *   1. Create src/db/migrations/NNN_description.sql
 *   2. Import it as `?raw` and append to MIGRATIONS with the next version number.
 *   3. Never edit a previously-applied migration; create a new one.
 *
 * The DB instance is a singleton at runtime; the main process owns it; the
 * renderer talks to it via IPC handlers in src/main/index.ts.
 */

import Database from 'better-sqlite3';
import { existsSync, statSync } from 'node:fs';
import type { IndexStats } from '../shared/web/types.js';
// Vite `?raw` import — bundles the SQL text as a string. Works in main bundle.
import migration001 from './migrations/001_initial.sql?raw';
import migration002 from './migrations/002_search_fts.sql?raw';
import migration003 from './migrations/003_brief_jobs_indexes.sql?raw';
import migration004 from './migrations/004_content_body_md.sql?raw';
import migration005 from './migrations/005_content_body_md_path_index.sql?raw';
import migration006 from './migrations/006_drop_content_fts.sql?raw';
import migration007 from './migrations/007_contacts_doc_path.sql?raw';
import migration008 from './migrations/008_calendar_as_content.sql?raw';
import migration009 from './migrations/009_contact_identifiers_in_place.sql?raw';
import migration010 from './migrations/010_card_keys_unique.sql?raw';
import migration011 from './migrations/011_chats.sql?raw';

import migration012 from './migrations/012_source_foundation.sql?raw';

import migration013 from './migrations/013_gmail_source.sql?raw';
import migration014 from './migrations/014_apple_mail_source.sql?raw';
import migration015 from './migrations/015_imessage_source.sql?raw';
import migration016 from './migrations/016_apple_notes_source.sql?raw';
import migration017 from './migrations/017_google_calendar_source.sql?raw';
import migration018 from './migrations/018_apple_contacts_source.sql?raw';
import migration019 from './migrations/019_google_contacts_source.sql?raw';
import migration020 from './migrations/020_apple_calendar_source.sql?raw';

import migration021 from './migrations/021_sqlite_keyword_search.sql?raw';
import migration022 from './migrations/022_semantic_search.sql?raw';
import migration023 from './migrations/023_chat_source_references.sql?raw';
import migration024 from './migrations/024_contact_source_associations.sql?raw';
import migration025 from './migrations/025_legacy_cleanup_state.sql?raw';
import migration026 from './migrations/026_source_sync_schedule.sql?raw';
import migration027 from './migrations/027_search_identifier_roles.sql?raw';
import migration028 from './migrations/028_account_self_identifiers.sql?raw';
import migration029 from './migrations/029_semantic_vec_state.sql?raw';
import migration030 from './migrations/030_basic_rag_search.sql?raw';
import migration031 from './migrations/031_ask_tool_calls.sql?raw';
import migration032 from './migrations/032_ask_always_on.sql?raw';
import migration033 from './migrations/033_contact_consolidation.sql?raw';
import migration034 from './migrations/034_link_trimming_reindex.sql?raw';
import migration035 from './migrations/035_drop_legacy.sql?raw';
import migration037 from './migrations/037_source_retention_operations.sql?raw';
import migration036 from './migrations/036_projection_repair_cursor.sql?raw';
import migration038 from './migrations/038_memory.sql?raw';
import migration039 from './migrations/039_drop_memory.sql?raw';
import migration040 from './migrations/040_contact_own_addresses.sql?raw';
import migration041 from './migrations/041_whatsapp_source.sql?raw';
import migration042 from './migrations/042_contact_search_key.sql?raw';
import migration043 from './migrations/043_drop_card_match.sql?raw';
import migration046 from './migrations/046_source_file_cleanup_ownership.sql?raw';
import migration045 from './migrations/045_source_file_names.sql?raw';
import migration044 from './migrations/044_list_read_indexes.sql?raw';
import migration047 from './migrations/047_all_day_dates.sql?raw';
import migration048 from './migrations/048_chat_context_snapshot.sql?raw';
import migration049 from './migrations/049_obsidian_source.sql?raw';
import migration050 from './migrations/050_apple_mail_own_address.sql?raw';
import migration051 from './migrations/051_google_drive_files.sql?raw';
import migration052 from './migrations/052_unnamed_card_names.sql?raw';
import migration053 from './migrations/053_record_read_state.sql?raw';
import migration054 from './migrations/054_rag_thread_key.sql?raw';
import migration055 from './migrations/055_slack_source.sql?raw';
import migration056 from './migrations/056_unread_indexes.sql?raw';
import migration057 from './migrations/057_slack_thread_catchup.sql?raw';
import migration058 from './migrations/058_slack_reindex.sql?raw';
import migration059 from './migrations/059_ask_attention_filters.sql?raw';
import migration060 from './migrations/060_slack_thread_index.sql?raw';
import migration061 from './migrations/061_slack_conversation_failures.sql?raw';
import migration062 from './migrations/062_chat_local_state.sql?raw';
import migration063 from './migrations/063_chat_native_preferences.sql?raw';
import migration064 from './migrations/064_slack_catalog_members.sql?raw';
import migration065 from './migrations/065_slack_chat_mentions.sql?raw';
import migration066 from './migrations/066_contact_management.sql?raw';
import migration067 from './migrations/067_inbox_attention.sql?raw';
import migration068 from './migrations/068_inbox_conversation_indexes.sql?raw';
import migration069 from './migrations/069_whatsapp_chat_label.sql?raw';
import migration070 from './migrations/070_inbox_filters.sql?raw';
import migration071 from './migrations/071_attention_source_rules.sql?raw';
import migration072 from './migrations/072_outlook_mail_source.sql?raw';
import migration073 from './migrations/073_slack_text_sending.sql?raw';
import migration074 from './migrations/074_whatsapp_sending.sql?raw';
import migration075 from './migrations/075_whatsapp_accepted_proofs.sql?raw';
import migration076 from './migrations/076_whatsapp_store_release_proofs.sql?raw';
import migration077 from './migrations/077_imessage_sending.sql?raw';
import migration078 from './migrations/078_email_compose.sql?raw';
import migration079 from './migrations/079_retained_source_versions.sql?raw';
import migration080 from './migrations/080_clear_default_approval_never.sql?raw';
import migration081 from './migrations/081_chat_unread_starts.sql?raw';
import migration082 from './migrations/082_slack_outgoing_roots.sql?raw';
import migration083 from './migrations/083_message_stars.sql?raw';
import migration084 from './migrations/084_microsoft_star_write_consent.sql?raw';
import migration085 from './migrations/085_drive_access_lost.sql?raw';
import migration086 from './migrations/086_app_launch_location.sql?raw';
import migration087 from './migrations/087_contact_ask_and_reply.sql?raw';
import migration088 from './migrations/088_open_in_source_links.sql?raw';
import migration089 from './migrations/089_email_original_view.sql?raw';
import migration090 from './migrations/090_inbox_list_controls.sql?raw';
import migration091 from './migrations/091_people_group_suggestions.sql?raw';
import migration092 from './migrations/092_inbox_conversation_done.sql?raw';
import migration093 from './migrations/093_slack_emoji.sql?raw';
import migration094 from './migrations/094_chat_hidden_accounts.sql?raw';
import migration095 from './migrations/095_message_reaction_requests.sql?raw';
import migration096 from './migrations/096_contact_favorite_opt_outs.sql?raw';
import migration097 from './migrations/097_conversation_star_opt_outs.sql?raw';
import migration098 from './migrations/098_inbox_priorities.sql?raw';
import migration099 from './migrations/099_account_modes.sql?raw';
import migration100 from './migrations/100_knowledge_library.sql?raw';
import migration101 from './migrations/101_ask_contact_mentions.sql?raw';
import migration102 from './migrations/102_message_attachment_requests.sql?raw';
import migration103 from './migrations/103_explicit_inbox_sort.sql?raw';
import migration104 from './migrations/104_slack_priority_context.sql?raw';
import migration105 from './migrations/105_ranked_priority_cache.sql?raw';
import migration106 from './migrations/106_priority_row_summaries.sql?raw';
import migration107 from './migrations/107_browser_session.sql?raw';
import migration108 from './migrations/108_browser_session_cleanup.sql?raw';
import migration109 from './migrations/109_source_set_aside.sql?raw';
import migration110 from './migrations/110_source_recovery_operation.sql?raw';
import migration111 from './migrations/111_contact_name_matches.sql?raw';
import migration112 from './migrations/112_teams.sql?raw';
import migration113 from './migrations/113_teams_import_selection.sql?raw';
import migration114 from './migrations/114_teams_attempts.sql?raw';
import migration115 from './migrations/115_teams_favorites.sql?raw';
import migration116 from './migrations/116_teams_drafts.sql?raw';
import migration117 from './migrations/117_teams_threads.sql?raw';
import migration118 from './migrations/118_teams_private_channels.sql?raw';
import migration119 from './migrations/119_teams_stars.sql?raw';
import migration120 from './migrations/120_teams_people_attention.sql?raw';
import migration121 from './migrations/121_teams_priority_context.sql?raw';
import migration122 from './migrations/122_teams_source_account.sql?raw';
import migration123 from './migrations/123_teams_citations.sql?raw';
import migration124 from './migrations/124_teams_priority_answers.sql?raw';
import migration125 from './migrations/125_browser_signed_in_records.sql?raw';
import migration126 from './migrations/126_local_email_drafts.sql?raw';
import migration127 from './migrations/127_teams_shared_source.sql?raw';
import migration128 from './migrations/128_teams_inbox_source.sql?raw';
import migration129 from './migrations/129_file_content_indexing.sql?raw';
import migration130 from './migrations/130_chat_read_observations.sql?raw';
import migration131 from './migrations/131_chat_send_dismissals.sql?raw';
import migration132 from './migrations/132_whatsapp_message_links.sql?raw';
import { legacyDropPrecheck } from './legacyDrop';
import { browserSessionCleanupPrecheck, browserSessionTablesPrecheck } from './browserSessionPrecheck';
import { memoryTablesPrecheck } from './memoryPrecheck';
import { teamsSharedSourcePrecheck } from './teams/teamsSharedSourceMigration';

export type { IndexStats };
export { LegacyProfileNotCleanedError } from './legacyDrop';

export interface Migration {
  version: number;
  name: string;
  sql: string;
  /**
   * Run with foreign keys off, for a migration that rebuilds a parent table
   * (SQLite's documented table-rebuild procedure). With foreign keys on,
   * dropping a parent fires every `ON DELETE CASCADE` child, and the pragma is
   * a no-op inside a transaction, so the runner turns it off around the
   * transaction, runs `PRAGMA foreign_key_check` before commit and throws
   * (rolling the migration back) on any violation, then turns it back on.
   */
  foreignKeysOff?: true;
  /**
   * Refuse the migration before it runs. Called on every pending migration
   * before any of them is applied, and again inside the migration's own
   * transaction; a throw leaves the profile unchanged. Read-only.
   */
  precheck?: (db: Database.Database) => void;
}

/** Exported for migration tests, which stop at an earlier version. Never mutate. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: '001_initial', sql: migration001 },
  { version: 2, name: '002_search_fts', sql: migration002 },
  { version: 3, name: '003_brief_jobs_indexes', sql: migration003 },
  { version: 4, name: '004_content_body_md', sql: migration004 },
  { version: 5, name: '005_content_body_md_path_index', sql: migration005 },
  { version: 6, name: '006_drop_content_fts', sql: migration006 },
  { version: 7, name: '007_contacts_doc_path', sql: migration007 },
  { version: 8, name: '008_calendar_as_content', sql: migration008 },
  { version: 9, name: '009_contact_identifiers_in_place', sql: migration009 },
  { version: 10, name: '010_card_keys_unique', sql: migration010 },
  { version: 11, name: '011_chats', sql: migration011 },
  { version: 12, name: '012_source_foundation', sql: migration012 },
  { version: 13, name: '013_gmail_source', sql: migration013 },
  { version: 14, name: '014_apple_mail_source', sql: migration014 },
  { version: 15, name: '015_imessage_source', sql: migration015 },
  { version: 16, name: '016_apple_notes_source', sql: migration016 },
  { version: 17, name: '017_google_calendar_source', sql: migration017, foreignKeysOff: true },
  { version: 18, name: '018_apple_contacts_source', sql: migration018 },
  { version: 19, name: '019_google_contacts_source', sql: migration019 },
  { version: 20, name: '020_apple_calendar_source', sql: migration020 },
  { version: 21, name: '021_sqlite_keyword_search', sql: migration021 },
  { version: 22, name: '022_semantic_search', sql: migration022 },
  { version: 23, name: '023_chat_source_references', sql: migration023 },
  { version: 24, name: '024_contact_source_associations', sql: migration024 },
  { version: 25, name: '025_legacy_cleanup_state', sql: migration025 },
  { version: 26, name: '026_source_sync_schedule', sql: migration026 },
  { version: 27, name: '027_search_identifier_roles', sql: migration027 },
  { version: 28, name: '028_account_self_identifiers', sql: migration028 },
  { version: 29, name: '029_semantic_vec_state', sql: migration029 },
  { version: 30, name: '030_basic_rag_search', sql: migration030 },
  { version: 31, name: '031_ask_tool_calls', sql: migration031 },
  { version: 32, name: '032_ask_always_on', sql: migration032 },
  { version: 33, name: '033_contact_consolidation', sql: migration033, foreignKeysOff: true },
  { version: 34, name: '034_link_trimming_reindex', sql: migration034 },
  { version: 35, name: '035_drop_legacy', sql: migration035, foreignKeysOff: true, precheck: legacyDropPrecheck },
  { version: 36, name: '036_projection_repair_cursor', sql: migration036 },
  { version: 37, name: '037_source_retention_operations', sql: migration037 },
  { version: 38, name: '038_memory', sql: migration038, precheck: memoryTablesPrecheck },
  // park-hindsight-memory: 038 stays as written; 039 drops what it created.
  { version: 39, name: '039_drop_memory', sql: migration039 },
  // add-multiple-google-accounts: the own-address set the Contact projection last applied.
  { version: 40, name: '040_contact_own_addresses', sql: migration040 },
  // add-whatsapp-source: the whatsapp source kind and its tables; additive.
  { version: 41, name: '041_whatsapp_source', sql: migration041 },
  // read-contacts-through-identities: each identity's folded search words; additive.
  { version: 42, name: '042_contact_search_key', sql: migration042 },
  // read-contacts-through-identities: the card-match table and its queue, which nothing reads.
  { version: 43, name: '043_drop_card_match', sql: migration043 },
  // move-list-reads-off-main: indexes for Gmail's incomplete bodies and the People name order.
  { version: 44, name: '044_list_read_indexes', sql: migration044 },
  { version: 45, name: '045_source_file_names', sql: migration045 },
  { version: 46, name: '046_source_file_cleanup_ownership', sql: migration046 },
  // fix-all-day-calendar-dates: rag_documents.all_day, Apple exclusive end dates and
  // the all-day date key repaired in place.
  { version: 47, name: '047_all_day_dates', sql: migration047 },
  // benchmark-fast-ask-models: chat_messages.context_snapshot, the Brief context sent with a question.
  { version: 48, name: '048_chat_context_snapshot', sql: migration048 },
  // add-obsidian-source: the obsidian source kind and the obsidian_* tables.
  { version: 49, name: '049_obsidian_source', sql: migration049 },
  // redesign-contact-page: apple_mail_accounts.own_address, the account's own address (From).
  { version: 50, name: '050_apple_mail_own_address', sql: migration050 },
  // add-google-drive-search: metadata-only rows and per-account Drive progress.
  { version: 51, name: '051_google_drive_files', sql: migration051 },
  // fix-unnamed-card-merge: clear the "(unnamed card)" names that merged every nameless card into one Contact.
  { version: 52, name: '052_unnamed_card_names', sql: migration052 },
  { version: 53, name: '053_record_read_state', sql: migration053 },
  { version: 54, name: '054_rag_thread_key', sql: migration054 },
  { version: 55, name: '055_slack_source', sql: migration055, foreignKeysOff: true },
  // inbox-unread-filter: partial indexes of unread rows, so Inbox's Unread filter never walks an account.
  { version: 56, name: '056_unread_indexes', sql: migration056 },
  // add-slack-source (slack-thread-catchup): marks for the followed-threads view and the thread-reply sweep.
  { version: 57, name: '057_slack_thread_catchup', sql: migration057 },
  // add-slack-source: re-read Slack's search documents once (no raw handles, file-name excerpts), Slack accounts only.
  { version: 58, name: '058_slack_reindex', sql: migration058 },
  // add-ask-attention-filters: Slack mentions index, rag_documents.reply_thread_key and a Slack-only rag replay.
  { version: 59, name: '059_ask_attention_filters', sql: migration059 },
  // add-slack-source (review): slack_messages_thread gains ts, so one thread's replies from a point on seek it.
  { version: 60, name: '060_slack_thread_index', sql: migration060 },
  // slack-refused-conversations: a conversation or thread Slack refused, set aside for a backoff.
  { version: 61, name: '061_slack_conversation_failures', sql: migration061 },
  { version: 62, name: '062_chat_local_state', sql: migration062 },
  { version: 63, name: '063_chat_native_preferences', sql: migration063 },
  { version: 64, name: '064_slack_catalog_members', sql: migration064 },
  { version: 65, name: '065_slack_chat_mentions', sql: migration065 },
  // add-contact-management: the user's Contacts, details, groups and shared identities; identity holders.
  { version: 66, name: '066_contact_management', sql: migration066 },
  { version: 67, name: '067_inbox_attention', sql: migration067 },
  { version: 68, name: '068_inbox_conversation_indexes', sql: migration068 },
  { version: 69, name: '069_whatsapp_chat_label', sql: migration069 },
  // consolidate-inbox-filters: Gmail starred/sent/draft copies, star tables and generations, the saved Inbox choice.
  { version: 70, name: '070_inbox_filters', sql: migration070 },
  { version: 71, name: '071_attention_source_rules', sql: migration071 },
  // add-microsoft-outlook-mail: Microsoft accounts and the outlook_mail_* tables.
  { version: 72, name: '072_outlook_mail_source', sql: migration072 },
  { version: 73, name: '073_slack_text_sending', sql: migration073 },
  { version: 74, name: '074_whatsapp_sending', sql: migration074 },
  { version: 75, name: '075_whatsapp_accepted_proofs', sql: migration075 },
  { version: 76, name: '076_whatsapp_store_release_proofs', sql: migration076 },
  { version: 77, name: '077_imessage_sending', sql: migration077 },
  { version: 78, name: '078_email_compose', sql: migration078 },
  { version: 79, name: '079_retained_source_versions', sql: migration079 },
  // complete-uat-ws02-inbox-unread-attention: clear the Nevers an earlier build's name approval wrote by default.
  { version: 80, name: '080_clear_default_approval_never', sql: migration080 },
  // complete-uat-ws02-inbox-unread-attention: one fixed Messages/WhatsApp unread start per account (D1, D4).
  { version: 81, name: '081_chat_unread_starts', sql: migration081 },
  { version: 82, name: '082_slack_outgoing_roots', sql: migration082 },
  // complete-uat-ws03-chat-threads-stars D4: exact-message stars (src/db/stars/messageStars.ts).
  { version: 83, name: '083_message_stars', sql: migration083 },
  // complete-uat-ws03-chat-threads-stars D7 (PR5): Outlook star sync's consent (src/db/microsoft/microsoftStarConsent.ts).
  { version: 84, name: '084_microsoft_star_write_consent', sql: migration084 },
  { version: 85, name: '085_drive_access_lost', sql: migration085 },
  { version: 86, name: '086_app_launch_location', sql: migration086 },
  { version: 87, name: '087_contact_ask_and_reply', sql: migration087 },
  { version: 88, name: '088_open_in_source_links', sql: migration088 },
  { version: 89, name: '089_email_original_view', sql: migration089 },
  { version: 90, name: '090_inbox_list_controls', sql: migration090 },
  { version: 91, name: '091_people_group_suggestions', sql: migration091 },
  { version: 92, name: '092_inbox_conversation_done', sql: migration092 },
  // add-slack-custom-emoji-images: a workspace's custom emoji and the time its list was last read.
  { version: 93, name: '093_slack_emoji', sql: migration093 },
  // fix-chat-hidden-accounts: Chat saves the accounts the user hid, so a later account always shows.
  { version: 94, name: '094_chat_hidden_accounts', sql: migration094 },
  // add-emoji-reactions-and-picker: the durable journal of the reaction requests the user chose.
  { version: 95, name: '095_message_reaction_requests', sql: migration095 },
  { version: 96, name: '096_contact_favorite_opt_outs', sql: migration096 },
  { version: 97, name: '097_conversation_star_opt_outs', sql: migration097 },
  // add-inbox-priorities: priorities, their answers, the day state, replies sent in Brief and the replaced Done time.
  { version: 98, name: '098_inbox_priorities', sql: migration098 },
  // add-account-modes: the kind the user set for an account, and the app's one mode.
  { version: 99, name: '099_account_modes', sql: migration099 },
  { version: 100, name: '100_knowledge_library', sql: migration100 },
  { version: 101, name: '101_ask_contact_mentions', sql: migration101 },
  { version: 102, name: '102_message_attachment_requests', sql: migration102 },
  { version: 103, name: '103_explicit_inbox_sort', sql: migration103 },
  { version: 104, name: '104_slack_priority_context', sql: migration104 },
  { version: 105, name: '105_ranked_priority_cache', sql: migration105 },
  { version: 106, name: '106_priority_row_summaries', sql: migration106 },
  // add-browser-session-sources D9 step 1: browser account state, site-data removal journal, upgrade steps and the
  // WhatsApp dispatch evidence. Its precheck refuses a profile of a branch build that numbered it 102 or 104.
  { version: 107, name: '107_browser_session', sql: migration107, precheck: browserSessionTablesPrecheck },
  // add-browser-session-sources D9 step 2: rebuild slack_accounts, whatsapp_stores and microsoft_accounts without the
  // helper and MSAL columns, and drop the consent and release-proof tables. Parent rebuilds, so foreign keys go off.
  // Its precheck refuses a profile of a branch build that numbered it 105.
  {
    version: 108,
    name: '108_browser_session_cleanup',
    sql: migration108,
    foreignKeysOff: true,
    precheck: browserSessionCleanupPrecheck,
  },
  // make-source-imports-resilient D5: the set-aside items of each account, the time of a failure and the time of the
  // last committed page. Additive, so no precheck and no foreignKeysOff.
  { version: 109, name: '109_source_set_aside', sql: migration109 },
  { version: 110, name: '110_source_recovery_operation', sql: migration110 },
  { version: 111, name: '111_contact_name_matches', sql: migration111 },
  { version: 112, name: '112_teams', sql: migration112 },
  { version: 113, name: '113_teams_import_selection', sql: migration113 },
  { version: 114, name: '114_teams_attempts', sql: migration114 },
  { version: 115, name: '115_teams_favorites', sql: migration115 },
  { version: 116, name: '116_teams_drafts', sql: migration116 },
  { version: 117, name: '117_teams_threads', sql: migration117 },
  { version: 118, name: '118_teams_private_channels', sql: migration118 },
  { version: 119, name: '119_teams_stars', sql: migration119 },
  { version: 120, name: '120_teams_people_attention', sql: migration120 },
  { version: 121, name: '121_teams_priority_context', sql: migration121 },
  { version: 122, name: '122_teams_source_account', sql: migration122 },
  { version: 123, name: '123_teams_citations', sql: migration123 },
  { version: 124, name: '124_teams_priority_answers', sql: migration124 },
  { version: 125, name: '125_browser_signed_in_records', sql: migration125 },
  { version: 126, name: '126_local_email_drafts', sql: migration126 },
  // Teams becomes a source kind (unify-teams-shared-surfaces). It rebuilds parent tables (chat_drafts,
  // teams_conversations), so foreign keys are off. Its precheck registers the SQL function that builds each record.
  {
    version: 127,
    name: '127_teams_shared_source',
    sql: migration127,
    foreignKeysOff: true,
    precheck: teamsSharedSourcePrecheck,
  },
  // Teams becomes an Inbox source (unify-teams-shared-surfaces group 5): its Inbox indexes.
  { version: 128, name: '128_teams_inbox_source', sql: migration128 },
  { version: 129, name: '129_file_content_indexing', sql: migration129 },
  { version: 130, name: '130_chat_read_observations', sql: migration130 },
  // Only new sends show in a conversation, and the user can dismiss an unresolved part (messaging-polish D9).
  { version: 131, name: '131_chat_send_dismissals', sql: migration131 },
  // WhatsApp's album and HD links on each message, for the album grid (messaging-polish D2).
  { version: 132, name: '132_whatsapp_message_links', sql: migration132 },
];

/** A build refuses to start on a migration list with a repeated version or name. */
export class DuplicateMigrationError extends Error {
  constructor(readonly key: string) {
    super(`Duplicate schema migration ${key}: two migrations share it, so one of them would never run.`);
    this.name = 'DuplicateMigrationError';
  }
}

/** A migration ran but did not record its own version; its transaction is rolled back. */
export class MigrationNotRecordedError extends Error {
  constructor(readonly migration: string) {
    super(`Schema migration ${migration} did not record its version in schema_migrations; nothing it did was kept.`);
    this.name = 'MigrationNotRecordedError';
  }
}

/**
 * The profile was written by a newer build. Nothing was written to it.
 * gstack-shortcut(dec-pre-guard-builds): builds from v1.22 and earlier have no
 * such check and would open a newer profile anyway; the one supported profile
 * is only run on builds that include this guard.
 */
export class ProfileTooNewError extends Error {
  constructor(
    readonly profileVersion: number,
    readonly buildVersion: number,
  ) {
    super(
      `This Brief profile was last opened by a newer version of Brief (schema ${profileVersion}; ` +
        `this build knows up to ${buildVersion}). Quit and open it with that newer version. Nothing was changed.`,
    );
    this.name = 'ProfileTooNewError';
  }
}

function assertUniqueMigrations(migrations: readonly Migration[]): void {
  const seen = new Set<string>();
  for (const m of migrations) {
    for (const key of [`version ${m.version}`, `name ${m.name}`]) {
      if (seen.has(key)) throw new DuplicateMigrationError(key);
      seen.add(key);
    }
  }
}
assertUniqueMigrations(MIGRATIONS);

/** The highest schema version this build can apply. */
export const LATEST_SCHEMA_VERSION = Math.max(...MIGRATIONS.map((m) => m.version));

/**
 * Read the profile's highest recorded schema version WITHOUT the writable
 * connection, whose first act (journal_mode) can be a write. A read-only
 * connection changes no data. On a cleanly closed WAL file SQLite 3.22+ still
 * creates empty `-wal`/`-shm` files to read it, exactly as any reader would;
 * they are left alone, because deleting a sidecar could race another SQLite
 * client that opened the file meanwhile (phase-0 review F1).
 */
export function readProfileVersion(path: string): number | null {
  if (path === ':memory:' || !existsSync(path)) return null;
  const probe = new Database(path, { readonly: true, fileMustExist: true });
  let version: number | null = null;
  try {
    const table = probe.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'`).get();
    if (table)
      version = (probe.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number | null }).v;
  } finally {
    probe.close();
  }
  return version;
}

/**
 * Run the precheck of every migration the profile has not applied, through a
 * read-only connection, before the writable open (whose `journal_mode` is
 * itself a write). A refused upgrade leaves the profile's bytes and journal
 * mode as they were (L5 review F5). A fresh or missing file has nothing to check.
 */
function precheckPendingMigrations(path: string): void {
  if (path === ':memory:' || !existsSync(path)) return;
  const pending = (applied: Set<number>) => MIGRATIONS.filter((m) => m.precheck && !applied.has(m.version));
  const probe = new Database(path, { readonly: true, fileMustExist: true });
  try {
    // Keep the version stamps, lineage evidence, and prechecks on one WAL snapshot.
    probe.transaction(() => {
      const table = probe.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'`).get();
      const recorded = new Set(
        table
          ? (probe.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map(
              (r) => r.version,
            )
          : [],
      );
      const legacy = legacyBrowserVersionMap(probe, recorded);
      const applied = new Set([...recorded].map((version) => legacy.get(version) ?? version));
      for (const migration of pending(applied)) migration.precheck!(probe);
    })();
  } finally {
    probe.close();
  }
}

/**
 * The browser branch stamped 105–107 before main shipped different 105–106 migrations.
 * Browser tables and the absence of main's decision cache identify that lineage.
 * Project its stamps for read-only prechecks, then remap them under one write lock.
 */
function legacyBrowserVersionMap(db: Db, recorded: ReadonlySet<number>): Map<number, number> {
  if (!recorded.has(105)) return new Map();
  const hasTable = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  if (!hasTable('browser_accounts') || hasTable('inbox_priority_decision_cache')) return new Map();
  const aliases: ReadonlyArray<readonly [number, number]> = [
    [105, 107],
    [106, 108],
    [107, 109],
  ];
  return new Map(aliases.filter(([from]) => recorded.has(from)));
}

function reconcileLegacyBrowserVersions(db: Db): void {
  const recordedVersions = (): Set<number> =>
    new Set(
      (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((row) => row.version),
    );
  // Current profiles take no extra write lock. A legacy hint must be checked
  // again after BEGIN IMMEDIATE because another opener can finish first.
  if (legacyBrowserVersionMap(db, recordedVersions()).size === 0) return;
  db.transaction(() => {
    const mapping = legacyBrowserVersionMap(db, recordedVersions());
    for (const [from, to] of [...mapping].reverse()) {
      db.prepare('UPDATE schema_migrations SET version=? WHERE version=?').run(to, from);
    }
  }).immediate();
}

export type Db = Database.Database;

export interface OpenOptions {
  /**
   * Called with the migration versions applied by THIS open, when any were,
   * for an upgrade that needs work a `.sql` file cannot do. Nothing in main
   * uses it today; tests use it to see what an open applied.
   */
  onMigrated?: (versions: readonly number[]) => void;
}

/** The write-ahead log is truncated to this after a checkpoint (`journal_size_limit`). */
export const WAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

/**
 * Sets how long a write on `db` waits for the write lock of another connection. A worker whose thread also answers
 * reads uses a short wait, so that a held lock does not block those reads.
 */
export function setBusyTimeout(db: Db, ms: number): void {
  db.pragma(`busy_timeout = ${ms}`);
}

export function open(path: string, opts?: OpenOptions): Db {
  const profileVersion = readProfileVersion(path);
  if (profileVersion !== null && profileVersion > LATEST_SCHEMA_VERSION) {
    throw new ProfileTooNewError(profileVersion, LATEST_SCHEMA_VERSION);
  }
  precheckPendingMigrations(path);
  // A zero-byte file (pre-created, or left by another tool) holds no schema
  // and is as new as a missing one: it takes incremental mode too.
  const fresh = path === ':memory:' || !existsSync(path) || statSync(path).size === 0;
  const db = new Database(path);
  // A new profile returns freed pages to the disk in small steps
  // (src/db/profileStorage.ts). The mode is fixed once the first table
  // exists, so it is set before anything else is written; an existing profile
  // enters it through its one-time compaction, never here.
  if (fresh) db.pragma('auto_vacuum = INCREMENTAL');
  db.pragma('journal_mode = WAL');
  // After a checkpoint the write-ahead log is cut back to this size, so one
  // large delete (a receipt prune) does not keep hundreds of MB on disk for
  // the rest of the session.
  db.pragma(`journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`);
  db.pragma('foreign_keys = ON');
  // Two processes now write this file: the main process (IPC handlers, the
  // Brief worker) and the backfill utilityProcess. WAL allows concurrent
  // readers with one writer, but a second writer gets SQLITE_BUSY IMMEDIATELY
  // without this — better-sqlite3 does not retry on its own, so a backfill
  // landing mid-Brief-write would throw instead of waiting its turn.
  // 5s is far longer than any transaction here: the slowest is a batch
  // upsert, measured at 69ms against the full real mail store.
  db.pragma('busy_timeout = 5000');
  const applied = runMigrations(db);
  if (applied.length > 0) opts?.onMigrated?.(applied);
  return db;
}

/** A reader refused a profile whose schema is not the one this build reads. */
export class ProfileVersionMismatchError extends Error {
  constructor(
    readonly profileVersion: number | null,
    readonly buildVersion: number,
  ) {
    super('profile-version-mismatch');
    this.name = 'ProfileVersionMismatchError';
  }
}

/** The schema version `db` holds (its highest applied migration), or null when it records none. */
export function schemaVersionOf(db: Db): number | null {
  const table = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'`).get();
  return table ? (db.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number | null }).v : null;
}

/**
 * The reader process's connection (move-list-reads-off-main): read-only, so a
 * read answered there cannot write. It runs no migration and sets no journal
 * mode (both are writes; main has done them before any window request). It
 * refuses a profile whose version is not this build's, so a reader never
 * reads a schema it was not built for. `allowOlder` (the hot-read probe only)
 * also reads a profile older than this build, as it is: nothing migrates it,
 * and a newer or unversioned profile is still refused. The check runs on the
 * returned connection; `schemaVersionOf` reads the version it accepted.
 */
export function openReadOnly(path: string, options: { allowOlder?: boolean } = {}): Db {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    const version = schemaVersionOf(db);
    const older = options.allowOlder === true && version !== null && version < LATEST_SCHEMA_VERSION;
    if (version !== LATEST_SCHEMA_VERSION && !older)
      throw new ProfileVersionMismatchError(version, LATEST_SCHEMA_VERSION);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function runMigrations(db: Db): number[] {
  return applyMigrations(db, MIGRATIONS);
}

/**
 * Apply every migration in `migrations` that `schema_migrations` does not
 * list, in order, each in its own transaction. Returns the versions applied.
 * Exported so tests can migrate a database to an earlier version, or inject
 * a failing migration; production always passes `MIGRATIONS`.
 */
export function applyMigrations(db: Db, migrations: readonly Migration[]): number[] {
  assertUniqueMigrations(migrations);
  // Bootstrap the migrations table if this is a brand-new database.
  // We can't rely on 001_initial.sql to create it because we need to
  // check it BEFORE running 001.
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  // Only the integrated list contains 109. Historical test slices must keep
  // their own migration stamps until they are opened by the current build.
  if (migrations.some((migration) => migration.version === 109)) reconcileLegacyBrowserVersions(db);

  const applied = new Set(
    db
      .prepare('SELECT version FROM schema_migrations')
      .all()
      .map((row) => (row as { version: number }).version),
  );

  // Every pending migration's precheck runs before any migration applies, so
  // a refused upgrade leaves an older profile exactly as it was.
  for (const migration of migrations) if (!applied.has(migration.version)) migration.precheck?.(db);

  // Reported to the caller so an upgrade can trigger work a SQL file cannot do.
  const justApplied: number[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    // Each migration runs in a transaction. The migration body itself
    // is responsible for inserting into schema_migrations (see 001).
    // Another process can migrate after the initial list above. Recheck under
    // the write lock, or a second opener can attempt CREATE TABLE twice.
    const body = (): boolean => {
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(migration.version)) return false;
      // Only violations this migration introduced fail it: a profile that
      // already carries an unrelated one must still be able to upgrade.
      migration.precheck?.(db);
      const before = migration.foreignKeysOff ? foreignKeyViolations(db) : null;
      db.exec(migration.sql);
      // Each SQL file stamps its own version. A file that forgets would run
      // again at every launch (034 once wiped the index at every start that
      // way), so the runner refuses it and the transaction rolls back.
      if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(migration.version)) {
        throw new MigrationNotRecordedError(migration.name);
      }
      if (before) {
        let introduced = 0;
        for (const [key, count] of foreignKeyViolations(db)) introduced += Math.max(0, count - (before.get(key) ?? 0));
        if (introduced > 0) throw new Error(`${migration.name}: ${introduced} foreign key violation(s)`);
      }
      return true;
    };
    let ran: boolean;
    if (migration.foreignKeysOff) {
      // The pragma is a no-op inside a transaction, so it wraps the whole one.
      const enforced = db.pragma('foreign_keys', { simple: true }) === 1;
      db.pragma('foreign_keys = OFF');
      try {
        ran = db.transaction(body).immediate();
      } finally {
        if (enforced) db.pragma('foreign_keys = ON');
      }
    } else {
      ran = db.transaction(body).immediate();
    }
    if (ran) justApplied.push(migration.version);
  }
  return justApplied;
}

/**
 * `PRAGMA foreign_key_check` rows, counted by a key that names what the row points at: table, parent, child columns
 * and the row's dangling values. A rowid is not part of the key, because a table rebuild (INSERT…SELECT into a new
 * table) gives an old violation a new rowid. A WITHOUT ROWID table reports no rowid, so its key has no values. Callers
 * compare the counts per key, so a second row with the same key is still a new violation.
 */
function foreignKeyViolations(db: Db): Map<string, number> {
  const violations = db.pragma('foreign_key_check') as Array<{
    table: string;
    rowid: number | null;
    parent: string;
    fkid: number;
  }>;
  const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
  const keys = new Map<string, { id: number; seq: number; from: string }[]>();
  const counts = new Map<string, number>();
  for (const v of violations) {
    let foreignKeys = keys.get(v.table);
    if (!foreignKeys) {
      foreignKeys = db.pragma(`foreign_key_list(${quote(v.table)})`) as { id: number; seq: number; from: string }[];
      keys.set(v.table, foreignKeys);
    }
    const columns = foreignKeys
      .filter((key) => key.id === v.fkid)
      .sort((a, b) => a.seq - b.seq)
      .map((key) => key.from);
    const values =
      v.rowid === null || columns.length === 0
        ? null
        : db
            .prepare(`SELECT ${columns.map(quote).join(',')} FROM ${quote(v.table)} WHERE rowid=?`)
            .raw()
            .get(v.rowid);
    const key = JSON.stringify([v.table, v.parent, columns, values ?? null]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function getStats(db: Db): IndexStats {
  const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  const live = (where: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM source_records WHERE state = 'live' AND ${where}`).get() as { n: number }).n;
  return {
    contacts: count('contacts'),
    contactIdentities: count('contact_identities'),
    sourceRecords: live('1=1'),
    calendarOccurrences: live("kind IN ('apple-calendar', 'google-calendar')"),
  };
}
