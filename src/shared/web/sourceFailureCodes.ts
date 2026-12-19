import type { ComposeErrorCode } from './gmailCompose';

/** Codes crossing worker IPC are fixed-shape diagnostics, never raw provider text. */
export type SyncErrorCategory =
  | 'transient'
  | 'rate-limited'
  | 'permission'
  | 'credential'
  | 'unavailable'
  | 'cancelled'
  | 'invalid-source'
  /** Browser session (add-browser-session-sources D7): the provider ended the session. Never retried. */
  | 'sign-in-needed'
  /** The shared browser identity page changed form; all of that account's sources wait. */
  | 'needs-update'
  /** One source reader changed form; its sibling sources remain eligible. */
  | 'source-needs-update';

/**
 * What a failure concerns (make-source-imports-resilient D1). `account`: no source of the account can be read.
 * `source`: this source could not be read in this run. `item`: 1 item or 1 container failed, and the run goes on.
 */
export type FailureScope = 'account' | 'source' | 'item';

/**
 * How an item read failed, for the run's fault tally (make-source-imports-resilient D2). `form`: the answer for the
 * item does not have the expected form, so many of them mean a changed page. `transport`: no answer, or a 5xx after
 * the retries, so many in a row mean an outage. An item code with neither is a definitive answer about that 1 item
 * (not found, too large, refused) and counts for neither rule.
 */
export type ItemFault = 'form' | 'transport';

export interface FailureCode {
  category: SyncErrorCategory;
  scope: FailureScope;
  /** Item codes only: the kind of fault, for the tally. */
  fault?: ItemFault;
  /** Transport codes only: the code of scope `source` that ends the run after 5 of them in a row. */
  outage?: string;
}

/**
 * Every code that may cross a process boundary or reach a stored status, with its category and its scope. This is
 * the 1 table that main, the connectors and the renderer read. A code that is not here becomes `source-check-failed`.
 * The category of a provider network failure or a 5xx after retries is `transient`: the source is fine, the path to
 * it is not, so it backs off and is never blocked. A code of a run that a newer Reimport or Disconnect superseded is
 * `cancelled`.
 */
