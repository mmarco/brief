# Migration history — detail AGENTS.md points to

The current schema version is named by `LATEST_SCHEMA_VERSION` in `src/db/index.ts`.

- **Migration 132** (`132_whatsapp_message_links.sql`, messaging-polish D2). `whatsapp_messages` gets 2 nullable columns. `album_key` holds the bare message id of the album message, on each photo or video of a WhatsApp album. `hd_of_key` holds the bare message id of the first copy, on the HD copy of a photo or video. A CHECK limits each value to the message-id pattern (4 to 128 letters and digits). No row changes: both columns stay NULL until a later import reads the link, and that import stores a new revision. Foreign keys remain on. The migration records its own version. Older builds refuse the upgraded profile.

- **Migration 131** (`131_chat_send_dismissals.sql`, messaging-polish D9). The table `chat_send_dismissals` holds one row for each hidden send part, keyed by source and part id, with `dismissed_at` and a `reason` of `user` or `upgrade`. In the same transaction, each part of a settled WhatsApp batch, Messages batch or Slack attempt gets an `upgrade` row, so a conversation shows only sends from after the update. A batch that still holds work that never left Brief gets no row: this means waiting or prepared parts, or a Messages part refused before it ran and not yet replaced. Such a batch shows with Send remaining and Cancel remaining, so its draft stays reachable. Teams attempts get no row, because the Teams view shows its own pending sends. The send stores do not change. Foreign keys remain on. The migration records its own version. Older builds refuse the upgraded profile.

- **Migration 130** (`130_chat_read_observations.sql`). Brief stores verified Messages and WhatsApp read flags separately from local choices. The table starts empty. An index covers verified unread records by account. Retiring or removing a record clears its observation. The migration stamps version 130. Earlier builds refuse this profile. There is no down migration.

- **Migration 129** (`129_file_content_indexing.sql`). File occurrences own numbered pages, text chunks, FTS entries and derived vectors. The profile owns the analysis policy and monthly usage. Saved Ask evidence belongs to the tool call. Foreign keys remain on. The migration records its own version. Older builds refuse the upgraded profile.

- **Migration 128** (`128_teams_inbox_source.sql`, unify-teams-shared-surfaces group 5). Teams becomes an Inbox source. The migration stamps its own version row and runs with foreign keys on. It has no down migration. A build before 128 refuses the migrated profile (`ProfileTooNewError`).
  - Indexes: `teams_messages_outgoing` (the Sent rows, as each chat source has), `teams_messages_unread` (the received messages Teams marks unread) and `teams_messages_files` (the messages whose payload reports a file). Each is a partial index, so the Inbox reads never walk an account's messages.
  - Priority answers: each `teams_priority_answers` row moves to `inbox_priority_answers` under the message's source record, through `teams_citations`. The probability, answer time, mode revision and evidence signature stay. The budget moves into `evidence_dependencies_json` as `{"budget": n, "turns": []}`; the turns of an earlier decision were not kept. `teams_priority_decision_cache` moves to `inbox_priority_decision_cache` the same way. Both Teams tables and their triggers are dropped.
  - Meaning kept: a Teams answer's `mode_revision` is the Teams mode revision. The readers compare it with `inbox_priority_state.teams_mode_revision`, never with the Slack one. The trigger `teams_priority_mode_update` removes every Teams decision when the Teams mode changes, so a Slack mode change leaves Teams decisions and a Teams mode change leaves Slack decisions. The earlier Teams triggers keep their rules on the shared tables: a changed message, or a changed conversation rule, removes the decisions of its conversation.
  - Count check: before the copy the migration counts the Teams answers and decisions that have a citation, and the shared rows of other sources. After the copy it counts them again and raises `migration 128: Teams priority answer counts differ` on a difference, so the transaction rolls back and the profile stays on 127.
- **Migration 127** (`127_teams_shared_source.sql`, unify-teams-shared-surfaces). Microsoft Teams becomes the `teams` source kind. The migration rebuilds parent tables, so the runner applies it with `foreignKeysOff`. It stamps its own version row. It has no down migration. A build before 127 refuses the migrated profile (`ProfileTooNewError`).
  - Accounts: each Microsoft account with a Teams row gets a `source_accounts` row (`source='teams'`, `account_key` = the Microsoft key) and a `source_connections` row. The connection takes `enabled` and `generation` from `teams_account_state`. `teams_account_state` keeps only `phase`, `last_success_at` and `error_code`, keyed by `account_id`, because no shared column holds the Teams import phase. Outlook Mail of the same Microsoft account keeps its own account.
  - Messages: each `teams_messages` row becomes one `source_records` row. A row with a payload is `live`; a row without one is `deleted`. The native key is `message:` plus the JSON array of conversation and message. `teams_messages` is rebuilt on `record_id`, with `account_id`, `timestamp` (was `sent_at`), `direction`, `mentions_self`, `context` (`work`), the four `normalized_*` columns and `payload`, the source payload JSON (null for a deleted message). The precheck `teamsSharedSourcePrecheck` registers `teams127_message()`, which builds each payload, its normalized text and its fingerprints with the code the Teams store uses. Each live record gets projection work, so Search and Ask index it in the background.
  - Folded into shared tables: `teams_favorites` to `chat_favorites`, `teams_drafts` to `chat_drafts` (root `''` becomes `parent_id` null, `version` becomes `revision`, `updated_at` also stands for `created_at`), `teams_thread_follows` to `chat_follow_overrides` (`created_at` becomes `updated_at`), and `teams_stars` to `message_stars` (`sync='local'`). A star on a deleted message is dropped and counted. `chat_favorites`, `chat_drafts`, `chat_follow_overrides`, `conversation_star_opt_outs` and `inbox_conversation_done` are rebuilt with `teams` in their `source` checks. Their other rows are copied unchanged, and their indexes and triggers are created again.
  - Not folded: `teams_priority_answers` and `teams_priority_decision_cache` stay Teams tables keyed by citation ID. Each answer holds a `budget` and the Teams mode revision, which `inbox_priority_answers` cannot hold. Task 5.5 moves them in migration 128.
  - Re-keyed from `account_key` to `account_id`: `teams_conversations`, `teams_members`, `teams_checkpoints`, `teams_attempts`, `teams_import_settings`, `teams_import_choices`, `teams_private_channels`, `teams_verified_emails` and `teams_conversation_attention`. Attempts keep their state and proof, so an uncertain send stays uncertain and nothing is sent again. `teams_citations` is keyed by the source record, and each citation ID that Ask handed out names the same message. `teams_visible_citations` reads the new tables and applies the account mode to the Teams account.
  - Check: the migration counts each table before any write and again after the copy. It raises on any difference other than the counted orphans, so the transaction rolls back and the profile stays on 126.
  - Tests: `src/db/migration.test.ts` (fixture `src/db/testing/teams126Fixture.ts`), `src/db/migrationGuards.test.ts` and `src/db/teams/teamsAsk.test.ts`.
