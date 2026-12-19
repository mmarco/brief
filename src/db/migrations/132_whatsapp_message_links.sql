-- messaging-polish D2: WhatsApp's own links from a photo or video to another message of its chat, by bare message id.
-- album_key is the album message's id, on each photo or video of a WhatsApp album. hd_of_key is the first copy's id,
-- on the HD copy of a photo or video. Both stay NULL until a later import reads the link. No row changes here.
ALTER TABLE whatsapp_messages ADD COLUMN album_key TEXT
  CHECK (album_key IS NULL OR (length(album_key) BETWEEN 4 AND 128 AND album_key NOT GLOB '*[^A-Za-z0-9]*'));
ALTER TABLE whatsapp_messages ADD COLUMN hd_of_key TEXT
  CHECK (hd_of_key IS NULL OR (length(hd_of_key) BETWEEN 4 AND 128 AND hd_of_key NOT GLOB '*[^A-Za-z0-9]*'));
INSERT INTO schema_migrations(version,applied_at) VALUES(132,unixepoch()*1000);
