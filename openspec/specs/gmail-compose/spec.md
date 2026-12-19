# Gmail Compose Specification

## Purpose

Lets the user reply to, forward and write Gmail messages from Brief, and edit
their Gmail drafts, with every word held as a Gmail draft until it is sent; Brief writes nothing
else to Gmail.

## Requirements

### Requirement: Sending needs the account's compose grant
A Gmail account SHALL be allowed to send only while its stored Google credential
holds the `gmail.compose` grant. Reply, Reply all, Forward, New message and
Edit draft on an account without it SHALL open a dialog that names the account,
says that sending needs Google's permission, and offers one primary action that
runs the Google consent for that account (as google-accounts "Adding a scope"
defines). After a consent that grants it, the requested composer SHALL open.
After a consent that withholds it, or a cancelled one, the dialog SHALL say
sending is not allowed for that account and nothing SHALL be written. Reading,
importing and checking that account SHALL continue throughout.

#### Scenario: Account connected before this change
- **WHEN** `me@gmail.com` was connected with read-only Gmail and the user chooses Reply on one of its messages
- **THEN** the dialog names `me@gmail.com`, and after the user grants compose on Google's screen the reply composer opens and `me@gmail.com` keeps its records, identities and checkpoints

#### Scenario: Compose unticked on Google's screen
- **WHEN** the user unticks the compose permission during that consent
- **THEN** the dialog says sending is not allowed for `me@gmail.com`, no composer opens, no Gmail draft is created, and the Gmail import continues

### Requirement: Gmail writes stay inside the draft boundary
Brief SHALL write to Gmail only for these purposes:
- to create, update, delete and send a draft the user is writing, and to read a
  draft for that purpose;
- to add or remove the STARRED label on one exact message after the user's own
  Star, Unstar or Retry under message-stars.

It SHALL write to no other source through this path; other providers SHALL use
their separate email-compose adapters, and this Gmail path SHALL have no
authority over them. Gmail acquisition SHALL keep its read-only, no-send
restrictions. The draft write path and the star
write path SHALL be separate from acquisition and from each other:
- the draft path SHALL be unable to run any helper command other than those
  draft commands;
- the star path SHALL be unable to run any helper command other than
  `gmail.messages.modify`, with exactly one of `--add STARRED` or
  `--remove STARRED` and no other label;
- the compose path's one read outside the drafts, the send check's read of
  the message an accepted send returned, SHALL run only `gmail.raw` with
  `--format metadata` under `--readonly --gmail-no-send`, on its own
  exact-command list, and SHALL NOT add a command to the draft path's
  allowlist.

General rules:
- Message text SHALL NOT appear in any process's command-line arguments, and
  the access token SHALL travel only in the helper's environment.
- Diagnostics SHALL carry a fixed failure code and its origin, never
  recipients, subject, body or attachment names.
- Ask and the Brief MCP server SHALL have no tool that drafts, saves, sends or
  stars, and a model's answer SHALL NOT open, fill or send a composer or change
  a star.
- Every write SHALL start from a user action in a composer, Edit draft,
  Discard, or a message's Star, Unstar or Retry. None SHALL be scheduled or
  retried without the user except the draft save that follows the user's own
  typing and the single follow-up star write for the user's newest choice.

The common email-compose requirements SHALL govern Gmail composition, private Markdown preparation, formatted provider drafts, conflicts, attachments and durable send outcomes. Gmail SHALL retain its existing compose grant, exact draft-command allowlist and acquisition hold. A missing draft alone SHALL no longer establish successful sending.

#### Scenario: Process listing while saving
- **WHEN** another process of the same user lists command lines while a draft is being saved or a star is written
- **THEN** no listed argument contains the message body or the access token

#### Scenario: Ask cannot send
- **WHEN** the user asks Ask to "reply to Ana and say yes"
- **THEN** Ask can answer with suggested text, but no draft is created and nothing is sent

#### Scenario: Star writer cannot change other labels
- **WHEN** the star path is asked to add any label other than STARRED, or to run any other gog command
- **THEN** it refuses before spawning the helper and no Gmail request is made

#### Scenario: Send check reads one message only
- **WHEN** the send check reads the message that an accepted send returned
- **THEN** the helper runs `gmail raw <id> --format metadata` with `--readonly --gmail-no-send` and `--enable-commands-exact=gmail.raw`, and the draft path's allowlist is unchanged

#### Scenario: Gmail uses shared formatted drafts
- **WHEN** the user writes formatted mail or reopens a rich Gmail draft
- **THEN** the shared editor and private preparation apply, Gmail receives formatted email through gog, and neither the read client nor the command allowlist is broadened

### Requirement: Gmail write failures are reported and bounded
Gmail write failures SHALL be shown in the composer with what failed and how to
recover, and SHALL NOT be reported as success.

- An expired access token SHALL be refreshed before dispatch when possible. A safe read or proven idempotent operation SHALL refresh once; a send or uncertain create SHALL NOT be repeated automatically after dispatch.
- A refresh credential rejected as revoked or expired SHALL follow
  google-accounts "Per-account revocation", and the composer SHALL keep its
  text and say the account needs reconnecting.
