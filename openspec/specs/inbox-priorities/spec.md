# inbox-priorities Specification

## Purpose
Let the user write what matters in their own words, and make Prioritized Inbox put the messages that serve those priorities in front of the user, in the order the user ranked them.

## Requirements

### Requirement: Priorities is a page in the left navigation
The left navigation SHALL show Priorities in the place where it showed Today, and the route that opened Today SHALL open the Priorities page. The page SHALL show 4 quadrants in this order: Urgent and important ("Do these."), Important and not urgent ("Build toward these."), Urgent and not important ("Keep off my desk."), Neither ("Someday."). Each quadrant SHALL list its priorities in rank order and SHALL end with a line where the user can write a new priority. The page SHALL work with no priorities, with no LLM API key and with no network.

#### Scenario: First visit
- **WHEN** the user opens Brief on a profile with no priorities
- **THEN** the navigation shows Priorities, the page shows the 4 quadrants with one empty line each, and nothing is sent off the device

#### Scenario: Restart
- **WHEN** the user writes 3 priorities, quits Brief and opens it again
- **THEN** the page shows the same 3 priorities in the same quadrants and order

### Requirement: The user writes priorities as free text
The user SHALL be able to add a priority by typing text in the empty line of a quadrant, to change the text of a priority in place, and to remove a priority with a control on its line. A priority SHALL hold 1 to 200 characters after Brief removes leading and trailing space. Brief SHALL hold at most 20 priorities in total and SHALL refuse the 21st with a message that states the limit. Brief SHALL store priorities in the profile only. A failed save SHALL leave the last saved state on the page and SHALL show an error that the user can act on. There SHALL be one list of priorities for the profile: personal, work and ambiguous contexts SHALL NOT have separate lists.

#### Scenario: Add
- **WHEN** the user types "Define pricing increments" in the empty line of Important and not urgent and presses Enter
- **THEN** the priority shows last in that quadrant, a new empty line shows under it, and the priority is saved

#### Scenario: Edit
- **WHEN** the user changes the text of a priority and leaves the field
- **THEN** the new text is saved and the priority keeps its quadrant, its rank and its Today mark

#### Scenario: Empty text
- **WHEN** the user deletes all the text of a priority and leaves the field
- **THEN** the earlier text comes back and the priority is not removed

#### Scenario: Remove
- **WHEN** the user activates Remove on a priority
- **THEN** the priority leaves the page, its stored match answers are deleted, and the priorities below it move up

#### Scenario: Limit
- **WHEN** 20 priorities exist and the user types a new one
- **THEN** no priority is added and the page says that 20 is the limit

#### Scenario: Save fails
- **WHEN** the database write fails for an edit
- **THEN** the page shows the last saved text and an error, and Inbox uses the last saved priorities

### Requirement: The user moves and ranks priorities
The user SHALL be able to drag a priority to another position in its quadrant and to a position in another quadrant. The same moves SHALL be possible with the keyboard only. The order SHALL be saved when the move ends. A move SHALL NOT change the text, the Today mark or the stored match answers of a priority, and SHALL NOT cause a request to the model.

#### Scenario: Rank inside a quadrant
- **WHEN** the user drags the third priority of Urgent and important above the first
- **THEN** it shows first, the other two move down, and the order is the same after a restart

#### Scenario: Move to another quadrant
- **WHEN** the user drags a priority from Neither to the second position of Important and not urgent
- **THEN** it shows there, both quadrants keep a gap-free order, and no request goes to the model

#### Scenario: Keyboard
- **WHEN** the user moves focus to a priority and uses the keyboard move controls
- **THEN** the priority can go up, down and to each other quadrant, and assistive technology hears its new position

### Requirement: The user marks priorities for today
Each priority SHALL have a Today mark that the user can set and clear on its line. The page SHALL offer Clear today's focus, which SHALL clear every Today mark and nothing else. A Today mark SHALL stay until the user clears it, uses Clear today's focus, or selects Reset in the new-day prompt. Setting or clearing a mark SHALL NOT cause a request to the model.

