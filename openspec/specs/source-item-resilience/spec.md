# source-item-resilience Specification

## Purpose
Defines what Brief does when one item or one container of a source fails while the provider still answers. It covers the retry, setting an item aside, the later tries, the limit of a whole-account stop, how a row reports each kind of failure, and the proof that every source obeys the same rule.

## Requirements

### Requirement: One failed item does not stop its page, its source or its account
When a source reads the items of a page and one item fails, Brief SHALL read that item again in the same run. If the item fails again, Brief SHALL set it aside, SHALL store every other item of the page, and SHALL commit the page with its checkpoint. A failed item is one whose own read the provider refuses, whose own read gives no usable answer, or whose own form is not as expected. This rule SHALL apply to every source: Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp, Apple Mail, Apple Contacts, Apple Calendar, Apple Notes, iMessage and Obsidian. A lost sign-in, a request to slow down, a lost network and a cancellation are not item failures: they end the run as before. A fault of Brief itself, and any failure that Brief cannot assign to one item, SHALL end the run and SHALL NOT be set aside. When 5 item reads in a row get no answer from the provider, Brief SHALL end the run as a failure of the source and SHALL set none of those items aside. A chat or item that Brief skips on purpose, such as a chat with an unread count, SHALL NOT be set aside.

#### Scenario: One item of a page is refused twice
- **WHEN** a page holds 50 items and the provider refuses 1 of them on both reads
- **THEN** Brief stores the other 49, sets the 1 aside, commits the page, and reads the next page

#### Scenario: One item of a page has an unexpected form
- **WHEN** a page holds 50 items and 1 of them does not have the expected form
- **THEN** Brief stores the other 49, sets the 1 aside, and the account stays connected

#### Scenario: An item passes on the second read
- **WHEN** an item fails once and its second read in the same run passes
- **THEN** Brief stores the item, and nothing is set aside

#### Scenario: The sign-in is lost during a page
- **WHEN** the provider answers that the session is signed out while a page is read
- **THEN** the run ends as "Sign-in needed", and no item of that page is set aside

### Requirement: One failed container does not stop the other containers
A container is a part of an account that holds items: a calendar, a shared drive, a mail folder, a Slack conversation, a WhatsApp chat, an iMessage chat or a vault folder. When the read of one container fails as a whole, Brief SHALL set that container aside and SHALL read the other containers of the account in the same run. A walk SHALL complete when every container was read or is set aside.

#### Scenario: One shared drive refuses its file list
- **WHEN** an account has My Drive and 3 shared drives, and the file list of 1 shared drive is refused
- **THEN** Brief reads My Drive and the other 2 shared drives, sets the 1 aside, and the Drive import completes

#### Scenario: One calendar can no longer be read
- **WHEN** a calendar in the account's list answers that it does not exist or that access is denied
- **THEN** Brief keeps its held events, sets the calendar aside, reads the other calendars, and the Calendar row stops showing an import in progress when they are done

#### Scenario: A chat does not open
- **WHEN** 2 WhatsApp chats do not open and every other due chat was read
- **THEN** the 2 chats are set aside, the check ends without a failure, and the account stays connected

### Requirement: Set-aside items are stored and tried again
Brief SHALL store each set-aside item with its source account, its kind, its provider identifier, the reason and the times of its first and last failure. Brief SHALL store nothing of the item's content. At each later check Brief SHALL try the due set-aside items again before new work, at most 20 for each run. The wait before the next try SHALL start at 1 hour and double after each failed try up to 24 hours. An item whose read passes SHALL be stored as any other item and SHALL leave the set-aside list. An item that the provider reports as gone SHALL leave the list, and that answer SHALL be handled by the source's own rule for deletion or lost access. A set-aside item that has no identifier of its own cannot be tried again: it SHALL stay counted and listed for 30 days after its first failure, and SHALL then leave the list. A set-aside item SHALL NOT be treated as deleted at the source, and SHALL NOT remove or change a record that Brief holds. Disconnect with deletion SHALL delete the list with the account's data. Disconnect that keeps the data, a later Connect and Reimport SHALL keep the list, because they continue the import where it stopped.

#### Scenario: A set-aside item passes later
- **WHEN** an item was set aside and the provider gives it at a later check
- **THEN** Brief stores it, and it leaves the set-aside list

#### Scenario: A set-aside item keeps failing
- **WHEN** an item fails at every try
- **THEN** it stays in the list, Brief tries it at most once every 24 hours, and the source's other items keep importing

#### Scenario: A held record whose refresh fails
- **WHEN** Brief holds a record and a later read of that item is set aside
- **THEN** the held record stays as it is and is not marked deleted