- **Migration 126** (`126_local_email_drafts.sql`). Add the save policy and import origin to each private email draft. Index the origin by account and generation for active copies. Move settled new emails and verified imported copies to local preparation. Preserve unresolved provider work and keep the original draft available. The migration stamps its own row and keeps foreign keys on.
- **Migration 125** (`125_browser_signed_in_records.sql`, open-sign-in-window-at-once). Adds `browser_signed_in_records` with 1 row per provider. Each row holds the identity list, its usability and the time of the read. The migration stamps its own version row and starts with an empty table.

- **Migration 111** (`111_contact_name_matches.sql`, review-contact-name-matches). Additive. It saves each existing `same-name` identity edge in `contact_historical_name_links`. The clustering pass reads these links after an upgrade or reimport. It does not make new name edges. The migration adds `contact_card_match_keys` for indexed Review reads and `contact_name_match_dismissals` for the exact candidate revision. It marks clustering dirty so the first pass fills the key table. It does not rebuild a parent table or suspend foreign keys. It has no precheck or down migration. It stamps its own version row. Tests: `src/db/contacts/contactClustering.test.ts` and `src/db/contacts/contactNameMatches.test.ts`.
- **The 105–109 merge bridge.** Main shipped priority migrations 105 and 106. A browser-session branch also stamped 105 and 106, then stamped set-aside migration 107. On a profile with the browser tables but no priority decision cache, the runner maps those branch stamps to 107, 108 and 109 in one transaction. It then applies the missing priority migrations. A main profile keeps its 105 and 106 stamps and applies 107–109. New profiles apply all five in order. The bridge keeps the original `applied_at` values and all account and source rows. The read-only precheck uses the same mapping before the writable database opens. Regression tests use isolated temporary profiles for each lineage.
- **Migration 110** adds the nullable `recovery_operation` column to `source_sync_schedule`. Older rows retain their existing health and retry state.
- **Migration 109** (`109_source_set_aside.sql`, make-source-imports-resilient D5, unreleased). Additive: a new table and 2 nullable columns, so it has no precheck and does not need `foreignKeysOff`. `source_set_aside_items` holds the items and containers that a run set aside, for each account (not for each generation): `kind`, `item_key` and the account are the key, with `container_key`, `reason_code`, `first_failed_at`, `last_tried_at`, `tries` and `next_try_at`. It holds provider ids only, and goes with its `source_accounts` row (`ON DELETE CASCADE`). The index `source_set_aside_due` serves the due read. `source_sync_schedule.failed_at` is the time of the last failure, and `source_connections.last_committed_at` is the time of the last committed page. The owner is `src/db/source/sourceSetAside.ts`. It stamps its own row. Test: `src/db/migration.test.ts`.
- **Migration 108** (`108_browser_session_cleanup.sql`, add-browser-session-sources D9 step 2, tasks 17.11 and 17.13, unreleased). It removes what only the removed slacrawl, wacli and MSAL paths used, and keeps every account and child row. It rebuilds 3 tables (create, copy, drop, rename) and runs with `foreignKeysOff`, because `whatsapp_stores` and `microsoft_accounts` are parent tables. `slack_accounts` loses `store_id` (UNIQUE) and `store_epoch`. `whatsapp_stores` loses `store_id`, `store_epoch` and the `link_state` CHECK, and is keyed by `account_id` (NOT NULL). In both tables the value of `store_epoch` stays as `epoch`, because the browser path fences runs, sends, reactions and cursors on it. The work folder of an account is now named by its account id. A `whatsapp_stores` row with no account (an unfinished wacli pairing or a replaced store) is dropped; the upgrade pass removes its directory with `whatsapp/stores`. `microsoft_accounts` loses `home_account_id` and keeps `tenant_id`. The migration drops `whatsapp_store_release_proofs`, `microsoft_source_consent`, `microsoft_mail_write_consent` and `microsoft_star_write_consent`. It stamps its own row. Its precheck (`browserSessionCleanupPrecheck`) refuses a profile where `slack_accounts.store_epoch` or `microsoft_accounts.home_account_id` is gone without version 108. Before task 17.13 the branch numbered this migration 105; a profile of that build skipped main's 104, so Brief refuses it and changes nothing. Test: `src/db/browserSessionCleanupMigration.test.ts`.
- **Migration 107** (`107_browser_session.sql`, add-browser-session-sources D9 step 1, unreleased). Additive: four new tables and no change to an existing table. `browser_accounts` holds the browser state of each account in the one Brief-owned browser profile: `provider` and `account_key` (the key), `state` (CHECK `connected`, `sign-in-needed`, `needs-update` or `sign-in-again`), `identity_label`, `signed_in_at` and `updated_at`. `browser_site_data_removals` is the durable journal of site-data removals: a row means that the removal of that provider's site data is pending. `browser_upgrade_steps` records each done step of the upgrade pass. `whatsapp_browser_dispatches` keeps the dispatch evidence of a WhatsApp text send in the page (the chat, the message ids before the click and the dispatch time), and goes with its operation. The migration stamps its own row. Before the integrations with main the branch numbered it 102 (task 14.2) and 104 (task 17.13). Its precheck (`browserSessionTablesPrecheck`) refuses a profile that already holds the browser tables without version 107, because that profile's version 102 or 104 is not main's. Such a development profile needs a new Brief data folder; nothing is changed in it.
- **Migration 106** (`106_priority_row_summaries.sql`) adds `inbox_priority_row_summaries`. It stores the latest successful detailed and optional compact wording for each source record and Assistant model. It also stores the source version, revision and digest of the bounded body sent to the model. The migration is additive, keeps foreign keys on and stamps its own version row.
- **Migration 105** (`105_ranked_priority_cache.sql`) adds `inbox_priority_decision_cache` and `inbox_priority_ranking_cache`. The first stores complete classifier scores for one source record. The second stores ranking scores by request ordinal. Both tables have cascading foreign keys. The migration is additive, keeps foreign keys on and stamps its own version row.
- **Migration 104** stores both Slack history settings and their revision. Priority answers can store an input signature and the IDs and directions of earlier turns. Both settings default off. Existing answers remain available.
- **Migration 103** adds an explicit sort flag to Inbox navigation. Existing Newest values use the new Prioritized default until the user selects a sort. Other saved sort choices retain their order.
- **Migration 102** (`102_message_attachment_requests.sql`) adds a nullable request timestamp to Gmail, Apple Mail, Outlook Mail and iMessage file jobs. An explicit Download survives a restart and takes priority over automatic work. Existing jobs keep their state and file identity.