#### Scenario: Mark
- **WHEN** the user sets the Today mark on a priority in Urgent and not important
- **THEN** the mark shows as set, it is saved, and Prioritized Inbox treats that priority as active on its next read

#### Scenario: Clear today's focus
- **WHEN** 4 priorities have a Today mark and the user activates Clear today's focus
- **THEN** no priority has a mark, and texts, quadrants, ranks and done counts are unchanged

### Requirement: A new day asks to keep or reset
On the first visit to the Priorities page on a local civil day, when a Today mark or a done count greater than 0 exists from an earlier day, the page SHALL show a prompt with Keep and Reset. Keep SHALL change nothing and SHALL hide the prompt for that day. Reset SHALL clear every Today mark and SHALL set every done count to 0. Neither choice SHALL change a priority's text, quadrant or rank. If the user leaves the page with no choice, Brief SHALL keep the marks and counts and SHALL show the prompt on the next visit. Brief SHALL NOT clear marks or counts by itself.

#### Scenario: Keep
- **WHEN** the user set 2 Today marks yesterday, opens Priorities today and selects Keep
- **THEN** the 2 marks stay, the done counts stay, and the prompt does not show again today

#### Scenario: Reset
- **WHEN** the user selects Reset in the prompt
- **THEN** no priority has a Today mark, each done-items toggle in Inbox is gone until a new conversation is done, and the conversations that were done before stay out of Needs your attention

#### Scenario: Nothing to ask
- **WHEN** no Today mark is set and every done count is 0 on the first visit of a day
- **THEN** no prompt shows

#### Scenario: Inbox before the answer
- **WHEN** the user opens Inbox on a new day and did not visit Priorities yet
- **THEN** Inbox uses yesterday's marks and counts as they are

### Requirement: Brief matches messages to priorities
Brief SHALL select eligible incoming targets across the existing 14 local calendar dates. When the selected vendor offers a Shortlist model (OpenRouter), Brief SHALL rank the targets independently for each active priority and use each target's best rank across active priorities to assign it to ranks 1–40 or 41–80. When the selected vendor offers no Shortlist model (Claude, OpenAI, LLM API and Ollama), Brief SHALL order the targets unread first, then newest first, and SHALL assign positions 1–40 and 41–80 in that order for all active priorities. Account visibility, effective Never, deletion and authorized history rules apply before outbound work and commit. Brief SHALL keep sanitized ranking and classification inputs within the approved evidence for each target. It SHALL dispatch the first wave before the second and publish each completed match while other work is pending. It SHALL classify only the union of these two waves. The model threshold is 0.50 inclusive.

A selected target SHALL be eligible for new matches under any active priority. A complete negative SHALL replace a previous positive only when that pair is within the 80 selected for this run. An omitted, refused, failed or obsolete decision SHALL preserve stored answers. A complete structured response SHALL identify all evaluated targets and all positive pairs. Removal of a target or priority, a priority text edit, or loss of consent or evidence SHALL retain their existing invalidation behavior.

#### Scenario: Cross-priority selection
- **WHEN** OpenRouter is the vendor and a message ranks 12th for one priority and 95th for another
- **THEN** a positive for either priority can add a match
- **AND** a negative for the second priority preserves a confirmed match for that priority

#### Scenario: Wave boundaries
- **WHEN** best ranks are 40, 41, 80 and 81
- **THEN** the first target belongs to the first wave, the next two belong to the second wave, and the fourth receives no new target check

#### Scenario: One stage without a shortlist
- **WHEN** OpenAI is the vendor and 120 eligible messages exist, 30 of them unread
- **THEN** Brief sends no ranking request, the first wave holds the 30 unread messages and the 10 newest read messages, the second wave holds the next 40 newest read messages, and the 40 oldest messages receive no new target check

