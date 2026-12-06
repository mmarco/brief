-- move-list-reads-off-main: two indexes for the window's slowest reads.
--
-- Content coverage counts a Gmail account's incomplete bodies. The status is
-- the last column of each row, behind the inline body and its Markdown, so
-- counting it read every stored body (1.66 GB on a real profile: 2.6 s cold,
-- 650 ms warm). A partial index of the incomplete rows answers the count
-- without touching a body.
--
-- The People list pages by name (`ORDER BY display_name COLLATE NOCASE, id`).
-- With no index for that order, each page evaluated the person-or-service rule
-- for every Contact and then sorted; walking this index stops after one page.
--
-- Derived indexes only: no precheck, foreign keys stay on, nothing is copied.
CREATE INDEX gmail_messages_incomplete ON gmail_messages(account_id)
  WHERE normalized_status IN ('not-downloaded', 'partial', 'failed');
CREATE INDEX contacts_name_order ON contacts(display_name COLLATE NOCASE, id);

INSERT INTO schema_migrations(version, applied_at) VALUES (44, unixepoch() * 1000);
