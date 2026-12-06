-- fix-unnamed-card-merge: "(unnamed card)", the title the Contact projection
-- gives a card with no name, was stored on the card's identities as a real
-- card name. Folded to the two-token name key 'unnamed card', it was
-- same-name evidence between every nameless card, so they, their addresses,
-- and anyone sharing an address with one became one Contact. The projection
-- now treats it as a placeholder (isPlaceholderName) and never stores it;
-- this clears the names it left, which a re-projection would keep, because a
-- stored name is only ever replaced by a better one. Derived rows only; the
-- search key already skipped the placeholder, and the next Contact pass
-- re-clusters and renames. An address whose real name this placeholder had
-- overwritten reads unnamed until a card or record names it again.
--
-- The merge also left a redirect from every Contact id it retired to the one
-- that absorbed them. The split gives that id to one part only, so those
-- redirects would open that one person for every old id: they are deleted, and
-- an old id reads as not found rather than as the wrong person. A Contact
-- holding two or more placeholder-named cards is one this merge built (a
-- legitimate pair sharing an address loses its redirects too, which only makes
-- an old link read as not found).
DELETE FROM contact_id_redirects WHERE contact_id IN (
 SELECT contact_id FROM contact_identities
  WHERE identity_kind='card' AND display_name='(unnamed card)'
  GROUP BY contact_id HAVING count(*)>=2);
UPDATE contact_identities SET display_name=NULL, name_source='none', name_key=NULL
 WHERE display_name='(unnamed card)';
UPDATE contact_cluster_state SET dirty=1 WHERE id=1;
INSERT INTO schema_migrations(version, applied_at) VALUES (52, unixepoch() * 1000);