#### Scenario: A new message
- **WHEN** a By priority sender writes about a venue deposit, the priority "Decide my birthday party plans" is in Urgent and important, and the model answers 0.8 for it
- **THEN** the match is stored and the message waits in Needs your attention under that priority, with no action by the user

#### Scenario: Below the threshold
- **WHEN** the model answers 0.4 for every priority
- **THEN** no match is stored as a match, and the message is where `inbox-attention` puts a message without a match

#### Scenario: A text edit
- **WHEN** the user changes "Define pricing" to "Define pricing increments for the Pro tier"
- **THEN** the stored answers of that priority are discarded, Brief rebuilds and checks the two waves, and the answers of the other priorities stay

#### Scenario: A move needs no request
- **WHEN** a priority moves within the active set and only its display order changes
- **THEN** the existing results use the new order without new provider work

#### Scenario: A move activates a priority
- **WHEN** the user moves a priority from Neither to Urgent and important
- **THEN** its stored matches make their messages wait on the next Inbox read, and Brief rebuilds the selection for the changed active set

#### Scenario: Several matches
- **WHEN** one message has answers of 0.7 and 0.6 for two priorities
- **THEN** both matches are stored

#### Scenario: Out of the window
- **WHEN** a featured incoming message is 45 days old and has no stored answer
- **THEN** Brief does not ask about it and it has no match

#### Scenario: A match that grows old
- **WHEN** a message matched a priority 40 days ago, the user did not mark it done and did not change the priority's text
- **THEN** the stored match still qualifies when the selected display range includes the message

#### Scenario: An edit and an old match
- **WHEN** the user changes the text of a priority that a 40-day-old message matched
- **THEN** that match ends, and Brief does not ask about the old message again

#### Scenario: First result while the next decision is pending

- **WHEN** the first eligible message matches and the provider delays the second decision
- **THEN** Brief commits the first answer and refreshes Inbox without waiting for the second answer or the rest of the batch

#### Scenario: Matcher and display windows

- **WHEN** the user selects Last 30 days and a message from 14 local calendar days ago has no stored answer
- **THEN** the date selection alone makes no model request for that message
- **AND** the matcher counts, orders and checks eligibility using the same 14 dates

#### Scenario: Oldest eligible local date

- **WHEN** two otherwise eligible unanswered messages arrived at local midnight 13 dates ago and immediately before that midnight
- **THEN** only the message at midnight falls inside the default Prioritized list and the matching window, including across a daylight-saving transition

### Requirement: Matching stays inside the provider's limits and reports its state
Brief SHALL keep its matching requests and its Ask requests together inside the selected vendor's request limit when the vendor has a known limit, and SHALL wait when the vendor tells it to wait. For LLM API, the known limit is the account's limit for llmapi.ai. Matching SHALL leave part of that limit free for Ask and SHALL take no new work while an Ask answer is in progress on the same vendor; this includes Ollama, which has no known limit. Matching SHALL NOT delay, block or fail an Inbox read, a source check or an Ask answer. While ranking is in progress on OpenRouter, Priorities and Prioritized Inbox SHALL report ranking status. While classification is in progress, they SHALL report completed and total selected messages. On a vendor without a Shortlist model, the ranking status SHALL NOT appear. Inbox SHALL use the answers that exist. A message with no answer SHALL NOT be a match.

When the vendor refuses the key, Brief SHALL stop matching, SHALL say on the Priorities page and in Settings that the vendor refused the key, and SHALL start again when the user saves a key, changes the vendor or changes the switch. When a request fails for another reason (no network, Ollama not running, a vendor error, an answer Brief cannot read, or a refusal of one question), Brief SHALL try that message again later, SHALL NOT lose the other answers, and SHALL say on the Priorities page that matching is paused while it cannot reach the vendor. Brief SHALL NOT show a match that the model did not give.

#### Scenario: A long edit run
- **WHEN** the user edits a priority on OpenRouter and the eligible corpus fits the Shortlist model's supported limits
- **THEN** the page shows the progress, the first wave has dispatch priority, Inbox re-sorts as answers arrive, and other reads stay responsive

