-- Index-only: Inbox derives groups from held native source facts.
CREATE INDEX gmail_thread_history ON gmail_messages(account_id,thread_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
CREATE INDEX apple_mail_thread_history ON apple_mail_messages(account_id,thread_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
INSERT INTO schema_migrations(version,applied_at) VALUES(68,CAST(strftime('%s','now') AS INTEGER)*1000);
