-- complete-uat-ws10-navigation-recovery D3 (REV-23): the main window's last location, which the next launch opens
-- when everything it names still exists. One row, written by main as the window navigates; read and checked by the
-- reader. A new table only: no parent table is rebuilt (foreign keys stay on) and there is no precheck. An older build
-- refuses the profile (ProfileTooNewError); an upgraded profile has no row, so its first launch opens Today.
-- An older build saved the session's Brief | Chat mode with every Chat scope choice but never read it at launch, so
-- the first launch after the upgrade must not adopt it (app-navigation-history "First launch and upgrade").
UPDATE chat_navigation_state SET mode='brief';

CREATE TABLE app_launch_location (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  href TEXT NOT NULL CHECK (length(href) BETWEEN 1 AND 2048),
  saved_at INTEGER NOT NULL
);

INSERT INTO schema_migrations(version,applied_at) VALUES(86,unixepoch()*1000);