#### Scenario: No ranking status without a shortlist
- **WHEN** the user edits a priority on Claude
- **THEN** the page goes straight to the matching progress with completed and total selected messages, and never shows a ranking status

#### Scenario: Ask during a run
- **WHEN** the user sends an Ask question on LLM API while a matching run on LLM API is in progress
- **THEN** the Ask requests go out at once, the answer does not fail because of the request limit, and matching continues after the answer

#### Scenario: Ask during a local run
- **WHEN** the user sends an Ask question on Ollama while matching on Ollama is in progress
- **THEN** matching takes no new work until the answer ends, and continues after it

#### Scenario: Rate limited
- **WHEN** the vendor answers that the limit is reached
- **THEN** Brief waits for the time the vendor gives and continues, and no answer is lost or duplicated

#### Scenario: Key refused
- **WHEN** OpenAI refuses the key
- **THEN** matching stops, the page and Settings say that OpenAI refused the key, stored answers stay in use, and no other vendor receives the text

#### Scenario: A question is refused
- **WHEN** OpenAI answers one priority's question with a refusal and the others with probabilities
- **THEN** Brief stores the other answers, stores nothing for the refused priority, and asks about it again in a later run

#### Scenario: Offline
- **WHEN** the network is unavailable while new messages are held from a local source
- **THEN** those messages have no match, the page says that matching is paused, and they are matched when the network returns

#### Scenario: Ollama stops during a run
- **WHEN** Ollama stops answering while matching runs on Ollama
- **THEN** the page says that matching is paused, stored answers stay, and the missing decisions resume when Ollama answers again

#### Scenario: Quit during a run
- **WHEN** the user quits Brief while messages still wait for an answer
- **THEN** Brief retains stored answers and verified rankings, rebuilds the selection from currently eligible messages, and resumes the missing decisions on the next start

#### Scenario: Return while the matcher runs

- **WHEN** the user returns from Priorities while the matcher has checked 3 of 12 messages
- **THEN** Prioritized Inbox shows the current progress and available local rows as each read completes
- **AND** later progress and matches appear in place without resetting the run or reloading Inbox

#### Scenario: No matches yet

- **WHEN** matching is in progress and no active priority has a stored match
- **THEN** the view shows current progress and the Always heading and count when eligible conversations exist. Its rows appear immediately

#### Scenario: Paused or complete

- **WHEN** a run pauses or its key is refused
- **THEN** Inbox shows the corresponding matcher state and keeps its available rows readable
- **WHEN** the matcher becomes idle
- **THEN** the progress line clears

### Requirement: Needs your attention is grouped by priority
While Priority matching is on and at least one priority is active, Needs your attention SHALL list its conversations in groups. A priority is active when it is in Urgent and important, when it is in Important and not urgent, or when it has a Today mark. The groups SHALL show in this order: active priorities with a Today mark, by quadrant and then by rank; then the other priorities of Urgent and important by rank; then the other priorities of Important and not urgent by rank; then one group named Always for the waiting conversations that match no active priority. A conversation whose waiting messages match several active priorities SHALL show once, in the first of those groups. Inside a group the Inbox Sort choice SHALL order the conversations.

Priority and Always subheadings SHALL use a light gray fill and show their conversations immediately. They SHALL remain static and preserve their text and background colors on hover. Each group SHALL have a subheader that shows the text of the priority on one line. The subheader of a priority with a Today mark SHALL start with "Today:". A group with no waiting conversation and a done count of 0 SHALL NOT show. Paging SHALL keep the group order with no duplicate and no missing conversation across pages. When matching is off or no priority is active, Needs your attention SHALL show no priority subheader and SHALL list its conversations as `inbox-attention` defines. In that state the Always subheader SHALL show when it has a waiting conversation or a done count greater than zero.

