-- add-slack-source: Slack as a twelfth source, read through Brief-owned
-- Slack helper stores signed in with the user's own web session (D115, D116).
-- One source_kinds row and new tables, plus two documented rebuilds at the end
-- so a Slack profile can be a card (D117). No precheck; the runner turns
-- foreign keys off for the rebuilds and checks them before commit. No existing
-- row changes and no account is enabled: an upgraded profile shows "Add Slack
-- workspace".
INSERT INTO source_kinds(source) VALUES('slack');

-- One Slack account per signed-in user in one workspace (slack:<team>:<user>).
-- store_id names the private directory <userData>/slack/stores/<store_id>;
-- store_epoch changes when a new store replaces the old one. Never holds the
-- session: that is safeStorage-only (connector-state/slack-accounts/).
CREATE TABLE slack_accounts (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 store_id TEXT NOT NULL UNIQUE,
 store_epoch TEXT NOT NULL,
 team_id TEXT NOT NULL,
 enterprise_id TEXT,
 user_id TEXT NOT NULL,
 team_name TEXT NOT NULL,
 team_url TEXT NOT NULL,
 window_days INTEGER NOT NULL,
 -- Frozen when the first walk starts: the window's lower bound in ms.
 lower_bound INTEGER,
 first_import_done_at INTEGER,
 last_success_at INTEGER,
 catalog_read_at INTEGER,
 counts_read_at INTEGER,
 -- The picker's suggestion search (D118) last read; and the last catalog or
 -- suggestion read that failed, cleared by the next success.
 suggest_read_at INTEGER,
 catalog_failed_at INTEGER,
 suggest_failed_at INTEGER,
 -- The user saved the channel picker: a workspace with no channel, or no
 -- conversation yet, still counts, so its DMs import.
 selection_confirmed_at INTEGER,
 -- Slack rate-limited two requests in a row: no check before this time (D119).
 paused_until INTEGER,
 -- Slack refused the session: Sign in again (records stay).
 session_lost_at INTEGER,
 created_at INTEGER NOT NULL
);

-- Every conversation the user is in (the catalog, imported or not), with the
-- user's selection, Slack's read state and the walk's progress.
CREATE TABLE slack_conversations (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 conversation_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('channel','private','im','mpim')),
 name TEXT NOT NULL,
 dm_user_id TEXT,
 is_member INTEGER NOT NULL DEFAULT 1 CHECK(is_member IN (0,1)),
 is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1)),
 starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0,1)),
 muted INTEGER NOT NULL DEFAULT 0 CHECK(muted IN (0,1)),
 priority REAL,
 member_count INTEGER,
 section_id TEXT,
 section_name TEXT,
 -- client.counts: Slack's read point and newest message.
 last_read TEXT,
 latest TEXT,
 mention_count INTEGER,
 -- Suggestion signals: the user's own messages and mentions over a year.
 from_me INTEGER,
 mentions INTEGER,
 suggestion_ts TEXT,
 -- DMs and group DMs are selected by default; channels only by the user.
 selected INTEGER NOT NULL DEFAULT 0 CHECK(selected IN (0,1)),
 selected_by TEXT CHECK(selected_by IN ('default','user')),
 -- The newest ts imported, and whether the walk has reached the window once.
 imported_mark TEXT,
 reached_window INTEGER NOT NULL DEFAULT 0 CHECK(reached_window IN (0,1)),
 -- Slack's newest message (latest) when the last walk finished: a check walks
 -- again only once latest passes it, even when the walk imported nothing.
 walked_latest TEXT,
 unavailable_at INTEGER,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,conversation_id)
);
CREATE INDEX slack_conversations_selected ON slack_conversations(account_id,selected,kind);

CREATE TABLE slack_vip_users (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL,
 PRIMARY KEY(account_id,user_id)
);

-- Thread parents' follow state and read point (user-session reads only).
CREATE TABLE slack_threads (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 conversation_id TEXT NOT NULL,
 thread_ts TEXT NOT NULL,
 subscribed INTEGER NOT NULL DEFAULT 0 CHECK(subscribed IN (0,1)),
 last_read TEXT,
 PRIMARY KEY(account_id,conversation_id,thread_ts)
);

CREATE TABLE slack_messages (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 team_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 conversation_kind TEXT NOT NULL CHECK(conversation_kind IN ('channel','private','im','mpim')),
 conversation_name TEXT NOT NULL,
 members_json TEXT NOT NULL,
 ts TEXT NOT NULL,
 thread_ts TEXT,
 reply_count INTEGER NOT NULL DEFAULT 0,
 timestamp INTEGER NOT NULL,
 sender_user_id TEXT,
 sender_name TEXT,
 sender_bot INTEGER NOT NULL DEFAULT 0 CHECK(sender_bot IN (0,1)),
 participants_json TEXT NOT NULL,
 direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
 system INTEGER NOT NULL CHECK(system IN (0,1)),
 subtype TEXT,
 mentions_self INTEGER NOT NULL CHECK(mentions_self IN (0,1)),
 edited_at INTEGER,
 reactions_json TEXT NOT NULL,
 deep_link TEXT,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 UNIQUE(account_id,conversation_id,ts)
);
CREATE INDEX slack_messages_account_time ON slack_messages(account_id,timestamp DESC,record_id DESC);
CREATE INDEX slack_messages_conversation_time ON slack_messages(account_id,conversation_id,timestamp DESC);
CREATE INDEX slack_messages_thread ON slack_messages(account_id,conversation_id,thread_ts) WHERE thread_ts IS NOT NULL;

