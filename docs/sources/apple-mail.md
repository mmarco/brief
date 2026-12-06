# Apple Mail — detail AGENTS.md points to

See also: [Apple Mail design](../designs/apple-mail-source-storage.md).

### Apple Mail

- `AppleMailSourceConnector` and `src/main/appleMailSourceDriver.ts`, migration
  014. The worker reads Mail's Envelope Index (read-only better-sqlite3,
  `src/connectors/apple-mail/envelope-index.ts`) and message files only.
  `BRIEF_APPLE_MAIL_INDEX_PATH` overrides the path in dev.
- **Identity** is store epoch + exact decoded mailbox authority +
  `messages.ROWID`. The store binds on canonical Envelope Index
  path/device/inode; a replaced store requires explicit Reimport. 64-bit
  message/conversation provenance is kept as text; never collapse messages by
  RFC Message-ID.
- **Account roots.** A safe root such as `ews://ACCOUNT/` is catalog metadata,
  not a message folder. Discovery ignores roots and keeps accounts from concrete
  mailboxes. A root alone never proves account presence for deletion checks.
  Malformed URLs and messages without a concrete mailbox still fail visibly.
  Startup resumes enabled accounts through normal metadata checks, which clear
  an obsolete discovery block after validated progress. A changed store path,
  device or inode still requires explicit Reimport; retained records remain readable.
- **V10 schema facts** (probe: `scripts/probe-mail-schema.sh`): `messages.sender|subject|summary`
  are integer keys into `addresses` (`address` + `comment` display name),
  `subjects` and `summaries`; the recipient join is `recipients.message →
  messages.ROWID`, type 0=To, 1=Cc (Bcc=2 fixture-covered).
- **Walks** are scoped keyset walks over a fixed received-date window and ROWID
  high watermark, then verify deletion evidence across retained keys; a deleted
  message is kept and marked Deleted at source
  (retain-deleted-source-records). Evidence is the row's `deleted` flag or, since
  Mail removes a deleted message's row instead of flagging it, the exact row
  being gone while the store and account are present, Mail's AUTOINCREMENT
  `messages` sequence has passed the key and the message's Mail id survives in
  the account only in Trash, if at all (detect-apple-mail-removed-rows); a
  copy reinserted elsewhere is a move.
  Missing dates, narrowed windows and folder moves never prove deletion.
- **Own address (migration 050).** Each check reads the macOS Accounts
  database beside the Mail store (`~/Library/Accounts/Accounts4.sqlite`,
  `src/connectors/apple-mail/accounts-db.ts`) read-only for the account's
  `IdentityEmailAddress`, else its outgoing account's, else an email user name,
  and keeps it. That database also holds
  credentials: only `ZACCOUNT` rows and exactly `PROPERTY_KEYS` are ever
  selected (a test pins it), values are NSKeyedArchiver plists read by the
  bounded `src/shared/node/binaryPlist.ts`, and any failure means no address.
  The address is one of the user's own addresses (see "Contacts"), but its
  domain is never a work domain.
- **Inbox Drafts, Sent and Starred** (consolidate-inbox-filters, migration
  070). Mailbox roles have one owner, `src/db/apple/appleMailMailboxRole.ts`
  (`classifyAppleMailMailbox`), which shares the scheme/authority split with
  Inbox membership (`appleMailMailboxUrl.ts`; a parity test keeps the SQL and
  TypeScript splits equal): only `imap` and `local` mailboxes, the path
  URL-decoded and lower-cased, one optional `[gmail]/`, `[google mail]/`,
  `inbox/` or `inbox.` prefix stripped, then compared whole with closed lists.
  Sent: sent, sent messages, sent items, sent mail and the Portuguese and
  Spanish names; Drafts: drafts, draft, rascunhos, rascunho, borradores,
  borrador. Trash (trash, bin, deleted, deleted messages, deleted items and the
  Portuguese and Spanish names) has no tab; only deletion evidence reads it.
  A nested folder such as `Clients/Sent`, Apple Mail's `Outbox` and
  `SendLater`, and any other name have no role and appear in neither tab. The
  role's mailbox keys are found per account by a skip-scan over
  `(account_id, mailbox_key)`, then read through the
  `(account_id, mailbox_key, timestamp DESC)` index. A Drafts-mailbox message is
  an acquired draft in Inbox. A Brief-owned private draft opens in the shared
  Markdown composer; an imported draft opens for editing only when its exact
  native account/mailbox/message binding and current revision can be verified.
  Exact committed binding suppresses a duplicate imported row. Mail's
  `flagged` is the source star (partial index), shown as "Flagged in Apple
  Mail"; a Brief star goes in `inbox_mail_stars`, never in Mail. Mail outside
  the import window or in mailboxes Brief does not import is not shown.
- **Original email view** (native-email-rendering): full readers show an
  HTML body as its sender designed it, with `cid:` parts from held bytes only.
  The sanitized text omits hidden elements (normalization 2).
- **Compose is currently disabled** pending native background, formatting and
  attachment validation ([evidence](../validation/email-compose.md)). The neutral
  main-owned draft service has a native Mail adapter separate from Envelope
  Index acquisition. Full Disk Access for reads does not grant Automation for
  writes; the latter is requested for an explicit compose action and may be
  denied independently. Known open or ambiguous native editor ownership blocks
  mutation. A fresh exact draft check precedes each mutation, with a narrow
  unclosed race between that check and Mail. Native acceptance alone does not
  establish Sent evidence or delivery. In dev, `DevFixtures.appleMailCompose`
  intercepts before native index or Automation access and stores only
  fixture-private state under the isolated profile.
- **Files:** embedded MIME and proven message/part-associated local files have
  retry/cancel/Reveal parity with Gmail. Brief copies available parts below 25 MB automatically. Choose Download for larger parts or parts with an unknown size. Brief cannot fetch server-only Mail
  attachments: download in Mail, then Retry. See
  [design and evidence](../designs/apple-mail-source-storage.md).
