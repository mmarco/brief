-- harmonize-inbox-view-controls (D2, D3). The Inbox navigation row gains the Filters row's disclosure (distinct from
-- filters_shown, the sidebar's) and the list's sort. Adds columns only: no precheck, foreign keys on.
ALTER TABLE inbox_navigation_state
  ADD COLUMN filters_row_shown INTEGER NOT NULL DEFAULT 1 CHECK(filters_row_shown IN (0,1));
ALTER TABLE inbox_navigation_state
  ADD COLUMN list_sort TEXT NOT NULL DEFAULT 'newest' CHECK(list_sort IN ('newest','oldest','unread'));

INSERT INTO schema_migrations(version,applied_at) VALUES(90,unixepoch()*1000);
