# Ask — detail AGENTS.md points to

Fresh profiles select OpenRouter and `nvidia/nemotron-3.5-lightning:free` for Ask and Inbox row summaries. Save an OpenRouter key in Settings to use this route.

See also: [Search and Ask chats](designs/search-ask-chats.md).

## Assistant workspace

Open **Assistant** beside Search to resume the current chat while keeping the reader open. Select **History** to search saved chats by their opening question. **Back** returns to the conversation. **New chat** opens an empty composer. Select **Collapse Assistant** at the right edge of the Assistant heading to close the dock. Drag the dock's left border to change its width. Brief keeps the width on this device. On compact windows the dock takes the available width.

An answer in the dock shows the same numbered citation pills and hover card as the Assistant page (`CitationPreviewProvider`, the `brief-ask` style scope). A citation in the dock opens the cited record in the main area at `/cited/<chatId>?thread=<itemId>` (`pages/CitedSourcePage.tsx`, `dockCitationHref`), and the dock stays open. The page is the shared `AskThreadPane`: it uses the same thread bridge and authority checks, scrolls to a held message and applies the temporary highlight. Back and the reader's close control return to the screen the user left. The Assistant page and a Contact's Ask pane keep their own destinations.

Select **Ask Brief** in the top bar results, or press ⌘↵ (Ctrl+Enter on Windows), to open a fresh chat in the Assistant dock. A saved Ask route keeps its Search query context when it came from Search, but the Ask detail header has no Search | Ask toggle.

Inbox suggestions put an editable question in the composer. The **+** opens a local record picker above the button. Select a record to attach it, or use the X on a selected item to remove it. Sending validates the selected record IDs against the current account mode and source lifecycle. The chosen backend can read those records through the existing `get_record` tool. Each question keeps its own selection. Before each model request, Brief omits attached IDs that are no longer available in the active account mode.

Saved source links and direct Ask routes continue to open the routed workspace. Its list includes each opening question and a preview of the latest completed answer on the active branch.

## Image and PDF evidence in Ask

Ask can search indexed images and PDF pages. A file match is separate from its source record. It reports the file revision, page number, match type and a bounded excerpt. A visual match comes from the image embedding. It does not guarantee that a description includes every visible detail.

Use `get_record` with the file ID and revision to read a page. Set `page` and `limit` to read adjacent pages, up to five at a time. Use `nextPage` to continue. For a cover match, read the page list and then the interior page that supports the answer. Ask cites the exact page it read. File reads never start indexing. The `read_files` argument still applies only to an explicit Google Drive text read.

Brief stores the exact bounded file evidence sent to Ask with its file revision and page. A citation opens that live revision in Knowledge while it remains available. If a replacement makes the live revision unavailable, the citation opens its saved excerpt. If the user removes a managed file or deletes source evidence from Brief, the excerpt becomes unavailable. File and page coverage is separate from record counts; incomplete coverage limits claims that a file contains nothing relevant.

## Calendar evidence in Ask

A past question uses the elapsed part of the requested period in the question’s local time zone. Upcoming results include each matching one-off and the next eligible occurrence per Apple or Google series. Ask for every occurrence or a full schedule to read all scheduled matches in start order. Ask can narrow a schedule by meeting title or Contact. Canceled or removed instances cannot represent an upcoming series.

The rule applies to calendar tool reads and meeting evidence replayed for a follow-up. Historical Tool activity and citations retain the original evidence.

## Ask: tool-driven, with the Brief MCP server (migrations 031–032)

Use **Save** or Ctrl+S (⌘S on macOS) to apply changes to the open provider tab. Save applies the key, models, instructions and priority options together. Instructions, matching consent and history choices apply across providers. On an inactive tab you can save a key. To change that provider's models, activate it first. If you leave with pending edits, choose **Keep editing** or **Discard changes**. If a save fails, check which changes Brief confirmed. Enter an unsaved key again before you retry.

Ask sends the question to the active AI vendor in Settings › Search and Assistant › AI provider. Open a vendor tab to preview its settings. Select **Activate vendor** to switch. The active provider stays the same until the change succeeds. Priority matching, Inbox row summaries and group suggestions use the same vendor ([Priorities](priorities.md); decisions in simplify-ai-provider-settings). A selected Contact supplies its ID and readable display name. The model can gather more sources through Brief's read-only MCP tools.
- **Ask is always on.** No switch, no `features.ask`, no `ask-disabled` refusal.
  Don't reintroduce a gate.
