# Slack Text Sending Specification

## Purpose

Let the user compose formatted text with explicit person mentions and send it to existing Slack conversations, with durable delivery status and recovery that does not silently duplicate messages or lose drafts.

## Requirements

### Requirement: Sending targets an existing account-owned conversation

Brief SHALL send only after the user explicitly activates Send, its send shortcut, Retry send or Send again. The target SHALL be an existing locally held Slack DM, group DM or public/private channel belonging to an active signed-in account. A local catalog conversation need not be selected for background import; sending SHALL NOT change that selection. Main SHALL validate account ownership, current generation, pending retention, conversation identity and any reply target before accepting an attempt and again before network dispatch. A known archived, inaccessible or nonmember target SHALL be refused locally; Slack's current permissions SHALL decide when held facts are stale. Brief SHALL NOT create/open/join a conversation, fall back to a different account, or turn an invalid reply into a top-level post. Context metadata SHALL NOT route or gate sending.

#### Scenario: Existing group DM and unselected channel
- **WHEN** the user sends to a held existing group DM or a held member channel that is not selected for import
- **THEN** exactly that account and conversation are targeted and the import selection is unchanged

#### Scenario: Pending new conversation
- **WHEN** a draft has recipients but no resolved existing conversation
- **THEN** it remains editable locally and no send or remote conversation-creation request occurs

#### Scenario: Permission or lifecycle changes
- **WHEN** an account disconnects, enters deletion, changes generation, or its target becomes known archived or inaccessible before dispatch
- **THEN** dispatch is refused without changing another account and the text remains available under the account's retention choice

### Requirement: Formatting preserves Slack semantics and ordinary text

Slack composition SHALL support bold, italics, strikethrough, inline code, code blocks, block quotes, line breaks and links through formatting controls. The local preview SHALL represent the supported Slack formatting in composers that offer Preview. In New message the composer SHALL show the editable message and use the direct Send action. Literal control characters, pasted Slack control tokens and unselected name text SHALL NOT acquire mention or broadcast meaning. Formatting and preview SHALL load no remote resource, execute no HTML and make no provider request. The draft SHALL preserve composition metadata through saving, relaunch and concurrent revision checks. Sending SHALL refuse whitespace-only messages, unsupported attachment-bearing drafts and a final serialized message longer than 40,000 Unicode code points; it SHALL NOT truncate text or drop files. Existing local draft size limits SHALL continue to apply independently.

#### Scenario: Formatting, code and escaping
- **WHEN** the user formats text, includes literal angle brackets and places mention-like text inside code
- **THEN** the saved draft, any displayed preview and the outgoing payload preserve the supported formatting and literal text without turning code or pasted tokens into notifications

#### Scenario: Oversized or attachment-bearing draft
- **WHEN** the serialized message exceeds 40,000 Unicode code points or the draft contains any staged attachment
- **THEN** sending is refused with a specific explanation and the complete draft and files remain intact

#### Scenario: Send a new Slack message without Preview
- **WHEN** the user presses Send in New message for an eligible existing Slack conversation
- **THEN** Brief saves the current revision and starts one Slack send from that action

### Requirement: Person mentions require explicit account-native selection

Typing an at-sign SHALL offer bounded person suggestions from locally held Slack user identities in the selected account, with keyboard navigation, Enter selection, Escape dismissal and focus restoration. Suggestions SHALL expose names and distinguishing held handles, exclude known deactivated users and bot/app identities, and never infer a Slack identity from a Contact name alone. Selection SHALL retain the native Slack user ID separately from its displayed label. Only explicitly selected, currently valid mention spans outside code SHALL serialize as real person mentions. Editing through a selected span SHALL remove its mention semantics rather than retarget another identity. Main SHALL validate mention ownership and bounds when saving and sending. The picker SHALL not fetch a workspace directory; no match or unavailable local data SHALL be reported honestly. Broadcast and user-group mentions SHALL remain unsupported in this release, including when their native control syntax is pasted.