- **Migration 101** (`101_ask_contact_mentions.sql`). Additive: `chat_messages.contact_mention` saves a question's selected Contact and span. `chat_favorites.search_contact_id` saves the Contact scope of a Search Favorite. Existing rows have null metadata. The migration stamps its own row and needs no precheck, rebuild, or foreign-key suspension.

- **Migration 100** (`100_knowledge_library.sql`, add-knowledge-library). Add the Knowledge file journal, local stars and list revision. The journal records copying, ready and removing states. The library includes only ready copies. The migration stamps its own version under the existing foreign-key rules.

- **Migration 098** (`098_inbox_priorities.sql`, add-inbox-priorities, unreleased). Additive (design D5): four new tables and two nullable columns. `inbox_priorities` holds the user's priorities: `id`, `quadrant` (CHECK 1 to 4), `rank`, `text`, `text_updated_at`, `today_marked_at` (NULL), `group_position` (NULL for a priority that is not active), `created_at` and `updated_at`, unique on `(quadrant, rank)`. `inbox_priority_answers` holds one model answer per message and priority: `record_id` references `source_records` and `priority_id` references `inbox_priorities`, both `ON DELETE CASCADE`; `probability` and `answered_at`; primary key `(record_id, priority_id)`, `WITHOUT ROWID`, and the index `inbox_priority_answers_priority` on `priority_id`. `inbox_priority_state` has one row (`id` CHECK 1): `matching_on`, `reset_at` and `prompt_day` (NULL). The migration writes that row with `matching_on` 0 and `reset_at` set to the migration time (ms). The triggers `inbox_priorities_insert`, `_update`, `_delete` and `inbox_priority_state_insert`, `_update`, `_delete` raise the global `inbox_attention_policy.revision`, because priorities are not scoped to an account. The answers table has no row trigger: its owner raises the revision once per committed batch, and only when the batch adds or removes a match. `inbox_conversation_answered` records the replies sent in Brief (design D6). Its key and CHECKs are those of `inbox_conversation_done` (092), with `answered_through` (the order value, ms, that the reply covers) and `updated_at`; `WITHOUT ROWID`. Its triggers `inbox_conversation_answered_insert`, `_update` and `_delete` have the bodies of 092's triggers and raise `inbox_attention_accounts.revision` for the account. `inbox_conversation_done` gains `previous_done_through INTEGER NULL` and `previous_updated_at INTEGER NULL`: the Done mark that a later Done choice replaced and the time that mark was written, so Undo restores both (design D8; Done counts read `updated_at` against `reset_at`). Existing Done marks keep their values and get NULL in both. Owners: `src/db/inbox/priorities.ts`, `src/db/inbox/priorityAnswers.ts` and `src/db/inbox/conversationDone.ts`. The migration stamps its own row. No precheck, parent-table rebuild or foreign-key suspension. Builds before 098 must not open a profile at 098 (`ProfileTooNewError`).
- Migration 097 (`097_conversation_star_opt_outs.sql`, unify-inbox-stars, unreleased). Additive: `conversation_star_opt_outs`, the Brief-local "not starred" choice on a conversation that the source starred (design D3). The key is `account_id`, `source` and `conversation_id`; `WITHOUT ROWID`. The `source` CHECK allows only `slack`, because only Slack has a conversation-level source star. `account_id` references `source_accounts` with `ON DELETE CASCADE`. The triggers `star_generation_conversation_star_opt_outs_insert`, `_update` and `_delete` raise `inbox_attention_accounts.revision` for the account, as the `star_generation_message_stars_*` triggers of 083 do. The one owner is `src/db/chat/chatLocalState.ts`. The migration stamps its own row. No precheck, parent-table rebuild or foreign-key suspension. Builds before 097 must not open a profile at 097 (`ProfileTooNewError`).
- Migration 096 (`096_contact_favorite_opt_outs.sql`, honor-local-contact-unfavorites, unreleased). Add the Brief-only opt-out keyed by Contact ID and index existing local Contact favorites by Contact ID. The opt-out has no Contact foreign key so it survives a redirect. Opt-out writes advance the Inbox attention policy revision. The migration stamps its own row. Foreign keys stay on. There is no precheck or table rebuild.
- Migration 095 (`095_message_reaction_requests.sql`, add-emoji-reactions-and-picker, unreleased). Additive: `message_reaction_requests`, the durable journal of the reactions that the user chose for a Slack or WhatsApp message (design D1). A row binds the account, its generation, the record, the emoji (the Slack name for Slack, the character for WhatsApp), the action (`add` or `remove`), an authorization ID and a request digest. The states are `accepted`, `dispatching`, `unconfirmed` and `failed`. A confirmed request is deleted, so no `confirmed` state is kept. A partial unique index refuses a second unresolved request (`accepted`, `dispatching` or `unconfirmed`) for one record and emoji. A `failed` row does not block. `account_id` references `source_accounts` with `ON DELETE CASCADE`, and Chat account removal also deletes the rows. `record_id` has no foreign key, as in the send journals. The one owner is `src/db/reactions/reactionRequests.ts`. No precheck, parent-table rebuild or foreign-key suspension. Builds before 095 must not open a profile at 095 (`ProfileTooNewError`).
- Migration 094 (`094_chat_hidden_accounts.sql`, fix-chat-hidden-accounts, unreleased). `chat_navigation_state` gains `hidden_accounts_json` (default `[]`) and loses `accounts_json`. Chat saved the accounts that were shown, so an account connected after any account choice stayed hidden; it now saves the accounts the user hid. The old list is discarded, not converted, because it cannot tell an account hidden on purpose from one connected later. `mode` and `sources_json` are unchanged. Foreign keys stay on, there is no precheck, and no table is rebuilt.
- Migration 092 (`092_inbox_conversation_done.sql`, prioritized-attention-by-turn, unreleased). Additive: `inbox_conversation_done`, the local Done marks of Inbox Prioritized (design D6). Its key is the key of `attention_conversation_overrides` (072): `source`, `account_key`, `identity_kind` (`native` or `record`) and `native_conversation_id`, with the same CHECKs. `done_through` is the order value (`m.timestamp`, integer ms) of the newest message that the row showed, and `updated_at` is the write time; `WITHOUT ROWID`. The triggers `inbox_conversation_done_insert`, `_update` and `_delete` have the bodies of 072's override triggers: each write raises `inbox_attention_accounts.revision` for its account, so the attention generation and the cursors move. The table has no foreign key to the account. A mark stays when its account is disconnected or deleted, as a conversation override does, and has no effect while the account is not visible. The one owner is `src/db/inbox/conversationDone.ts`. The table starts empty, so every featured message is in Needs your attention or Caught up by its held records only. No precheck, parent-table rebuild or foreign-key suspension. No index is added: the hot-read gate passed without one (`docs/validation/hot-reads.md`). Builds before 092 must not open a profile at 092 (`ProfileTooNewError`).
- Migration 091 (`091_people_group_suggestions.sql`, refresh-people-and-suggest-groups, unreleased). Additive: Group presentation tables (`contact_group_presentation_local`, cascaded with its Group; `contact_group_presentation_imported`, keyed like `contact_imported_group_settings`), suggestion runs and their record references, suggestions with member and evidence references, dismissals, review drafts with members, and acceptance receipts. Triggers on `source_records` (delete, a non-live state) and `source_record_lifecycle` (a non-current state) drop evidence and run-input references and clear the generated reason. No precheck, parent-table rebuild or foreign-key suspension. Existing favorites, Groups, levels, members and overrides are not touched. Builds before 091 must not open a profile at 091 (`ProfileTooNewError`). Preferences advance to version 19 (`people.groupSuggestions`, off by default).
- Migration 090 (`090_inbox_list_controls.sql`, harmonize-inbox-view-controls, unreleased). Additive: `inbox_navigation_state` gains `filters_row_shown` (the Inbox Filters row's disclosure, 0 or 1, default 1; distinct from `filters_shown`, the sidebar's) and `list_sort` (`newest`, `oldest` or `unread`, default `newest`). No precheck, parent-table rebuild or foreign-key suspension. Builds before 090 must not open a profile at 090 (`ProfileTooNewError`).
- **Migration 088** (`088_open_in_source_links.sql`, open-in-source links, unreleased). Data only, no schema change. Open in Gmail opened a 404, because since v1.7.0.0 the Gmail mapper put the account's address in Gmail's `/mail/u/N/` slot, which takes an account index only: every stored `gmail_messages.deep_link` of that shape becomes `https://mail.google.com/mail/?authuser=<the same percent-encoded address>#all/<message id>`, the form the mapper now writes; an index link (`/u/0/`, written when no address was known) and a missing link stay. Open in Google Calendar opened the event in the browser's default Google account, which reports "Could not find the requested event" for another account's event: every stored https `google_calendar_events.deep_link` without `authuser` gains `authuser=<its account's address>` (`+` and `@` escaped, as the mapper's `encodeURIComponent` does for a Google address). Open in Slack stopped on Slack's "open the desktop app" page, where the workspace's `/archives/` permalink goes when the desktop app is not installed: every stored `slack_messages.deep_link` of that shape becomes `https://app.slack.com/client/<team id>/<conversation>/thread/<conversation>-<ts>`, the web client link the mapper now writes, which opens the conversation with the message's thread pane; a reply uses its parent's `thread_ts` (the one its permalink named). Drive links are unchanged: Docs and Drive switch to an account with access on their own. Retained source versions (079) are immutable and keep the link as acquired. Each rewritten row fires its table's `attention_generation_*_update` trigger where one exists. No precheck, parent-table rebuild or foreign-key suspension. Builds before 088 must not open a profile at 088 (`ProfileTooNewError`).
- **Migration 087** (`087_contact_ask_and_reply.sql`, add-contact-ask-and-reply, unreleased). Additive: `chat_contact_links` (a saved Ask chat asked from a Contact's page: `chat_id`, cascading from `chats`, the raw `contact_id`, read through `contact_id_redirects`, and `linked_at`, indexed on `contact_id`) and `contact_reply_channels` (the reply channel the user chose per Contact, source and account: `address`, `draft_ref`, `chosen_at`; `WITHOUT ROWID`). No precheck, foreign keys on. An upgraded profile has no links and no reply choices. Delete contact removes a Contact's rows in both tables (the chats stay); account Delete removes the account's reply rows in `finishSourceAccountDeletion`.
- **Migration 086** (`086_app_launch_location.sql`, complete-uat-ws10-navigation-recovery PR1, unreleased). Additive: the `app_launch_location` singleton (`href`, 1–2048 characters, and `saved_at`), the main window's last route, written by main and read by the reader at window opening. No precheck, foreign keys on. An upgraded profile has no row, so its first launch opens Today.
- **Migration 085** (`085_drive_access_lost.sql`, complete-uat-ws05-search-drive PR2, unreleased). Rebuilds `source_record_lifecycle` so `state` also allows `access-lost` (REV-28: a confirmed loss of access to a Drive file the account does not own), copying every row and recreating both indexes; no table references it, so no foreign-key suspension (its own reference to `source_record_versions` is recreated). Also rebuilds `google_drive_files` (its CHECKs held every body empty): it gains `owned_by_me` (NULL until a check reports it) and, for an explicit Ask read of the file's text (D6), `read_body`, `read_body_status` (`ok`, `partial`, `source-empty`), `read_provider_revision` (the Drive version the text was read from) and `read_at`, all NULL together when there is no read text; a body is still refused without a read. Neither rebuilt table is a parent, so no foreign-key suspension; both tables' indexes are recreated. The one lifecycle owner stays `src/db/source/sourceLifecycle.ts`. Nothing visible changes on first launch: no row becomes Access lost until a later Drive check reports a removal. No precheck. Builds before 085 must not open a profile at 085 (`ProfileTooNewError`).
- **Migration 084** (`084_microsoft_star_write_consent.sql`, complete-uat-ws03-chat-threads-stars PR5, unreleased). Additive: `microsoft_star_write_consent` (`account_key` primary key referencing `microsoft_accounts` with `ON DELETE CASCADE`; `state` `granted`, `permission-missing` or `admin-approval-needed`; `updated_at`), each Microsoft account's consent for Outlook star sync (`Mail.ReadWrite`, asked only by Allow star sync; design D7), beside 078's `microsoft_mail_write_consent`, whose compose grant also allows star sync. No row means not asked. The one owner is `src/db/microsoft/microsoftStarConsent.ts`. The table starts empty: nothing visible changes. No precheck, parent-table rebuild or foreign-key suspension. Builds before 084 must not open a profile at 084 (`ProfileTooNewError`).
- **Migration 083** (`083_message_stars.sql`, complete-uat-ws03-chat-threads-stars, unreleased). Additive: `message_stars` (`record_id` primary key, the stable `source_records` id with no foreign key there, as 079; `account_id` referencing `source_accounts` with `ON DELETE CASCADE`; `source`; `starred` 0/1; `revision` > 0; `sync` `local`, `saving`, `synced` or `not-synced`; `sent_revision`; `failure` from the fixed set `consent`, `gone`, `network`, `refused`, `interrupted`, `removing`; `confirmed_at`; `updated_at`; `WITHOUT ROWID`) and its index `message_stars_account(account_id,sync)`, the exact-message stars of design D4. Three `star_generation_message_stars_*` triggers bump the account's Inbox revision in 070's exact form, so Starred cursors follow a star. The one owner is `src/db/stars/messageStars.ts`. The table starts empty: nothing visible changes until the user stars a message. No precheck, parent-table rebuild or foreign-key suspension. Builds before 083 must not open a profile at 083 (`ProfileTooNewError`).
- **Migration 082** (`082_slack_outgoing_roots.sql`, complete-uat-ws03-chat-threads-stars, unreleased). Index only: `slack_chat_outgoing_roots` on `slack_messages(account_id,conversation_id,ts)` where `direction='outgoing' AND system=0 AND (thread_ts IS NULL OR thread_ts=ts)`, the user's own Slack originals (a thread parent, or a parent imported before its thread started). Threads' authored arm (`slackRelevantRoots`, design D3) seeks them here and each one's replies over `slack_messages_thread` (060); `hotReadPlans.test.ts` pins the plan. No row moves; no precheck, parent-table rebuild or foreign-key suspension. Builds before 082 must not open a profile at 082 (`ProfileTooNewError`).
- **Migration 081** (`081_chat_unread_starts.sql`, complete-uat-ws02-inbox-unread-attention, unreleased). Additive: `chat_unread_starts` (`account_id` primary key referencing `source_accounts`, `starts_at`, `origin` `connect` or `upgrade`, `recorded_at`; `WITHOUT ROWID`), each iMessage and WhatsApp account's one fixed unread start (REV-35/36, design D1–D4). It backfills one `upgrade` row per existing `imessage` and `whatsapp` account, in any state (disconnected and retained included), at the upgrade instant minus 604,800,000 ms, from SQLite's own clock (`strftime('%s','now')`, whole seconds): what the rolling seven-day window showed unread at that launch stays unread and older messages stay read. New accounts get a `connect` row at first activation (`activateImessage`, `activateWhatsapp`; `src/db/inbox/chatUnreadStarts.ts`). Account Delete keeps the row on purpose (it is not in `ACCOUNT_STATE_TABLES`), so a reconnect never reseeds. No Brief read choice or choice revision is written. No precheck, parent-table rebuild or foreign-key suspension. Builds before 081 bound chat unread by `now − 7 days`; they must not open a profile at 081 (`ProfileTooNewError`).

- **Migration 080** (`080_clear_default_approval_never.sql`, complete-uat-ws02-inbox-unread-attention, unreleased). Data only, no schema change: it clears, once, `contact_profiles.attention_override` where an earlier build's name approval wrote Never by default (REV-02, design D7). A Never is cleared only when the Contact now holding that local profile has as its latest `contact_name_review_receipts` row (by the receipt's Contact or by any local profile it holds) a receipt for that profile with `undone_at` and `prior_attention` NULL, the override is still `never`, and no local profile the Contact holds has `updated_at` later than the receipt's `created_at` (every local profile writer bumps it, relationship and hidden included, pinned by `clearDefaultApprovalNeverMigration.test.ts`). The receipt's `saved_revision` is a JavaScript digest, so this conservative SQL condition stands in for it. Manual-editor, Contact-page and Attention-rules Nevers have no receipt and stay; names, known-by-user state, receipts and `updated_at` are unchanged. No precheck, parent-table rebuild or foreign-key suspension. A Never deliberately left selected in an earlier approval form also clears (user-accepted); a legacy Never on a merged duplicate can still be adopted (TODOS.md).

- **Migration 079** (`079_retained_source_versions.sql`, retain-deleted-source-records, unreleased). Additive only: `source_record_versions` (immutable acquired StoredSource values as canonical JSON, keyed by record ID), `source_version_attachment_copies` (a Brief-owned attachment copy an older retained version still owns after the current attachment was replaced or dropped: version, record, attachment, fingerprint, relative path, size and digest; its key to the version has no cascade, so a version never goes before its copies), `source_record_lifecycle` (current version pointer, lifecycle state and epoch, deletion reason/times, purge state), `source_evidence_representations`, `source_record_purges` with `source_record_purge_receipts`, `source_record_suppressions` (source plus an identity digest only), `ask_source_version_refs`, `ask_tool_result_manifests` with `ask_tool_result_segment_owners` (every record a source-owned result segment came from) and `source_version_backfill_progress`; `rag_documents` gains `version_id` and `lifecycle_epoch` (the version and lifecycle epoch a search document was built from; existing documents keep NULL / 0). Record IDs are deliberately not foreign keys to `source_records` or `source_accounts`: a historical record can own versions after its registry row or account is gone, and only the explicit local purge owner removes them. A version's provenance is `acquired`, `normalized` (the same acquired payload under a newer normalization, not a provider edit), `sent-evidence` (no acquired payload: exactly what Ask sent at that revision, captured at send time) or one of the two legacy kinds; `ask_source_version_refs` is indexed by chat, and `chat_context_items` gains the expression index `chat_context_items_record` (`COALESCE(source_record_id,content_id)`, the record a saved copy names) so a purge or account Delete reaches a record's older saved copies without scanning them all (an index build over Ask's own copies, not the source corpus). No existing row is read or copied: a live record without a lifecycle row reads as current at epoch 0, a record the registry tombstoned before 079 reads as unknown (never current), and existing data converts later in bounded backfill pages (`src/db/source/sourceVersionBackfill.ts`, at most 50 items per transaction in the backfill worker: held content of live records, then saved copies, then raw tool results; evidence with no verifiable account or revision becomes `legacy-unverified`). No parent-table rebuild, foreign-key suspension or precheck. An older build refuses a profile at 079 (`ProfileTooNewError`; builds from v1.22 and earlier cannot detect it and must not be run on it), so a build that still erases source-deleted records never reopens it. Migrations 074–077 added WhatsApp and Messages sending journals (see their files).

- **Migration 078** (`078_email_compose.sql`, unify-email-compose, v1.85.0.0). Private mail preparation, never source evidence or credentials: `email_compose_drafts` with local and provider revisions, `email_compose_operations`, `email_compose_native_journal`, `email_compose_files` and their leases, `email_compose_attempts`, `email_compose_import_issues` and `microsoft_mail_write_consent`, plus a partial `gmail_messages_account_message` index for account-qualified Sent checks. Additive only; no parent-table rebuild or foreign-key suspension.

- **Migration 073** (`073_slack_text_sending.sql`, add-slack-text-sending, unreleased). It adds private `chat_draft_slack_compositions`, immutable `slack_send_attempts` (including mirrored native provider data) and per-action `slack_send_authorizations`. Existing draft/source text and checkpoints are unchanged; draft discard does not remove delivery evidence. Account Delete owns cleanup. No parent-table rebuild or foreign-key suspension is needed.

- **Migration 072** (`072_outlook_mail_source.sql`,
  add-microsoft-outlook-mail, unreleased). It adds the `outlook-mail` source
  kind (one `source_kinds` row), `microsoft_accounts`,
  `microsoft_account_addresses` and `microsoft_source_consent` (one consent
  state per Microsoft account and source), and the Outlook Mail tables:
  `outlook_mail_account_state`, `outlook_mail_folders` (with `held` and each
  folder's delta link), `outlook_mail_messages` (with `held`, the folder and
  the provider unread, Inbox, starred, sent and draft columns, and their
  partial indexes over held messages), its headers and participants,
  `outlook_mail_attachments`, `outlook_mail_attachment_downloads` and
  `outlook_mail_file_cleanup`. Outlook writes bump 067's per-account Inbox
  revision. It rebuilds `inbox_mail_stars` to admit `outlook-mail` in its
  source CHECK, keeping every row and recreating 070's star triggers (nothing
  references that table, so foreign keys stay on). It rebuilds 067's
  `inbox_message_attention` the same way, admitting `outlook-mail` for every
  attention type but mentions, keeping every rule and recreating 067's three
  policy-revision triggers (the copy runs before them, so it is no policy
  change). It rebuilds 071's `attention_conversation_overrides` the same way,
  admitting `outlook-mail` in its source CHECK, keeping every conversation
  choice and recreating 071's three account-generation triggers. No precheck;
  it enables nothing, so an upgraded profile shows the Microsoft brand "Not
  connected". Migration 071 (`071_attention_source_rules.sql`,
  improve-attention-rules) adds `known_by_user` to `contact_profiles` and
  `unknown_attention` (default Never) to `contact_priority_defaults`, the
  Contact recognition state and facts, disposable name suggestions with their
  evidence, dismissals and review receipts, source-owned imported Contact
  groups (state, groups, members and their attention settings), Gmail's
  muted-thread walk (`gmail_mute_state`, `gmail_muted_threads`) and local
  conversation choices (`attention_conversation_overrides`), with triggers
  that move the attention policy or account generation. Source records are
  unchanged. Migration 070 (`070_inbox_filters.sql`,
  consolidate-inbox-filters) copies Gmail's STARRED, SENT and DRAFT labels onto
  the message row (059's triggers, recreated, keep all five), indexes Gmail
  starred/sent/draft mail, Apple Mail flags and mailboxes and every chat
  source's outgoing messages (Slack's without system messages), indexes for
  the sidebar's filter counts (each Gmail account's Inbox members with their
  UNREAD copy, Slack's incoming Inbox candidates, and each account's records
  pending deletion), and adds `inbox_mail_stars`,
  `whatsapp_starred_messages`, `whatsapp_starred_state` and
  `inbox_navigation_state` (seeded All sources, filters shown); star writes
  bump 067's per-account Inbox revision. Source records are unchanged.
  Migration 069 (`069_whatsapp_chat_label.sql`,
  fix-whatsapp-group-names) adds the Search trigger that re-indexes a WhatsApp
  account when one of its chats is renamed, as 030 does for iMessage; no table
  or column changes. Migration 068 (`068_inbox_conversation_indexes.sql`,
  group-inbox-conversations) adds account/native-thread/date/record-ID covering
  indexes for bounded Gmail and Apple Mail Inbox context; source records and
  local read state are unchanged. Migration 067 (`067_inbox_attention.sql`,
  add-inbox-attention-rules) stores Contact attention overrides, the editable
  Favorites default, six global message rules and per-source exceptions;
  Standard Inbox membership and source records are unchanged. Migration 066
  (`066_contact_management.sql`,
  add-contact-management) adds the user's own Contact rows: `contact_profiles`
  (a name, a relationship, created or edited, hidden, and the identity an
  edited Contact is anchored to), `contact_shares` and `contact_share_labels`
  (identities the user attached or shared), `contact_groups`,
  `contact_group_members` and the one-row `contact_priority_defaults`. It adds
  the derived `contact_identity_holders` (which Contacts hold each identity),
  backfilled one row per identity and kept in step with
  `contact_identities.contact_id` by three triggers, and rebuilds
  `contact_identities` (kind `local`, name source `user`, rules `shared` and
  `user-attach`) and `contact_decisions` (kind `local`), carrying every row.
  Nothing references either table, so it runs with foreign keys on and no
  precheck. It marks clustering dirty: the first pass after the upgrade splits
  Contacts that only a phone on two cards with different first names had
  joined (the larger part keeps the id). Migration 065 (`065_slack_chat_mentions.sql`)
  adds account-owned broadcast facts and bounded reconciliation progress, without
  rewriting source records or payload fingerprints. Migration 064 (`064_slack_catalog_members.sql`)
  adds nullable account-owned catalog member IDs and acquisition provenance;
  unknown and confirmed-empty membership remain distinct, and no source records
  are rewritten. Migration 063 (`063_chat_native_preferences.sql`)
  adds nullable WhatsApp mute state/expiry/acquisition time and Slack
  preference-acquisition time beside source records. It is additive, with
  foreign keys on, no precheck and no record rewrite; existing preferences
  remain unknown until acquired. Migration 062 (`062_chat_local_state.sql`) adds
  local Chat navigation, drafts/files, favorites, follows, read jobs and
  native history indexes without rewriting source or Ask records. Migration
  061 (slack-refused-conversations)
  adds three nullable marks of a Slack refusal, `failed_at`, `failure_code`
  and `failure_count`, to both `slack_conversations` and `slack_threads` (see
  "Slack", What is walked); additive, no precheck, foreign keys on, nothing
  rewritten, and an upgraded profile starts with none. It is a new migration
  rather than 060 extended again, so a profile that applied 060 stays usable.
  Migration 060 (add-slack-source, pre-landing
  review) rebuilds `slack_messages_thread` on
  `(account_id,conversation_id,thread_ts,ts) WHERE thread_ts IS NOT NULL`
  (read through `SLACK_THREAD_INDEX` with `INDEXED BY`, so thread unread
  candidates and a thread pane's reply reads seek the thread instead of the
  conversation) and adds five nullable marks: the walk's own
  `slack_conversations.walked_oldest` (how far down a walk has read without
  a gap, the resume point of a cut-short walk), `walked_newest` (the newest
  top-level message a walk that read Slack's newest messages reached, where
  the catch-up starts less 48 hours) and `import_since` (what a walk wrote
  that Brief's import, cut short at the page budget, still owes), all three
  read from the helper's store right after the walk and saved before the
  import, never from what Brief holds (a thread parent a reply read imports
  moves none of them); `slack_conversations.profiles_due_at` (a
  conversation whose senders' profiles a later pass still owes) and
  `slack_accounts.threads_failed_at` (the followed-threads view's last
  failure, which cools the unread trigger down). No precheck, foreign keys
  on, nothing rewritten. 060 was extended in place before release (its
  columns grew across the add-slack-source review); no real profile ever
  applied an earlier form, but a dev or kept e2e profile that did lacks the
  later columns and must be recreated, as for 055.
  Migration 059 (add-ask-attention-filters) adds
  what Ask's attention filters read from indexes: `slack_messages_mentions`
  (partial, `mentions_self=1`); `gmail_messages.provider_unread` and
  `provider_inbox`, copies of the UNREAD label and of INBOX without DRAFT,
  backfilled from `gmail_message_labels` and kept by three triggers on every
  write of those labels; 056's `gmail_message_labels_unread` and
  `apple_mail_messages_unread` replaced by per-account, time-ordered
  `gmail_messages_unread` and `apple_mail_messages_unread` (which also makes
  Inbox's all-account unread counts read each account's own rows);
  `rag_documents.reply_thread_key` with the partial index
  `rag_documents_reply_thread`; and a Slack-only re-enumeration of the rag
  target, as 058, so Slack documents gain their key through the
  unchanged-text path without re-embedding. Derived only apart from Gmail's
  two copies (about 7.6 s once on a 3.2 GB profile); no precheck, foreign
  keys on, and a Slack record has no `replyThreadId` until its replay.
  Migration 058 (add-slack-source) re-enumerates
  the rag target for Slack accounts only (`rag_account_state` reset, target
  `enumerating`), so Slack documents indexed before the indexer dropped raw
  `slack:<team>:<user>` handles and added file-name excerpts replay once
  through the projector: changed text is re-chunked and re-embedded, the rest
  only updates columns, and no other source is touched; derived only, no
  precheck, foreign keys on, and Settings reports indexing until the Slack
  replay ends. A 055 profile applies 056–058 together.
  Migration 057 (add-slack-source, Slack thread
  catch-up) adds nullable marks only: `slack_accounts.threads_checked_at` and
  `threads_until` (the followed-threads view), `slack_threads.latest_reply`
  and `fetched_through`, and `slack_conversations.swept_at`, `sweep_status`
  and `swept_through` (the thread-reply sweep); no precheck, foreign keys on,
  nothing rewritten, and an upgraded profile starts with no marks.
  Migration 056 (inbox-unread-filter) adds three
  partial indexes of unread rows (`gmail_message_labels_unread` on the UNREAD
  label, `apple_mail_messages_unread` on `read=0` per account,
  `record_read_state_unread` on the user's unread choices), so Inbox's Unread
  filter and its count never walk an account; indexes only, no precheck,
  foreign keys on, nothing rewritten, and a newer profile is still refused
  before any write (`ProfileTooNewError`, unchanged). Migration 059
  replaced the Gmail and Apple Mail ones (above); `record_read_state_unread`
  stays.
  Migration 055 (add-slack-source) adds the
  `slack` source kind and the `slack_*` tables (accounts and their store
  binding, the conversation catalog with the selection and walk marks, VIPs,
  thread state, messages, profiles, attachments, downloads and file cleanup),
  and rebuilds `contact_source_cards` (its source admits `slack`) and
  `contact_card_identifiers` (its kind admits `handle`) with every row carried
  over, so a Slack profile can be a card (D117). Dropping
  `contact_source_cards` with foreign keys on would cascade into its
  identifiers, so it runs with `foreignKeysOff: true`; no precheck, nothing
  enabled, and an upgraded profile shows "Add Slack workspace". 055 was edited
  in place before release (`walked_latest`, the picker's read columns); a dev
  profile that applied an earlier 055 must be recreated.
  Migration 054 (broaden-ask-tools) adds the
  nullable `rag_documents.thread_key` and `thread_name` with the partial
  index `rag_documents_thread`, and re-enumerates the rag target (cursors
  reset, phase `enumerating`) without deleting anything: every record
  replays through the projector's unchanged-text path, which only updates
  columns, so nothing is re-chunked or re-embedded. Derived only, no
  precheck, foreign keys on; an upgraded profile reports indexing until the
  replay ends, and threads are partial until then.
  Migration 053 (inbox-read-state) adds
  `record_read_state`, Inbox read state Brief keeps for itself: a record the
  user opened in the Inbox reader (read) or marked unread there, which wins
  over the provider's own flag (Gmail's UNREAD label, Apple Mail's read flag;
  chats counted a received message unread for 7 days until migration 081's
  fixed per-account start). It is never written to
  a provider; a record's deletion cascades; new table only, no precheck,
  foreign keys on (`src/db/inbox/recordReadState.ts`, `brief:setRecordRead`).
  Migration 052 (fix-unnamed-card-merge) clears
  the "(unnamed card)" names older projections stored on identities (their
  name key `unnamed card` merged every nameless card, and anyone sharing an
  address with one, into one Contact), deletes the redirects that merge left
  into it (after the split they would all open whichever part kept its id;
  an old id now reads as not found) and marks clustering dirty; derived
  rows only, no precheck, foreign keys on. A split still leaves earlier
  redirects with the part that keeps the id: the general split-redirect
  mapping is not built. Migration 051 (add-google-drive-search) adds the
  `google-drive` source kind, metadata-only file rows and per-account scan
  progress. Migration 050 (redesign-contact-page) adds the
  nullable `apple_mail_accounts.own_address`, each Apple Mail account's own
  address (see "Apple Mail"); additive, no precheck, foreign keys on, and an
  upgraded profile's accounts have none until the next Apple Mail check.
  Migration 049 (add-obsidian-source) adds the
  `obsidian` source kind and the `obsidian_*` tables (vaults, account state,
  the file list, notes, tags, links); additive, no precheck, foreign keys on,
  and an upgraded profile shows "Add Obsidian vault". Migration 048 (benchmark-fast-ask-models) adds the
  nullable `chat_messages.context_snapshot`, the Brief context a question was
  sent with (see "Ask"); additive, no precheck, foreign keys on, and questions
  saved earlier read null and replay unchanged. Migration 047 (fix-all-day-calendar-dates) adds
  `rag_documents.all_day` and repairs all-day rows in place: Apple ends equal
  to their start become exclusive (+1 day; multi-day rows wait for the walk), every all-day `timestamp` and its derived copies
  (`rag_documents`, `source_participant_identifiers`) become the all-day date
  key; no precheck, foreign keys on, identities and revisions unchanged, and
  source hashes stay stale until the next delivery
  (`gstack-shortcut(dec-allday-migrate-inplace)`). It rewrites only rows whose
  `start_date` is a real date (`date(start_date) = start_date`): a NULL key
  from `2026-13-01` would fail it at every launch and lock the profile. Migration 046 adds device/inode ownership to
  each source-file cleanup queue and indexes file/cleanup path lookups; it is
  additive, with no precheck and foreign keys on. Migration 045 (preserve-attachment-filenames)
  adds durable `source_file_names` reservations and the local
  `source_file_relocations` journal, without rewriting old paths at upgrade;
  no precheck, foreign keys on. Migration 044 (move-list-reads-off-main) adds two
  derived indexes, `gmail_messages_incomplete` (partial, the incomplete
  bodies Content counts) and `contacts_name_order` (the People page order);
  no precheck, foreign keys on. Migration 043 (read-contacts-through-identities)
  drops `source_participant_contacts` and `contact_identifier_reconcile`, the
  card-match table and its queue, which nothing reads any more (see
  "Contacts"); derived only, no precheck, foreign keys on. Migration 042 adds
  `contact_identities.search_key` (nullable, with a partial index on the
  unfilled rows); an upgraded profile's keys are filled by the Contact pass,
  and until then the resolver matches display names. Migration 041 (add-whatsapp-source) adds the
  `whatsapp` source kind and the `whatsapp_*` tables; it is additive (no
  precheck, foreign keys on) and enables nothing, so an upgraded profile shows
  "Add WhatsApp account". Migration 040 (add-multiple-google-accounts)
  adds `contact_own_addresses`, the set of the user's own Google addresses the
  Contact projection last applied (see "Contacts"); it is a new table only,
  so it has no precheck. Migration 039 drops every `memory_*` table and
  the `memory` projection target that 038 added for Hindsight memory, which
  is parked (see the history pointer at the top); 038 stays as written,
  because migrations are history. A return to memory takes a new numbered
  migration, never a reuse of 038 or 039. Boot also deletes the derived
  `memory/` store (`LEGACY_DERIVED_PATHS`). Migration 037 adds the durable
  `source_retention_operations` journal for both keep and delete. `036_projection_repair_cursor.sql` renamed the
  projection target's `after_id` to `repair_after_id`, the rag coverage
  repair's own cursor (no target enumerates through it any more; see
  "Search"). `035_drop_legacy.sql` dropped `content`,
  `content_contacts`, `content_topics`, `topics`, `groups`, `group_contacts`,
  `briefs`, `brief_jobs`, `contact_identifiers`, `gmail_disconnect_pending`,
  `source_legacy_cleanup` and `legacy_cleanup_state`, and deleted legacy-only
  Contacts. The `*_cutover_state` tables stay: despite the name they hold live
  per-account coverage. Evidence: `docs/validation/refactor-035-preflight.md`.