const CODES = {
  // The code of any failure that has no allowlisted code.
  'source-check-failed': { category: 'transient', scope: 'source' },
  aborted: { category: 'cancelled', scope: 'source' },
  'gmail-rate-limited': { category: 'rate-limited', scope: 'source' },
  'permission-denied': { category: 'permission', scope: 'source' },
  EACCES: { category: 'permission', scope: 'source' },
  EPERM: { category: 'permission', scope: 'source' },
  'disabled-account': { category: 'transient', scope: 'source' },
  'stale-generation': { category: 'cancelled', scope: 'source' },
  'stale-mail-control': { category: 'cancelled', scope: 'source' },
  'stale-note-control': { category: 'cancelled', scope: 'source' },
  'stale-imessage-request': { category: 'cancelled', scope: 'source' },
  'mail-store-reimport-required': { category: 'unavailable', scope: 'source' },
  'notestore-reimport-required': { category: 'unavailable', scope: 'source' },
  'mail-account-unavailable': { category: 'unavailable', scope: 'source' },
  'note-account-unavailable': { category: 'unavailable', scope: 'source' },
  'contacts-unavailable': { category: 'transient', scope: 'source' },
  'contacts-authorization-incomplete': { category: 'permission', scope: 'source' },
  'contacts-snapshot-limit': { category: 'transient', scope: 'source' },
  'google-calendar-permission-denied': { category: 'permission', scope: 'source' },
  'google-calendar-api-disabled': { category: 'unavailable', scope: 'source' },
  'google-calendar-calendar-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'google-calendar-unavailable',
  },
  'google-calendar-sync-expired': { category: 'transient', scope: 'source' },
  'google-calendar-invalid-response': { category: 'invalid-source', scope: 'source' },
  'google-calendar-rate-limited': { category: 'rate-limited', scope: 'source' },
  'google-calendar-unavailable': { category: 'transient', scope: 'source' },
  'google-calendar-page-stalled': { category: 'transient', scope: 'source' },
  'google-calendar-bad-page-token': { category: 'transient', scope: 'source' },
  'google-calendar-too-many-calendars': { category: 'transient', scope: 'source' },
  'google-calendar-cancelled': { category: 'cancelled', scope: 'source' },
  // Google Calendar reads of 1 item (make-source-imports-resilient 5.2). `event-unreadable`, `series-unreadable`: 1
  // event or 1 series master has another form, or Google answered 400 for it. `calendar-unreadable`: Google answered 400
  // for the first read of 1 calendar. `calendar-refused`: Google answered 403 or 404 for 1 calendar, a definitive
  // answer. `event-unavailable`, `series-unavailable`: Google gave no answer for 1 event or 1 series after the retries;
  // 5 in a row are `google-calendar-unavailable`.
  'google-calendar-event-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'google-calendar-series-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'google-calendar-calendar-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'google-calendar-calendar-refused': { category: 'unavailable', scope: 'item' },
  'google-calendar-event-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'google-calendar-unavailable',
  },
  'google-calendar-series-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'google-calendar-unavailable',
  },
  'apple-calendar-account-unavailable': { category: 'unavailable', scope: 'source' },
  'google-contacts-permission-denied': { category: 'permission', scope: 'source' },
  'google-contacts-api-disabled': { category: 'unavailable', scope: 'source' },
  'google-contacts-sync-expired': { category: 'transient', scope: 'source' },
  'google-contacts-bad-page-token': { category: 'transient', scope: 'source' },
  'google-contacts-rate-limited': { category: 'rate-limited', scope: 'source' },
  'google-contacts-unavailable': { category: 'transient', scope: 'source' },
  'google-contacts-invalid-response': { category: 'invalid-source', scope: 'source' },
  'google-contacts-page-too-large': { category: 'transient', scope: 'source' },
  'google-contacts-page-stalled': { category: 'transient', scope: 'source' },
  'google-contacts-duplicate-key': { category: 'transient', scope: 'source' },
  'google-contacts-missing-sync-token': { category: 'transient', scope: 'source' },
  'google-contacts-account-mismatch': { category: 'transient', scope: 'source' },
  // 1 contact of the list has another form, for example an id of another form (make-source-imports-resilient 6.2).
  'google-contacts-contact-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'google-drive-unavailable': { category: 'transient', scope: 'source' },
  'google-drive-rate-limited': { category: 'rate-limited', scope: 'source' },
  'google-drive-permission-denied': { category: 'permission', scope: 'source' },
  'google-drive-api-disabled': { category: 'unavailable', scope: 'source' },
  'google-drive-invalid-response': { category: 'invalid-source', scope: 'source' },
  'google-drive-page-expired': { category: 'transient', scope: 'source' },
  // No code of this version makes `google-drive-not-found` or `google-drive-too-large`. A run of an earlier version
  // recorded them as its failure, so a stored sync status can still hold them, and they keep their text.
  'google-drive-not-found': { category: 'transient', scope: 'item' },
  'google-drive-too-large': { category: 'transient', scope: 'item' },
  // Google Drive reads of 1 item (make-source-imports-resilient 7.3, 7.5). `file-unreadable`: 1 file entry or 1 change
  // has another form, or a change has no file id. `file-unavailable`: Google gave no answer for 1 file after the
  // retries; 5 in a row are `google-drive-unavailable`. `drive-denied`: Google refused (403 that is not a quota, or 404)
  // the lists of 1 shared drive, a definitive answer. `drive-unavailable`: Google gave no answer for the lists of 1
  // shared drive after the retries. A refusal of the whole Drive stays `google-drive-permission-denied`.
  'google-drive-file-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'google-drive-file-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'google-drive-unavailable',
  },
  'google-drive-drive-denied': { category: 'transient', scope: 'item' },
  'google-drive-drive-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'google-drive-unavailable',
  },
  'google-drive-drives-page-stalled': { category: 'transient', scope: 'source' },
  'google-drive-page-stalled': { category: 'transient', scope: 'source' },
  'google-drive-uncommitted-delivery': { category: 'transient', scope: 'source' },
  'google-drive-missing-start-token': { category: 'transient', scope: 'source' },
  'google-drive-import-already-running': { category: 'transient', scope: 'source' },
  'google-drive-cancelled': { category: 'cancelled', scope: 'source' },
  'stale-google-drive-request': { category: 'cancelled', scope: 'source' },
  'invalid-google-drive-checkpoint': { category: 'invalid-source', scope: 'source' },
  'google-calendar-account-mismatch': { category: 'transient', scope: 'source' },
  'google-calendar-import-already-running': { category: 'transient', scope: 'source' },
  'apple-calendar-read-failed': { category: 'transient', scope: 'source' },
  'apple-calendar-empty-read': { category: 'transient', scope: 'source' },
  'apple-calendar-import-already-running': { category: 'transient', scope: 'source' },
  'apple-calendar-uncommitted-delivery': { category: 'transient', scope: 'source' },
  // Apple Contacts reads of 1 card (make-source-imports-resilient 12.2). `card-unreadable`: 1 card has another form.
  // `card-missing`: the address book lists 1 card that iCloud does not give while its sync token stays. Many of them
  // mean a changed card read, so it carries the form fault (review S2).
  'apple-contacts-card-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'apple-contacts-card-missing': { category: 'transient', scope: 'item', fault: 'form' },
  // Apple Calendar reads of 1 occurrence (make-source-imports-resilient 13.2). `event-unreadable`: the occurrence has
  // another form in its range, or iCloud refused its details or gave no own event in them. `event-unavailable`: iCloud
  // answered 5xx for its details after the retries; 5 in a row are `icloud-unavailable`.
  'apple-calendar-event-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'apple-calendar-event-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'icloud-unavailable',
  },
  // A run of an older generation or request of Apple Calendar or Apple Contacts: a newer Reimport superseded it.
  'stale-apple-calendar-request': { category: 'cancelled', scope: 'source' },
  'stale-apple-calendar-generation': { category: 'cancelled', scope: 'source' },
  'stale-contacts-generation': { category: 'cancelled', scope: 'source' },
  // iCloud (make-source-imports-resilient D11). `icloud-data-protected`: Advanced Data Protection keeps the data off
  // the web, so Brief cannot read it and does not retry by itself.
  'icloud-data-protected': { category: 'unavailable', scope: 'source' },
  'icloud-unavailable': { category: 'transient', scope: 'source' },
  'icloud-notes-sync-reset-loop': { category: 'transient', scope: 'source' },
  'contacts-store-mismatch': { category: 'transient', scope: 'source' },
  // Apple Mail reads of 1 item (make-source-imports-resilient 11.2). `message-unreadable`: iCloud refused (4xx) the
  // thread or the message read of 1 message, or the answer for it has another form. `message-unavailable`: iCloud
  // answered 5xx for 1 message after the retries; 5 in a row are `icloud-unavailable`. `folder-refused`: iCloud
  // refused (4xx) the list of 1 folder. Many refused folders mean a changed folder list, so it carries the form fault
  // (review S2). `folder-unavailable`: iCloud answered 5xx for the list of 1 folder after the retries.
  'apple-mail-message-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'apple-mail-message-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'icloud-unavailable',
  },
  'apple-mail-folder-refused': { category: 'unavailable', scope: 'item', fault: 'form' },
  // A listed message that its thread read does not give, and whose own read iCloud refuses or gives in another form.
  // Many of them mean a changed message read, so it carries the form fault.
  'apple-mail-message-missing': { category: 'unavailable', scope: 'item', fault: 'form' },
  // The file pass (make-source-imports-resilient 11.4, D9): the raw message does not hold the part that its part list
  // names, or iCloud gives no download id for it. Only that file's job fails.
  'apple-mail-part-missing': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'apple-mail-folder-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'icloud-unavailable',
  },
  // Apple Notes reads of 1 note (make-source-imports-resilient 14.2). `note-unreadable`: the zone gave the record with
  // a per-record error or in another form, or iCloud refused (4xx) its body asset. `note-unavailable`: iCloud answered
  // 5xx for its body asset after the retries; 5 in a row are `icloud-unavailable`.
  'apple-notes-note-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'apple-notes-note-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'icloud-unavailable',
  },
  'gmail-account-mismatch': { category: 'transient', scope: 'source' },
  'gmail-history-page-limit': { category: 'transient', scope: 'source' },
  'gmail-import-already-running': { category: 'transient', scope: 'source' },
  'gmail-message-id-mismatch': { category: 'transient', scope: 'item', fault: 'form' },
  'gmail-mime-complexity': { category: 'transient', scope: 'item' },
  'gmail-missing-internal-date': { category: 'transient', scope: 'item', fault: 'form' },
  'gmail-not-initialized': { category: 'transient', scope: 'source' },
  'gmail-paused': { category: 'transient', scope: 'source' },
  'gmail-recovery-exhausted': { category: 'transient', scope: 'source' },
  'gmail-repeated-page': { category: 'transient', scope: 'source' },
  'gmail-uncommitted-delivery': { category: 'transient', scope: 'source' },
  // Gmail message reads (make-source-imports-resilient 4.2). `unreadable`: the raw message or its list entry has
  // another form. `unavailable`: Gmail gave no usable answer for the message after the retries. `gmail-unavailable`:
  // 5 dead messages in a row, so Gmail itself does not answer.
  'gmail-message-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'gmail-message-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'gmail-unavailable',
  },
  'gmail-unavailable': { category: 'transient', scope: 'source' },
  'stale-gmail-request': { category: 'cancelled', scope: 'source' },
  'imessage-store-unavailable': { category: 'unavailable', scope: 'source' },
  'imessage-import-already-running': { category: 'transient', scope: 'source' },
  'imessage-invalid-date': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'imessage-invalid-row': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'imessage-out-of-range': { category: 'transient', scope: 'item', fault: 'form' },
  'imessage-page-stalled': { category: 'transient', scope: 'source' },
  'imessage-uncommitted-delivery': { category: 'transient', scope: 'source' },
  'imessage-unexpected-order': { category: 'transient', scope: 'source' },
  'imessage-wrong-chat': { category: 'transient', scope: 'item', fault: 'form' },
  // iMessage reads of 1 chat (make-source-imports-resilient 15.3). `chat-unreadable`: the entry of 1 chat in the chat
  // list has another form, or a page of its history came in another order. `chat-unavailable`: the helper did not
  // answer for the history of 1 chat on 2 tries; 5 in a row are `imessage-unavailable`. `unavailable`: the helper did
  // not answer. `invalid-response`: the chat list or a history page is not of the expected form.
  'imessage-chat-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'imessage-chat-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'imessage-unavailable',
  },
  'imessage-unavailable': { category: 'transient', scope: 'source' },
  'imessage-invalid-response': { category: 'invalid-source', scope: 'source' },
  'messages-not-set-up': { category: 'unavailable', scope: 'source' },
  'mail-import-failed': { category: 'transient', scope: 'source' },
  'mail-import-already-running': { category: 'transient', scope: 'source' },
  'mail-checkpoint-policy-changed': { category: 'transient', scope: 'source' },
  'mail-body-envelope-limit': { category: 'transient', scope: 'item' },
  'note-import-failed': { category: 'transient', scope: 'source' },
  'contacts-empty-unverified': { category: 'transient', scope: 'source' },
  'contacts-payload-mismatch': { category: 'transient', scope: 'source' },
  'contacts-cancelled': { category: 'cancelled', scope: 'source' },
  'contacts-account-mismatch': { category: 'transient', scope: 'source' },
  'account-mismatch': { category: 'transient', scope: 'source' },
  'stale-record-revision': { category: 'transient', scope: 'source' },
  // A run that reported no progress for the backfill progress deadline (refactoring-roadmap-2026-10 D9).
  'run-stalled': { category: 'transient', scope: 'source' },
  // WhatsApp (add-whatsapp-source): the helper and the pinned store schema.
  'whatsapp-not-linked': { category: 'credential', scope: 'account' },
  'whatsapp-unreachable': { category: 'transient', scope: 'source' },
  'whatsapp-store-locked': { category: 'transient', scope: 'source' },
  'whatsapp-helper-missing': { category: 'unavailable', scope: 'source' },
  'whatsapp-helper-failed': { category: 'transient', scope: 'source' },
  'whatsapp-helper-stalled': { category: 'transient', scope: 'source' },
  'whatsapp-helper-malformed': { category: 'invalid-source', scope: 'source' },
  'whatsapp-schema-drift': { category: 'unavailable', scope: 'source' },
  'whatsapp-store-missing': { category: 'unavailable', scope: 'source' },
  'whatsapp-store-unreadable': { category: 'transient', scope: 'source' },
  'whatsapp-import-already-running': { category: 'transient', scope: 'source' },
  'whatsapp-uncommitted-delivery': { category: 'transient', scope: 'source' },
  'whatsapp-undelete-refused': { category: 'transient', scope: 'source' },
  'stale-whatsapp-request': { category: 'cancelled', scope: 'source' },
  'whatsapp-cancelled': { category: 'cancelled', scope: 'source' },
  // Slack (add-slack-source): the helper, the session, the pace and the pinned store schema.
  'slack-invalid-auth': { category: 'credential', scope: 'account' },
  'slack-rate-paused': { category: 'rate-limited', scope: 'source' },
  'slack-offline': { category: 'transient', scope: 'source' },
  // No code of this version makes `slack-not-found`: the helper of an earlier version recorded it as a run's failure,
  // so a stored sync status can still hold it, and it keeps its text.
  'slack-not-found': { category: 'transient', scope: 'item' },
  'slack-forbidden': { category: 'transient', scope: 'item' },
  'slack-file-gone': { category: 'transient', scope: 'item' },
  'slack-helper-missing': { category: 'transient', scope: 'source' },
  'slack-helper-failed': { category: 'transient', scope: 'source' },
  'slack-helper-stalled': { category: 'transient', scope: 'source' },
  'slack-helper-malformed': { category: 'invalid-source', scope: 'source' },
  'slack-command-refused': { category: 'transient', scope: 'source' },
  'slack-schema-drift': { category: 'transient', scope: 'source' },
  'slack-store-missing': { category: 'transient', scope: 'source' },
  'slack-store-unreadable': { category: 'transient', scope: 'source' },
  'slack-import-already-running': { category: 'transient', scope: 'source' },
  'slack-cancelled': { category: 'cancelled', scope: 'source' },
  'slack-uncommitted-delivery': { category: 'transient', scope: 'source' },
  'stale-slack-request': { category: 'cancelled', scope: 'source' },
  'slack-session-missing': { category: 'credential', scope: 'account' },
  'slack-session-unreadable': { category: 'transient', scope: 'source' },
  'slack-file-not-downloadable': { category: 'transient', scope: 'item' },
  'slack-catalog-unavailable': { category: 'unavailable', scope: 'source' },
  'slack-cleanup-pending': { category: 'transient', scope: 'source' },
  // Slack reads of 1 item (make-source-imports-resilient 9.2, 16.2). `message-unreadable`: 1 message has another form.
  // `conversation-unreadable`: the history of 1 conversation repeats its cursor. `conversation-unavailable` and
  // `file-read-failed`: Slack gave no usable answer for 1 conversation or 1 file after the retries; 5 in a row are
  // `slack-offline`.
  'slack-message-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'slack-conversation-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'slack-conversation-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'slack-offline',
  },
  'slack-file-read-failed': { category: 'transient', scope: 'item', fault: 'transport', outage: 'slack-offline' },
  // Obsidian (add-obsidian-source): a vault's access states and its check.
  'obsidian-permission-needed': { category: 'permission', scope: 'source' },
  'obsidian-vault-unavailable': { category: 'unavailable', scope: 'source' },
  'obsidian-vault-replaced': { category: 'transient', scope: 'source' },
  'obsidian-vault-unbound': { category: 'transient', scope: 'source' },
  'obsidian-account-disabled': { category: 'transient', scope: 'source' },
  'obsidian-check-already-running': { category: 'transient', scope: 'source' },
  'obsidian-cleanup-pending': { category: 'transient', scope: 'source' },
  'obsidian-account-conflict': { category: 'transient', scope: 'source' },
  // Obsidian reads of 1 file or 1 folder (make-source-imports-resilient 15.5). Each is a definitive answer of the disk
  // about that path, so it counts for neither rule of the tally. `file-unreadable`: the disk refused to read 1 note.
  // `file-too-large`: 1 note is larger than Brief reads. `folder-unreadable`: the disk refused to list 1 folder.
  'obsidian-file-unreadable': { category: 'transient', scope: 'item' },
  'obsidian-file-too-large': { category: 'invalid-source', scope: 'item' },
  'obsidian-folder-unreadable': { category: 'transient', scope: 'item' },
  // Outlook Mail (add-microsoft-outlook-mail): the account's reads, writes and check. Codes of the earlier Graph path
  // stay, because stored failures of that path still carry them.
  'outlook-mail-account-mismatch': { category: 'transient', scope: 'source' },
  'outlook-mail-token-expired': { category: 'transient', scope: 'account' },
  'outlook-mail-credential-rejected': { category: 'credential', scope: 'account' },
  'outlook-mail-token-rejected': { category: 'transient', scope: 'account' },
  'outlook-mail-rate-limited': { category: 'rate-limited', scope: 'source' },
  'outlook-mail-unavailable': { category: 'transient', scope: 'source' },
  'outlook-mail-conversation-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'outlook-mail-unavailable',
  },
  // Outlook Mail item reads (make-source-imports-resilient 8.2). `unreadable`: the answer for 1 message or 1
  // conversation has another form. `message-unavailable`, `folder-unavailable`: Outlook answered and refused 1 message
  // or the list of 1 folder. They carry the transport fault, not a form fault: 5 refusals in a row end the run as
  // `outlook-mail-unavailable`, and many refusals are never counted as a changed page.
  'outlook-mail-message-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'outlook-mail-conversation-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'outlook-mail-message-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'outlook-mail-unavailable',
  },
  'outlook-mail-folder-unavailable': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'outlook-mail-unavailable',
  },
  'outlook-mail-request-refused': { category: 'transient', scope: 'source' },
  'outlook-mail-invalid-response': { category: 'invalid-source', scope: 'source' },
  'outlook-mail-body-fallback': { category: 'transient', scope: 'item', fault: 'form' },
  'outlook-mail-repeated-page': { category: 'transient', scope: 'source' },
  'outlook-mail-delta-expired': { category: 'transient', scope: 'source' },
  'outlook-mail-missing-received-time': { category: 'transient', scope: 'item', fault: 'form' },
  'outlook-mail-recovery-exhausted': { category: 'transient', scope: 'source' },
  // An import whose dispatches all yielded and never finished its walk (review S11).
  'outlook-mail-unfinished': { category: 'transient', scope: 'source' },
  'stale-outlook-mail-request': { category: 'cancelled', scope: 'source' },
  'outlook-mail-import-already-running': { category: 'transient', scope: 'source' },
  'outlook-mail-not-configured': { category: 'transient', scope: 'source' },
  // Outlook Mail through the Outlook web app (add-browser-session-sources 7.2, 7.3).
  'invalid-outlook-mail-cursor': { category: 'invalid-source', scope: 'source' },
  'invalid-outlook-mail-id': { category: 'invalid-source', scope: 'source' },
  'invalid-outlook-mail-attachment': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'outlook-mail-attachment-http-rejected': { category: 'unavailable', scope: 'item' },
  'outlook-mail-attachment-item-refused': { category: 'unavailable', scope: 'item' },
  'outlook-mail-attachment-shape-changed': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'outlook-mail-attachment-missing-bytes': { category: 'unavailable', scope: 'item' },
  'outlook-call-not-allowed': { category: 'transient', scope: 'source' },
  'microsoft-sign-in-in-progress': { category: 'transient', scope: 'account' },
  'microsoft-consent-required': { category: 'transient', scope: 'account' },
  // Browser-session sources (add-browser-session-sources D7): the two failure kinds.
  'sign-in-needed': { category: 'sign-in-needed', scope: 'account' },
  'needs-update': { category: 'needs-update', scope: 'account' },
  'source-needs-update': { category: 'source-needs-update', scope: 'source' },
  // WhatsApp Web (add-browser-session-sources tasks 9.3 to 9.6).
  'whatsapp-operation-refused': { category: 'transient', scope: 'source' },
  'whatsapp-history-unavailable': { category: 'unavailable', scope: 'source' },
  'whatsapp-media-unavailable': { category: 'unavailable', scope: 'item' },
  // WhatsApp Web reads of 1 item (make-source-imports-resilient 10.2, 10.3, 10.5, 16.2). `message-unreadable`: 1
  // message row has another form. `chat-unreadable`: 1 chat did not open on its 2 tries, so many of them mean a
  // changed chat view. `chat-unread`: the chat shows an unread count, so Brief does not open it now. `media-read-failed`:
  // the page could not read the bytes of 1 file; 5 in a row are `whatsapp-unreachable`.
  'whatsapp-message-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'whatsapp-chat-unreadable': { category: 'invalid-source', scope: 'item', fault: 'form' },
  'whatsapp-chat-unread': { category: 'transient', scope: 'item' },
  'whatsapp-media-read-failed': {
    category: 'transient',
    scope: 'item',
    fault: 'transport',
    outage: 'whatsapp-unreachable',
  },
  'whatsapp-source-without-page': { category: 'transient', scope: 'source' },
  'whatsapp-source-without-store': { category: 'transient', scope: 'source' },
  // Owned SQLite fault-injection trigger used by the isolated cleanup E2E.
  'fixture-cleanup-failed': { category: 'transient', scope: 'source' },
  // Gmail compose (add-gmail-compose): an error carrying one logs it.
  'draft-gone': { category: 'transient', scope: 'source' },
  'rate-limited': { category: 'rate-limited', scope: 'source' },
  'helper-unavailable': { category: 'unavailable', scope: 'source' },
  'send-outcome-unknown': { category: 'transient', scope: 'source' },
  'reconnect-needed': { category: 'transient', scope: 'account' },
  'attachments-too-large': { category: 'transient', scope: 'source' },
  'invalid-address': { category: 'invalid-source', scope: 'source' },
  'account-removed': { category: 'transient', scope: 'source' },
  'subject-required': { category: 'transient', scope: 'source' },
  'body-required': { category: 'transient', scope: 'source' },
  'attachments-invalid': { category: 'invalid-source', scope: 'source' },
} as const satisfies Record<string, FailureCode>;