- **The Brief MCP server** (`src/mcp/server.ts`, official TypeScript SDK 1.x,
  exact pin) has exactly nine tools, all `readOnlyHint`: `brief_context`,
  `search`, `get_record`, `list_records`, `list_threads`, `count_records`,
  `find_people`, `get_contact`, `calendar_range`. Handlers are pure functions in `src/mcp/tools/` over
  `ToolDeps`. Every tool reads only records `sourceEligibleSql` admits (`retrieval`: current
  records and records retained Deleted at source, labelled; `active` under the
  Inbox, unread and mentions filters) and sanitized text. There is NO raw SQL tool (a read-only SQL tool elsewhere was bypassed
  through ATTACH and VACUUM INTO). A result is JSON text plus
  `_meta['brief/sent']`: the records whose text it carried (with the version
  each came from), which Ask binds to source-owned evidence (see Storage).
  Dates go through `src/mcp/tools/dates.ts` (a date alone means local midnight).
  The server is reached in-process only (`src/mcp/inProcess.ts`); DB-only tools
  run on main (`gstack-shortcut(dec-mcp-main-reads)`). Loopback HTTP and the
  Codex backend are deferred (TODOS.md).
- **Model tool arguments.** Before dispatch, Ask converts plain decimal strings to safe integers and
  `"true"` or `"false"` to booleans when the tool declares the corresponding type. The MCP server
  validates the converted arguments. Ask keeps the model's original arguments in tool details.
- **Explicit Drive reads** (complete-uat-ws05-search-drive, REV-17/18):
  `get_record` takes `read_files`; for each current Drive id it first calls
  `ToolDeps.readDriveFile` (main: `src/main/google/googleDriveReadFile.ts`,
  wired in `src/main/ipc/compose.ts`), which fetches the file's current text
  from Google and commits it as the record's source version, then reads the
  record whole as usual, so the citation binds to that version. Each record
  read carries `driveRead` (`outcome`, `from`, `note`). The descriptions,
  `TOOL_GUIDE` and `ASK_TOOL_RULES` limit it to files the user asks to read or
  asks about. This is a read from Google, never a write; the MCP surface stays
  read-only and nine tools.
- **Quoted phrases** (REV-29): `search` applies Search's grammar, so double
  quotes require the exact phrase in every result (keyword, meaning or
  through a person) and the result lists them as `phrases`.
- **Access lost** (REV-28): records whose Drive file is no longer shared with
  the user are out of every tool; replay of earlier tool results withholds
  their evidence (`materializeAskEvidence` uses `materializeToolCall`'s
  `replay` purpose) while saved readers keep showing it.
- **Ask is question-first, not people-first** (broaden-ask-tools): the fixed
  rules (`ASK_TOOL_RULES`) start from the question's shape (topic, time,
  source, thread, person) and pick the tool: `search` with `people: false`
  for a topic (no Contact matching or person leg), `list_threads` then a
  `threadId` scope for a named chat or mail thread, `count_records` for how
  many, who most or when busiest, `find_people` only when a person is named.
  A **thread** is a Gmail, Apple Mail or Outlook Mail thread, an iMessage or WhatsApp
  chat, or a Slack conversation (kind `channel` for a channel, `direct` for a
  DM, `group` for a group DM; a reply names its parent) within one account: `rag_documents.thread_key` (migration 054),
  owned by `src/db/threads.ts` (`threadOf`, an opaque salted hash, never the
  provider key) and written by the rag projector on both publish paths;
  `src/db/threadListing.ts` lists and names threads (naming through
  `searchPlace.ts`), `src/db/recordCounts.ts` counts. Every record read of
  Ask scopes through ONE predicate, `recordScopeWhere`
  (`src/db/recordListing.ts`). `get_record` takes `ids` (1–20, whole, with
  `notFound`), `list_records` takes `whole: true`. Optional filters accept
  `null`, and a placeholder `contactId`/`threadId` (`none`, `-`, `null`,
  `any`, …) or `role: "any"` without a Contact is ignored and echoed under
  `ignored` (`dropPlaceholders`, `src/mcp/tools/scope.ts`): on 2026-10-03 a
  model filled every filter with placeholders and 53 of 55 calls failed. No
  tool error says "try again" (`src/mcp/server.test.ts` greps for it).
  `list_threads` and `count_records` walk a whole scope (about 530 and
  550 ms on the real profile, `docs/validation/hot-reads.md`), so main
  resolves their scope and the reader worker runs the walk
  (`countRecords`/`listThreads` in `READS`, reached through
  `ToolDeps.scopeReader`; without one, as in tests and scripts, they read
  in-process). `get_record` batches (20) and `list_records` whole pages (50)
  still assemble on main; TODOS.md has the cap question.
