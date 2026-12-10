# inbox-attention Specification

## Purpose

Let users decide which Contacts, Groups and supported message types reach Needs your attention, with durable local rules, understandable inheritance and access to muted items without changing provider state.

## Requirements

### Requirement: Never has one consistent meaning
Every attention choice SHALL be Always, Based on priorities or Never. Brief SHALL first resolve Contact inheritance and applicable per-source message rules, then combine the resulting sender and message settings. Any effective Never SHALL place a candidate in Muted by rule and exclude it from Needs your attention and from For your information, even when another effective setting is Always and even when the message matches a priority. Otherwise the candidate SHALL be featured, and the waiting rule of this capability SHALL put it in Needs your attention or in For your information. Based on priorities alone SHALL NOT put a candidate in Needs your attention, unless the message has a match with an active priority (`inbox-priorities`). Never SHALL NOT delete, archive, mark read, stop acquisition or change a provider mute. There SHALL be no exception for urgent-looking text, Favorites, direct mentions, broadcasts or priority matches after effective settings have resolved.

Conversation settings SHALL first resolve an explicit Brief conversation override, otherwise a verified source mute as Never, otherwise a source/local conversation star as Always, otherwise no additional conversation rule. A source mute wins when star and mute coexist on the same inherited target. Exact-message source/local stars SHALL supply an Always fact for that message only. Sender, conversation, exact-message star and message-type settings SHALL then combine with the same Never veto. Replacing a source mute requires an explicit override on that conversation; changing a Contact does not remove an independent conversation/type veto. Reset follows current acquired facts, never a copied historical default.

#### Scenario: Never sender with an Always mention
- **WHEN** a Contact is effectively Never and an eligible message directly mentions the user under an Always mention rule
- **THEN** the message is in Muted by rule and remains available through its existing Content and Search paths

#### Scenario: Always sender with Never broadcast
- **WHEN** an Always Contact sends a message with a known broadcast fact and the effective broadcast rule is Never
- **THEN** the message is in Muted by rule, rather than Attention or FYI

#### Scenario: Personal override resolves a group default
- **WHEN** a Contact in a Never Group is explicitly set to Always and the message has no applicable Never message setting
- **THEN** its sender setting is Always, and the message reaches Needs your attention while it waits for the user

#### Scenario: Star and mute on one channel
- **WHEN** a Slack channel is both starred and muted with no conversation override
- **THEN** its inherited conversation setting is Never in Prioritized, while Standard keeps its existing membership semantics

#### Scenario: Explicit conversation exception
- **WHEN** the user explicitly sets that channel to Always
- **THEN** the conversation mute default is replaced, while a sender or applicable message-type Never still vetoes the item

#### Scenario: Starred message from an unknown sender
- **WHEN** a held incoming message is source-starred and its unknown sender inherits Never
- **THEN** it stays Muted by rule and the explanation identifies the unknown-sender veto; the star does not approve the name

#### Scenario: Never sender whose message would match a priority
- **WHEN** a Contact is effectively Never and writes about a topic that an active priority names
- **THEN** the message is in Muted by rule, Brief does not ask the model about it, and it is in no priority group

### Requirement: Users can control supported message types across sources
Attention rules SHALL provide Direct messages, Mentions of you, Replies in your threads, Group conversations, Cc on email and Broadcasts (@channel, @here, @everyone; recognized mailing lists). Defaults SHALL be Always for Direct messages and Mentions of you, Based on priorities for Replies and Group conversations, and Never for Cc and Broadcasts. Each type SHALL offer an All sources setting and optional per-source overrides. An explicit source override SHALL replace that type's global setting; reset SHALL restore global inheritance. All sources SHALL retain saved source overrides when the user switches presentation modes. Unsupported combinations SHALL be unavailable and described truthfully. Source overrides SHALL apply to every account of that source; account-specific settings are outside this change.

#### Scenario: A Slack exception
- **WHEN** Broadcasts is Never globally and the user sets Slack Broadcasts to Always
- **THEN** known Slack broadcasts use Always, mail lists keep Never, and resetting Slack restores Never

#### Scenario: Source overrides are retained
- **WHEN** the user switches a message row from Per source to All sources and back
- **THEN** the saved source exceptions remain, and the collapsed row indicates that exceptions exist

#### Scenario: Unsupported source
- **WHEN** the user inspects Mentions of you for Gmail, Apple Mail, iMessage or WhatsApp
- **THEN** the screen states that reliable mention facts are unavailable, does not offer an active override, and does not infer mentions from display text

### Requirement: Message classification uses held source facts
Direct/group classification SHALL use native chat kind or recorded mail recipients and the user's verified addresses. A mail with the user as the sole To recipient SHALL qualify as Direct; a mail with another To recipient alongside the user SHALL qualify as Group; a mail copying the user without addressing them in To SHALL qualify as Cc. Multiple verified self addresses SHALL represent one user, not a group. Brief SHALL evaluate all applicable known Cc, broadcast, mention and reply facts even when they overlap the base direct/group classification, with Never precedence. A message SHALL occur once regardless of how many facts match.

Mentions SHALL initially use Slack's stored direct-self-mention evidence only. Slack broadcasts SHALL use current acquired native broadcast evidence, distinguishing unknown from known zero. Mail broadcasts SHALL require a stored non-empty List-Id header, not a subject, sender name or recipient-count guess. Replies in your threads SHALL require a held earlier outgoing message in the same account and native reply chain for Slack, or a held earlier outgoing message in the same provider mail thread for Gmail/Apple Mail/Outlook Mail (for Outlook Mail, a message in a folder Brief holds, never Deleted Items or Junk Email). Missing ancestry or participation SHALL be unknown, not affirmative. iMessage and WhatsApp SHALL support Direct and Group only in this change; native replies/quotes do not enable the mock's Replies rule. An otherwise eligible message without a recognized type SHALL follow its sender setting without inventing a match.

