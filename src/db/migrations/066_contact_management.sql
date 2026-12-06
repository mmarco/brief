-- add-contact-management: the user's own Contacts, details, groups and shared
-- identities (docs/designs/contact-management.md, D123-D132).
--
-- Two derived tables are rebuilt to widen their CHECKs, with every row carried
-- over: nothing references contact_identities or contact_decisions, so the
-- rebuild cascades nothing and runs with foreign keys on. Everything else is
-- new. The user's rows (profiles, shares, labels, groups, levels) are never
-- derived: no rebuild, retention stage or Disconnect removes them. No source
-- table is touched. There is no down migration.

-- 1. contact_identities admits a Brief-local identity ('local', <uuid>) that
-- anchors the user's details (D123), a name the user gave ('user'), and two
-- explanation rules: 'shared' (an identity several Contacts hold, D125) and
-- 'user-attach' (an identity the user attached).
CREATE TABLE contact_identities_new (
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle','card','local')),
 identity_value TEXT NOT NULL CHECK(length(identity_value)>0),
 -- The primary holder: the Contact whose explanation tree this identity
 -- belongs to. Which Contacts hold it is contact_identity_holders.
 -- gstack-shortcut(dec-holders-primary-column).
 contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
 display_name TEXT,
 name_source TEXT NOT NULL DEFAULT 'none' CHECK(name_source IN ('card','record','none','user')),
 name_key TEXT,
 entity_kind TEXT NOT NULL DEFAULT 'person' CHECK(entity_kind IN ('person','service')),
 entity_reason TEXT NOT NULL DEFAULT 'person'
  CHECK(entity_reason IN ('card','address-pattern','one-way-bulk','person','user')),
 attached_rule TEXT NOT NULL DEFAULT 'root'
  CHECK(attached_rule IN ('root','same-card','shared-email','shared-phone','same-name','user-merge','user-attach','shared')),
 attached_to_kind TEXT,
 attached_to_value TEXT,
 first_seen_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 search_key TEXT,
 CHECK((attached_rule IN ('root','shared'))=(attached_to_kind IS NULL)),
 CHECK((attached_to_kind IS NULL)=(attached_to_value IS NULL)),
 PRIMARY KEY(identity_kind,identity_value)
);
INSERT INTO contact_identities_new(identity_kind,identity_value,contact_id,display_name,name_source,name_key,entity_kind,
 entity_reason,attached_rule,attached_to_kind,attached_to_value,first_seen_at,updated_at,search_key)
 SELECT identity_kind,identity_value,contact_id,display_name,name_source,name_key,entity_kind,
 entity_reason,attached_rule,attached_to_kind,attached_to_value,first_seen_at,updated_at,search_key FROM contact_identities;
DROP TABLE contact_identities;
ALTER TABLE contact_identities_new RENAME TO contact_identities;
CREATE INDEX idx_contact_identities_contact ON contact_identities(contact_id);
CREATE INDEX idx_contact_identities_name ON contact_identities(name_key) WHERE name_key IS NOT NULL;
CREATE INDEX idx_contact_identities_unkeyed ON contact_identities(identity_kind,identity_value) WHERE search_key IS NULL;

-- 2. A decision can name the local identity: attaching an identity to a
-- Contact the user created is a merge with its local node.
CREATE TABLE contact_decisions_new (
 a_kind TEXT NOT NULL CHECK(a_kind IN ('email','phone','handle','card','local')),
 a_value TEXT NOT NULL,
 b_kind TEXT NOT NULL CHECK(b_kind IN ('email','phone','handle','card','local')),
 b_value TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('merge','split')),
 created_at INTEGER NOT NULL,
 CHECK(a_kind<b_kind OR (a_kind=b_kind AND a_value<b_value)),
 PRIMARY KEY(a_kind,a_value,b_kind,b_value)
);
INSERT INTO contact_decisions_new SELECT a_kind,a_value,b_kind,b_value,decision,created_at FROM contact_decisions;
DROP TABLE contact_decisions;
ALTER TABLE contact_decisions_new RENAME TO contact_decisions;
CREATE INDEX idx_contact_decisions_b ON contact_decisions(b_kind,b_value);

-- 3. Which Contacts hold each identity (D124): derived, one row per identity
-- and holder. Every identity has its primary holder here; a shared identity
-- (`shared`=1) has one row per holder. The triggers keep an ordinary
-- identity's one row in step with contact_identities.contact_id, so every
-- writer of that column stays correct; the clustering pass writes shared rows.
CREATE TABLE contact_identity_holders (
 identity_kind TEXT NOT NULL,
 identity_value TEXT NOT NULL,
 contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
 shared INTEGER NOT NULL DEFAULT 0 CHECK(shared IN (0,1)),
 PRIMARY KEY(identity_kind,identity_value,contact_id)
) WITHOUT ROWID;
CREATE INDEX contact_identity_holders_contact ON contact_identity_holders(contact_id,identity_kind,identity_value);
INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared)
 SELECT identity_kind,identity_value,contact_id,0 FROM contact_identities;