- **People filters** (add-contact-management): `search`, `list_records` and
  `count_records` take `group` (a group name, case-insensitive; an unknown one
  fails naming the user's groups) and `relationship` (a word matched against
  the stored relationship or its vocabulary word), resolved to member Contacts
  on every page by `peoplePartySql` (`contactRelations.ts`; search's vector
  leg treats either as narrowing, `narrows` in `rag/search.ts`;
  `gstack-shortcut(dec-group-filter-in-list)`: an IN list per page). `role`
  applies to that party when there is no `contactId`. The list cursor
  (version 4) binds the names, not the IDs. `find_people` lists a group's or a
  relationship's people; `get_contact` reports relationship, groups, effective
  level, `createdByUser` and shared identities; record results report shared
  parties (`sharedParties`, get_record's `participants[].shared`) and verified
  Contacts by the user's name. `brief_context` lists the groups (names, levels,
  counts, never members). These words and names reach the Ask backend in tool
  results; routing is unchanged.
- **Attention filters** (add-ask-attention-filters): `list_records` and
  `count_records` take `inbox`, `unread`, `mentionsMe` and `replyThreadId`,
  each read from its one owner, never a copy. `inbox: true` is Inbox
  membership per row (`inboxMemberSql`, over `INBOX_WHERE`,
  `src/db/inbox/inboxMembership.ts`) on the usual timestamp walk. `unread: true`
  implies `inbox` and uses the Inbox page's own rule (`UNREAD_SQL`, the
  provider's state overridden by the user's read choice): alone, it reads
  each visible account's unread walks newest first (`unreadWalks`,
  `src/db/inbox/recordReadState.ts`, composed with `INBOX_WHERE` by
  `unreadInboxWalks`) and merges the accounts' pages like the All sources
  feed (`listUnreadByAccount`, `recordListing.ts`); `count_records` unions
  every account's walks in one statement (`countSource`, `recordCounts.ts`);
  under a sparser filter it is tested per row (`unreadMemberSql`). A date
  bound seeks each walk to its range (`unreadWalkBounds`). Ask limits `unread` to today and the
  previous 29 local dates. Explicit dates can narrow this window. The result reports the effective
  range. Restart paging when the local day changes. Other searches keep their requested scope.
  `mentionsMe` reads
  `src/db/inbox/recordMentions.ts`, the one owner of "the source reports a direct
  mention" (Slack `mentions_self` only; `@here`/`@channel` never count; other
  sources match nothing). `replyThreadId` is one Slack reply chain: an opaque
  `rt:` key (`replyThreadOf`, `src/db/threads.ts`) the rag projector stores in
  `rag_documents.reply_thread_key`; Slack records in a chain carry it in
  `search`, `list_records` and `get_record`, and an unknown one is an error
  naming it (`replyThreadExists`). `false` and placeholders mean "not
  given" (`dropPlaceholders`); the versioned cursor binds all four. Nothing
  is marked read anywhere. Real-profile timings:
  `docs/validation/hot-reads.md`.
- **Source-reported attachment facts** (`src/db/source/sourceAttachments.ts`) come
  only from Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack
  source tables. The one
  classifier separates images, stickers and videos, excludes mail body parts,
  and reports availability and incomplete/unknown coverage. Outlook Mail's
  facts cover messages in held folders only; a file or attached email is
  classified by its MIME type like Gmail's, and a cloud link
  (`referenceAttachment`), which carries no source-reported type, is `other`
  and unavailable with no MIME type, never an image or document, and its link
  is never sent. `search` and
  `list_records` send kind summaries; `get_record` sends descriptors. Neither
  path reads, interprets, OCRs or sends attachment bytes or private paths.
  Each record tool assembles its records and attachment facts in one database
  read snapshot; Ask search rechecks every delayed worker hit for current
  eligibility and the returned revision before freezing them.
  `list_records` applies media predicates before its limit. Its versioned
  cursor (`src/db/_cursor.ts`) retains every first-page filter; continue with
  `cursor` alone, or restart for a changed filter. A null cursor ends the
  currently indexed listing, which may still be incomplete while indexing.
  It walks `rag_documents_timestamp` newest first (`INDEXED BY`, `CROSS
  JOIN`), never scanning every record and sorting; `src/db/hotReadPlans.test.ts`
  pins that plan (walk-indexes-for-today-and-list-records).
- **Backends** (`src/ask/backends/`, ids in `src/shared/web/askBackends.ts`):
  `kind: 'loop'` (Brief runs `src/ask/runner.ts`: `openrouter`, `anthropic`, `openai`, `ollama` and `llmapi`) or
  `'agent'` (a CLI runs its own loop; later). Every backend emits one `AskEvent`
  stream, so storage, the page and citations never branch on provider.
  Providers implement `streamTools` (`ToolStreamingProvider`) with plain
  `fetch`, native tools only (the prompt-based fallback was removed in
  replace-ollama-ask-with-bonsai and does not come back with the Ollama vendor).
