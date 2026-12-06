# Priorities — detail AGENTS.md points to

The Priorities page is Brief's home route (`/`) and the first link of the shared navigation (add-inbox-priorities). The
user writes what matters in their own words, sorts it into 4 quadrants and marks what matters today. Priority matching
asks a decision model whether each featured incoming Inbox message serves each priority. Prioritized Inbox then groups
Needs your attention by priority (see [Inbox](inbox.md), "Prioritized sections and the waiting rule"). The layout and the
controls are in [DESIGN.md](DESIGN.md), "Priorities page" and "Inbox priority groups".

The page replaced the Today calendar page. Calendar events stay imported and stay readable in Content, Search and Ask, in
the Next event of a Contact and in Ask's `calendar_range`. The old `/today` address opens Priorities through the
catch-all route. The navigation, the launch fallback, the error page's Reload and the history trail name the home route
Priorities ([navigation history](designs/navigation-history.md)). Opening the page makes no model request and starts no
matching run.

## The page

**Quadrants.** The page shows 4 quadrants in this order, each with its title and subtitle:

| Quadrant | Title | Subtitle |
| --- | --- | --- |
| 1 | Urgent and important | Do these. |
| 2 | Important and not urgent | Build toward these. |
| 3 | Urgent and not important | Keep off my desk. |
| 4 | Neither | Someday. |

Each quadrant lists its priorities in rank order and ends with a new line. The page works with no priorities, with no
key for the AI provider and with no network.

**Write a priority.**

1. Type the text in the new line of a quadrant.
2. Press Enter. The priority goes last in that quadrant, and the focus stays in the new line.

To change a priority, edit its text in place, then press Enter or leave the field. Escape restores the saved text. If the
field is empty when the user leaves it, the saved text comes back and the priority stays. To remove a priority, use
Remove on its line. The priorities below it move up, and its stored answers are deleted.

**Limits.** The owner trims the text and changes each run of white space that holds a line break to one space. Quotes and
emoji stay. A priority holds 1 to 200 characters (`PRIORITY_TEXT_MAX`). Brief holds at most 20 priorities
(`PRIORITY_LIMIT`), which is also the number of questions that one request can hold. The 21st is refused with "The limit
is 20 priorities." A refusal keeps the typed text. A failed save shows "Could not save. Try again." and the last saved
text. There is one list for the profile: personal, work and ambiguous contexts have no separate lists.

**Move and rank.** The user drags a line by its handle to another place in its quadrant or into another quadrant, also an
empty one. The keyboard path is on the handle: Space or Enter picks the line up, the arrow keys move it (Up and Down stay
in its column of quadrants, Left and Right in its row), Space or Enter drops it and Escape cancels. A live region says
each new place, for example "Ship it, position 2 of 3 in Neither". Main saves the order when the move ends, and both
quadrants keep ranks with no gap. A move does not change the text, the Today mark or the stored answers, and it sends no
request to the model.

**Today mark.** Each line has a Today checkbox at its end. A mark stays until the user clears it, uses **Clear today's
focus**, or selects Reset in the new-day band. Clear today's focus shows in the header while at least one mark is set. It
clears every Today mark and nothing else. A mark sends no request to the model.

**Active priorities.** A priority is active when it is in quadrant 1, in quadrant 2, or has a Today mark. Only an active
priority makes a message wait in Needs your attention. Brief asks about every priority in every quadrant, so a move or a
Today mark takes effect on the next Inbox read with no new request.

**New-day band.** On a local civil day, the band shows above the quadrants when the day's prompt is not answered yet and
a Today mark or a counted Done is older than the start of the day (`prioritiesView`). It says "Earlier Today ticks and
done counts are still set." and offers 2 choices:

- **Keep** changes nothing and hides the band for that day.
- **Reset** clears every Today mark and sets every done count to 0 (`reset_at` becomes now). The conversations that were
  done before stay out of Needs your attention and out of the done lists. They stay readable in Standard Inbox, Content
  and Search.

Neither choice changes a priority's text, quadrant or rank. If the user leaves the page with no choice, the marks and
counts stay and the band shows again on the next visit. Brief never clears marks or counts by itself. Inbox uses the
marks and counts as they are until the user answers.

## Priority matching

**The route.** Priority matching uses the one AI provider selected in Settings › Search and Assistant › AI provider
(unify-ai-provider) and that provider's decision model. Ask and group suggestions use the same provider. The matcher picks
one decision client per provider on every request (`src/llm/decisions/`):