// Gmail compose (add-gmail-compose): every compose code is in the table.
type MissingComposeCode = Exclude<ComposeErrorCode, keyof typeof CODES>;
const composeCodesCovered: [MissingComposeCode] extends [never] ? true : MissingComposeCode = true;
void composeCodesCovered;

export const SOURCE_FAILURE_CODES: Readonly<Record<string, FailureCode>> = CODES;

/** True when `code` is in the table. */
export function isFailureCode(code: unknown): code is string {
  return typeof code === 'string' && Object.hasOwn(SOURCE_FAILURE_CODES, code);
}

/** The scope of a code. An unknown code is `source`. */
export function failureScope(code: string): FailureScope {
  return isFailureCode(code) ? SOURCE_FAILURE_CODES[code]!.scope : 'source';
}

/** An exact live browser identity read can resolve these account-level sync failures. */
export function isAccountAuthenticationFailure(code: string | null | undefined): boolean {
  if (!code) return false;
  const category = failureCategory(code);
  return category === 'credential' || category === 'sign-in-needed';
}

/** The category of a code. An unknown code is `transient`. */
export function failureCategory(code: string): SyncErrorCategory {
  return isFailureCode(code) ? SOURCE_FAILURE_CODES[code]!.category : 'transient';
}

/** The fault of an item code for the run's tally, or undefined. */
export function itemFault(code: string): ItemFault | undefined {
  return isFailureCode(code) ? SOURCE_FAILURE_CODES[code]!.fault : undefined;
}

/** The code of scope `source` that 5 transport failures of `code` in a row become, or undefined. */
export function outageCode(code: string): string | undefined {
  return isFailureCode(code) ? SOURCE_FAILURE_CODES[code]!.outage : undefined;
}

/**
 * The failure that a source's row shows, from the code of its last recorded run (make-source-imports-resilient D10), or
 * null. The status read gives a run's failure only while no page was committed after it. Every such failure is current,
 * whatever the scope of its code (review M6): only a `SourceItemError` inside the item guard is set aside, so a run
 * that failed with an item code is a stuck run. `browserState`: the row shows a lost session and a changed web app as
 * the account's browser state, so those 2 codes give null.
 */
export function rowFailure(code: string | null | undefined, o: { browserState?: boolean } = {}): string | null {
  if (code === null || code === undefined) return null;
  if (o.browserState === true && (code === 'sign-in-needed' || code === 'needs-update')) return null;
  return code;
}