- **One owner for the OpenAI chat-completions wire format:**
  `src/llm/providers/openaiChat.ts` (messages, SSE chunks read with `readLines`,
  tool-call accumulation, usage with `prompt_tokens_details.cached_tokens`).
  Ollama, LLM API, OpenRouter and OpenAI use it. Each adapter keeps its URL rule,
  auth, extra body fields and error text. `ToolCall.replay` carries opaque
  per-call provider data (a thinking model's signature) back within ONE answer,
  captured when the adapter opts in (`captureReplay` for LLM API and OpenRouter) and
  never persisted.
- **The gateway backend is LLM API** (`src/llm/providers/llmapi.ts`,
  add-llmapi-ask-backend): `POST https://api.llmapi.ai/v1/chat/completions`
  with `Authorization: Bearer <key>`, the key saved on the AI provider tab or else
  `LLMAPI_API_KEY` from the environment, like the Anthropic key
  (`src/main/askKeys.ts`, self-contained-mac-install D3). The origin is fixed and redirects fail the
  request, so the key cannot go elsewhere; a gateway error that echoes the key
  is redacted. No `max_tokens`
  (`gstack-shortcut(dec-llmapi-no-max-tokens)`: the gateway names no per-model
  ceiling; the 2026-09-25 probe saw 13,844 output tokens end with `stop` on
  claude-sonnet-5). `reasoning_effort` is sent only when one is chosen
  (benchmark-fast-ask-models D3, which reversed that half of the shortcut):
  the saved `llm.ask.efforts.llmapi`, else (no saved model)
  `BRIEF_LLM_EFFORT_LLMAPI`, else `DEFAULT_LLMAPI_EFFORT` whenever the model
  is the shipped default, by default or picked by name.
  Settings offers exactly the levels the gateway lists for the model
  (`reasoningLevels`, parsed in `llmapiModels.ts`), and a model change clears
  the saved effort. gpt-6-luna refuses tools unless `none` is sent.
  **The gateway allows 30 requests per minute per account** (429 with a reset
  of a few seconds); fast models make about one a second. Ask shares that limit with a matching classifier on LLM API through one
  limiter in main (`src/llm/llmapiLimiter.ts`, add-inbox-priorities D3; [Priorities](priorities.md)). The LLM API
  provider counts each Ask request, and an Ask request always goes out, also above the limit. Matching starts a request
  only while fewer than 24 are in the rolling minute, so 6 stay free for Ask, and it takes no new work while an Ask answer
  on LLM API is in progress. A 429 with `Retry-After` on an Ask request also holds matching for that time. Ask's own
  retry rule below does not change. Records sent through it go to llmapi.ai AND onward to the
  upstream serving the model, which Brief does not pick. Settings' model
  dropdown comes from the public `GET /v1/models` (`src/llm/llmapiModels.ts`,
  `brief:getLlmapiModels`: no key, 5 s deadline, 1 h success cache, failures
  not cached, filtered to active text models with a tools+streaming upstream),
  asked for only while LLM API is selected. Re-probe the wire with
  `npx vite-node scripts/probe-llmapi.ts` (synthetic prompts; shapes in
  `src/llm/providers/__fixtures__/llmapi-probe-shapes.json`).
- **OpenRouter** (`src/llm/providers/openrouter.ts`) sends chat completions to
  `https://openrouter.ai/api/v1` with the key saved on the AI provider tab or with
  `OPENROUTER_API_KEY` from Brief's environment.
  Settings shows a dropdown with `nvidia/nemotron-3.5-lightning:free` as the default. Main reads the public catalog without a key and lists
  text models that support tools. The list keeps the current choice and the default if the catalog is unavailable.
  To use Cerebras, select a model in the Cerebras group. Brief uses the same OpenRouter key and restricts the request
  to Cerebras. Ask shows an error if Cerebras cannot serve the request.
  OpenRouter and its
  model provider receive the same Ask prompt, account metadata, and tool results as other cloud backends.
  OpenRouter reasoning stays in memory for tool continuation during the active answer.
- **OpenAI** (`src/llm/providers/openai.ts`, unify-ai-provider D8) sends chat completions to
  `https://api.openai.com/v1/chat/completions` with the key saved on the AI provider tab or with `OPENAI_API_KEY` from
  Brief's environment. The default model is `DEFAULT_OPENAI_MODEL` (`gpt-6-sol`), sent with `reasoning_effort: "none"`;
  another model is sent with no effort, and Settings offers no effort control for OpenAI. The model dropdown comes from
  the account's `GET /v1/models`, which main reads with the key (`src/llm/openAiModels.ts`, `brief:getOpenAiModels`),
  filtered to GPT and o-family chat models. OpenAI requests do not count against the llmapi.ai limiter.
- **Minimum Ollama version: 0.8.0** (`OLLAMA_MIN_VERSION` in `src/llm/ollamaModels.ts`). Source: v0.6.4 added `capabilities` to `/api/show` (https://github.com/ollama/ollama/releases/tag/v0.6.4), and v0.8.0 streams responses with tool calls (https://github.com/ollama/ollama/releases/tag/v0.8.0).
- **The local vendor is the user's own Ollama** (`src/llm/providers/ollama.ts`, `src/llm/ollamaModels.ts`;
  simplify-ai-provider-settings D4, D5, D10, D12).
  Brief uses only the standard address `http://127.0.0.1:11434` (`OLLAMA_ORIGIN`, `src/main/localOllama.ts`). Brief
  never installs, starts, stops or pulls Ollama or its models. Ask posts to `/v1/chat/completions` through
  `openaiChat.ts`, with no auth, no `reasoning_effort` and the model's own sampling. Any other host is refused before
  a request, and a redirect fails the request. If Ollama does not answer, the answer fails with "Ollama is not running
  on this Mac" and Retry. Nothing goes to another vendor. The catalog reads `/api/version`, `/api/tags` and
  `/api/show` (2 s deadline each, `brief:getOllamaCatalog`): the Ask list holds models with `tools`, and the Matching
  list holds models with `completion`. With no saved model, Brief uses the most recently modified listed model.
  Brief's own bundled Ollama serves only the Search embeddings, on a private port, and never answers Ask.
- **The loop:** at most `MAX_TOOL_CALLS` (100) per answer, then one request with
  `toolChoice: 'none'` and `notice: 'tool-limit'`. Calls run one at a time; Stop
  never starts a call requested after it. A call identical to one that already
  failed in the answer (tool plus `canonicalArgs`: keys sorted, nulls dropped)
  is not run: it gets `repeatedFailureResult` and counts toward the limit.
  After `MAX_CONSECUTIVE_TOOL_ERRORS` (5) failed calls in a row the next
  request has `toolChoice: 'none'` with no notice (a new notice value would
  rebuild `chat_messages`); a success resets the run (broaden-ask-tools). The single retry is only before the
  first output of the first request, after `Retry-After` capped at 10 s; a
  429 on any later request with no output yet is also retried once
  (benchmark-fast-ask-models D6), never re-running a tool call.
- **Each question carries its Brief context** (benchmark-fast-ask-models D4):
  `askSend` calls `brief_context` through the in-process host before the
  insert, stores the result (`<` escaped, `contextSnapshotText`) in
  `chat_messages.context_snapshot`, and `buildAskTranscript` puts it before
  the question in a `<brief_context>` block (`questionWithContext`) on every
  replay, regenerate included. The model's first turn goes to the question,
  not to `brief_context`, which stays for refreshing. It never crosses IPC,
  and `ASK_SAFETY_PREAMBLE` treats it as data. A failed read sends the
  question without one.
- **A selected Contact identifies the person for one question.** Type `@` in the Ask composer or select a Contact in Search before choosing Ask. The mention sends only the Contact ID and current readable display name. Ask can use that ID to look up records when the question needs evidence. The saved question holds the Contact selection. Hover its mention to open the profile card. An exact @ mention in answer text can open the selected Contact’s profile. A linked Contact chat can use its own Contact when the question has no explicit selection. Regenerate resolves it again, and each dispatch checks source eligibility.
- **A Contact-linked chat carries a Contact focus** (add-contact-ask-and-reply,
  D147 in [contact-conversation](designs/contact-conversation.md)): `prepareRun`
  reads the chat's link (`contactFocusOf`, `src/db/ask/chatContactLinks.ts`:
  the resolved Contact's display name and email, phone and handle
  identities) and `buildAskTranscript` puts one `<contact_focus>` block
  (`contactFocusText`, `src/ask/prompt.ts`: one JSON line, identities sorted,
  `<` escaped) ahead of the user turns for a question without an explicit mention. An explicit mention replaces the linked focus for that request. It is
  resolved when the question runs and never stored: not in
  `chat_messages.question`, not in `context_snapshot` (which stores the aggregate
  Brief context and any explicitly selected record IDs), so a rename, merge or split changes later questions only. It
  restricts no tool; `ASK_TOOL_RULES` says so. The read runs on main
  (`gstack-shortcut(dec-contact-focus-on-main)`, TODOS.md).
