-- benchmark-fast-ask-models: the Brief context an Ask question was sent with
-- (what brief_context returned at Send), replayed verbatim with that question.
-- Nullable: questions saved before this version replay without one.
ALTER TABLE chat_messages ADD COLUMN context_snapshot TEXT;
INSERT INTO schema_migrations(version, applied_at) VALUES (48, unixepoch() * 1000);