#### Scenario: Group order
- **WHEN** "Hire a platform lead" is in Important and not urgent with a Today mark, "Ship the release" is first in Urgent and important with no mark, and both have waiting conversations
- **THEN** the group "Today: Hire a platform lead" shows above the group "Ship the release", and the Always group shows last

#### Scenario: A priority that is not active
- **WHEN** a message matches only a priority in Urgent and not important that has no Today mark
- **THEN** the message does not wait because of that match and no group shows for that priority

#### Scenario: A Today mark activates it
- **WHEN** the user sets the Today mark on that priority
- **THEN** its matching incoming messages wait under "Today:" and its text on the next Inbox read

#### Scenario: Two active priorities
- **WHEN** a conversation's waiting message matches the first and the third active priority
- **THEN** the conversation shows once, under the first

#### Scenario: Oldest first
- **WHEN** the user chooses Oldest first
- **THEN** the groups keep their order and each group lists its conversations oldest first

#### Scenario: A page boundary inside a group
- **WHEN** a group holds more conversations than one page
- **THEN** the next page continues that group with no repeated subheader text for a different group and no conversation shown twice

#### Scenario: Always follows the last priority

- **WHEN** conversations qualify only through Always and others match an active priority
- **THEN** the Always heading follows the active priority headings. Its waiting rows appear immediately
- **AND** a conversation that was in Always moves to its first matching group when a qualifying answer arrives

#### Scenario: Static group headings
- **WHEN** the user opens Prioritized Inbox
- **THEN** each matching priority followed by Always shows its rows under a static heading with its unread conversation count
- **AND** when the group has done conversations, pointer hover or keyboard focus replaces that count with its Done action without changing the heading colors

#### Scenario: Independent paging
- **WHEN** the user pages a group or receives a matching update
- **THEN** each other group keeps its page, and returning from the reader restores the prior position

### Requirement: Each group counts its done conversations
Each group in Needs your attention SHALL show a "Show done items (N)" button at the right of its subheader when N is greater than 0. N SHALL be the number of conversations of that group that a Done mark removed from the group since the last reset. A conversation SHALL count once, in the first group among its done messages. The count and the done list SHALL follow the same source, account and All/Unread selection as the section. A conversation with a newer waiting message and older done messages SHALL show in the waiting rows and in the done list. Activating the button SHALL show those done conversations directly below its subheader, before any waiting rows, and label the button "Hide done items (N)". Activating it again SHALL hide those rows and restore "Show done items (N)". The section heading SHALL align its chevron at the start of the band when its pager is present. Each shown done conversation SHALL offer a control that takes back its last Done and returns the messages of that Done to the waiting rows. Messages that an earlier Done of the same conversation covered SHALL stay done. The Always group SHALL count its done conversations in the same way. Reset in the new-day prompt SHALL set every count to 0. After a reset, the conversations that were done before SHALL stay out of Needs your attention and out of the done lists, and SHALL stay readable in Standard Inbox, Content and Search.

#### Scenario: Count goes up
- **WHEN** the user selects Done on a conversation in the group "Define pricing increments" that showed no done button
- **THEN** the row leaves the group and the subheader shows "Show done items (1)"

#### Scenario: Show and undo
- **WHEN** the user activates "Show done items (3)" and then removes the Done mark of one shown conversation
- **THEN** the 3 done conversations show immediately below the subheader, the chosen one returns to the waiting rows, and the button reads "Hide done items (2)"

#### Scenario: Done twice, undone once
- **WHEN** the user marked a conversation done last week, marked it done again today after a new message, and takes back the Done from the done list
- **THEN** only today's message waits again, and last week's messages stay done

#### Scenario: Only done conversations left
- **WHEN** every conversation of a group is done and the count is 2
- **THEN** the subheader still shows with "Show done items (2)" and no waiting row

#### Scenario: After a reset
- **WHEN** the user selects Reset in the new-day prompt
- **THEN** no group shows a done button, and a conversation done after the reset makes its group show "Show done items (1)"