#### Scenario: Equal names in one workspace
- **WHEN** two held Slack people have the same displayed name and the user selects one
- **THEN** the selected native ID is saved and sent, with no name-based substitution after relaunch

#### Scenario: Foreign or stale mention
- **WHEN** a mention names another account's user, has invalid text bounds, or is known deactivated before sending
- **THEN** Brief refuses the invalid mention and preserves the draft for correction

#### Scenario: Picker keyboard and no results
- **WHEN** a user searches, selects with Arrow/Enter or dismisses with Escape, or the query has no held match
- **THEN** focus and text insertion remain correct, the no-results state is truthful and no provider directory request occurs

#### Scenario: Mention the signed-in person
- **WHEN** the user selects Me in the picker without a separate self Contact card
- **THEN** the authenticated account's exact native user ID is selected and validated, without a remote directory lookup or a name-based substitute

### Requirement: Thread replies preserve the canonical original

A Slack reply SHALL use the held canonical original's timestamp in the exact account and conversation, including when Reply was activated on a reply. The composer SHALL visibly identify the workspace, conversation and reply context. Replies SHALL not broadcast into the channel. Activating Reply, opening the discussion or restoring navigation SHALL only prepare local work; only explicit Send SHALL invoke delivery. A missing, deleted or invalid original SHALL require correction and SHALL never silently become a top-level message.

#### Scenario: Reply to a reply
- **WHEN** the user activates Reply on a held response and sends the prepared message
- **THEN** Slack receives the canonical original's thread identity and no channel-broadcast flag

#### Scenario: Original removed before dispatch
- **WHEN** the original ceases to be a valid held reply target after composition
- **THEN** Brief keeps the text and reports the target unavailable without posting elsewhere

### Requirement: Attempts are durable and revision bound

Before any send request can reach Slack, Brief SHALL durably accept an immutable snapshot containing the account, generation, conversation, canonical reply target, draft identity/revision, composed payload, selected mention identities and unique client message ID. Repeated Send requests for the same revision SHALL return the existing attempt and SHALL NOT dispatch another message. Separate windows SHALL share this rule. Editing while an attempt runs SHALL create only newer local work and SHALL not change the accepted payload. Drafts and attempts SHALL remain outside Content, Search, MCP, Ask evidence and imported Sent until Slack confirms a real message. Display reads SHALL remain on the existing read-only reader lanes.

#### Scenario: Double click and concurrent windows
- **WHEN** two Send requests accept the same draft revision concurrently
- **THEN** one durable attempt exists and at most one dispatch is authorized

#### Scenario: Edits after acceptance
- **WHEN** the user edits the draft while its accepted revision is sending
- **THEN** the network payload remains the accepted snapshot and completion preserves the newer local text

### Requirement: Sending has bounded ownership and honest status

Brief SHALL display Sending, Sent, Not sent or Delivery uncertain from durable state. Waiting for a workspace turn SHALL be identified as waiting within Sending. A send SHALL share per-workspace request ownership with acquisition, with at most one Slack request in flight for that workspace and a separately enforced send pace of at most one dispatch per second across its conversations. The user can cancel before dispatch without delivery; cancellation after dispatch SHALL not promise that Slack cancelled the message. Network operations and worker supervision SHALL have finite deadlines. Restart SHALL NOT automatically dispatch prepared or interrupted attempts; offline failures SHALL remain saved work, never a background-delivery queue.

#### Scenario: Send while acquisition runs
- **WHEN** the user sends during a long Slack import
- **THEN** the window remains responsive, the send waits visibly and obtains a turn at a bounded acquisition boundary without parallel Slack requests or starvation of acquisition

#### Scenario: Restart while waiting
- **WHEN** Brief restarts with an accepted attempt that was never dispatched
- **THEN** it reports Not sent and requires explicit retry instead of sending at boot

