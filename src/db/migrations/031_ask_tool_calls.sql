-- Tool-driven Ask (openspec mcp-tool-ask). Additive: saved chats are untouched.
--
--   chat_messages (assistant) ──▷ chat_tool_calls (one row per tool call, in order)
--   chat_context_items.tool_call_id ──▷ the call whose bytes the copy holds
--
-- `result_text` is exactly what the model received, replayed on later turns.
-- Like the other chat tables, nothing but deleting the chat removes these rows
-- (D50): Disconnect, Clear index and Rebuild index never touch them.
CREATE TABLE chat_tool_calls (
  id              TEXT PRIMARY KEY,
  chat_id         TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id      TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL CHECK (seq >= 0),
  name            TEXT NOT NULL,
  arguments_json  TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('running', 'ok', 'error', 'cancelled')),
  error           TEXT,
  result_text     TEXT,
  record_ids_json TEXT NOT NULL DEFAULT '[]',
  started_at      INTEGER NOT NULL,
  finished_at     INTEGER,
  UNIQUE (message_id, seq)
);
CREATE INDEX idx_chat_tool_calls_chat ON chat_tool_calls(chat_id);

-- A tool-produced copy: which call produced its bytes, and whether the model
-- saw a snippet or the whole record. Old-flow copies read as whole, no call.
ALTER TABLE chat_context_items ADD COLUMN tool_call_id TEXT;
ALTER TABLE chat_context_items ADD COLUMN sent_as TEXT NOT NULL DEFAULT 'whole'
  CHECK (sent_as IN ('whole', 'snippet'));

-- An answer that reached the tool-call limit says so.
ALTER TABLE chat_messages ADD COLUMN notice TEXT CHECK (notice IN ('tool-limit'));

-- list_records: newest first over the indexed documents.
CREATE INDEX rag_documents_timestamp ON rag_documents(timestamp DESC, record_id);

INSERT INTO schema_migrations(version, applied_at) VALUES (31, unixepoch() * 1000);