### Requirement: The sender card lists the matching priorities
While Priority matching is on, the sender card of an Inbox row (`inbox-attention`) SHALL show "Matched priority" for one match or "Matched priorities" for multiple matches and list each priority that the row's target message matches, one per line, in the group order. A priority with a Today mark SHALL start with "Today:". The list SHALL include a matching priority that is not active. The label and list SHALL follow the setting when it exists. They SHALL also appear for a shared sender with matches but no editable setting. When the message matches no priority, or matching is off, the card SHALL show neither label nor list. The list SHALL NOT offer a control and SHALL NOT change what the setting control does.

#### Scenario: Two matches
- **WHEN** the user opens the sender card of a row whose message matches a priority with a Today mark and a priority in Important and not urgent
- **THEN** the card shows the Matched priorities label and 2 text lines, the first starts with "Today:", and the setting control works as before

#### Scenario: No match
- **WHEN** the row's message matches no priority
- **THEN** the card shows no Matched priority label or list

#### Scenario: Shared sender with matches
- **WHEN** the row's sender identity belongs to 2 Contacts and the target message matches an active priority
- **THEN** the card shows both profile links and the Matched priority label with its text
- **AND** it offers no editable attention setting

### Requirement: Control Slack history for priority matching

Brief SHALL offer optional Slack history and a dependent option to include the user's sent replies. On a fresh profile, both SHALL start on. On the first start after an upgrade from preferences version 23 or older, both SHALL be set on once (owner decision, 2026-12-12). After that, a choice the user makes SHALL persist. A profile whose preferences file is missing or cannot be read SHALL keep its stored choices. Settings SHALL identify the selected vendor and the scope of history.

#### Scenario: A new profile
- **WHEN** a new user opens AI provider settings for the first time
- **THEN** both history choices are on and Settings explains the vendor, message scope, count and time window

#### Scenario: An upgraded profile
- **WHEN** a user who left both history choices off upgrades from preferences version 23
- **THEN** both choices are on after the first start

#### Scenario: A choice after the upgrade
- **WHEN** the user turns both history choices off after the upgrade and Brief starts again
- **THEN** both choices stay off

### Requirement: Select earlier Slack messages for a target

For each eligible incoming target, Brief SHALL select at most the 20 latest permitted predecessors within the preceding 168 hours, including the lower boundary. A reply SHALL use its own native thread in the same account and conversation. An unthreaded one-to-one DM SHALL use only unthreaded turns in that DM. Other unthreaded targets SHALL use standalone input. The 14-date target window SHALL remain independent of the history window.

#### Scenario: Both history limits apply
- **WHEN** a target has 22 eligible predecessors within 168 hours and another predecessor 169 hours earlier
- **THEN** the request includes the most recent 20 predecessors and the target when all text fits
- **AND** a predecessor exactly 168 hours earlier qualifies when fewer than 20 newer messages take its place

#### Scenario: Backfill and sent replies
- **WHEN** an incoming question, a sent reply and a later incoming request occur in one DM
- **THEN** a request for the question cannot see either later turn
- **AND** a request for the later target can use the question and, with sent replies enabled, the sent reply
- **AND** only the later target receives scores in that request

#### Scenario: A context turn precedes the target selection window
- **WHEN** an eligible target near the start of the 14-date window has a permitted thread parent 5 days earlier
- **THEN** the parent can supply context even though it cannot be selected as a new target

### Requirement: Use earlier Slack messages to interpret a target

Before sending context, Brief SHALL check visibility, deletion, effective Never and permitted direction. It SHALL send sanitized earlier text oldest first, then the separately labeled target. Brief SHALL reserve space for questions and the target, and trim the oldest context first. Only the target SHALL receive scores and stored answers. An eligible incoming predecessor MAY be a separate target. The existing threshold and provider gate SHALL apply.