#### Scenario: Mention and broadcast overlap
- **WHEN** a Slack message carries a direct self mention and a known broadcast, Mentions is Always and Broadcasts is Never
- **THEN** it is muted once and the reason identifies the Never broadcast rule

#### Scenario: An email reply is also copied
- **WHEN** an email is in a thread the user participated in but copies the user only in Cc
- **THEN** both facts are evaluated and a Never Cc rule wins over an Always Replies rule

#### Scenario: Missing broadcast evidence
- **WHEN** a retained Slack record lacks current broadcast evidence
- **THEN** Brief does not treat it as a known broadcast or assert that it is not one, preserves other known eligibility, and reports incomplete attention facts

#### Scenario: A thread without participation
- **WHEN** a thread has replies but no earlier held outgoing participation by the user
- **THEN** Replies in your threads does not match merely because the thread exists or the user follows it

### Requirement: Prioritized candidates can include held Slack messages
The Prioritized candidate set SHALL contain current Standard Inbox members plus already-imported live incoming non-system Slack messages for which the resolved sender or at least one known applicable message setting is Always, plus held incoming non-system messages from the six supported mail/chat sources (Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack) made Always by a resolved conversation setting or an exact-message star. Sender/type Always SHALL NOT by itself expand mail beyond Standard. The candidate expansion SHALL be account-scoped and SHALL precede the Never veto. It SHALL NOT include outgoing messages, profile cards, deleted records, pending-deletion accounts, unimported conversations or records lacking a qualifying known Always choice. Retained accounts SHALL use their last committed facts. Standard Inbox membership SHALL remain unchanged.

#### Scenario: Broadcast in an unstarred channel
- **WHEN** an incoming broadcast is held in an unstarred Slack channel, does not qualify for Standard, and Slack Broadcasts is Always
- **THEN** it appears in Prioritized Attention unless an effective Never veto applies, and it does not appear in Standard

#### Scenario: Sender expansion with a veto
- **WHEN** an Always sender's held Slack channel message lies outside Standard and an applicable message type is Never
- **THEN** the candidate appears in Muted by rule, not Needs your attention

#### Scenario: Based on priorities does not expand Slack
- **WHEN** a held unstarred-channel message does not qualify for Standard and every resolved applicable setting is Based on priorities
- **THEN** it is not added to Prioritized, while remaining readable in Content

#### Scenario: No history import
- **WHEN** the user chooses Always for a source message type but its channel has no imported messages
- **THEN** the rule saves locally without requesting channel history or fabricating Inbox items

#### Scenario: Starred archived email
- **WHEN** a held incoming Gmail message is starred outside Standard Inbox and no effective Never veto applies
- **THEN** that exact message qualifies for Prioritized without promoting unstarred siblings or changing Standard membership

#### Scenario: Outgoing star
- **WHEN** a sent or outgoing message is starred
- **THEN** its star remains readable through Starred but does not make it an incoming Prioritized candidate

#### Scenario: Direct archived mail without a star
- **WHEN** an archived incoming email matches Direct messages Always but has no exact-message star or resolved Always conversation rule
- **THEN** it is not promoted into Prioritized solely by that message type or its sender's Always setting

#### Scenario: Flagged Outlook message in Archive
- **WHEN** a held incoming Outlook Mail message in Archive is flagged in Outlook, is outside Standard Inbox and no effective Never veto applies
- **THEN** that exact message qualifies for Prioritized, while a flagged message in Deleted Items or Junk Email, or the user's own flagged message, does not

### Requirement: Attention results are scoped, bounded and explainable
Prioritized SHALL show Needs your attention expanded by default. It SHALL show waiting conversations grouped by active priority and Always, with the existing Done disclosures inside each group. Below them, show For your information and Muted by rule, in that order. Start both secondary sections collapsed. Each secondary section SHALL have its own scoped count, paged rows and independent disclosure. Use the same classifications as the rules preview. The list SHALL show exact scoped conversation and qualifying-message counts and expose its disclosure state to keyboard and assistive technology users. Filter candidates by effective attention, source, account, date and unread selection before grouping and paging. Each page SHALL contain at most 50 account-scoped conversations. Use priority group, effective sort and stable identity ties for pagination. For a priority row, the preview and opening target SHALL identify the newest qualifying waiting message that matched that group. For Always, use the newest qualifying waiting message. The reader SHALL distinguish conversation history from this target and support promoted Slack records and exact native thread replies. Keep read controls, row actions and a scoped empty state. Context SHALL NOT change the section. The waiting rule SHALL rely only on held direction and order, effective settings, stored matches and Done marks.

Policy, Contact, favorite, membership, source-fact, priority, priority-match and Done mark changes SHALL refresh affected lists/counts even when totals stay equal. A cursor from another scope, section or policy generation SHALL be refused or replaced coherently. A removed selected record SHALL not reappear; mode changes SHALL explain when a record lies outside the selected mode and retain its Content link.

#### Scenario: Sparse attention page
- **WHEN** many muted records sort between attention records
- **THEN** the Attention page still returns up to 50 unique qualifying conversations, with no duplicates or missing groups across stable pages and exact message counts independent of the conversation totals

#### Scenario: Settings change with equal totals
- **WHEN** a rule moves one message into Attention and another out without changing the total
- **THEN** the displayed rows refresh, rather than retaining the previous membership

#### Scenario: Unread composition
- **WHEN** Unread is selected in Prioritized
- **THEN** every section uses the existing local/provider unread rule, and reading an item changes its unread count without a provider write

