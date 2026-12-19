# Priorities — detail AGENTS.md points to

The Priorities page is Brief's home route (`/`) and the first link of the shared navigation (add-inbox-priorities). The
user writes what matters in their own words, sorts it into 4 quadrants and marks what matters today. Priority matching
selects up to 80 eligible incoming messages for active priorities, then classifies them in two waves. Prioritized Inbox groups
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
key for the AI vendor and with no network.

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
quadrants keep ranks with no gap. A move does not change the text, the Today mark or stored answers. Moving a priority
into or out of the active set starts a new matching run.

**Today mark.** Each line has a Today checkbox at its end. A mark stays until the user clears it, uses **Clear today's
focus**, or selects Reset in the new-day band. Clear today's focus shows in the header while at least one mark is set. It
clears every Today mark and nothing else. A mark that changes the active priority set starts a new matching run.

**Active priorities.** A priority is active when it is in quadrant 1, in quadrant 2, or has a Today mark. Only an active
priority makes a message wait in Needs your attention. A change to the active set starts a new matching run. A move within
the active set changes display order without a model request.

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

## Row summaries

When matching is on, the Ask model of the selected AI vendor can summarize the waiting messages shown in Prioritized Inbox. Row summaries run on OpenRouter, OpenAI, LLM API and Ollama. Claude has no row summaries (simplify-ai-provider-settings D11). A cloud vendor needs its key saved in Settings. Brief checks the held plain-text body of the message that represents each row. It ignores surrounding whitespace and blank lines. A single line of up to 120 Unicode characters keeps its original preview. A longer line or multiple nonempty lines qualify for a summary.

Brief sends eligible body text in batches by priority, including a separate batch for Always. The source and account eligibility rules still apply. Rows open immediately. Each completed batch appears while other batches are pending. A sync keeps visible summaries whose representative, source version, access and Assistant route remain current. Brief saves detailed and compact wording in the local profile. On reopen, the first authorized page includes valid summaries immediately. A change to the supplied message text or selected summary model triggers a new summary. A sync that only changes labels or priority grouping can reuse the saved wording. The 14 px subline shows the detailed wording when it fits beside the sparkle. A narrower pane shows the compact wording, which can wrap if needed. If the model cannot answer, the row keeps its source preview.

## Priority matching

When a target message matches a priority while matching is on, its Inbox sender card shows **Matched priority** for one match or **Matched priorities** for several, followed by the matching text. A Today mark adds **Today:** before that text. The label and list stay absent when there is no match or matching is off. A shared sender can show matches without an editable attention choice.

**One vendor.** Priority matching uses the AI vendor selected for Ask in Settings › Search and Assistant › AI provider. Row summaries and Contact Group suggestions use the same vendor. The decisions are in simplify-ai-provider-settings (D1–D3, D8). `src/shared/web/matchingRoutes.ts` derives the stages from the saved vendor:

| Vendor | Stages | Default Matching model |
| --- | --- | --- |
| OpenRouter | Shortlist model, then Matching model | Jev (`~typesafe/jev-latest`, decision) |
| Claude | Matching model only, structured chat | `claude-sonnet-5` |
| OpenAI | Matching model only, decision | `gpt-6-luna` |
| Ollama · this Mac | Matching model only, structured chat | The most recently modified installed model that can return structured answers |
| LLM API | Matching model only, decision | `jev-latest` |

The default Shortlist model is Voyage 2.5 Lite. The same picker offers Voyage 3 and Amazon Rerank 1.0. On OpenRouter, the Matching model list holds decision models and chat models in one list. A saved model that the list no longer holds keeps its stored kind.

A cloud vendor needs its key saved in Settings. A key only in the environment does not enable background matching. Brief also needs the matching switch on and **Allow background matching**. That consent and the switch start on for a new profile. The first start after an upgrade from preferences version 23 or older sets both on 1 time, whatever their saved values (`readLlm` in `src/main/prefs-store.ts`). After that, a vendor change keeps the consent and the user's choices persist. A missing or unreadable preferences file reads as consent off. Ollama needs no key and no consent, because nothing leaves the Mac. A missing key, unsupported model or refused key stops matching without sending to another vendor. Changing the vendor or a model starts a fresh matching run and keeps stored answers visible while replacements arrive. Late answers from the earlier vendor are ignored.

The Shortlist model sends one active priority query and a document for each eligible incoming target. The document holds the target's prepared title, body or preview, participants and at most two short excerpts of permitted earlier turns. Request-local IDs map the provider's scores back to local records. Brief does not send local record IDs. OpenRouter forwards the request to the company serving the rerank model.

The Matching model receives the selected targets, the active priority texts and each target's permitted earlier context. The decision format runs on LLM API, OpenRouter and OpenAI. Structured chat runs on OpenRouter, Claude and Ollama. Ollama's structured chat posts to `/api/chat` on `127.0.0.1:11434` only. LLM API and OpenRouter can forward the request to the company serving the selected model. There is no automatic vendor substitution.