- **Routing:** `askRoute` (`src/main/ipc/ask.ts`) → `resolveAskRoute`
  (`src/llm/askRoute.ts`, which routes on the backend id); see core rule 5.
  A message records provider `anthropic`, `llmapi`, `openrouter` or `openai` (tier 1), or `local`
  (tier 0: Ollama; earlier answers from Bonsai keep reading as `local`). A cloud backend without its key is refused before any row or
  request (REV-24); answers an earlier version downgraded keep their "no API
  key" label. Default models:
  `claude-sonnet-5`, `DEFAULT_LLMAPI_MODEL` (`gpt-6-sol`, with `DEFAULT_LLMAPI_EFFORT`
  `none`; benchmark-fast-ask-models replaced `gemini-3.8-flash`), `nvidia/nemotron-3.5-lightning:free`, `DEFAULT_OPENAI_MODEL` (`gpt-6-sol`) and
  on Ollama the most recently modified installed model that can use tools (`src/shared/web/types/settings.ts`).
  `BRIEF_LLM_MODEL_T0` (the Ollama model)/`_T1`/`_LLMAPI` and `BRIEF_LLM_EFFORT_LLMAPI` override the defaults in any build
  (`resolveAskRoute` reads `process.env`); they are not in `FORWARD` in
  `scripts/dev-launch.cjs`, so they reach the dev bundle only through `.env`
  (shell exports do not survive `open`). A setting of
  `null` means "the default", so a default change reaches saved profiles; a
  saved name is a deliberate choice.
