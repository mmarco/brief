-- add-knowledge-library D5. The local file journal keeps incomplete and removing copies hidden.
-- The worker owns the bytes. This migration is additive, with foreign keys on and no precheck.
CREATE TABLE knowledge_added_files (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 mime TEXT,
 bytes INTEGER NOT NULL DEFAULT 0 CHECK(bytes>=0),
 digest TEXT,
 device TEXT,
 inode TEXT,
 state TEXT NOT NULL CHECK(state IN ('copying','ready','removing')),
 added_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 CHECK(state<>'ready' OR (digest IS NOT NULL AND device IS NOT NULL AND inode IS NOT NULL))
) WITHOUT ROWID;
CREATE INDEX knowledge_added_files_visible ON knowledge_added_files(state,added_at DESC,id);

CREATE TABLE knowledge_stars (
 kind TEXT NOT NULL CHECK(kind IN ('note','drive','attachment','added')),
 item_id TEXT NOT NULL,
 attachment_id TEXT NOT NULL DEFAULT '',
 starred_at INTEGER NOT NULL,
 PRIMARY KEY(kind,item_id,attachment_id),
 CHECK((kind='attachment' AND attachment_id<>'') OR (kind<>'attachment' AND attachment_id=''))
) WITHOUT ROWID;
CREATE INDEX knowledge_stars_item ON knowledge_stars(item_id,kind);
CREATE TABLE knowledge_revision (
 id INTEGER PRIMARY KEY CHECK(id=1),
 revision INTEGER NOT NULL
);
INSERT INTO knowledge_revision(id,revision) VALUES(1,0);
CREATE TRIGGER knowledge_revision_added_insert AFTER INSERT ON knowledge_added_files
WHEN new.state='ready' BEGIN
 UPDATE knowledge_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER knowledge_revision_added_update AFTER UPDATE ON knowledge_added_files
WHEN old.state<>new.state AND (old.state='ready' OR new.state='ready') BEGIN
 UPDATE knowledge_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER knowledge_revision_added_delete AFTER DELETE ON knowledge_added_files
WHEN old.state='ready' BEGIN
 UPDATE knowledge_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER knowledge_revision_stars_insert AFTER INSERT ON knowledge_stars BEGIN
 UPDATE knowledge_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER knowledge_revision_stars_delete AFTER DELETE ON knowledge_stars BEGIN
 UPDATE knowledge_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER knowledge_stars_source_deleted AFTER DELETE ON source_records BEGIN
 DELETE FROM knowledge_stars WHERE kind IN ('note','drive','attachment') AND item_id=old.id;
END;
CREATE TRIGGER knowledge_stars_added_deleted AFTER DELETE ON knowledge_added_files BEGIN
 DELETE FROM knowledge_stars WHERE kind='added' AND item_id=old.id;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(100,unixepoch()*1000);
