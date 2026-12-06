-- Ask is always on and the review-based flow is gone (openspec ask-always-on,
-- user decision 2026-09-22).
--
-- 1. Chats from the review-based flow are deleted: every chat created before
--    tool-driven Ask (migration 031) was applied on this profile. This
--    reverses D50 for those chats only. Deleting a chat cascades to its
--    messages, saved copies and tool calls (011, 031). A profile that applies
--    031 and 032 together has no such chat.
DELETE FROM chats
 WHERE created_at < (SELECT applied_at FROM schema_migrations WHERE version = 31);

-- 2. Columns only the review flow used: the sticky privacy floor (D48, no
--    longer read since tool-driven Ask) and a copy's include/exclude and rank.
ALTER TABLE chats DROP COLUMN routing_context;
ALTER TABLE chats DROP COLUMN contains_personal;
ALTER TABLE chat_context_items DROP COLUMN included;
ALTER TABLE chat_context_items DROP COLUMN rank;

INSERT INTO schema_migrations(version, applied_at) VALUES (32, unixepoch() * 1000);