#### Scenario: A decision refers to a feature mentioned earlier
- **WHEN** an earlier eligible DM identifies a backup itinerary feature and the target asks which of two products should own it
- **THEN** the request identifies the feature as context and the ownership question as the target
- **AND** the expected decision matches the priority to decide the product boundary

#### Scenario: A short confirmation has a specific subject
- **WHEN** an eligible DM asks which brands can print PDFs and the target asks whether one brand is covered
- **THEN** the expected decision matches the printing priority and rejects the product-boundary priority

#### Scenario: The topic changes
- **WHEN** a release decision precedes a message about an unrelated meeting
- **THEN** the earlier release discussion alone does not qualify the target for the release priority

#### Scenario: Earlier text is unavailable
- **WHEN** all earlier turns are outside the permitted scope, or the only available turns are outgoing and sent replies are off
- **THEN** Brief uses the eligible target alone

#### Scenario: Decisions from an earlier run already exist
- **WHEN** the user enables context and eligible Slack targets have existing answers
- **THEN** Brief rebuilds the shortlist and rechecks selected in-window targets through the normal provider gate, suppressing results that use disallowed evidence regardless of rank
- **AND** Inbox accepts committed replacements while matching continues

#### Scenario: Eligibility changes during a request
- **WHEN** an included excerpt becomes ineligible or the user disables context while a request is in flight
- **THEN** Brief discards the obsolete response and excludes disallowed evidence from subsequent requests

### Requirement: Reuse unchanged decision inputs

The matcher SHALL reuse a complete decision across syncs and launches when the authorized classifier inputs are unchanged. It SHALL check changed or incomplete inputs and apply the current shortlist write rules.

#### Scenario: Unrelated arrival

- **WHEN** a background sync changes the ranked corpus
- **THEN** decisions with the same classifier, priorities, target and supplied conversation context remain reusable

#### Scenario: Restart

- **WHEN** Brief starts with previously completed work
- **THEN** it verifies the inputs and resumes only the work that still needs a result

### Requirement: Priority matching sends text only to the selected vendor and only when it is on
Matching SHALL send only to the selected vendor. It SHALL require the matching switch and, for a cloud vendor, authorized data flow and a Settings-saved key for that vendor. Settings SHALL name the destination, its inputs and gateway forwarding, directly above "Allow background matching". Brief SHALL send the active priority query and eligible message documents to the Shortlist model when the vendor offers one, and selected targets, active priorities and allowed earlier context to the Matching model. Environment-only keys SHALL NOT enable matching. Ollama SHALL need no consent and no key, because nothing leaves the Mac. On a fresh profile, and on the first start after an upgrade from preferences version 23 or older, the matching switch and "Allow background matching" SHALL be on. "Allow background matching" SHALL keep its value when the user selects another vendor, and SHALL cover the newly selected vendor; the disclosure line above it SHALL name that vendor. Turning matching off stops sends and keeps answers stored. Prioritized Inbox hides priority groups while off. The existing Settings link SHALL open the matching controls.

#### Scenario: One destination
- **WHEN** OpenRouter is the vendor, matching is on, consent is given and the OpenRouter key is saved
- **THEN** both the Shortlist model and the Matching model requests go to OpenRouter, and no matching request goes to any other vendor

#### Scenario: Fresh profile
- **WHEN** a new user opens AI provider settings for the first time
- **THEN** OpenRouter is selected, and the matching switch and "Allow background matching" are on

#### Scenario: Vendor change keeps consent
- **WHEN** matching runs on OpenRouter with consent and the user selects OpenAI with a saved OpenAI key
- **THEN** "Allow background matching" stays on under OpenAI's disclosure, the next matching requests go to OpenAI, no further request goes to OpenRouter, and stored answers stay

#### Scenario: Ollama needs no consent
- **WHEN** the user selects Ollama, it runs with a usable Matching model, and the switch is on
- **THEN** matching starts without a consent checkbox or a key, and no matching text leaves the Mac

