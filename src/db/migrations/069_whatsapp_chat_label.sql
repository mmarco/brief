-- fix-whatsapp-group-names: a WhatsApp chat's name is retrieval metadata (chatName, thread_name), so a rename
-- re-indexes the account exactly as an iMessage chat's does (030, rag_message_chat_label). The epoch makes a
-- document computed before the rename fail at publish (stale-rag-metadata) and be read again.
CREATE TRIGGER rag_whatsapp_chat_label AFTER UPDATE OF name ON whatsapp_chats WHEN old.name IS NOT new.name BEGIN
 UPDATE rag_account_state SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(69,CAST(strftime('%s','now') AS INTEGER)*1000);
