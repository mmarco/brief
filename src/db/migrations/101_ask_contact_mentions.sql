-- Save a question's selected Contact and the scope of a Search Favorite.
ALTER TABLE chat_messages ADD COLUMN contact_mention TEXT;
ALTER TABLE chat_favorites ADD COLUMN search_contact_id TEXT;

INSERT INTO schema_migrations(version,applied_at) VALUES(101,unixepoch()*1000);