| Provider | Request | Decision models | Default |
| --- | --- | --- | --- |
| LLM API | `POST https://api.llmapi.ai/v1/systemone` | public `/v1/models`, `kind: "decision"` | `jev-latest` |
| OpenRouter | `POST https://openrouter.ai/api/alpha/decisions` | public `/api/v1/models?output_modalities=decisions` | `~typesafe/jev-latest` |
| OpenAI | `POST https://api.openai.com/v1/decisions` | `OPENAI_DECISION_MODELS` present in the account's `/v1/models` | `gpt-6-luna` |

Anthropic and Bonsai serve no decisions endpoint, so matching is unavailable on them. Each client uses a fixed origin and
`redirect: 'error'`, never reads an error body and returns no provider text, only a typed reason, so a key that a gateway
body echoes never leaves the client. Matching never falls back to another provider when its provider refuses or fails.
The user picks the decision model in the Inbox priority matching section; a change keeps the stored answers, and only
messages without an answer go to the new model.

**One question per priority.** A request holds one message and one yes/no question per priority, keyed by the
priority's id. LLM API and OpenRouter take the message as `state` and `noul` questions with the `true` and `false`
criteria; OpenAI takes it as `input` and a list of `predicate` questions named by the priority's id. The instruction is
`Does acting on this inbox message move this priority of the reader forward: "<text>"`, with the priority text in straight
double quotes as data. A refusal of one question stores nothing for that priority. An answer of 0.5 or more is a match
(`PRIORITY_MATCH_THRESHOLD`). A message always costs one request.

**What Brief asks about.** A candidate is a featured incoming Prioritized candidate: no effective Never vetoes it, and it
is not a message of the user. Brief asks only about candidates whose held time is in the last 30 days
(`PRIORITY_MATCH_WINDOW_MS`), newest first across every visible account. A message with no time is outside the window.
The message text comes from the record's source read, the same reader fields that Search indexes and never the raw
source payload, read from the source tables (`priorityMatchText`). It holds, in this order, as paragraphs:

1. The title. A chat message with no title (iMessage, WhatsApp, Slack) uses its chat name as its title.
2. The body, or the preview when there is no body.
3. The participants: each name and each address, phone number or chat handle (for example a WhatsApp `lid:`
   identifier). A Slack user is named only, with no Slack handle.

The text holds no source metadata: no Gmail label, Outlook Mail folder, Apple Mail mailbox or chat identifier. Brief
trims this text and cuts it to its first 2,400 characters (`PRIORITY_TEXT_CHARS`), so a long body can push the
participants out. A message with no text costs no request: Brief stores 0 for each priority, so the message is not
asked again on every pass.

Brief reads the text directly before each request, after the request limit lets the request start. At that time it
checks the message again with the same candidate rule: a visible account, a live record, no effective Never, incoming
and inside the window. If the message fails the check, Brief sends nothing, stores nothing and skips the message for
the current run. So a Never, a Delete from Brief, a deletion at the source or an account that Brief is deleting stops
the send, also in the middle of a batch.

**When it asks.** There is no queue. The matcher asks the database which candidates lack an answer for a current
priority (`missingPriorityWork`). It runs this query at start, 2 seconds after a priority is added or its text changes,
after a committed source change or after an attention rule change (a Contact, group, message type or conversation
rule), and at once after a change of the key or the switch. A text edit deletes that priority's
answers, so the candidates are asked again, newest first. A move, a rank change, a Today mark, Clear today's focus, a
reset and Remove cause no request.

**Stored answers.** Brief stores each answer with its message and its priority and reads only stored answers when it
reads Inbox. No Inbox read waits for the model. A match has no age limit: it stays when its message becomes older than 30
days. It ends only when the priority's text changes, when the priority is removed or when the message is deleted. An
answer that arrives for an old text, a removed priority or a missing record is dropped, and the rest of the batch is kept.
If an answer leaves out a priority's id, or holds a probability for it that is not a number from 0 to 1, Brief stores
nothing for that priority. It stores the other priorities of that answer, and it asks about the missing priority again in a
later run. An answer with no usable id at all is unreadable: it stores nothing, and the message is asked again in a later
run. While answers arrive, Inbox refreshes in place: a batch moves the attention revision only when it adds or
removes a match, and main announces the `priorities` Inbox change at most once in 5 seconds.

