-- Additive derived semantic state. No source cursor reset, acquisition or extension load.
CREATE TABLE semantic_state (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), active_model TEXT,
 artifact_digest TEXT, generation INTEGER NOT NULL DEFAULT 1,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 CHECK((enabled=0 AND active_model IS NULL AND artifact_digest IS NULL) OR
       (enabled=1 AND active_model IS NOT NULL AND artifact_digest IS NOT NULL))
);
INSERT INTO semantic_state(singleton) VALUES(1);
CREATE TABLE semantic_account_coverage (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 connection_generation INTEGER NOT NULL, after_id TEXT NOT NULL DEFAULT '', enumerated INTEGER NOT NULL DEFAULT 0
);
INSERT INTO semantic_account_coverage(account_id,connection_generation)
 SELECT account_id,generation FROM source_connections;
CREATE TRIGGER semantic_connection_insert AFTER INSERT ON source_connections BEGIN
 INSERT INTO semantic_account_coverage(account_id,connection_generation) VALUES(new.account_id,new.generation);
END;
CREATE TRIGGER semantic_connection_generation AFTER UPDATE OF generation ON source_connections WHEN old.generation<>new.generation BEGIN
 UPDATE semantic_account_coverage SET connection_generation=new.generation,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER semantic_metadata_epoch AFTER UPDATE OF metadata_epoch ON search_account_coverage WHEN old.metadata_epoch<>new.metadata_epoch BEGIN
 UPDATE semantic_account_coverage SET after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TABLE semantic_records (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,connection_generation INTEGER NOT NULL,metadata_epoch INTEGER NOT NULL,
 index_generation INTEGER NOT NULL,semantic_generation INTEGER NOT NULL,recipe TEXT NOT NULL,
 artifact_digest TEXT NOT NULL,input_hash TEXT NOT NULL,chunk_count INTEGER NOT NULL CHECK(chunk_count>=0),
 timestamp INTEGER
);
CREATE INDEX semantic_records_account ON semantic_records(account_id,record_id);
CREATE TABLE semantic_chunks (
 id INTEGER PRIMARY KEY,
 record_id TEXT NOT NULL REFERENCES semantic_records(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,field TEXT NOT NULL,start_offset INTEGER NOT NULL,end_offset INTEGER NOT NULL,
 text_hash TEXT NOT NULL,vector BLOB NOT NULL,dimensions INTEGER NOT NULL CHECK(dimensions IN (768,4096)),
 UNIQUE(record_id,ordinal),CHECK(start_offset>=0 AND end_offset>start_offset)
);
CREATE INDEX semantic_chunks_record ON semantic_chunks(record_id);
CREATE TABLE semantic_identifiers (
 record_id TEXT NOT NULL REFERENCES semantic_records(record_id) ON DELETE CASCADE,
 role TEXT NOT NULL,kind TEXT NOT NULL,value TEXT NOT NULL,
 PRIMARY KEY(record_id,role,kind,value)
);
CREATE INDEX semantic_identifiers_lookup ON semantic_identifiers(role,kind,value,record_id);
CREATE TABLE semantic_chunk_policies (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 input_hash TEXT NOT NULL,chunk_limit INTEGER NOT NULL CHECK(chunk_limit>=2)
);
CREATE TABLE semantic_staging (
 record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,connection_generation INTEGER NOT NULL,metadata_epoch INTEGER NOT NULL,
 index_generation INTEGER NOT NULL,semantic_generation INTEGER NOT NULL,recipe TEXT NOT NULL,
 artifact_digest TEXT NOT NULL,input_hash TEXT NOT NULL,
 chunk_limit INTEGER NOT NULL CHECK(chunk_limit>=2),
 ordinal INTEGER NOT NULL,field TEXT NOT NULL,start_offset INTEGER NOT NULL,end_offset INTEGER NOT NULL,
 text_hash TEXT NOT NULL,vector BLOB NOT NULL,dimensions INTEGER NOT NULL CHECK(dimensions IN (768,4096)),
 PRIMARY KEY(record_id,ordinal),CHECK(start_offset>=0 AND end_offset>start_offset)
);
CREATE TABLE semantic_vec_cleanup (
 vector_id INTEGER PRIMARY KEY,
 queued_at INTEGER NOT NULL DEFAULT (unixepoch()*1000)
);
CREATE TRIGGER semantic_chunk_cleanup AFTER DELETE ON semantic_chunks BEGIN
 INSERT OR IGNORE INTO semantic_vec_cleanup(vector_id) VALUES(old.id);
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(22,unixepoch()*1000);