- **`max_tokens` is the model's own maximum** (Anthropic), read at runtime from
  `GET /v1/models/{id}` (`resolveMaxOutputTokens`, `src/llm/providers/types.ts`)
  and cached per process, failures included; `DEFAULT_MAX_OUTPUT_TOKENS`
  (32,000) is the fallback. No hardcoded table: a stale constant silently
  truncates answers. An abort propagates instead of being cached.
- **D46: nothing measures, caps or drops a prompt or a tool result**
  (`src/ask/runner.test.ts` sends 2 MB through unmodified). Don't add silent
  truncation.
- **Storage:** `chat_tool_calls` (per call; since migration 079 the result is an
  ordered manifest, `ask_tool_result_manifests`, of text segments and source
  segments owned by the records that supplied them, replayed on later turns),
  `chat_context_items` (`tool_call_id`, `sent_as` = `whole | snippet`; a
  snippet is upgraded in place when a later call sends the record whole),
  `chat_messages.notice`. Neither holds source text any more: what a tool sent
  is one exact representation (`source_evidence_representations`: sent text,
  sanitized metadata, attachment facts, snippet or whole) owned by the source
  version it came from, linked through `ask_source_version_refs`
  (`src/db/ask/sourceEvidence.ts`). Record-derived titles, participants, thread
  names and Contact card facts are segments owned by every record that
  supplied them. Tool copies attach to the ASSISTANT message and
  are built through `sourceEntryFromRead` (`src/mcp/sources.ts`).
  `buildAskTranscript` (`src/ask/prompt.ts`) replays the head branch; fixed rules
  (`ASK_SAFETY_PREAMBLE`, `ASK_TOOL_RULES`, `src/shared/web/askPrompt.ts`) precede the
  user's editable prompt (`DEFAULT_ASK_SYSTEM_PROMPT`).
  A sent snippet or whole record keeps its attachment summary or facts in its
  representation; the saved source renders it after a Keep Disconnect, and an
  old copy without facts says coverage is unknown. Ask's
  activity label is derived from stored `result_text`, distinguishing Contact
  results, empty or still-indexing listings, and errors. Expansion renders the
  exact stored result as escaped text.
- **Citations** are `{{cite:ID}}` placeholders parsed by the one parser in
  `src/shared/web/citations.ts`, and are checked against the records the model
  actually received on the head branch, not against the database: an invented
  id renders as plain text. Ask detail and the Assistant dock show citations as
  inline numbered chips without a repeated Sources list under the answer. The
  answer has no visible Brief label or blue left rule; its article names Brief for
  assistive technology. A Contact's Ask pane keeps its Sources disclosure.