#### Scenario: Mixed rules within one conversation
- **WHEN** one channel holds two attention messages and three muted candidates
- **THEN** the row counts the two waiting messages and opens a qualifying waiting message, even when the latest message is muted

#### Scenario: Answered and waiting messages in one conversation
- **WHEN** a chat holds ten featured messages that the user answered, none of which matches an active priority, and one newer message that waits
- **THEN** it appears in Needs your attention with a count of one and the other ten messages contribute no rows or counts to this list, and the row in Needs your attention opens the waiting message

#### Scenario: Reading does not clear
- **WHEN** the user opens and reads a waiting conversation and does not reply or select Done
- **THEN** its unread count changes and it stays in Needs your attention

#### Scenario: Collapse Needs your attention
- **WHEN** the user collapses Needs your attention
- **THEN** the attention rows hide and their heading shows the conversation count, and the disclosure reports its collapsed state

#### Scenario: Oldest first inside sections
- **WHEN** the user chooses Oldest first in Prioritized
- **THEN** Needs your attention keeps its group order and lists each group oldest first across pages without duplicates

#### Scenario: Headers stay in view
- **WHEN** Needs your attention holds more rows than the list pane shows
- **THEN** the For your information and Muted by rule headers stay reachable at the bottom edge of the scrolling Inbox pane, in that order. Each header releases into its own section when reached. The last row, group controls and keyboard focus remain reachable above or between the headers

#### Scenario: A priority match arrives
- **WHEN** a stored priority match moves one message from For your information into Needs your attention while Inbox is open
- **THEN** the lists and the counts refresh with no reload by the user

### Requirement: Attention rules follows the mocks using existing app treatments

Priority rules SHALL be the visible name of the existing attention-rule editor and a tab of People. Inbox, People and Settings SHALL link to it. It SHALL have 2 views, People and groups and Message types, on one board of 3 columns (Always, By priority, Never), and a rail with a preview of the last 7 days. The `contact-groups` capability defines the People and groups view. This capability defines the Message types view and the preview. The All contacts tab SHALL show each Contact's effective attention and its source, SHALL offer Manage attention as the entry point to the board, and SHALL NOT add relationship-health sorting or indicators. Group management SHALL stay reachable in People; Groups SHALL not become group chats.

All views SHALL retain current typography, tokens, avatar shapes, row and button treatments, focus behavior and responsive layouts. New composed interactions SHALL use existing primitives wherever possible; any necessary new shared component SHALL be documented in the design system. The screen SHALL show only held records in its preview. It SHALL NOT show invented sample messages, fabricated summaries, unsupported providers, graph/health controls, provider archive/send actions or Today interpretation. FYI classification SHALL remain deferred rather than showing invented outcomes.

The board SHALL show the editable Unknown senders default as a card and SHALL keep Brief-created Contact Groups, imported source-owned Contact Groups and conversation-scoped targets distinct. Every unknown Contact SHALL be reachable for an individual choice through All contacts under Unknown senders and Manage attention, with its source, a personal choice and Reset. Known or unknown status SHALL stay separate from person or service kind and from name suggestions. Imported memberships are read-only; local memberships retain their manage controls. Conversation rules SHALL stay reachable from the Message types view, with origin labels for provider evidence and explicit Same-target Override/Reset controls for supported conversation settings. A missing or unsupported capability SHALL not render a false unmuted value.

#### Scenario: Group exception
- **WHEN** the user stores a personal Never choice for one member of a Group at Always
- **THEN** that person shows under Never in "Chosen for one person", Reset to group restores inheritance, and the Group's count of people handled differently reflects the effective difference

#### Scenario: Earlier entry points
- **WHEN** the user activates Attention settings… in the Inbox People popup or Priority rules in Settings under People and priorities
- **THEN** People opens on the Priority rules tab, and Back returns to the earlier page and position

#### Scenario: Conversation rules stay reachable
- **WHEN** the user opens Message types and opens Conversation rules
- **THEN** the existing conversation targets, origin labels and Override/Reset controls show and work as before

#### Scenario: Compact and keyboard use
- **WHEN** the screen is narrow or the user navigates with a keyboard
- **THEN** selectors remain usable with labels and focus, the columns stack, the rail stacks under the main content, and no horizontal-only control hides an option

### Requirement: Unavailable and incomplete attention state is honest
Saving rules SHALL commit atomically; failures SHALL leave the previous committed value and show an actionable error. Loading/read failures SHALL not display success, a zero count, or an arbitrary default as if it were committed. Attention rule reads SHALL work independently of Search indexing, using locally held source facts; pending Contact projection or unknown classification facts SHALL be disclosed. Source permission denial or disconnection SHALL preserve last committed retained records and freshness/access notices without a provider request. Personal, work and ambiguous contexts SHALL have the same rule semantics.

#### Scenario: Rule save fails
- **WHEN** a database write fails while changing a source override
- **THEN** the old setting remains committed, the page reports the failure, and the Inbox does not claim the new rule was applied

#### Scenario: Reader unavailable
- **WHEN** the reader worker cannot return policy or bucket counts
- **THEN** the view says attention data is unavailable with Retry and preserves any clearly labelled last successful state

#### Scenario: Search is still indexing
- **WHEN** Search indexing is incomplete but committed source records are readable
- **THEN** Prioritized uses those source records without waiting for or claiming complete Search coverage

#### Scenario: Permission denied and retained records
- **WHEN** a source loses access while retained records remain
- **THEN** attention uses committed facts, displays the source's access/freshness limitation, and makes no new source request