**Eligible targets.** Active priorities are in either important quadrant or have a Today mark. The matcher considers visible, live, incoming targets from the last 14 local calendar dates. Effective Never excludes a target. It uses the same account and source visibility as Prioritized Inbox. The reader prepares title or chat name, body or preview and participants from stored source evidence, with a 2,400-character target text limit. A message can qualify even when it has a stored answer from an earlier run. Display range changes and Inbox reads do not start a new run.

**Rank the whole corpus (OpenRouter).** With a Shortlist model, Brief ranks the complete eligible target set independently for every active priority. The OpenRouter rerank adapter accepts at most 1,000 documents in one request and asks for a score for every document. The selected adapter has no guarantee that scores from separate requests are comparable. If the eligible set exceeds the supported single-request limit, Brief reports the ranking limit and keeps existing matches. An incomplete ranking never authorizes a negative replacement. Equal scores use unread first, then newest, then stable record identity.

For each priority, ranks 1–80 enter the shortlist. Brief takes the union of those lists. A target selected through one priority can gain a match for any active priority. It gives each target the best rank it received: ranks 1–40 form the first wave, followed by ranks 41–80. Brief groups targets by account-scoped conversation or native thread within each wave. A conversation spanning both waves can need two classifier batches. Brief reuses a saved ranking when its query, route and eligible documents match. It rebuilds the waves from current eligible targets after a restart.

**One stage (other vendors).** Without a Shortlist model, Brief does not rank. Every target keeps corpus order: unread first, then newest. The 40 first targets form the first wave, and the next 40 form the second wave. All active priorities share this order, so the union is the 80 most recent eligible targets. Brief treats each of these 80 targets as ranked for the negative-replacement rule below. The status line skips Ranking and the ranking limit does not apply (simplify-ai-provider-settings D2).

**Classify each target.** A decision classifier first asks an independent yes/no conversation question for every active priority. A score of 0.50 or more sends that priority to each target's decision request. An explicit negative gate result can complete a negative for the covered targets. A refusal or missing answer stays unknown. The per-target request asks whether acting on that target advances each selected priority. Earlier context can resolve references, but a topic only in earlier context cannot qualify the target. A positive conversation result alone never appears as a match in Inbox.

A chat classifier makes one structured request for a conversation and wave where its input fits. Large conversations split into bounded target batches. Its answer must identify every evaluated target, name only known target and active priority IDs, give scores from 0 to 1, and complete normally. The complete list makes omitted pairs negative. A missing target, duplicate pair, unknown ID, invalid score or cut-off answer is unreadable. It cannot remove an existing match.

A score of 0.50 or more adds or updates a target-priority match, even when that target entered the union through another priority. A complete negative replaces an earlier positive only when this target ranks within 80 for that same priority in this run. A negative outside that priority's top 80, an unknown answer and a failed or stale request preserve the previous answer. Brief checks the current generation, evidence, source and settings again when it sends and commits. Inbox reads committed answers only. Each valid result can refresh Inbox while other requests are still running.

**Earlier Teams messages.** The two Teams preferences default to off. The local reader requires consent for earlier context and separate consent for sent replies. It limits eligible history to 20 earlier messages from the same direct conversation or channel thread in the previous 168 hours. The priority matcher can score eligible saved messages with the selected provider. Each answer belongs to a single saved revision. A change in consent invalidates previous decisions.

**Earlier Slack messages.** Enable **Use earlier Slack messages for matching** to share eligible earlier Slack turns. Enable **Include my sent replies** to add eligible outgoing turns. Both choices start on for a fresh profile, which has no preferences file and no `brief.db` at its first start (`src/main/freshProfile.ts`). The first start after an upgrade from preferences version 23 or older sets both on 1 time. Brief then saves the preferences as version 24, so the next start keeps the user's choices. A profile with a missing or unreadable preferences file keeps its stored choices. The reader selects up to 20 predecessors from the same native thread or unthreaded one-to-one DM in the preceding 168 hours. It checks account, visibility, deletion and effective Never before using them. The target is labeled separately and only that target receives a score. A change to context consent or evidence rechecks selected in-window targets and suppresses answers that used evidence no longer allowed.

**Scheduling and failure.** The background reader supplies eligible IDs and evidence; main owns outbound calls, generations, provider gates and writes. Matching can use up to 16 in-flight requests while a visible window shows Priorities or Inbox, and four elsewhere when provider limits allow. Navigation can change capacity without restarting a ranking. Where Ask and matching use the same provider, matching yields to Ask and shares known request limits. On LLM API, fewer than 24 matching requests may enter its rolling 30-per-minute limit, leaving six for Ask. A provider Retry-After delays matching on that provider. Other failures pause and retry; a refused key stops work until settings change. Failures and restarts keep stored answers.