- A refusal for a missing permission SHALL open the compose-grant dialog.
- Gmail's rate limit SHALL make a draft save wait and retry at most three times,
  with growing delays; a rate-limited send SHALL say Gmail is busy and offer
  Send again, without retrying on its own.
- A missing or failing helper SHALL be reported as sending unavailable, with the
  draft text kept.

#### Scenario: Token expired mid-session
- **WHEN** the access token expired while the composer was open and the user sends
- **THEN** Brief refreshes the token once and the send proceeds

#### Scenario: Gmail busy at send
- **WHEN** Gmail rate-limits the send request
- **THEN** the composer says Gmail is busy, the refusal is reported without an automatic retry, and Send again is offered only after evidence establishes that dispatch did not happen; otherwise the outcome stays unknown

### Requirement: Compose takes precedence over acquisition
While an account has a live compose session that was opened, saved or sent in
the last 10 minutes, or that has a save or send in flight, Brief SHALL
start no new Gmail API call for that account's acquisition, so the account's
draft saves and sends get Gmail's quota first. Calls already running SHALL
finish. Acquisition SHALL resume as soon as that stops being true, and SHALL
resume within 60 seconds by itself if the hold is no longer renewed. Other
accounts' acquisition SHALL NOT be held: a Gmail run that meets the hold SHALL
end at once without an error, keeping the progress it committed, so the sources
queued behind it run; no Gmail run SHALL start for a held account; and the
account's run SHALL start again when the hold ends, from where it stopped.
The compose path's own reads, the draft read and the send check's read of an
accepted Sent message, SHALL NOT be held.

#### Scenario: Another account's sync during a compose
- **WHEN** the user composes from Google account A while A's first import is running
- **THEN** A's import stops without an error, and Google account B's Gmail checks and every account's Calendar, Contacts and Drive checks keep running

#### Scenario: Reply during the first import
- **WHEN** an account's first Gmail import is running and the user opens Reply on one of its messages, writes and sends
- **THEN** the import starts no new Gmail call for that account while the composer is in use, and the save and the send are not refused as busy because of the import

#### Scenario: Send check during a hold
- **WHEN** a composer holds the account's acquisition and a send check reads the accepted Sent message
- **THEN** the read runs at once and the account's acquisition stays held

#### Scenario: The composer closes
- **WHEN** the account's last compose session is sent, discarded or closed
- **THEN** that account's import resumes at once

#### Scenario: A composer left open
- **WHEN** a composer stays open with no open, save or send for 10 minutes
- **THEN** the account's import resumes, and the next save holds it again

#### Scenario: Main stops renewing
- **WHEN** main stops renewing a hold
- **THEN** the backfill worker resumes the account's import within 60 seconds

### Requirement: Fixture mode never reaches Gmail
Under the Gmail development fixture, every draft and send operation SHALL be
answered by the fixture and SHALL NOT reach Google. A sent fixture draft SHALL
appear as a SENT message at the fixture's next Gmail check. A fixture variant
SHALL sign in without the compose grant, so the compose-grant dialog can be
exercised.

#### Scenario: Fixture send
- **WHEN** Brief runs with the Gmail fixture and the user sends a reply
- **THEN** no request leaves the Mac, and after the next check the reply appears in Inbox › Sent and in its thread

### Requirement: A new Gmail draft without files is created

Brief SHALL create a new Gmail draft that has no files with the commands and flags the pinned Gmail helper accepts for draft creation. Brief SHALL NOT pass an attachment-clearing flag when it creates a draft, because a new draft has no attachments to clear. Brief SHALL continue to clear a draft's attachments when it updates a draft whose files the user removed.

For a local draft, Brief SHALL create any required Gmail draft through the account's browser session as soon as the user chooses Send and Brief verifies the saved revision. It SHALL keep any original Gmail draft available and use the saved revision's attachment set.

#### Scenario: New message without a file
- **WHEN** the user writes a new Gmail message with no files and chooses Send
- **THEN** Brief immediately prepares the message in Gmail, sends it and shows the provider's result

#### Scenario: Undo for an edited Gmail copy
- **WHEN** the user edits a copy of a Gmail draft, then chooses Send
- **THEN** Brief starts preparing the saved copy without Undo Send and preserves the original Gmail draft

#### Scenario: Files removed from a saved draft
- **WHEN** the user removes every file from a draft that Gmail already holds and Brief saves it
- **THEN** the Gmail draft has no attachments

#### Scenario: The fixture refuses what the helper refuses
- **WHEN** a test creates a draft through the Gmail fixture with an attachment-clearing flag
- **THEN** the fixture refuses the command as an unknown flag

### Requirement: An unknown draft save leaves a development log line

When a Gmail draft save ends with an unknown outcome, Brief SHALL write one line to the development log with the error's class, its allowlisted code and its first frame inside Brief's build. The line SHALL NOT contain the provider's message text, a recipient, a subject or body text.

#### Scenario: Helper failure during a save
- **WHEN** the Gmail helper fails after Brief started a draft save
- **THEN** the composer shows "Outcome unknown" and the development log has one line that names the error class

#### Scenario: Provider text stays out of the log
- **WHEN** the failed helper printed provider text
- **THEN** the log line does not contain that text