- **Citation previews** (`renderer/components/ask/CitationPreview.tsx`) inspect
  only already-loaded frozen copies. `citationMapsByAnswer` carries the exact
  first-wins copy beside its title and destination URL for each answer on the branch;
  later copies never replace its evidence or authorize earlier citations. One
  nonmodal Popover per Ask surface opens immediately on mouse hover or focus,
  permits movement into its card with a 400 ms leave grace, and closes on
  reading scroll, branch/chat changes or anchor loss. Tab/ArrowDown enters its
  title link, then Tab reaches the footer action; Shift+Tab from the title
  returns to the citation. The title underlines on hover/focus and shares the
  chip's destination with the footer. Escape restores card focus to the citation
  without reopening. Cards
  fit without internal scrolling: 360 px width, up to 420 px available height,
  and adaptive title/excerpt lines preserve coverage and the open action. Mouse
  click and Enter follow the chip's destination; touch previews first.
  Slack, iMessage, WhatsApp, Gmail, Apple Mail and Outlook Mail message citations resolve the
  exact held record on activation and open its native context in Ask's right
  pane. An Outlook message no longer in a held folder (`held=0`) does not open. Chip, title and Open thread share this destination. Held messages need
  no Inbox membership, including archived-only mail and outgoing chats. The
  pane reuses Inbox's reader frame, histories, disclosures and media components.
  Above 900 CSS px it uses the same equal workspace split and reader width;
  at compact widths it replaces the visible Ask column while keeping Ask mounted.
  Closing restores the answer-only workspace with no right pane, preserving the draft and reading anchor. Pane
  navigation, Back and reload never send a question. Windows request 25 messages,
  with a server maximum of 50 and explicit earlier/later controls. Only the
  selected displayed message is automatically marked locally read; explicit
  unread wins and context expansion never marks the conversation. Missing
  account, missing message and invalid branch have distinct notices and View
  saved copy. Operational failures offer Retry while retaining loaded context.
  Legacy saved-source `?open=inbox` links redirect to this pane. Non-message citations open current source-specific details in the same pane. Apple/Google cards reuse their imported-card detail components; Slack profiles reuse the shared source-card reader. Every pane retains View saved copy.
  Excerpts use the weak saved-entry Markdown cache and saved coverage/status; inspecting a preview makes no live lookup,
  media grant, read mark or model request. Message activation uses held local records with no provider history access. Other sources retain their existing Content reader's on-demand preview and explicit-action rules.
  Live media authority belongs to the selected detail's existing main-owned
  grants, which are released on close, replacement or removal. Frozen copies
  never acquire that authority. MCP surface: no change (UI-only local thread reads).
  See [design](designs/citation-hover-previews.md) and
  validation.
- **Chats** (`src/db/ask/chats.ts`): every turn is a row with a `parent_id`; a
  regeneration inserts a sibling and moves `chats.head_message_id`, and an
  abandoned branch is never deleted. `depth` is stored. Main owns the stream
  (`src/main/ipc/ask.ts` validates and routes; `src/main/ipc/askRun.ts`
  runs the stream over an explicit `AskRunDeps`: a `brief:chat-delta` every
  50 ms, a row update every 500 ms or 400 characters), so a window reload
  cannot lose an answer; boot's
  `sweepInterruptedChats` turns a crashed `streaming` row into `interrupted`.
  The surface is `brief:askSend` / `askRegenerate` / `askCancel` /
  `getOllamaCatalog` / `getLlmapiModels` / `switchBranch`, the `brief:chat-tool` event and the chat
  handlers in `src/main/ipc/chats.ts`. There is no one-shot answer IPC (D53).
- **Ask on a Contact's page** (add-contact-ask-and-reply, D145–D146): the
  page's Ask pane runs the same `useAskSession` controller with its own visit
  slot (`contact-ask:<id>`) and `onCreated`, so a first send stays on the
  page, and the same `AskComposer`, `AskTurns` and `AnswerMessage`. A first
  `askSend` with `contactId` (refused beside a `chatId`, and only after the
  unconfigured-backend refusal) links the new chat in `chat_contact_links`
  inside `createChatWithFirstTurn`'s transaction. Links follow merges
  through `contact_id_redirects`; Delete contact unlinks and keeps the chat;
  deleting the chat cascades the link. `contactAskChats` (reader) lists a
  Contact's up to 20 chats, and `listChats`' `contactName` names the Contact
  in the Brief rail. A linked chat is an ordinary saved Ask chat: it opens at
  `/ask/:chatId`, and Ask still reads every connected source.
- **Ask evidence follows the source record's lifecycle** (retain-deleted-source-records;
  it replaces D45/D50's independent per-answer copies). A record deleted at
  source keeps its evidence readable, labelled Deleted at source, and fresh
  Search and Ask can still use its last acquired version. **Delete from Brief**
  on the record (or account Delete) denies its evidence from acceptance on and
  then removes every representation, legacy copy column and source segment it
  owns: the citation keeps its number and opaque identity and shows Deleted from
  Brief with no title, excerpt, date, attachment facts or link; a tool call keeps
  its real status and lists `purgedRecordIds`, its JSON staying valid with a
  `deletedFromBrief` marker in place of the record's object (a legacy result
  that cannot be split is replaced whole by an unavailable marker). Every
  window drops loaded evidence on `onSourceEvidencePurged`. Generated questions
  and answers are never edited, so a quotation already in an answer stays, and a
  later follow-up may read it as conversation text, never as renewed access
  (`ASK_SAFETY_PREAMBLE`, `ASK_TOOL_RULES`). `askRun.ts` rechecks evidence
  epochs before every provider request and after each tool completion, so no
  request after acceptance carries the purged evidence; a request already sent,
  backups and exports are not recalled. Deleting a chat removes its
  associations only; the versions belong to the record. A pre-079 legacy call
  that sent no records (`find_people`, grouped `count_records`, `list_threads`)
  keeps its legacy text: its names have no recorded owner, so a later record
  purge cannot remove them (design Migration, record-less exception). Saved
  evidence never re-enters retrieval (`src/mcp/tools/chatCopies.test.ts`).
