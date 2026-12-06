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
While Priority matching is on, Brief SHALL ask a decision model, for each candidate message, one yes/no question per priority: does acting on this message move this priority forward. A candidate message is a featured incoming Prioritized candidate (`inbox-attention`) whose held time is in the last 30 days. Brief SHALL NOT ask about a message that an effective Never vetoes, about a message of the user, or about an older message. An answer of 0.5 or more SHALL be a match. Brief SHALL store each answer with the message and the priority, and SHALL use stored answers only when it reads Inbox. A stored match SHALL stay in use when its message becomes older than 30 days. It SHALL end only when the text of its priority changes, when the priority is removed or when the message is deleted.

Brief SHALL ask about a new candidate message after it holds the message. After the text of a priority changes, Brief SHALL discard the stored answers of that priority and SHALL ask again for the candidate messages, newest first. A new priority SHALL be asked in the same way. A move, a rank change, a Today mark, a reset and the removal of a priority SHALL NOT cause a request. Brief SHALL ask about all priorities in every quadrant, so that a move or a Today mark takes effect on the next Inbox read. Inbox SHALL refresh as answers arrive, with no reload by the user.

#### Scenario: A new message
- **WHEN** a By priority sender writes about a venue deposit, the priority "Decide my birthday party plans" is in Urgent and important, and the model answers 0.8 for it
- **THEN** the match is stored and the message waits in Needs your attention under that priority, with no action by the user

#### Scenario: Below the threshold
- **WHEN** the model answers 0.4 for every priority
- **THEN** no match is stored as a match, and the message is where `inbox-attention` puts a message without a match

#### Scenario: A text edit
- **WHEN** the user changes "Define pricing" to "Define pricing increments for the Pro tier"
- **THEN** the stored answers of that priority are discarded, Brief asks again from the newest candidate message to the oldest, and the answers of the other priorities stay

#### Scenario: A move needs no request
- **WHEN** the user moves a priority from Neither to Urgent and important
- **THEN** its stored matches make their messages wait on the next Inbox read, and no request goes to the model

#### Scenario: Several matches
- **WHEN** one message has answers of 0.7 and 0.6 for two priorities
- **THEN** both matches are stored

#### Scenario: Out of the window
- **WHEN** a featured incoming message is 45 days old and has no stored answer
- **THEN** Brief does not ask about it and it has no match

#### Scenario: A match that grows old
- **WHEN** a message matched a priority 40 days ago, the user did not mark it done and did not change the priority's text
- **THEN** the message still waits under that priority

#### Scenario: An edit and an old match
- **WHEN** the user changes the text of a priority that a 40-day-old message matched
- **THEN** that match ends, and Brief does not ask about the old message again

### Requirement: Priority matching sends text only to the AI provider and only when it is on
Priority matching SHALL be on only when the AI provider has decision models, a key for that provider is saved in Settings (`ask-backends`), and the matching switch on Search and Assistant › AI provider is on. A key that exists only in the environment SHALL NOT turn matching on. The switch SHALL be on by default. The AI provider tab SHALL show the switch and the decision model in the Inbox priority matching section, and SHALL state that Brief sends the text of Inbox messages and the user's priorities to the provider in the background. For LLM API and OpenRouter, it SHALL also say that the provider forwards them to the provider that serves the model. When matching is on, Brief SHALL send, for each request, the sanitized text of one message (its title, the start of its body and its participants) and the texts of the priorities. It SHALL send them only to the selected provider, with its saved key and the selected decision model. It SHALL NOT send them to another provider when the provider refuses or fails. Personal, work and ambiguous messages SHALL be treated the same.

When matching is off, Brief SHALL send nothing, SHALL keep the stored answers, and Prioritized Inbox SHALL behave as if no message had a match. The Priorities page SHALL stay usable and SHALL say that matching is off and where to turn it on. Its Settings link SHALL open the AI provider tab at the Inbox priority matching section.

#### Scenario: No key
- **WHEN** the provider is LLM API and no LLM API key is saved
- **THEN** no request is made, the Priorities page shows its description and no request for a key, Settings shows the LLM API key field, and Inbox shows no priority groups