#### Scenario: Cancel after dispatch
- **WHEN** the user cancels or quits after the request may have reached Slack
- **THEN** Brief retains the attempt and reports uncertainty unless a durable acknowledgement proves success

### Requirement: Confirmed sends publish one native source message

Slack acknowledgement SHALL be durably retained before the helper reports success. Acknowledgement identity SHALL be verified against the accepted account, conversation and reply target. Confirmed native message data SHALL enter the existing Slack source ingestion and projection rules, preserving provider text, timestamp, sender and ordinary retrieval eligibility. The draft SHALL be cleared only if it still matches the sent revision. Later acquisition SHALL reconcile the same native account/conversation/timestamp identity without duplicating it or replacing a newer edit or deletion with an older acknowledgement. If delivery is confirmed but source publication fails or complete provider data is unavailable, Brief SHALL report Sent with history synchronization pending and retry only local publication or a bounded read; it SHALL NOT resend. Unselected conversations SHALL not gain background history import merely because one confirmed message is published.

#### Scenario: Acknowledged message and later acquisition
- **WHEN** Slack acknowledges a send and ordinary acquisition later returns that message
- **THEN** conversation history and Inbox Sent contain one native outgoing message, and eligible Search/Ask reads follow the existing source rules

#### Scenario: Acknowledgement followed by local write failure
- **WHEN** Slack confirms delivery but Brief cannot publish the source record immediately
- **THEN** the attempt remains Sent with synchronization pending, the receipt survives restart and recovery performs no second send

#### Scenario: Newer draft or source revision
- **WHEN** acknowledgement completion races with newer draft text or a later source edit/deletion
- **THEN** the newer draft and authoritative source revision remain intact

### Requirement: Uncertain delivery never triggers automatic resend

A timeout, process loss, incomplete response, ambiguous server error or interruption after dispatch SHALL be Delivery uncertain unless durable evidence confirms the outcome. Brief SHALL reconcile using the helper's durable receipt or an exact account/conversation/client-message identity found through bounded source reads. Text, displayed names or nearby timestamps SHALL NOT establish delivery. A bounded lookup that finds no match SHALL leave uncertainty intact. Definite validation failures, pre-dispatch cancellation and explicit nonacceptance responses SHALL be Not sent. Unknown error codes SHALL not be assumed safe to retry.

#### Scenario: Slack accepted but reply was lost
- **WHEN** Slack accepts a message and the acknowledgement to Brief is lost
- **THEN** recovery finds a matching durable receipt or exact native client-message identity and marks the same attempt Sent without another post

#### Scenario: Lookup misses the message
- **WHEN** a bounded delivery check finds no exact match
- **THEN** the attempt remains Delivery uncertain, including across restart

#### Scenario: Ambiguous server error
- **WHEN** Slack reports an internal failure that could have followed acceptance
- **THEN** Brief reports Delivery uncertain and does not automatically retry

### Requirement: Retry and resend are explicit different actions

Not sent SHALL offer explicit Retry send after the cause is corrected, retaining the immutable snapshot and stable client message ID and recording the additional dispatch authorization. Delivery uncertain SHALL offer Check delivery and an explicit Send again action that explains it can create a duplicate. Send again SHALL require acknowledgement of that risk and create a linked successor attempt with a new client message ID; it SHALL not rewrite the predecessor's uncertain status. An unresolved attempt SHALL block ordinary Send for that draft, including newer revisions, until the user chooses a recovery action; editing and saving SHALL remain possible. Repeating or replaying any action SHALL not create extra successors or dispatches.

#### Scenario: Rate limit or permission refusal
- **WHEN** Slack definitively rejects a request due to rate limiting or permissions
- **THEN** Brief retains the snapshot, reports the actionable cause and honors any retry-after time before an explicit Retry send can dispatch

#### Scenario: Explicit resend after uncertainty
- **WHEN** the user selects Send again and acknowledges the duplicate risk
- **THEN** one successor attempt is authorized, with its own client message ID and the original uncertain attempt retained