### Requirement: Prioritized counts and pages complete while sources change
The Prioritized counts and each section's pages SHALL be read from one consistent snapshot of the committed data, and each result SHALL carry the attention generation (policy revision, Done marks, visible accounts and their committed generations) that snapshot describes. The counts SHALL report Needs your attention, Caught up and Muted by rule. A source check, read-state change, rule save or Done mark that commits while a read is in progress SHALL NOT cause that read to be rejected; the window SHALL show the result it received and SHALL refresh when the change event arrives, as it does for any other change. A cursor minted under one generation SHALL still be refused or replaced coherently under another, as today.

On a profile of tens of thousands of eligible records across the connected accounts, the counts read SHALL complete in under one second at median on the reader process, so that other window reads are not held behind it. The sender's effective setting SHALL be resolved once per distinct Contact within a read, not once per candidate record, and SHALL give the same section for every record as the per-record rule.

#### Scenario: A Slack check lands during the count
- **WHEN** Prioritized is open, its counts are being read, and a scheduled Slack check commits a page and advances its account's generation before the read returns
- **THEN** the counts arrive and are shown with the generation they describe, no "Inbox changed while loading" state appears, and the next change event refreshes them

#### Scenario: Same buckets as the per-record rule
- **WHEN** the counts and pages are read for every visible account on a profile where the same identity is held by two Contacts with different effective settings
- **THEN** every record lands in the same section, with the same reason, as the per-record evaluation gives it, and the Shared sender label is unchanged

#### Scenario: Counts on a large profile
- **WHEN** the counts are read on a profile with tens of thousands of eligible Inbox records and several thousand Contacts
- **THEN** the read completes in under one second at median with the waiting rule applied, and a Content coverage read queued behind it is answered within the same second

#### Scenario: A stale cursor
- **WHEN** a section page is requested with a cursor minted under an earlier generation after the policy was saved or a Done mark changed
- **THEN** the page is refused or replaced coherently from the first page, exactly as before this requirement

#### Scenario: Done during a read
- **WHEN** the user marks a conversation done while the counts are being read
- **THEN** the read returns with the generation it describes and the next change event refreshes the three counts

### Requirement: Outlook Mail Prioritized promotion uses held incoming mail
An Outlook Mail message SHALL qualify for Prioritized through a conversation rule, a conversation star or its message star only when it is held (in a folder Brief holds) and incoming. Outlook Mail's Sent Items and Drafts folders SHALL not be incoming, and neither SHALL a message whose sender is one of the user's verified addresses, wherever it is filed. Prioritized counts, pages and the per-record test SHALL apply the same rule. A conversation held only in folders Brief does not hold SHALL not appear in conversation Rules and SHALL take no conversation rule.

#### Scenario: Flagged in Deleted Items
- **WHEN** a flagged Outlook Mail message is in Deleted Items
- **THEN** it is neither counted nor listed in Prioritized

#### Scenario: Own mail in Archive
- **WHEN** the user's own flagged message sits in Archive
- **THEN** it is not promoted into Prioritized

### Requirement: Needs your attention holds messages that wait for the user
A featured candidate is a Prioritized candidate that no effective Never vetoes. A featured candidate SHALL wait for the user only when it is incoming by the same held source facts that decide candidates, no Done mark of its conversation covers it, and at least one of these 2 paths applies:

- The Always path. At least one of its effective settings is Always: the resolved sender setting, the resolved conversation setting, or an exact-message star. An Always message-type rule can make a held record eligible for consideration. By itself it SHALL NOT make a message wait. In addition, no held sent message of the user is later than it in the same account-scoped native conversation that the list groups by. A sent message is one that the Sent tab of Drafts & Sent lists. A draft is not a sent message.
- The priority path. Priority matching is on and the message has a stored match with an active priority (`inbox-priorities`). On this path a later sent message of the user SHALL NOT stop the wait: the message waits until a Done mark covers it, until the match or the priority's active state goes away, or until an effective Never applies.

Needs your attention SHALL contain the featured candidates that wait. A featured candidate that a Done mark covers and that would wait without that mark SHALL be in no section and SHALL count as done in its group (`inbox-priorities`). For your information SHALL contain every other featured candidate. A featured candidate whose effective settings are all Based on priorities and that has no match with an active priority SHALL be in For your information. A message of the user SHALL NOT wait. Brief SHALL use held records and stored priority match answers only: it SHALL NOT infer a reply from read state, from text or from a draft, and it SHALL NOT make a source request or a model request to decide a section during a read. If the direction of a held message is not known, that message SHALL NOT count as a reply. A change to the held records, to a rule, to a priority, to a stored match or to a Done mark SHALL move a message between the sections on the next read. Brief SHALL store match answers as inputs and SHALL NOT store a copy of the section.

#### Scenario: A reply clears the conversation
- **WHEN** a Favorite on Always wrote the last message of a chat, the message matches no active priority, and the next source check holds the user's later reply in that chat
- **THEN** the conversation leaves Needs your attention, appears in For your information, and its reason says the user replied

#### Scenario: A new message brings it back
- **WHEN** a conversation is in For your information because the user replied, and the same Always sender writes again
- **THEN** the new message waits, and the conversation appears in Needs your attention with a waiting count of one

#### Scenario: A direct message from a known sender
- **WHEN** a Contact that inherits Based on priorities writes to the user directly, Direct messages is Always, no conversation setting or star applies, the message has no active priority match, and the user did not reply
- **THEN** the message appears in For your information. Its explanation distinguishes the direct-message type from the settings that can make it wait

#### Scenario: Based on priorities only
- **WHEN** a Contact that inherits Based on priorities writes in a group conversation, Group conversations is Based on priorities, no conversation rule or star applies, and the message matches no active priority
- **THEN** the message is in For your information, not in Needs your attention, and not in Muted by rule

