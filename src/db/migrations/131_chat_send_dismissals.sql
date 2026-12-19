-- messaging-polish D9: a conversation shows only sends authorized after this update, and the user can dismiss a
-- Not sent or Not confirmed part. A row hides one send part. It never changes the send store that holds the part.
CREATE TABLE chat_send_dismissals (
  source TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  dismissed_at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('user','upgrade')),
  PRIMARY KEY (source, operation_id)
) WITHOUT ROWID;
-- Each part of a settled send from before the update gets an upgrade row, in the send stores a conversation reads.
-- A batch that still holds work that never left Brief gets no row: it shows with Send remaining and Cancel remaining,
-- so its draft stays reachable. Teams shows its own pending sends in its view, so its attempts get no row.
INSERT INTO chat_send_dismissals(source,operation_id,dismissed_at,reason)
  SELECT 'whatsapp',o.id,unixepoch()*1000,'upgrade' FROM whatsapp_send_operations o
  WHERE NOT EXISTS (
    SELECT 1 FROM whatsapp_send_operations w WHERE w.batch_id=o.batch_id AND w.state IN ('prepared','waiting')
  );
-- Messages also holds a part it refused before it ran, until a later part replaces it: its recovery is Send remaining.
INSERT INTO chat_send_dismissals(source,operation_id,dismissed_at,reason)
  SELECT 'imessage',p.id,unixepoch()*1000,'upgrade' FROM imessage_send_parts p
  WHERE NOT EXISTS (
    SELECT 1 FROM imessage_send_parts h WHERE h.batch_id=p.batch_id
      AND (h.state='prepared'
        OR (h.state='failed-before-dispatch' AND h.error_code='imessage-automation-denied'
          AND NOT EXISTS (SELECT 1 FROM imessage_send_parts r WHERE r.predecessor_id=h.id)))
  );
INSERT INTO chat_send_dismissals(source,operation_id,dismissed_at,reason)
  SELECT 'slack',id,unixepoch()*1000,'upgrade' FROM slack_send_attempts WHERE state NOT IN ('prepared','waiting');
INSERT INTO schema_migrations(version,applied_at) VALUES(131,unixepoch()*1000);