Priorities and Prioritized Inbox show ranking progress first (OpenRouter only), then the number of shortlisted messages checked. The status line says **Ranking messages for priorities · N of M** while the priority rankings complete. It says **Matching N of M messages** during classification. A corpus above the supported rank limit says **The Shortlist model cannot rank this many messages in one run.** On Ollama with no model to use, the line says **Matching waits until Ollama is running.** Idle and missing-key states have no status line. Turning matching off hides priority groups in Prioritized Inbox and keeps stored answers. No Inbox read waits for model work.

| State | What the user sees |
| --- | --- |
| Ranking | OpenRouter only. The number of active priorities with complete rankings. |
| Matching | The number of shortlisted messages checked. New matches can appear before the count is complete. |
| Ranking limit | OpenRouter only. The selected Shortlist model cannot rank this many messages in one run. Stored matches remain. |
| Paused | Matching is paused and retries after a provider or local failure. Stored matches remain. |
| Key refused | The line names the vendor that refused its key. Matching waits for a key, vendor, model or switch change. |
| Unavailable | The selected vendor cannot serve matching. On Ollama, matching waits until Ollama is running. Matching sends nothing. |
| No key or idle | No status line. The Settings section shows any missing requirement. |
| Off | Priority matching is off. Stored answers remain, and Prioritized Inbox hides their groups. |

**Stored state.** Priorities, answers, evidence signatures and attention state stay in the profile database. The vendor, its Matching model, the Shortlist model, the switch and matching consent stay in preferences. The history options stay in the profile database. Provider keys stay in Brief's encrypted key store. A local cache stores completed rankings and classification scores with fingerprints of the inputs that produced them. The matcher checks current eligibility and rank before applying a saved score. A retry keeps the original conversation batch together. A change to scheduling or the available context budget can reuse the decision when the supplied messages and evidence stay the same. An older profile retains its existing answers and builds these fingerprints as shortlisted messages are checked. Editing or removing a priority still invalidates its affected answers; deleting a record removes its answers. A match older than the 14-date matching window remains available to display until an invalidation removes it.

**Known limits.** A broad priority can have relevant messages below rank 80. Without a Shortlist model, a relevant message older than the 80 most recent eligible messages is never checked. A changed conversation batch can require fresh decisions for multiple messages because the model saw them together. Rolling model aliases can produce different answers on later runs. OpenRouter's Decisions route remains an alpha API, and a changed response shape pauses that route.

## Owners in code

| Area | Owner |
| --- | --- |
| Priorities, Today marks, group order, day prompt facts | `src/db/inbox/priorities.ts` |
| Answers, the ranking corpus, the text read, the per-message answer write | `src/db/inbox/priorityAnswers.ts` |
| Done counts and done lists | `src/db/inbox/priorityDone.ts` |
| Reader reads for priorities, ranking corpus and target evidence | `src/db/inbox/priorityReads.ts` |
| Section rule with the priority path | `src/db/inbox/inboxAttention.ts`, `src/shared/web/attention.ts` |
| Matcher, ranked session and runtime | `src/main/priorities/` (`priorityMatcher.ts`, `rankedSession.ts`, `rankedWork.ts`, `priorityRuntime.ts`) |
| Stages for the saved vendor | `src/shared/web/matchingRoutes.ts` |
| Row summary route | `src/main/priorities/priorityRowSummaryRoute.ts` |
| Fresh-profile defaults | `src/main/freshProfile.ts` |
| Priorities IPC (list, writes, status) | `src/main/ipc/priorities.ts` |
| Rerank, decision and structured chat requests (Ollama included) | `src/llm/matching/rankedMatcher.ts` and `src/llm/decisions/` |
| Decision providers and defaults | `src/shared/web/decisionProviders.ts` |
| Matching model lists | `src/llm/llmapiModels.ts`, `src/llm/openRouterDecisionModels.ts`, `src/llm/openAiModels.ts`, `src/llm/ollamaModels.ts` |
| Request gates | `src/llm/matchingGate.ts`, `src/llm/llmapiLimiter.ts` |
| Page | `src/renderer/src/pages/PrioritiesPage.tsx` |
| Page components and hooks | `src/renderer/src/components/priorities/` (`PriorityQuadrant`, `PriorityLine`, `PriorityDayPrompt`, `PriorityMatchingStatusLine`, `priorityMoves`, `usePriorities`, `usePriorityMatchingStatus`) |
| Inbox groups, done counts and done rows | `components/inbox/InboxPriorityGroupHeader.tsx`, `hooks/usePriorityDone.ts`, `hooks/useInboxConversationPages.ts`, `pages/InboxPage.tsx` |
| Sender card list | `components/inbox/InboxSenderCard.tsx` |
| Vendor, key or Ollama status, Shortlist and Matching models, consent and switch | `src/renderer/src/components/AiSettingsSection.tsx` |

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
