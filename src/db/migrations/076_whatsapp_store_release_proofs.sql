-- The exact epoch's successful receipt mirror is recorded before store removal.
CREATE TABLE whatsapp_store_release_proofs (
  store_id TEXT PRIMARY KEY REFERENCES whatsapp_stores(store_id) ON DELETE CASCADE,
  store_epoch TEXT NOT NULL,
  account_id TEXT,
  account_generation INTEGER,
  retention TEXT NOT NULL CHECK(retention IN ('keep','delete')),
  mirrored_at INTEGER NOT NULL
);
INSERT INTO schema_migrations(version,applied_at) VALUES(76,unixepoch()*1000);