**Request limit.** Matching asks one gate per provider (`src/llm/matchingGate.ts`). On LLM API the gate is the llmapi.ai
limiter (`src/llm/llmapiLimiter.ts`): llmapi.ai allows 30 requests a minute for the account
(`LLMAPI_REQUESTS_PER_MINUTE`), so Ask, group suggestions and matching share one count in a rolling minute. Matching starts
a request only while fewer than 24 requests are in the window (`LLMAPI_MATCH_CEILING`), so 6 a minute stay free for Ask.
OpenRouter and OpenAI publish no fixed account limit for these endpoints: their gate has no window, and only holds matching
while an Ask answer on that provider is in progress or the provider said to wait. On every provider, a 429 with
Retry-After holds matching for that time, and a 429 with no Retry-After holds it for 60 seconds. After the wait, matching
asks about the same message again, so no answer is lost or duplicated. Matching sends one request at a time. It never
delays, blocks or fails an Inbox read, a source check or an Ask answer.

**States.** The Priorities page shows the matcher's state in one line under its title (`onPriorityMatchingStatus`,
`getPriorityMatchingStatus`):

| State | Meaning | Line on the page |
| --- | --- | --- |
| `idle` | Nothing is missing. | No line. |
| `matching` | A run is in progress. | "Matching N of M messages" |
| `paused` | A request failed (no network, a provider error) or a local read or write failed. The next pass starts after 5 seconds, then the wait doubles up to 5 minutes. No other answer is lost. | "Matching is paused. It continues on its own." |
| `no-key` | No key for the provider is saved in Settings. | No status line. The page shows its description: "Your priorities decide which messages Inbox shows under Needs your attention." |
| `off` | A key is saved and the switch is off. | "Priority matching is off." and "Settings › AI provider" |
| `key-refused` | The provider refused the key (401 or 403). Matching stops until the user saves a key, changes the provider or changes the switch. Settings also shows "<Provider> refused the <Provider> key." under the switch, except while the key field shows its own error. | "<Provider> refused the <Provider> key." and "Settings › AI provider" |
| `unavailable` | The provider has no decision models (Anthropic, Bonsai). Matching sends nothing; the switch keeps its saved value. | "Matching is off: <Provider> has no decision models." and "Settings › AI provider" |

An answer that Brief cannot read skips that message for the current run. A message with no answer is not a match, and
Brief never shows a match that the model did not give.

**Consent and the switch.** Matching is on only when the provider has decision models, that provider's key is saved in
Settings (`keyStatus()` reports `saved`) and the switch `llm.priorityMatching` is on (`priorityMatchingEnabled`,
`src/main/priorities/priorityEnabled.ts`). The switch is on by default. A key that exists only in the environment (for
example `LLMAPI_API_KEY` or `OPENAI_API_KEY`) does not turn matching on, so a development `.env` never starts a background
send. Open Settings › Search and Assistant › AI provider to choose the provider, save its key, pick the decision model or
change the switch. A change of the provider, the decision model, the switch or any key makes the matcher check again at
once.

Without a saved key the switch cannot be used, and its hint says that the key must be saved in Settings. On Anthropic and
Bonsai the switch is disabled and a note names the providers that have decision models. While the provider refuses the
key, an alert under the switch names the provider, except while the key field shows its own error. Main
mirrors "matching is on" into the profile (`inbox_priority_state.matching_on`), because the readers' attention SQL cannot
read preferences or the key store. When matching is off or unavailable, Brief sends nothing, keeps the stored answers,
and Prioritized Inbox behaves as if no message had a match.

**What is sent and to whom.** While matching is on, each request sends the text of one message and the texts of the
priorities to the selected provider. LLM API and OpenRouter send them on to the company that serves the chosen decision
model; OpenAI serves its model itself. The message text is its title (a
chat message with no title uses its chat name), its body or preview, and its participants (names, addresses, phone
numbers or chat handles; a Slack user by name only), cut to 2,400 characters (see "What Brief asks about"). It holds
no source metadata. The switch's text in Settings states this. Personal, work and ambiguous messages are treated the same. Nothing is sent about a muted message, a message
of the user or a message older than 30 days. No log line holds message text, priority text or the key.

**What is stored and where.** Everything is in the profile's `brief.db` (migration 098), except the switch, which is in
`preferences.json`, and the key, which is in Brief's encrypted key store:

- `inbox_priorities`: the text, quadrant, rank, `text_updated_at`, `today_marked_at` and `group_position` of each
  priority.
- `inbox_priority_answers`: the probability and the answer time for each message and priority.
- `inbox_priority_state`: `matching_on`, `reset_at` and `prompt_day`.
- `inbox_conversation_answered` and the `previous_done_through` and `previous_updated_at` columns of
  `inbox_conversation_done` (see [Inbox](inbox.md), "Done marks").

**Delete from Brief.** When the user deletes a record from Brief, its answers are removed in the same transaction
(`removePriorityAnswersOfRecord`, `src/db/source/sourceRecordPurge.ts`). An answer row also goes with its priority and
with its `source_records` row (foreign key cascade).