CREATE TRIGGER contact_identity_holder_insert AFTER INSERT ON contact_identities BEGIN
 INSERT OR IGNORE INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared)
  VALUES(new.identity_kind,new.identity_value,new.contact_id,0);
END;
CREATE TRIGGER contact_identity_holder_move AFTER UPDATE OF contact_id ON contact_identities
 WHEN old.contact_id<>new.contact_id BEGIN
 DELETE FROM contact_identity_holders WHERE identity_kind=old.identity_kind AND identity_value=old.identity_value
  AND contact_id=old.contact_id AND shared=0;
 INSERT OR IGNORE INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared)
  VALUES(new.identity_kind,new.identity_value,new.contact_id,0);
END;
CREATE TRIGGER contact_identity_holder_delete AFTER DELETE ON contact_identities BEGIN
 DELETE FROM contact_identity_holders WHERE identity_kind=old.identity_kind AND identity_value=old.identity_value;
END;

-- 4. The user's details on a Contact, keyed by its local identity (D123).
CREATE TABLE contact_profiles (
 local_id TEXT PRIMARY KEY CHECK(length(local_id)>0),
 -- The name Brief uses; NULL keeps the automatic name.
 name TEXT CHECK(name IS NULL OR length(trim(name)) BETWEEN 1 AND 120),
 -- Who this person is to the user, as the user wrote it, and its vocabulary word ('other' for the user's own).
 relationship TEXT CHECK(relationship IS NULL OR length(trim(relationship)) BETWEEN 1 AND 40),
 relationship_kind TEXT,
 origin TEXT NOT NULL CHECK(origin IN ('created','edited')),
 hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)),
 -- The identity that ties an edited Contact's local identity to it: its card,
 -- else its first identity, when the user first gave it a detail. A split
 -- that takes this identity away moves it to the remainder (D123). A Contact
 -- the user created has none: what it holds is in contact_shares.
 anchor_kind TEXT CHECK(anchor_kind IS NULL OR anchor_kind IN ('email','phone','handle','card')),
 anchor_value TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 CHECK((relationship IS NULL)=(relationship_kind IS NULL)),
 CHECK((anchor_kind IS NULL)=(anchor_value IS NULL))
);
CREATE INDEX contact_profiles_anchor ON contact_profiles(anchor_kind,anchor_value) WHERE anchor_kind IS NOT NULL;

-- 5. Who an identity belongs to, when the user said so (D125): attached to a
-- Contact, moved to it, or shared by several. Each holder is anchored by an
-- identity of that Contact (its local identity, card or another address), as
-- decisions are, so the choice survives a rebuild. One holder means "belongs
-- only to this Contact" (attached by you); two or more make it shared. An
-- identity listed here is never merge evidence.
CREATE TABLE contact_shares (
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle')),
 identity_value TEXT NOT NULL CHECK(length(identity_value)>0),
 holder_kind TEXT NOT NULL CHECK(holder_kind IN ('email','phone','handle','card','local')),
 holder_value TEXT NOT NULL CHECK(length(holder_value)>0),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(identity_kind,identity_value,holder_kind,holder_value)
) WITHOUT ROWID;
CREATE INDEX contact_shares_holder ON contact_shares(holder_kind,holder_value);
CREATE TABLE contact_share_labels (
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle')),
 identity_value TEXT NOT NULL CHECK(length(identity_value)>0),
 label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 60),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(identity_kind,identity_value)
) WITHOUT ROWID;

-- 6. Groups, ranked, each with a level (D126). Rank has no UNIQUE key:
-- SQLite cannot defer one, so a reorder rewrites every rank in a transaction.
CREATE TABLE contact_groups (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 60),
 name_key TEXT NOT NULL UNIQUE,
 rank INTEGER NOT NULL CHECK(rank>=0),
 level TEXT NOT NULL DEFAULT 'usual' CHECK(level IN ('forward','usual','quiet')),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE INDEX contact_groups_rank ON contact_groups(rank,id);
CREATE TABLE contact_group_members (
 group_id TEXT NOT NULL REFERENCES contact_groups(id) ON DELETE CASCADE,
 local_id TEXT NOT NULL REFERENCES contact_profiles(local_id) ON DELETE CASCADE,
 added_at INTEGER NOT NULL,
 PRIMARY KEY(group_id,local_id)
) WITHOUT ROWID;
CREATE INDEX contact_group_members_local ON contact_group_members(local_id,group_id);
CREATE TABLE contact_priority_defaults (
 id INTEGER PRIMARY KEY CHECK(id=1),
 everyone_level TEXT NOT NULL DEFAULT 'usual' CHECK(everyone_level IN ('forward','usual','quiet')),
 services_level TEXT NOT NULL DEFAULT 'quiet' CHECK(services_level IN ('forward','usual','quiet')),
 updated_at INTEGER
);
INSERT INTO contact_priority_defaults(id) VALUES(1);

-- 7. A phone on two cards no longer merges them (reversing the 2026-09-22
-- rule): the next clustering pass re-derives every Contact.
UPDATE contact_cluster_state SET dirty=1 WHERE id=1;

INSERT INTO schema_migrations(version,applied_at) VALUES(66,unixepoch()*1000);
