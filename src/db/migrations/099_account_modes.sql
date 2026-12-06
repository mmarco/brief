-- add-account-modes (D1, D3). The kind the user set for an account, and the one mode of the app. Additive: two new
-- tables, foreign keys on, no precheck. Owner: src/db/accountMode.ts.

-- A row only for an account whose kind the user set; an account with no row has its default kind (D2).
CREATE TABLE account_mode_kinds (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('work','personal','both')),
 updated_at INTEGER NOT NULL
) WITHOUT ROWID;

-- No row reads as All accounts.
CREATE TABLE account_mode_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 mode TEXT NOT NULL CHECK(mode IN ('all','work','personal')),
 updated_at INTEGER NOT NULL
);

INSERT INTO schema_migrations(version,applied_at) VALUES(99,unixepoch()*1000);