### Requirement: Account cleanup fences delivery and recovery

Disconnect SHALL fence new acceptance and dispatch, cancel waiting work, quiesce in-flight helper operations before deleting their store, and preserve an uncertain outcome when cancellation cannot prove non-delivery. Keep SHALL preserve local drafts, attempt snapshots and mirrored receipts while removing credentials and helper storage under existing release rules. Before Keep removes helper storage, readable durable send receipts SHALL be mirrored into retained local work; a mirroring failure SHALL leave local release pending rather than destroy the last verified evidence. Retained attempts SHALL remain readable without reconnecting or making provider requests. After an explicit same-account reconnect, delivery checks SHALL resume against current access without resending old attempts. Delete SHALL disclose and remove account-owned attempts, mention metadata, snapshots and receipts with existing local Chat cleanup; late callbacks and recovery SHALL never restore deleted work or records. Saved Ask sessions SHALL remain. Keep SHALL retain saved Ask source evidence; Delete from Brief and account Delete SHALL purge the affected source evidence (source-record-lifecycle), while generated questions and answers remain and their citations show Deleted from Brief.

#### Scenario: Keep during an in-flight send
- **WHEN** Keep Disconnect begins after dispatch
- **THEN** the account stops new work, local recovery evidence is retained, and the outcome remains truthful even if the helper store is removed

#### Scenario: Delete followed by late acknowledgement
- **WHEN** account deletion commits before an acknowledgement or delivery check returns
- **THEN** the late result cannot recreate the attempt, draft, source record or account

### Requirement: Sending does not widen automation or credential access

The send and delivery-check surfaces SHALL be available only through Brief's validated trusted-frame IPC and explicit composer recovery actions. The helper SHALL accept only the dedicated bounded payload and reviewed Slack methods, with no arbitrary API method, URL or filesystem selector. Credentials SHALL keep their existing secure-storage/environment custody. Message bodies, mention labels, payloads and credentials SHALL not appear in command arguments, logs, diagnostic errors or status events. Ask and MCP SHALL remain read-only and SHALL not invoke Send; no model, timer, navigation restoration or scheduled acquisition SHALL authorize a post. Shared dev-bundle identity and macOS grants SHALL remain unchanged.

#### Scenario: Forged or automated send
- **WHEN** a foreign frame, malformed payload, arbitrary-method request or model-driven tool tries to send
- **THEN** the request is refused without provider effects or credential disclosure

#### Scenario: Status and diagnostics
- **WHEN** sending, recovery or helper execution fails
- **THEN** statuses and logs expose allowlisted codes and counts without message content or credentials

### Requirement: Slack outcomes never claim recipient delivery and outlive their draft

Sent SHALL mean that Slack acknowledged the post in the accepted conversation. Brief SHALL NOT say or imply that recipients received, saw or read it. An attempt's snapshot, outcome, receipt and Check delivery SHALL remain after its origin draft is discarded or replaced, until the account is deleted, and discarding a draft SHALL never cancel, repeat or rewrite an attempt. Send again SHALL need a held draft revision, which the user can restore from the attempt. A discarded draft SHALL not reappear because its attempt remains.

#### Scenario: Sent wording

- **WHEN** Slack acknowledges a send
- **THEN** the status says Sent, with no delivered, received or read claim

#### Scenario: Discard while uncertain

- **WHEN** the user discards a draft whose attempt is Delivery uncertain
- **THEN** the draft disappears, the attempt keeps Delivery uncertain and Check delivery, Send again is offered only after the user restores the local draft, and no request is sent to Slack

#### Scenario: Keep after discard

- **WHEN** the account is disconnected with Keep after a discarded draft's attempt was acknowledged
- **THEN** the attempt and its mirrored receipt remain readable without reconnecting, and Delete later removes them with the account's other local work only