#### Scenario: An Always sender in a group conversation
- **WHEN** a Favorite on Always writes in a group conversation and the user did not write after it
- **THEN** the message waits, whatever the Group conversations setting is, unless an effective Never applies

#### Scenario: A reply from another device
- **WHEN** the user answers on a phone and Brief did not check the source yet
- **THEN** the message stays in Needs your attention until a check holds the outgoing message, and Brief does not guess

#### Scenario: Never still wins
- **WHEN** a waiting message later gets an effective Never from its sender, its conversation or a message type
- **THEN** it is in Muted by rule only

#### Scenario: A priority match makes a By priority message wait
- **WHEN** a Contact that inherits Based on priorities writes in a group conversation, every other setting is Based on priorities, and the message has a stored match with a priority in Urgent and important
- **THEN** the message waits in Needs your attention

#### Scenario: A reply does not clear a priority row
- **WHEN** a message waits by the priority path and a source check holds the user's later reply in that conversation
- **THEN** the message stays in Needs your attention until the user selects Done

#### Scenario: A match with a priority that is not active
- **WHEN** a By priority message matches only a priority in Neither that has no Today mark
- **THEN** the message is in For your information

#### Scenario: Matching is off
- **WHEN** Priority matching is off and stored matches exist
- **THEN** only the Always path decides, as before this change

#### Scenario: An inherited conversation star
- **WHEN** an unanswered incoming message has a By priority sender, no active match and an effective Always conversation setting inherited from a Slack channel star
- **THEN** it can wait in Always, and the conversation rule remains the reason

#### Scenario: An independent active match
- **WHEN** a direct message qualifies only through its type and later gets a match with an active priority
- **THEN** it leaves For your information and enters its first matching priority on the next refresh

### Requirement: The user can mark a conversation done
Each conversation row in Needs your attention SHALL offer Done for now as a button on the row. Done SHALL record a local mark for that account-scoped native conversation. The mark SHALL cover the messages of the conversation up to the newest message that the row showed when the user selected Done, by held order. Covered messages SHALL NOT wait. A later incoming message SHALL wait by the normal rule, also when it arrived after the row was drawn and before the user selected Done. A message that Brief holds later, but whose held time is not later than the mark, SHALL be covered. Done SHALL NOT change read state, a star, a rule, a priority, a stored match or a Contact, and SHALL NOT make a provider request or a model request. The row SHALL leave Needs your attention, the count of Needs your attention SHALL go down, and the done count of the row's group SHALL go up by 1 (`inbox-priorities`), with no reload by the user. The covered messages that waited SHALL NOT move to For your information. Brief SHALL offer Undo after Done, and Undo SHALL restore the previous mark. The mark SHALL persist across restarts and SHALL stay when the account is disconnected, as a conversation rule does.

A reply that the user sends in Brief in an existing conversation SHALL clear the messages of that conversation that wait by the Always path when the send is confirmed: when a Slack or WhatsApp send is acknowledged, when Messages history shows an iMessage, and when the provider reports mail as sent after the undo window. For mail, Brief SHALL NOT wait for the next source check. A message that waits by the priority path SHALL NOT be cleared by a reply. A forward, a new message, and a send with an uncertain or failed result SHALL NOT clear a conversation.

If the write of a mark fails, the row SHALL stay where it was and Brief SHALL show an error that the user can act on.

#### Scenario: Done without a reply
- **WHEN** the user selects Done for now on a waiting conversation that needs no answer
- **THEN** the row leaves Needs your attention, the waiting count goes down by one, the done count of its group goes up by one, the For your information count is unchanged, its unread state is unchanged, and no provider request is made

#### Scenario: Undo
- **WHEN** the user selects Undo in the notice that follows Done
- **THEN** the conversation returns to Needs your attention with the same waiting count as before, and the done count of its group goes down by one

#### Scenario: A message after Done
- **WHEN** the same sender writes again after the user marked the conversation done
- **THEN** only the new message waits

#### Scenario: A message arrives before the click
- **WHEN** a new message that qualifies arrives after the row was drawn and before the user selects Done
- **THEN** the messages that the row showed are covered, and the new message waits

#### Scenario: A mail reply sent in Brief
- **WHEN** the user replies in Brief's reader to a mail thread that waits by the Always path only, and the provider reports the mail as sent
- **THEN** the conversation moves to For your information before the next source check

#### Scenario: A reply sent in Brief to a priority row
- **WHEN** the user replies in Brief to a conversation whose message waits by the priority path
- **THEN** the conversation stays in Needs your attention

#### Scenario: A forward
- **WHEN** the user forwards a waiting mail to another person
- **THEN** the conversation stays in Needs your attention

#### Scenario: An iMessage part that fails
- **WHEN** Messages accepts a reply but its history does not show it
- **THEN** the conversation stays in Needs your attention

#### Scenario: The mark cannot be saved
- **WHEN** the database write fails
- **THEN** the conversation stays in Needs your attention and Brief reports the failure

### Requirement: Each Prioritized row has quick actions
Each eligible row in Needs your attention SHALL have one always-visible More
control at the end of its first line. Each row in Needs your attention SHALL
also have an always-visible Done for now button on its first line, before the
date. The Done button SHALL have an accessible name that identifies the row.
The date SHALL stay visible with More open. The More trigger SHALL have an
accessible name that identifies the row.
The menu SHALL offer the following actions as applicable, in this order:
1. View Contact, which opens the resolved Contact for the row's sender.
2. The existing Mark as read or Mark as unread action.
3. Mute conversation, which sets an explicit Never rule for this
   conversation only. For unsupported sources the menu SHALL retain the
   existing unavailable reason.

