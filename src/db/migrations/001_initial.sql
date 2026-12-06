-- Brief schema v1 — Increment 0.
--
-- Five core tables (the four nouns + Briefs) plus join tables and a
-- background-job queue.
--
-- ┌─────────┐    ┌────────────────┐    ┌──────────┐
-- │ groups  │───▷│ group_contacts │◁───│ contacts │
-- └─────────┘    └────────────────┘    └─────┬────┘
--                                            │
--                                  ┌─────────▼──────────┐
--                                  │ content_contacts   │
--                                  └─────────┬──────────┘
--                                            │
--                                  ┌─────────▼──────────┐    ┌────────┐
--                                  │      content       │───▷│ topics │
--                                  └────────────────────┘    └────────┘
--                                            │                     │
--                                            └─────────┬───────────┘
--                                                      ▼
--                                             ┌────────────────┐
--                                             │ content_topics │
--                                             └────────────────┘
--
-- The `briefs` table is keyed by (entity_type, entity_id) so the same
-- structure stores Meeting / Contact / Topic / Group Briefs. Briefs are
-- pre-computed by a background worker — see docs/ARCHITECTURE.md.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- Contacts: canonical, deduplicated people across silos.
CREATE TABLE contacts (
  id TEXT PRIMARY KEY,                            -- canonical UUID
  display_name TEXT NOT NULL,
  avatar_uri TEXT,
  metadata_json TEXT,                             -- arbitrary org/title/notes
  created_at INTEGER NOT NULL,                    -- unix ms
  updated_at INTEGER NOT NULL
);

-- Multiple identifiers per contact. The cross-source identity-resolution
-- layer reads/writes here. (kind, value, source) must be unique, but
-- SQLite treats NULL as DISTINCT in UNIQUE constraints — and a NULL
-- `source` is meaningful here ("applies to all sources"). Use a
-- COALESCE-based unique index so re-inserting the same NULL-source row
-- is correctly treated as a duplicate.
CREATE TABLE contact_identifiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email', 'phone', 'handle', 'source-id')),
  value TEXT NOT NULL,
  source TEXT                                     -- nullable: applies to all sources
);
CREATE UNIQUE INDEX idx_contact_identifiers_unique
  ON contact_identifiers(kind, value, COALESCE(source, ''));
CREATE INDEX idx_contact_identifiers_contact ON contact_identifiers(contact_id);
CREATE INDEX idx_contact_identifiers_lookup  ON contact_identifiers(kind, value);

-- Content: the unifying primitive. Emails, messages, transcripts, notes, files.
CREATE TABLE content (
  id TEXT PRIMARY KEY,                            -- "<source>:<source-id>"
  source TEXT NOT NULL,                           -- ContentSource enum
  context TEXT NOT NULL CHECK (context IN ('personal', 'work', 'ambiguous')),
  timestamp INTEGER NOT NULL,                     -- unix ms
  body TEXT NOT NULL,
  preview TEXT,
  title TEXT,
  thread_id TEXT,
  deep_link_uri TEXT,
  topic_hints_json TEXT,                          -- string[] for downstream topic extraction
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_content_source       ON content(source);
CREATE INDEX idx_content_context      ON content(context);
CREATE INDEX idx_content_timestamp    ON content(timestamp DESC);
CREATE INDEX idx_content_thread       ON content(thread_id) WHERE thread_id IS NOT NULL;

-- Calendar events. Distinct table because of stronger structure (start/end).
CREATE TABLE calendar_events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  context TEXT NOT NULL CHECK (context IN ('personal', 'work', 'ambiguous')),
  title TEXT NOT NULL,
  start_ts INTEGER NOT NULL,
  end_ts INTEGER NOT NULL,
  location TEXT,
  body TEXT,
  deep_link_uri TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_calendar_start ON calendar_events(start_ts);

-- Many-to-many: Content ↔ Contact participation.
CREATE TABLE content_contacts (
  content_id TEXT NOT NULL REFERENCES content(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (content_id, contact_id)
);
CREATE INDEX idx_content_contacts_contact ON content_contacts(contact_id);

-- Many-to-many: CalendarEvent ↔ Contact attendance.
CREATE TABLE event_contacts (
  event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, contact_id)
);
CREATE INDEX idx_event_contacts_contact ON event_contacts(contact_id);

-- Topics: auto-extracted (or manually-tagged in seed data) themes.
CREATE TABLE topics (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- Source of this topic: 'seed' (manually tagged in seed data), 'extracted'
  -- (auto from extraction pipeline), 'user' (renamed/created by user).
  origin TEXT NOT NULL CHECK (origin IN ('seed', 'extracted', 'user')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_topics_name ON topics(name);

-- Many-to-many: Content ↔ Topic.
CREATE TABLE content_topics (
  content_id TEXT NOT NULL REFERENCES content(id) ON DELETE CASCADE,
  topic_id   TEXT NOT NULL REFERENCES topics(id)  ON DELETE CASCADE,
  -- Confidence 0.0–1.0. Manually-tagged (seed) entries get 1.0.
  confidence REAL NOT NULL DEFAULT 1.0,
  PRIMARY KEY (content_id, topic_id)
);
CREATE INDEX idx_content_topics_topic ON content_topics(topic_id);

-- Groups: user-named or auto-suggested bags of Contacts.
CREATE TABLE groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('seed', 'auto-suggested', 'user')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_groups_name ON groups(name);

CREATE TABLE group_contacts (
  group_id   TEXT NOT NULL REFERENCES groups(id)   ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, contact_id)
);
CREATE INDEX idx_group_contacts_contact ON group_contacts(contact_id);

-- Briefs: pre-computed AI summaries. Same table for Meeting/Contact/Topic/Group
-- because they share visual treatment (Brief card with citation chips).
CREATE TABLE briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('meeting', 'contact', 'topic', 'group')),
  entity_id TEXT NOT NULL,                        -- references calendar_events.id / contacts.id / etc
  version INTEGER NOT NULL,                       -- monotonically increasing per (entity_type, entity_id)
  body TEXT NOT NULL,                             -- generated synthesis text
  citations_json TEXT NOT NULL,                   -- [{contentId, snippet, position}]
  generated_at INTEGER NOT NULL,
  source_input_hash TEXT NOT NULL,                -- hash of input Content; for staleness detection
  generator TEXT NOT NULL,                        -- 'template' | 'ollama:llama3.3' | 'anthropic:claude-sonnet-4-6' | ...
  UNIQUE(entity_type, entity_id, version)
);
CREATE INDEX idx_briefs_latest ON briefs(entity_type, entity_id, version DESC);

-- Background-job queue for Brief generation. The brief worker pops
-- pending jobs and writes new rows into `briefs` when done.
CREATE TABLE brief_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('meeting', 'contact', 'topic', 'group')),
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'in_progress', 'done', 'failed')) DEFAULT 'pending',
  enqueued_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  error TEXT
);
CREATE INDEX idx_brief_jobs_pending ON brief_jobs(status, enqueued_at) WHERE status = 'pending';

-- The schema_migrations table is bootstrapped by the migration runner
-- (src/db/index.ts) before any migration runs, so we only INSERT here.
INSERT INTO schema_migrations(version, applied_at) VALUES (1, unixepoch() * 1000);