-- A Slack profile seen in an imported conversation: a card (D117).
CREATE TABLE slack_profiles (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 team_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 handle TEXT NOT NULL,
 real_name TEXT, display_name TEXT, job_title TEXT, email TEXT, phone TEXT,
 bot INTEGER NOT NULL CHECK(bot IN (0,1)),
 deactivated INTEGER NOT NULL CHECK(deactivated IN (0,1)),
 external INTEGER NOT NULL CHECK(external IN (0,1)),
 is_self INTEGER NOT NULL CHECK(is_self IN (0,1)),
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 UNIQUE(account_id,user_id)
);
CREATE INDEX slack_profiles_email ON slack_profiles(email) WHERE email IS NOT NULL;

CREATE TABLE slack_attachments (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES slack_messages(record_id) ON DELETE CASCADE,
 attachment_key TEXT NOT NULL, ordinal INTEGER NOT NULL, name TEXT, title TEXT, mime_type TEXT,
 declared_size INTEGER CHECK(declared_size>=0), mode TEXT NOT NULL, downloadable INTEGER NOT NULL CHECK(downloadable IN (0,1)),
 fingerprint TEXT NOT NULL,
 -- A linked document's own https address (slackExternalLink), only for a file without bytes; never a Slack file URL.
 external_url TEXT CHECK(external_url IS NULL OR (downloadable=0 AND external_url LIKE 'https://%')),
 UNIQUE(record_id,attachment_key)
);
CREATE TABLE slack_attachment_downloads (
 attachment_id TEXT PRIMARY KEY REFERENCES slack_attachments(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','on-demand','downloading','downloaded','cancelled','missing','unavailable','failed')),
 phase TEXT NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','writing','publishing','ready')),
 relative_path TEXT, temp_path TEXT, byte_count INTEGER, digest TEXT,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, updated_at INTEGER NOT NULL,
 -- When the user last opened the message: requested downloads go first (D120).
 requested_at INTEGER,
 -- When the user last opened the message; Free up space leaves recent ones alone.
 last_viewed_at INTEGER
);
CREATE INDEX slack_download_queue ON slack_attachment_downloads(account_id,state,attachment_id);
-- No source/account FK: cleanup must survive source metadata removal.
CREATE TABLE slack_file_cleanup (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL, relative_path TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT,
 -- The relocated-file ownership every cleanup queue carries (migration 046).
 expected_device INTEGER, expected_inode INTEGER,
 UNIQUE(account_id,relative_path)
);
CREATE INDEX slack_files_path ON slack_attachment_downloads(relative_path);
CREATE INDEX slack_files_temp ON slack_attachment_downloads(temp_path);
CREATE INDEX slack_cleanup_path ON slack_file_cleanup(relative_path);

-- A Slack profile is a card (D117): contact_source_cards admits the slack
-- source, and a card's identifiers admit its Slack handle beside its email and
-- phone. Documented rebuilds of derived tables with foreign keys off (dropping
-- contact_source_cards with them on would cascade into its identifiers); rows
-- are carried over untouched, this is not a re-import.
CREATE TABLE contact_source_cards_new (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('apple-contacts','google-contacts','slack')),
 contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
 projected_name TEXT NOT NULL,
 source_revision INTEGER NOT NULL CHECK(source_revision>0),
 connection_generation INTEGER NOT NULL CHECK(connection_generation>=0),
 updated_at INTEGER NOT NULL,
 UNIQUE(record_id,contact_id)
);
INSERT INTO contact_source_cards_new SELECT record_id,account_id,source,contact_id,projected_name,
 source_revision,connection_generation,updated_at FROM contact_source_cards;
CREATE TABLE contact_card_identifiers_new (
 card_record_id TEXT NOT NULL REFERENCES contact_source_cards(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL CHECK(ordinal>=0),
 kind TEXT NOT NULL CHECK(kind IN ('email','phone','handle')),
 normalized_value TEXT NOT NULL CHECK(length(normalized_value)>0),
 source_revision INTEGER NOT NULL CHECK(source_revision>0),
 PRIMARY KEY(card_record_id,ordinal)
);
INSERT INTO contact_card_identifiers_new SELECT card_record_id,ordinal,kind,normalized_value,source_revision FROM contact_card_identifiers;
DROP TABLE contact_card_identifiers;
DROP TABLE contact_source_cards;
ALTER TABLE contact_source_cards_new RENAME TO contact_source_cards;
ALTER TABLE contact_card_identifiers_new RENAME TO contact_card_identifiers;
CREATE INDEX idx_contact_source_cards_account ON contact_source_cards(account_id,record_id);
CREATE INDEX idx_contact_source_cards_contact ON contact_source_cards(contact_id);
CREATE INDEX idx_contact_card_identifiers_lookup ON contact_card_identifiers(kind,normalized_value,card_record_id);

INSERT INTO schema_migrations(version, applied_at) VALUES (55, unixepoch() * 1000);
