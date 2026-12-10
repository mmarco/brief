ALTER TABLE inbox_navigation_state ADD COLUMN explicit_sort INTEGER NOT NULL DEFAULT 0 CHECK(explicit_sort IN (0,1));
INSERT INTO schema_migrations(version,applied_at) VALUES(103,unixepoch()*1000);
