-- complete-uat-ws03-chat-threads-stars D7 (PR5): each Microsoft account's consent for Outlook star sync
-- (Mail.ReadWrite, asked only by Allow star sync). Beside 078's microsoft_mail_write_consent, whose compose grant
-- also allows star sync; no row means not asked. The owner is src/db/microsoft/microsoftStarConsent.ts. Additive:
-- no precheck, parent-table rebuild or foreign-key suspension; the row goes with its Microsoft account.
CREATE TABLE microsoft_star_write_consent (
  account_key TEXT PRIMARY KEY REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('granted','permission-missing','admin-approval-needed')),
  updated_at INTEGER NOT NULL
);

INSERT INTO schema_migrations(version,applied_at) VALUES(84,unixepoch()*1000);
