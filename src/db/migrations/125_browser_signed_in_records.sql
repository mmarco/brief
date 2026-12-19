CREATE TABLE browser_signed_in_records (
  provider TEXT NOT NULL PRIMARY KEY CHECK (provider IN ('google','microsoft','slack','whatsapp','apple')),
  identities_json TEXT NOT NULL CHECK (json_valid(identities_json)),
  usable INTEGER NOT NULL CHECK (usable IN (0,1)),
  recorded_at INTEGER NOT NULL
);

INSERT INTO schema_migrations(version, applied_at) VALUES (125, unixepoch() * 1000);