- **Ask's e2e runs on real models** (D57): there is no stub provider in the
  app. One gate spec, `e2e/source-record-lifecycle.spec.ts`, drives the real
  Ask pipeline against a scripted OpenAI-compatible server it starts on loopback
  in the test process, reached as the user's Ollama through the test-only
  `BRIEF_OLLAMA_ORIGIN`; it checks evidence and dispatch, never model text.
  The Ollama, Claude, and LLM API tests in `e2e/qa-real-llm.spec.ts` skip without a running Ollama with a model that can use tools,
  `ANTHROPIC_API_KEY` or (opt-in `BRIEF_LLMAPI_QA=1`) `LLMAPI_API_KEY`, and
  check shape only, never the text (D58). `e2e/ask-llmapi-settings.spec.ts`
  covers the LLM API choice and its missing-key refusal without a model.
  `e2e/ask-openrouter-settings.spec.ts` covers OpenRouter's model selection, key controls, and missing-key refusal.
  With `BRIEF_OPENROUTER_QA=1` and `OPENROUTER_API_KEY`, the OpenRouter test in
  `e2e/qa-real-llm.spec.ts` asks a synthetic question in an isolated profile with no connected accounts. It verifies
  the `brief_context` tool call, the answer in the chat, and the stored route.
  `e2e/ask-backend-required.spec.ts` covers the refusal across Ask, Search,
  the dropdown and Settings. `e2e/ai-provider-vendor.spec.ts` covers the one-vendor
  AI provider tab and Ask on the loopback Ollama stub (`e2e/helpers/ollamaStub.cjs`,
  smoke `e2e/ollama-stub.spec.ts`). `e2e/helpers/scriptedModel.ts` is the shared
  scripted loopback model (`e2e/helpers/askLab.ts` launches an owned Ask lab
  on it), and `scripts/uat/scripted-model.ts` serves its named scenarios for
  computer UAT.
- **Preferences** (`src/main/prefs-store.ts`, version in `PREFS_VERSION`; v24 replaces the matching routes with
  `llm.matchingModels` and `llm.shortlistModel`, and reads a saved `llamacpp`, `ollama` or `local` backend as `ollama`
  with no model saved (simplify-ai-provider-settings D5,
  D9); v22 adds
  `llm.decisionModels` and `models.openai`, read as null from older files, and keeps `backend` as the AI provider;
  v21 adds `llm.priorityMatching`; v17 adds
  `efforts.llmapi`, the LLM API reasoning effort, read as null from older
  files and cleared by a model change; v16 adds
  `models.llmapi`, read as null from older files; v15 maps a
  saved `ollama` backend, or a pre-v11 `local` provider, to `llamacpp` with its
  default model and drops the Ollama tag; v14 added no field): `llm.ask` is
  `{backend, models: {openrouter, anthropic, openai, ollama, llmapi}, efforts: {llmapi}, systemPrompt}` (null model = the
  backend's default; an unknown saved backend reads as OpenRouter with
  `unavailableBackend`), plus
  `permissions` (per TCC category), `fda_check_pending` and `sourceEmbeddings`.
  v13 dropped `llm.briefs`; older files read as defaults. `brief:setPreferences`
  writes only `permissions` and `fda_check_pending`: models and the embedding
  download have their own controls, so a preference patch cannot start a download.

## Group suggestions and the Ask surface (refresh-people-and-suggest-groups)

Group suggestions use the AI provider, its Ask model and its key selected on the AI provider tab. They send one
tool-free request (`src/ask/groupSuggestions.ts`) with their own grouping instructions, which are separate from the Ask
instructions and do not change `ASK_TOOL_RULES`. They create no Ask chat. The read-only tool catalog is unchanged:
pending suggestions and drafts are not Contact Groups, `brief_context` lists committed Groups with the same fields, and a
pinned or archived Group stays visible to Ask. An accepted suggestion is an ordinary local Group.


## Teams citations

Ask finds saved Teams messages through the shared search index, as it finds other messages. All search filters apply. Ask cites a Teams message by its Teams citation ID (`teams:…`), the form that saved answers use. A citation opens the matching revision in its conversation or reply thread. Brief checks the account, access and revision again before it displays the text. Edits and deletion invalidate the original citation. Ask has no Teams write tool.