The menu SHALL NOT offer Done for now. The help text of the Done button SHALL
say that the conversation leaves the list and counts as done.
The Brief star SHALL have a separate control beside More.
The More trigger and the Done button SHALL be separate from the row-open
control. Opening or closing the menu SHALL leave selection and read state
unchanged. The menu and the Done button SHALL support pointer and keyboard
activation. Escape SHALL return focus to the trigger when it remains. If an
action removes the row, focus SHALL move to a stable list target.

#### Scenario: Pointer on a row
- **WHEN** the user looks at an eligible waiting row and opens More
- **THEN** the Done for now button shows before the date, View Contact and Mute conversation are available in More, and the date stays visible

#### Scenario: Keyboard
- **WHEN** the user activates the row's More control from the keyboard
- **THEN** the user can reach the eligible actions by keyboard and Escape returns focus to More

#### Scenario: Done from the keyboard
- **WHEN** the user moves focus to the Done for now button of a waiting row and presses Enter
- **THEN** the conversation is marked done and focus moves to a stable list target

#### Scenario: Mute one conversation
- **WHEN** the user selects Mute conversation on a Slack channel row
- **THEN** that conversation has an explicit Never rule, the sender's setting is unchanged, and the sender's other conversations stay where they were

#### Scenario: A row that does not wait
- **WHEN** a candidate is in For your information or Muted by rule
- **THEN** the candidate contributes no waiting row or Done for now button to Prioritized Inbox

### Requirement: The user can change the sender's attention in the sender card
On an Inbox row, the sender's name and the adjacent source mark SHALL be one trigger that opens a sender card. On a row that leads with a person, the trigger SHALL be the leading name. On a channel or group row, the trigger SHALL be the writer's name after the separator. A row that names no sender SHALL have no trigger. The row SHALL show no Why control, no deciding reason and no "wrote last" text.

Opening and closing:
- The card SHALL open when the pointer rests on the trigger, and SHALL stay open while the pointer is on the trigger or on the card and while the user uses its controls.
- Enter, Space and a touch on the trigger SHALL open the card.
- Escape and a press outside the card SHALL close it and return focus to the trigger.
- A change of view, scope or page, and the removal of the trigger, SHALL close the card. A late Contact response SHALL NOT open or fill a card for another row.
- The trigger SHALL be a separate control beside the row's record control, not inside it. Opening the card SHALL NOT select the row, load a message body or mark a record read.
- At most 1 card SHALL be open. The card SHALL stay inside the window, and its content SHALL scroll when the window is too small.

Content:
- The identity area SHALL lead with the displayed Contact. When its profile is available, the avatar, name and identity text SHALL form one profile link, without separate View profile text. Hovering or focusing that link SHALL underline only the name and SHALL show visible keyboard focus. When the profile is unavailable, the identity SHALL have no link. The muted source mark, source name and account, channel or conversation SHALL remain outside the link at the bottom right, with wrapped text. On Drafts & Sent the source details SHALL also name the place of the item. On Starred they SHALL also name where the star is set.
- For exactly 1 resolved Contact with an editable setting, a divider SHALL separate the identity area from an Attention rules area. The heading SHALL say "Attention rules". Reset SHALL sit beside that heading only when this Contact has an explicit override. The area SHALL show Always, By priority and Never in the existing setting control. A choice SHALL create a personal override for that Contact on every source. Reset SHALL restore current inheritance.
- What do these do? SHALL be closed by default. It SHALL open inside the card below the setting with one entry for each choice, its level mark, its name and its effect. Selecting it again SHALL close it.
- The card SHALL NOT show a reason sentence, a provenance line or a group label for the setting.

The card SHALL apply to the Contact whose name the trigger shows. If the trigger's name is not the sender that decides the row's section, if several Contacts hold the sender's identity, or if no Contact is resolved, the card SHALL show available profile links and source details but SHALL offer no editable attention setting. A choice for an unknown Contact SHALL set that Contact's own rule and SHALL NOT approve a suggested name. Brief SHALL NOT infer a Contact or make a provider read for the card.

After a save, the lists and the counts SHALL refresh. If the row stays in its section, the card SHALL stay open with the committed value. If the row moves to another section, the card SHALL close, list focus SHALL return to a usable target, and Brief SHALL show a notice that names the change and offers Undo. While a save is pending the setting SHALL refuse a second choice. A failed save SHALL leave the previous committed value and show an error in the card. Outside Prioritized the same save SHALL apply and no row moves.

#### Scenario: Hover a mail sender
- **WHEN** the pointer rests on "Anna Lindqvist" on a Gmail row from the Work account, and Anna is 1 resolved Contact on Always
- **THEN** the name is underlined, a card opens under the row with a linked Anna Lindqvist identity row without View profile text, then muted "Gmail · Work" at the identity area's bottom right, a divider, Attention rules and the setting with Always selected, the help is closed, the row is not selected, and no message is marked read

#### Scenario: Keyboard and Escape
- **WHEN** the user moves focus to the sender trigger, presses Enter, moves to Never with the keyboard and presses Escape before choosing
- **THEN** the card opens on Enter, each control is reachable in order, Escape closes the card, focus returns to the trigger and no setting changes

#### Scenario: Writer on a channel row
- **WHEN** a Slack row reads "#tds-traveling-band | Patrick Scully" and the user opens the card from "Patrick Scully"
- **THEN** the identity area names Slack, the workspace and the channel, the setting applies to Patrick Scully's Contact, and the channel name itself opens no card

#### Scenario: Never from the card
- **WHEN** the user selects Never for the sender in the card of a waiting row
- **THEN** the Contact has a personal Never override, the sender's messages move to Muted by rule on every source, the card closes, a notice names the change with Undo, and the Contact page shows the same choice