### Requirement: A whole account stops only for a failure of a whole page
Brief SHALL show "Brief needs an update" and stop an account only when a page, a list or a page control does not have the expected form, or when more than 3 items of one kind, and more than a quarter of the items of that kind that a run read, fail their form check. A chat view in which more than 3 chats and more than a quarter of the due chats do not open SHALL count as such a page. One item, or a few items, of an unexpected form SHALL be set aside as "One failed item does not stop its page, its source or its account" defines. The check of a stopped account, its "Check again" action and the rule that nothing is lost SHALL stay as they are. Every provider's account row SHALL offer "Check again" while the account is stopped.

#### Scenario: The list itself has another form
- **WHEN** the provider's answer for a page is not a list of the expected form
- **THEN** the account shows "Brief needs an update", nothing of that answer is stored, and no record is removed

#### Scenario: Most items fail in the same way
- **WHEN** 20 of the 50 messages that a run read fail their form check
- **THEN** the account shows "Brief needs an update", and none of the 20 is set aside

#### Scenario: A stopped Apple Account
- **WHEN** the Apple Account shows "Brief needs an update"
- **THEN** its row offers "Check again"

### Requirement: A row reports each failure by its kind
Brief SHALL give every failure one of 3 kinds. A failure of the account means that no source of the account can be read: a lost sign-in or a changed page. A failure of the source means that this source could not be read in that run: no answer, a request to slow down, or a refusal of the whole mailbox, calendar list or address book. A failure of a part means that the source is connected and one or more items are set aside. The text of a row SHALL name the kind: a failure of a part SHALL give the number of set-aside items and SHALL leave the source shown as connected. The text SHALL NOT say or imply that a connection is lost when only a part failed. No error code, class name or provider text SHALL reach a page: every failure code that Brief can record SHALL have its own plain text, and a code without one SHALL read as a general failure. A source of a stopped account SHALL say that it waits for the account, and SHALL NOT tell the user to sign in when a sign-in does not help.

#### Scenario: A part failed
- **WHEN** Outlook Mail holds 5,424 messages and 2 conversations are set aside
- **THEN** its row says that Outlook Mail is connected and that 2 conversations are set aside

#### Scenario: The source did not answer
- **WHEN** a run ends because the provider gave no answer
- **THEN** the row says that the import stopped because the provider did not answer, and that Brief tries again

#### Scenario: A sibling source of a stopped account
- **WHEN** an Apple Account shows "Brief needs an update" because of Apple Notes
- **THEN** Apple Contacts says that it waits for the account, and does not say "sign in again"

#### Scenario: An unknown code
- **WHEN** a run fails with a code that has no text
- **THEN** the row shows a general failure text and no code

#### Scenario: Data that the provider protects
- **WHEN** Apple Notes cannot be read because Advanced Data Protection is on
- **THEN** the row says that the data is protected and that Brief cannot read it, and does not say that Brief waits to retry

### Requirement: A failure shows only while nothing was committed after it
Brief SHALL show a failure of a source on its row only until a later run of that account commits a page or completes. A failure SHALL be recorded in the same way for a run that Connect, Reimport or the start of Brief began as for a scheduled check. A restart of Brief SHALL NOT be necessary to clear a failure. The Content page and the chat notice SHALL follow the same rule.

#### Scenario: A later run goes on
- **WHEN** a run of Gmail fails and the next run commits a page
- **THEN** the Gmail row shows the import state again, with no failure text

#### Scenario: A failure at the start of Brief
- **WHEN** the first run after the start of Brief fails for iMessage and a scheduled check later imports messages
- **THEN** the iMessage row and the chat notice show no failure

### Requirement: File downloads take turns
A file whose download fails for a reason of that file SHALL NOT stop the download of other files. Brief SHALL put such a file behind the other waiting files and SHALL try it again later, with a wait that grows up to 24 hours. Only a failure of the account or of the source SHALL stop a download pass. A row SHALL show the number of files that failed apart from the number that wait.

#### Scenario: One file keeps failing
- **WHEN** the newest waiting WhatsApp file fails at every try and 40 older files wait
- **THEN** the 40 older files download, and the row shows 1 file that needs attention

### Requirement: Every source passes the same proof
Brief SHALL have one acceptance suite that gives each source connector the same 5 faults on fixture data: 1 item of an unexpected form, 1 item that the provider never gives, 1 container that fails, 1 page of an unexpected form, and 1 set-aside item that the provider gives at a later run. A source SHALL be accepted only when, for the first 3 faults, the walk completes, the other items are stored, the failed part is in the set-aside list and the account stays connected; when, for the 4th fault, the account stops and nothing is lost; and when, for the 5th fault, the item is stored and leaves the list. A new source SHALL pass the suite before it ships.

#### Scenario: A new source
- **WHEN** a source is added to Brief
- **THEN** its connector runs in the acceptance suite and passes the 5 faults
