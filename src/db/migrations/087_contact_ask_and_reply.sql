-- add-contact-ask-and-reply D146, D148: a Contact's page asks Ask about the Contact and replies through the
-- existing senders. Two new tables only: no parent table is rebuilt (foreign keys stay on) and there is no
-- precheck. An older build refuses the profile (ProfileTooNewError); an upgraded profile has no linked chats and
-- no reply choices, so every Contact's pane opens empty.

-- A saved Ask chat asked from a Contact's page. The raw Contact id is kept: reads follow contact_id_redirects, so a
-- merge needs no write and a split leaves the link with the original id's remainder. Deleting the chat drops it;
-- Delete contact… deletes it in its own transaction.
CREATE TABLE chat_contact_links (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL,
  linked_at INTEGER NOT NULL
);
CREATE INDEX chat_contact_links_contact ON chat_contact_links(contact_id);

-- The reply channel the user last chose for a Contact, per source and account, and the draft the reply box
-- reopens there (a chat draft id or a compose id). Delete contact… and the account's Delete remove its rows.
CREATE TABLE contact_reply_channels (
  contact_id TEXT NOT NULL,
  source TEXT NOT NULL,
  account_id TEXT NOT NULL,
  address TEXT NOT NULL,
  draft_ref TEXT,
  chosen_at INTEGER NOT NULL,
  PRIMARY KEY(contact_id, source, account_id)
) WITHOUT ROWID;

INSERT INTO schema_migrations(version,applied_at) VALUES(87,unixepoch()*1000);