#### Scenario: A choice that keeps the row
- **WHEN** a Favorite on Always wrote to the user directly, Direct messages is Always, and the user selects By priority in the card
- **THEN** the Contact has a personal override, the row stays in Needs your attention, and the card stays open with By priority selected

#### Scenario: What do these do?
- **WHEN** the user selects What do these do? in the card
- **THEN** the card shows one entry each for Always, By priority and Never, with the level mark of each, below the setting, and selecting it again hides them

#### Scenario: Shown name differs from the deciding sender
- **WHEN** a row previews a message from Bea while the message that decides its section is from Carl
- **THEN** the card opened from "Bea" shows the displayed Contact's identity row as a profile link before the source details, and offers no setting

#### Scenario: A shared sender
- **WHEN** two Contacts hold the sender's address
- **THEN** the card shows a separate linked identity row for each resolved holder above the source details, and offers no setting

#### Scenario: An unknown sender
- **WHEN** the user selects Always for an unknown Contact in the card
- **THEN** that Contact's rule is Always, its name stays unapproved, and the name suggestion is unchanged

#### Scenario: Failed save
- **WHEN** the save of a new choice fails
- **THEN** the setting shows the previous committed value, the card shows an error, and the row does not move

#### Scenario: Late response after a move
- **WHEN** the user opens a card, moves to another view before its Contact read returns, and the read then returns
- **THEN** no card opens in the new view

#### Scenario: Card from Drafts & Sent
- **WHEN** the user opens the card on a draft row "To Celtics Game" that is saved in Brief for WhatsApp
- **THEN** the source details name WhatsApp, the WhatsApp account and "Saved in Brief"

#### Scenario: Reset from the card
- **WHEN** the sender has a personal override and the user selects Reset beside Attention rules
- **THEN** the sender inherits its current default again, and the row is in the section that the inherited setting gives

#### Scenario: Open the displayed person's profile
- **WHEN** the user opens the sender card for a Contact with an available profile and activates the identity row
- **THEN** the full avatar, name and identity row opens that Contact's profile, without separate View profile text
- **AND** opening the card or its profile link neither selects the conversation nor marks it read

#### Scenario: Reset appears only for an override
- **WHEN** a Contact inherits Always
- **THEN** the Attention rules heading has no Reset action
- **AND** after an explicit choice commits, Reset appears beside the heading and restores current inheritance when selected

#### Scenario: Narrow identity area
- **WHEN** the account or conversation name is long at a compact window width
- **THEN** the muted source details wrap at the bottom right of the identity area without clipping profile access or attention controls

#### Scenario: Profile link hover and keyboard focus
- **WHEN** the user hovers the avatar or name, or focuses the available profile link by keyboard
- **THEN** only the Contact name gains an underline
- **AND** the link shows visible keyboard focus without placing the source details or attention actions inside it

#### Scenario: Shared holder profiles
- **WHEN** two Contacts hold the displayed sender identity
- **THEN** each resolved holder has a separate profile link for that holder's identity row
- **AND** no holder gets an editable attention control merely because its profile is linked

#### Scenario: Unavailable profile
- **WHEN** the single displayed Contact's profile is unavailable
- **THEN** the card shows the available identity facts without a profile link or View profile text
- **AND** source details, errors and eligible attention controls keep their existing behavior

### Requirement: The People filter popup opens Attention settings
The People filter popup in the Inbox Filters row SHALL hold an action named "Attention settings…" with the tune icon. It SHALL be the Inbox entry point to the Attention rules screen. The action SHALL be pinned at the top of the popup above a rule, and SHALL stay visible while the choices scroll and while the user searches. It is an action, not a filter: it SHALL NOT change the People choice or the Filters count. The Inbox toolbar SHALL NOT hold a separate Attention rules button, and the Prioritized intro line SHALL NOT hold a link. People and Settings SHALL keep their own links.

#### Scenario: Open settings from the People popup
- **WHEN** the Filters row is open on All, the user opens People and activates Attention settings…
- **THEN** the Attention rules screen opens, the People choice and the Filters count do not change, and Back returns to the same Inbox view, page and selected item

#### Scenario: Pinned while searching
- **WHEN** the user types a name in the People popup and the Contacts list scrolls
- **THEN** Attention settings… stays visible at the top of the popup

### Requirement: Message types are managed on the board

Attention rules › Message types SHALL show the 6 supported message types as cards in the column of their All-sources level: Direct messages, Mentions of you, Replies in your threads, Group conversations, Cc on email and Broadcasts. Each column SHALL show the count of types in it. Each card SHALL show a short description that names the sources that support the type.

An open card SHALL list its sources with their levels, SHALL mark a source whose level differs, SHALL offer Move for the All-sources level, and SHALL offer One source to set a different level for one supported source. A source with a different level SHALL also show in a "Chosen for one source" block in the column of that level, with Move and Reset to all sources. A column with no such source SHALL NOT show the block. A source that does not support a type SHALL NOT be offered for it.

The view SHALL show one intro sentence. It SHALL state that Never on a message type mutes that message from any sender. After each saved change the view SHALL say what changed and SHALL offer Undo until the user navigates.

#### Scenario: Types by level
- **WHEN** Direct messages and Mentions of you are Always, Replies in your threads and Group conversations are By priority, and Cc on email and Broadcasts are Never
- **THEN** each column shows 2 cards and the count 2

#### Scenario: One source differs
- **WHEN** Broadcasts is Never for all sources and By priority for Slack
- **THEN** the Broadcasts card is under Never and says that 1 source differs, and "Broadcasts in Slack" is in "Chosen for one source" under By priority

