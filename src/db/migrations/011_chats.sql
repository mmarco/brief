-- 011_chats.sql
--
-- Stage 2: Ask keeps its conversations in Brief's own tables
-- (docs/designs/search-ask-chats.md §2.2, D43).
--
--   chats ──▷ chat_messages (a tree: parent_id, one row per turn)
--     │            ▲
--     │            │ message_id — the user turn that attached it
--     └──────▷ chat_context_items (a frozen copy of one source, D45)
--
-- Five things this schema decides on purpose:
--
--   * `depth` is stored (parent depth + 1) so the sidebar's message count is
--     `head depth + 1` — one column read instead of a recursive walk per row.
--   * `chat_context_items.content_id` is NOT a foreign key (D50). A chat keeps
--     its copy of a source after Disconnect or Clear index deletes the row,
--     which is the deliberate exception to CLAUDE.md's "no readable mail after
--     a Disconnect" rule. Deleting the chat is what removes the copy.
--   * `provider` has no CHECK: Stage 4 adds 'openrouter'.
--   * `chat_messages.parent_id` carries NO `ON DELETE CASCADE`, and must not.
--     The `chat_id` cascade already deletes every message of a chat, and a
--     second self-referential cascade re-fires once per link as it does so:
--     SQLite counts that against SQLITE_MAX_TRIGGER_DEPTH (1000), so a chat
--     whose parent chain passed 999 threw "too many levels of trigger
--     recursion" and rolled the whole DELETE back. It was then undeletable by
--     any path, which also stranded the body_snapshot copies D50 says deleting
--     the chat is what removes. Probed on SQLite 3.53.4: 999 deleted clean,
--     1000 threw; depth is the PARENT CHAIN, not the row count, so a wide tree
--     of siblings was never affected. `src/db/chats.test.ts` pins it.
--   * `chats.routing_context` is the STICKY privacy floor of the whole chat
--     (D48). `src/ask/prompt.ts` routes on the most restrictive of this and the
--     branch's own sources, so un-including a personal source cannot hand a
--     later turn to the cloud while the answer that quoted it is still in the
--     prompt. It only ever ratchets toward `ambiguous`.
--
-- Rollback: this migration only adds tables, so an older build ignores them.

CREATE TABLE chats (
  id                     TEXT PRIMARY KEY,
  title                  TEXT NOT NULL,
  title_is_custom        INTEGER NOT NULL DEFAULT 0,
  created_at             INTEGER NOT NULL,
  last_active_at         INTEGER NOT NULL,
  head_message_id        TEXT,
  draft                  TEXT NOT NULL DEFAULT '',
  view_anchor_message_id TEXT,
  -- Sticky privacy floor: every context ever attached, never lowered (D48).
  routing_context        TEXT NOT NULL DEFAULT 'work'
                           CHECK (routing_context IN ('personal', 'work', 'ambiguous'))
);
CREATE INDEX idx_chats_last_active ON chats(last_active_at DESC, id);

CREATE TABLE chat_messages (
  id                 TEXT PRIMARY KEY,
  chat_id            TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  -- No ON DELETE CASCADE here on purpose; see the header. The chat_id cascade
  -- already reaches every message.
  parent_id          TEXT REFERENCES chat_messages(id),
  depth              INTEGER NOT NULL,        -- parent depth + 1, so a head-branch count needs no recursion
  role               TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content            TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('complete', 'streaming', 'cancelled', 'error', 'interrupted')),
  finish             TEXT CHECK (finish IN ('stop', 'length')),
  error              TEXT,
  provider           TEXT,                    -- no CHECK: Stage 4 adds 'openrouter'
  model_id           TEXT,
  tier               INTEGER CHECK (tier IN (0, 1, 2)),
  downgrade_reason   TEXT CHECK (downgrade_reason IN ('no-key', 'personal-local')),
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  cache_read_tokens  INTEGER,
  cache_write_tokens INTEGER,
  citations_removed  INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX idx_chat_messages_chat   ON chat_messages(chat_id, created_at);
CREATE INDEX idx_chat_messages_parent ON chat_messages(parent_id);
CREATE INDEX idx_chat_messages_status ON chat_messages(status) WHERE status = 'streaming';

CREATE TABLE chat_context_items (
  id                TEXT PRIMARY KEY,
  chat_id           TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id        TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  content_id        TEXT NOT NULL,            -- deliberately not a foreign key (D50)
  source            TEXT NOT NULL,
  context           TEXT NOT NULL CHECK (context IN ('personal', 'work', 'ambiguous')),
  title             TEXT,
  content_timestamp INTEGER NOT NULL,
  entry_json        TEXT NOT NULL,            -- the rest of the SourceEntry: thread, status, link, participants, metadata lines, topics
  body_snapshot     TEXT NOT NULL,            -- the whole body_md at Send (D45)
  origin            TEXT NOT NULL CHECK (origin IN ('retrieval', 'manual')),
  rank              INTEGER,
  included          INTEGER NOT NULL DEFAULT 1,
  attached_at       INTEGER NOT NULL
);
CREATE INDEX idx_chat_context_message      ON chat_context_items(message_id);
CREATE INDEX idx_chat_context_chat_content ON chat_context_items(chat_id, content_id);
-- One turn never attaches the same source twice: a repeated content id would
-- send the same whole body to the model twice and bill for it. `attachInputs`
-- in src/main/ipc/ask.ts de-duplicates before the write; this is the backstop.
CREATE UNIQUE INDEX idx_chat_context_once  ON chat_context_items(message_id, content_id);

INSERT INTO schema_migrations(version, applied_at) VALUES (11, unixepoch() * 1000);