**Known limits.**

- Answers are keyed by record, not by record revision. A message whose text changes after its first answer keeps that
  answer.
- A text edit deletes the priority's answers for every age, but Brief asks again only inside the 30-day window. So a
  match older than 30 days does not survive an edit.
- `jev-latest` and `~typesafe/jev-latest` are rolling aliases. Stored answers stay the same, but a new answer can differ
  after the provider updates the model.
- The 0.5 threshold was tuned on Jev only. Other decision models use the same threshold (TODOS.md).
- Stored answers do not record the model. A change of the provider or the decision model keeps them.
- OpenRouter's Decisions API is marked alpha. A change of its shape pauses matching until Brief is updated.
- A run after a text edit can take a long time. Matching starts a request only while fewer than 24 are in the rolling
  minute on LLM API, and it sends one request at a time, so 1,200 messages take at least 50 minutes there. The page shows the progress, and
  Inbox uses the answers as they arrive.

## Owners in code

| Area | Owner |
| --- | --- |
| Priorities, Today marks, group order, day prompt facts | `src/db/inbox/priorities.ts` |
| Answers, the missing-work query, the text read, the batch write | `src/db/inbox/priorityAnswers.ts` |
| Done counts and done lists | `src/db/inbox/priorityDone.ts` |
| Reader reads (`prioritiesView`, `missingPriorityWork`, `countPriorityWork`, `priorityMatchText`) | `src/db/inbox/priorityReads.ts` |
| Section rule with the priority path | `src/db/inbox/inboxAttention.ts`, `src/shared/web/attention.ts` |
| Matcher, its runtime and the consent rule | `src/main/priorities/` (`priorityMatcher.ts`, `priorityRuntime.ts`, `priorityEnabled.ts`) |
| Priorities IPC (list, writes, status) | `src/main/ipc/priorities.ts` |
| Decision requests | `src/llm/decisions/` (`llmapiDecide` in `src/llm/providers/llmapi.ts`, `openRouterDecisions.ts`, `openAiDecisions.ts`) |
| Decision providers and defaults | `src/shared/web/decisionProviders.ts` |
| Decision model lists | `src/llm/llmapiModels.ts`, `src/llm/openRouterDecisionModels.ts`, `src/llm/openAiModels.ts` |
| Request gates | `src/llm/matchingGate.ts`, `src/llm/llmapiLimiter.ts` |
| Page | `src/renderer/src/pages/PrioritiesPage.tsx` |
| Page components and hooks | `src/renderer/src/components/priorities/` (`PriorityQuadrant`, `PriorityLine`, `PriorityDayPrompt`, `PriorityMatchingStatusLine`, `priorityMoves`, `usePriorities`, `usePriorityMatchingStatus`) |
| Inbox groups, done counts and done rows | `components/inbox/InboxPriorityGroupHeader.tsx`, `hooks/usePriorityDone.ts`, `hooks/useInboxConversationPages.ts`, `pages/InboxPage.tsx` |
| Sender card list | `components/inbox/InboxSenderCard.tsx` |
| Provider, key, switch and decision model | `src/renderer/src/components/AiSettingsSection.tsx` |

The IPC channels are `brief:listPriorities`, `brief:addPriority`, `brief:editPriorityText`, `brief:removePriority`,
`brief:movePriority`, `brief:setPriorityToday`, `brief:clearPriorityTodayMarks`, `brief:answerPriorityDayPrompt`,
`brief:getPriorityMatchingStatus`, `brief:listPriorityDoneCounts` and `brief:listPriorityDoneConversations`, and the event
`brief:priority-matching-status`.

## Test fixture gate

No test and no gate calls a decision provider. Unit tests inject `decide` or `fetchImpl`. Electron specs use the fixture gate
`BRIEF_PRIORITY_MATCH_FIXTURE` (D13; [validation rules](agent-reference/validation.md)).

- It works in dev builds only. The variable goes through the dev fixture port, which main installs only in a dev build,
  so a packaged build never reads it.
- The value must be an absolute path to a JSON file inside the test profile directory. Links are resolved first. A file
  outside the profile, a relative path, a file that cannot be read and a file that is not a valid list stop composition
  with an error that names only the variable.
- The file is a list of `{ contains, answers }`. For each request, the first entry whose `contains` is a case-sensitive
  substring of the message text gives the answers, by priority text. A priority with no answer, or a message with no
  matching entry, gets 0.
- Under the gate, the switch alone turns matching on, with no key. The limiter, the reads, the writes and the announce do
  not change.
- On macOS, `scripts/dev-launch.cjs` forwards the variable to Brief-Dev.app.
