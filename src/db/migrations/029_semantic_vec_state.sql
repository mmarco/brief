-- unified-hybrid-retrieval: how far the nearest-neighbor cache (the vec0 tables
-- semantic_vec_768 / semantic_vec_4096) mirrors semantic_chunks for each
-- dimension. The vec0 tables need the sqlite-vec extension, which only the
-- retrieval worker loads, so that worker creates and fills them as derived
-- state; this plain table is what every connection can read.
--   semantic_generation  the semantic_state generation the fill belongs to
--   filled_through_id    the highest semantic_chunks.id copied so far
--   complete             1 once every chunk of that dimension is mirrored;
--                        until then the semantic leg uses exact comparison
-- No rows means "not complete": an upgraded profile starts on the exact path.
CREATE TABLE semantic_vec_state (
 dimensions INTEGER PRIMARY KEY CHECK(dimensions IN (768,4096)),
 semantic_generation INTEGER NOT NULL,
 filled_through_id INTEGER NOT NULL DEFAULT 0,
 complete INTEGER NOT NULL DEFAULT 0 CHECK(complete IN (0,1))
);
INSERT INTO schema_migrations(version,applied_at) VALUES(29,unixepoch()*1000);