#### Scenario: Missing authorization
- **WHEN** a cloud vendor is selected and its key or the consent is missing
- **THEN** no new matching data leaves the machine and Settings identifies the missing requirement

#### Scenario: A key only in the environment
- **WHEN** only an environment key is available for the selected cloud vendor
- **THEN** background matching stays inactive

#### Scenario: A key is saved
- **WHEN** the selected cloud vendor has a valid saved key, consent is given and the switch is on
- **THEN** Brief starts the run: ranking then matching on OpenRouter, or matching alone on another vendor

#### Scenario: The switch is turned off
- **WHEN** the user turns matching off
- **THEN** pending work stops, prior answers remain stored and Inbox hides priority groups

#### Scenario: An old Settings link
- **WHEN** the user opens an existing link to priority matching settings
- **THEN** Settings opens the AI provider tab and scrolls to the matching controls

#### Scenario: Upgraded profile
- **WHEN** a user upgrades from preferences version 23 with consent not given and the selected cloud vendor's key saved
- **THEN** the matching switch and "Allow background matching" are on, and matching sends to that vendor without a new tick

### Requirement: The Matching model comes from the selected vendor
Matching SHALL use the selected vendor's Matching model and, on OpenRouter only, its Shortlist model. Each vendor SHALL keep its own saved Matching model; an empty choice means the vendor's default. The defaults SHALL be: OpenRouter `~typesafe/jev-latest` (decision) with Shortlist model Voyage 2.5 Lite; LLM API `jev-latest` (decision); OpenAI `gpt-6-luna` (decision); Claude `claude-sonnet-5` (structured chat); Ollama the most recently modified installed model that declares text completion. On LLM API and OpenAI, the Matching model list SHALL hold only decision models. On Claude and Ollama, it SHALL hold only models that can return structured chat answers. On OpenRouter, it SHALL hold decision models and structured chat models in one list, grouped as "Decision models" and "Chat models". A Matching model or Shortlist model change SHALL start a fresh selection and recheck current wave members even if answers exist. Existing matches SHALL remain visible pending valid replacements. Settings SHALL identify unsupported models or unavailable lists. Brief SHALL NOT substitute another vendor or model automatically.

#### Scenario: Decision classifier
- **WHEN** Jev evaluates a wave of targets from one conversation
- **THEN** it answers one independent Noul per active priority against the conversation and scores each target against the priorities that pass
- **AND** a positive conversation decision alone never creates an Inbox match

#### Scenario: Chat classifier
- **WHEN** Brief dispatches targets that fit one conversation request to a structured chat Matching model on Claude, OpenRouter or Ollama
- **THEN** a single structured call considers all active priorities and returns individual target–priority decisions using only each target's authorized evidence

#### Scenario: Matching model changes with work pending
- **WHEN** the user changes the Matching model and the previous model responds late
- **THEN** Brief ignores the old response, rebuilds the selection and progressively rechecks the union of the new 80
- **AND** confirmed matches outside that union remain visible

#### Scenario: OpenRouter list groups both kinds
- **WHEN** the user opens the Matching model list on OpenRouter
- **THEN** it shows decision models under "Decision models" and structured chat models under "Chat models", and no "Classifier type" control exists

#### Scenario: Only decision models on OpenAI
- **WHEN** the user opens the Matching model list on OpenAI
- **THEN** only supported decision models appear

#### Scenario: OpenAI account without the model
- **WHEN** the account has no access to the selected OpenAI Matching model
- **THEN** Settings shows that it is unavailable and does not substitute another model

#### Scenario: Separate models
- **WHEN** the user changes the Ask model
- **THEN** the Matching model and the Shortlist model remain the same

#### Scenario: Claude matches in one stage
- **WHEN** Claude is the vendor and matching runs
- **THEN** Brief sends the selected targets to Claude's Matching model with no Shortlist model request

#### Scenario: Model list unavailable
- **WHEN** a vendor catalog cannot be fetched
- **THEN** Settings retains the saved selection or default and identifies the catalog error