#### Scenario: A key only in the environment
- **WHEN** `OPENAI_API_KEY` is set in the environment, OpenAI is the provider and no OpenAI key is saved in Settings
- **THEN** no matching request is made, and the Priorities page shows its description and no request for a key

#### Scenario: A key is saved
- **WHEN** OpenAI is the provider, the user saves an OpenAI key and the switch is on
- **THEN** matching starts for the candidate messages, newest first, with `gpt-6-luna` through OpenAI's Decisions API

#### Scenario: The switch is turned off
- **WHEN** the user turns the switch off while requests wait
- **THEN** no further request is made, stored answers stay in the profile, and Inbox shows no priority groups

#### Scenario: Another Ask backend is selected
- **WHEN** OpenRouter is the provider with a saved key, an LLM API key is also saved, and the switch is on
- **THEN** matching runs through OpenRouter and nothing goes to llmapi.ai

#### Scenario: An old Settings link
- **WHEN** the user opens a link to the former Inbox priority matching tab
- **THEN** Settings opens the AI provider tab at the Inbox priority matching section

### Requirement: Matching stays inside the provider's limits and reports its state
Brief SHALL keep its matching requests and its Ask requests together inside the selected provider's request limit when the provider has a known limit, and SHALL wait when the provider tells it to wait. For LLM API, the known limit is the account's limit for llmapi.ai. Matching SHALL leave part of that limit free for Ask and SHALL take no new work while an Ask answer is in progress on the same provider. Matching SHALL NOT delay, block or fail an Inbox read, a source check or an Ask answer. While candidate messages have no answer for a priority, the Priorities page SHALL show how many messages are matched and how many remain. Inbox SHALL use the answers that exist. A message with no answer SHALL NOT be a match.

When the provider refuses the key, Brief SHALL stop matching, SHALL say on the Priorities page and in Settings that the provider refused the key, and SHALL start again when the user saves a key, changes the provider or changes the switch. When a request fails for another reason (no network, a provider error, an answer Brief cannot read, or a refusal of one question), Brief SHALL try that message again later, SHALL NOT lose the other answers, and SHALL say on the Priorities page that matching is paused while it cannot reach the provider. Brief SHALL NOT show a match that the model did not give.

#### Scenario: A long edit run
- **WHEN** the user edits a priority and 1,200 candidate messages need a new answer
- **THEN** the page shows the progress, the newest messages get their answers first, Inbox re-sorts as answers arrive, and other reads stay responsive

#### Scenario: Ask during a run
- **WHEN** the user sends an Ask question on LLM API while a matching run on LLM API is in progress
- **THEN** the Ask requests go out at once, the answer does not fail because of the request limit, and matching continues after the answer

#### Scenario: Rate limited
- **WHEN** the provider answers that the limit is reached
- **THEN** Brief waits for the time the provider gives and continues, and no answer is lost or duplicated

#### Scenario: Key refused
- **WHEN** OpenAI refuses the key
- **THEN** matching stops, the page and Settings say that OpenAI refused the key, stored answers stay in use, and no other provider receives the text

#### Scenario: A question is refused
- **WHEN** OpenAI answers one priority's question with a refusal and the others with probabilities
- **THEN** Brief stores the other answers, stores nothing for the refused priority, and asks about it again in a later run

#### Scenario: Offline
- **WHEN** the network is unavailable while new messages are held from a local source
- **THEN** those messages have no match, the page says that matching is paused, and they are matched when the network returns

#### Scenario: Quit during a run
- **WHEN** the user quits Brief while messages still wait for an answer
- **THEN** the stored answers stay, and Brief continues with the remaining messages after the next start

### Requirement: Needs your attention is grouped by priority
While Priority matching is on and at least one priority is active, Needs your attention SHALL list its conversations in groups. A priority is active when it is in Urgent and important, when it is in Important and not urgent, or when it has a Today mark. The groups SHALL show in this order: active priorities with a Today mark, by quadrant and then by rank; then the other priorities of Urgent and important by rank; then the other priorities of Important and not urgent by rank; then one group named Always for the waiting conversations that match no active priority. A conversation whose waiting messages match several active priorities SHALL show once, in the first of those groups. Inside a group the Inbox Sort choice SHALL order the conversations.

