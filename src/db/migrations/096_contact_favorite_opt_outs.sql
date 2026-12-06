-- Brief-local exclusions. A redirected Contact keeps its choice through the current holder.
CREATE TABLE contact_favorite_opt_outs (
  contact_id TEXT PRIMARY KEY,
  chosen_at INTEGER NOT NULL
);
CREATE INDEX chat_favorites_contact ON chat_favorites(contact_id) WHERE kind='contact';

-- Keep Prioritized reads and continuation cursors on the committed Contact policy.
CREATE TRIGGER inbox_attention_favorite_opt_out_insert AFTER INSERT ON contact_favorite_opt_outs BEGIN
  UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_favorite_opt_out_update AFTER UPDATE ON contact_favorite_opt_outs BEGIN
  UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_favorite_opt_out_delete AFTER DELETE ON contact_favorite_opt_outs BEGIN
  UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(96,unixepoch()*1000);