#### Scenario: Reset one source
- **WHEN** the user activates Reset to all sources for Broadcasts in Slack
- **THEN** Slack follows the Broadcasts level again and the row leaves the block

#### Scenario: Move a type
- **WHEN** the user moves Cc on email to By priority
- **THEN** the card is in the By priority column, sources without their own level follow it, and Undo restores Never

#### Scenario: Policy changed elsewhere
- **WHEN** the message policy changed after the view loaded and the user saves a move
- **THEN** Brief reloads the policy and shows the current levels, and no stale value overwrites the newer one

### Requirement: The preview shows the effect of rules on held messages

The Attention rules rail SHALL show a preview of held incoming messages from the last 7 days that are Prioritized candidates. It SHALL show the count of those messages and their counts in Needs your attention, Caught up and Muted by rule. It SHALL show the 3 newest messages with sender, section and one line of text, and a control that shows more in pages of 50. The preview SHALL use the same section rule as Prioritized Inbox. It SHALL read held records only, SHALL NOT start a source read, and SHALL NOT send data off the device.

After a saved change on the board, the preview SHALL update. Each message whose section changed SHALL show first, with its earlier section. The board's change notice SHALL state how many messages from the window changed section. When more messages are in the window than the preview compares, the notice SHALL say that the count is a minimum.

The preview SHALL load after the board and SHALL NOT block it. When the preview cannot be read, the rail SHALL say so with Retry and the board SHALL stay usable. When source coverage is incomplete, the rail SHALL say that the preview can be incomplete.

#### Scenario: Counts and samples
- **WHEN** 12 candidate messages arrived in the last 7 days, 7 in Needs your attention, 1 in Caught up and 4 in Muted by rule
- **THEN** the rail shows 12 messages, the 3 counts, the 3 newest messages and Show all 12

#### Scenario: A change moves messages
- **WHEN** the user stores a personal Never choice for a sender with 2 messages in the window that were in Needs your attention
- **THEN** the counts change by 2, those 2 messages show first under Muted with "Was Attention", and the notice says that 2 messages from this week moved to Muted by rule

#### Scenario: A temporary record changes nothing
- **WHEN** Manage attention shows a temporary record
- **THEN** the preview counts and rows are the same as before

#### Scenario: Undo restores the preview
- **WHEN** the user activates Undo after a move
- **THEN** the counts and sections return to their earlier values and no "Was" mark stays

#### Scenario: Preview unavailable
- **WHEN** the preview read fails
- **THEN** the rail says that the preview is unavailable with Retry, and the board still saves changes

#### Scenario: No messages in the window
- **WHEN** no candidate message arrived in the last 7 days
- **THEN** the rail says that there are no messages from this week and shows no invented sample

### Requirement: The middle level is named By priority

The attention level between Always and Never SHALL have the display name "By priority" on each Brief surface: People, the Contact page, Inbox, Settings, and the text that Brief gives to Ask and MCP clients. "Based on priorities" in another requirement SHALL mean this same level. The stored value, the legacy level codes and the API values SHALL NOT change. The name SHALL NOT decide the level's effect on a message: the waiting rule of this capability and `inbox-priorities` define that effect. The help text for this level in the sender card SHALL say that a message waits when another rule is on Always or when it matches one of the user's active priorities, and that other messages go to For your information.

#### Scenario: One name on all surfaces
- **WHEN** a Contact inherits the middle level
- **THEN** the board column, the All contacts row, the Contact page control and the Inbox sender card all say By priority

#### Scenario: Upgrade
- **WHEN** a profile with Groups and personal choices at the middle level opens after this change
- **THEN** each one keeps its level and shows the name By priority, and no stored value is rewritten

#### Scenario: Help text
- **WHEN** the user opens What do these do? in the sender card
- **THEN** the entry for By priority names the user's priorities and For your information

### Requirement: The second section is named For your information
The classification between Needs your attention and Muted by rule in the Attention rules preview SHALL have the display name "For your information" on each Brief surface: Inbox, the Attention rules preview, notices and help text. "Caught up" in another requirement of any capability SHALL mean this same section. The stored and API value of the section SHALL NOT change. The rename itself SHALL NOT move a message between sections.

#### Scenario: One name on all surfaces
- **WHEN** the user opens Prioritized Inbox and the Attention rules preview
- **THEN** both surfaces name the section For your information

#### Scenario: Upgrade
- **WHEN** a profile opens after this change with Priority matching off
- **THEN** the preview and Inbox both apply the current waiting rule, including the exclusion of type-only messages from Always

### Requirement: Prioritized headings show their section pagination

Needs your attention, For your information and Muted by rule SHALL use the same regular beige background in each theme. Expanded and collapsed headers SHALL keep that background. Hovering a section header or subheading SHALL preserve its text and background colors in both themes. The chevron and accessible disclosure state SHALL indicate whether the section is open. Priority groups and Always SHALL retain their own header fills.

An open secondary section or waiting group SHALL show its current range and available page controls at the end of its heading. The disclosure control and the page controls SHALL be independently operable. A closed section SHALL show its conversation count.

#### Scenario: Page from the section heading

- **WHEN** the user activates Next page in a waiting group
- **THEN** that group changes page and its heading shows the new range
- **AND** the list keeps its priority group order

#### Scenario: Open a closed section

- **WHEN** the user opens a section whose page has not loaded
- **THEN** the count remains available until Brief has a page range to show
- **AND** the existing loading, unavailable and stale page states remain reachable

#### Scenario: A section fits on one page

- **WHEN** the open section has one page of conversations
- **THEN** its heading shows the range with no unnecessary page buttons