Each group SHALL have a subheader that shows the text of the priority on one line. The subheader of a priority with a Today mark SHALL start with "Today:". A group with no waiting conversation and a done count of 0 SHALL NOT show. Paging SHALL keep the group order with no duplicate and no missing conversation across pages. When matching is off or no priority is active, Needs your attention SHALL show no priority subheader and SHALL list its conversations as `inbox-attention` defines. In that state the Always subheader SHALL show only when its done count is greater than 0, so that the done conversations stay reachable.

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
While Priority matching is on, the sender card of an Inbox row (`inbox-attention`) SHALL list, under the attention setting, each priority that the row's target message matches, one per line, in the group order. A priority with a Today mark SHALL start with "Today:". The list SHALL include a matching priority that is not active. When the message matches no priority, or matching is off, the card SHALL show no list and no placeholder. The list SHALL NOT offer a control and SHALL NOT change what the setting control does.

#### Scenario: Two matches
- **WHEN** the user opens the sender card of a row whose message matches a priority with a Today mark and a priority in Important and not urgent
- **THEN** the card shows 2 lines under the setting, the first starts with "Today:", and the setting control works as before

#### Scenario: No match
- **WHEN** the row's message matches no priority
- **THEN** the card shows the header and the setting only

### Requirement: The decision model comes from the AI provider
Matching SHALL use the AI provider selected in Settings (`ask-backends`, "One AI provider") and a decision model of that provider. Settings SHALL let the user pick the decision model separately from the Ask model. The decision model list SHALL show only models that the provider serves through a decisions endpoint:

- LLM API: the models that llmapi.ai's public model list marks as decision models.
- OpenRouter: the models that OpenRouter's public model list gives for the decisions output.
- OpenAI: the decision models that Brief knows (`gpt-6-luna`), each shown only when the account's model list holds it.

Each provider SHALL have a default decision model that Brief uses when the user picked none: `jev-latest` for LLM API, `~typesafe/jev-latest` for OpenRouter and `gpt-6-luna` for OpenAI. Brief SHALL keep the saved decision model of each provider separately. When the list cannot be read, Settings SHALL show the saved model or the default and SHALL say that the list is unavailable. A change of the decision model SHALL keep the stored answers. Brief SHALL ask the new model only about candidate messages that have no answer.

Anthropic and Bonsai have no decision models. When one of them is the provider, matching SHALL be unavailable. Settings SHALL disable the matching switch, keep its saved value and say that the provider has no decision models and which providers have them. The Priorities page SHALL say that matching is off because the provider has no decision models and SHALL link to the AI provider tab in Settings.

#### Scenario: Only decision models are listed
- **WHEN** OpenRouter is the provider and the user opens the decision model list
- **THEN** the list shows models such as `~typesafe/jev-latest` and `google/gemini-decision-1`, and it shows no chat model such as `z-ai/glm-5.3`

#### Scenario: OpenAI account without the model
- **WHEN** OpenAI is the provider and the account's model list does not hold `gpt-6-luna`
- **THEN** the decision model list is empty, Settings says that this OpenAI account has no decision model, and matching sends nothing

#### Scenario: Separate models
- **WHEN** the provider is LLM API, the Ask model is `gpt-6-sol` and the decision model is `gemini-decision-1`
- **THEN** Ask answers with `gpt-6-sol` and matching asks `gemini-decision-1`

#### Scenario: A new decision model
- **WHEN** 500 candidate messages have answers from `jev-latest` and the user picks `gpt-6-luna-decisions` on LLM API
- **THEN** the 500 answers stay in use, and only new candidate messages and changed priorities go to `gpt-6-luna-decisions`

#### Scenario: Anthropic is the provider
- **WHEN** the provider is Anthropic and the matching switch is on
- **THEN** no matching request is made, Settings shows the switch disabled with the note, the Priorities page says that matching is off because Anthropic has no decision models, and stored answers stay

#### Scenario: Model list unavailable
- **WHEN** OpenRouter's model list does not answer
- **THEN** Settings shows the saved decision model or `~typesafe/jev-latest`, says that the list is unavailable, and matching continues with that model
