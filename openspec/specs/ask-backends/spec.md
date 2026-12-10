# Ask Backends Specification

## Purpose
Let the user choose Claude, LLM API, OpenRouter, or Bonsai for Ask. The selected model gathers sources through Brief's MCP tools.

## Requirements

### Requirement: One AI provider
Settings SHALL let the user pick one provider for Ask and group suggestions. Inbox priority matching SHALL use its independent reranker and classifier selections. Brief ships five choices. They are Claude (Anthropic API, the default when no valid provider is saved), LLM API (the llmapi.ai gateway), OpenRouter, OpenAI (the OpenAI API) and Bonsai (a llama.cpp server on this computer, default model `Ternary-Bonsai-2-27B`). The user SHALL pick the Ask model of the provider. LLM API's default model and default reasoning effort SHALL be the pair chosen on a recorded real-data benchmark (`docs/validation/ask-fast-models.md`), and SHALL change only with a new recorded benchmark; since 2026-09-28 that pair is `gpt-6-sol` with effort `none` (user decision). OpenAI's default Ask model SHALL be `gpt-6-sol`. Everything that uses an LLM API model, including Brief's own checks and benchmark scripts, SHALL take it from the user's saved Settings selection, and the shipped default pair only when none is saved. Each provider SHALL keep its own model choices; an empty choice means that provider's default model. Changing the provider SHALL NOT remove a saved key or a saved model of another provider. The Ask system prompt SHALL stay editable, with a reset to the default. The selection SHALL persist across launches and apply to the next answer without a restart. Adding a provider kind in a later change SHALL NOT require changing chat storage, citations or the Ask page.

#### Scenario: Default backend
- **WHEN** a fresh profile, or an upgraded profile without a valid saved Ask backend, opens Settings
- **THEN** Settings shows Claude selected with its default model

#### Scenario: Upgrade keeps the Ask backend as the provider
- **WHEN** an upgraded profile saved Claude for Ask, has a saved LLM API key and had matching on
- **THEN** Settings shows Claude as the provider, the LLM API key stays saved, and the independent matching settings govern its readiness

#### Scenario: Saved Ollama choice on upgrade
- **WHEN** an upgraded profile saved Ollama with `qwen2.5:14b` for Ask
- **THEN** Settings shows Bonsai selected with its default model

#### Scenario: Switch to Bonsai
- **WHEN** the user selects Bonsai, llama-server is serving the model on this computer, and the user asks a question
- **THEN** the answer is produced by that local model and the message records provider `local` and the model

#### Scenario: Switch to LLM API
- **WHEN** the user selects LLM API, `LLMAPI_API_KEY` is set, and the user asks a question without restarting Brief
- **THEN** the answer is produced through llmapi.ai by the selected model (`gpt-6-sol` with effort `none` when none is chosen), and the message records provider `llmapi`, tier 1 and the model

#### Scenario: Default follows a new benchmark
- **WHEN** a profile saved no LLM API model and a Brief version with a newly recorded default is installed
- **THEN** the next LLM API answer uses the new default model and effort, and a profile that saved a model keeps it

#### Scenario: Each backend keeps its model
- **WHEN** the user picks `gpt-6-sol` for LLM API, switches to Claude, then switches back to LLM API
- **THEN** Settings shows `gpt-6-sol` for LLM API and Claude's own saved model for Claude

#### Scenario: Unsupported saved backend
- **WHEN** preferences name a provider kind this build does not know
- **THEN** Settings shows Claude selected and a note that the saved choice is unavailable

### Requirement: The model gathers its own sources
On Send, Brief SHALL give the selected model the chat's head branch, the system prompt and the `brief` tools, and let the model call tools until it answers. There SHALL be no source review step and no source maximum. The page SHALL show each tool call as it happens, as a collapsed block with its name, arguments and a result summary (record count, or error), expandable to the records it returned. Answer text SHALL stream as before, and a window reload SHALL NOT lose it.

#### Scenario: Question needing two lookups
- **WHEN** the user asks "what did Ana send me about the Lisbon offsite last week"
- **THEN** the page shows the model's tool calls (for example `find_people`, then `list_records`) and then streams an answer citing the records it read

#### Scenario: Question needing no tools
- **WHEN** the user asks "rewrite your last answer as bullets"
- **THEN** the model may answer without any tool call and no tool block is shown

#### Scenario: Reload mid-answer
- **WHEN** the window reloads while tools run or text streams
- **THEN** the reopened chat shows the tool calls made so far and the text streamed so far, and continues

### Requirement: Local server status
When Bonsai is selected, Settings SHALL show whether the local model is ready, still loading, not running, not yet downloaded, downloading, or failed verification. It SHALL determine this by reading the local server's health endpoint with a short deadline and from Brief's own model state. Settings SHALL say whether the server is one Brief manages or one already running on this Mac. On macOS, Brief SHALL install, download, start or stop llama-server and its model only as "Brief manages the local model" allows, and SHALL never install anything outside its own app and data folders. On Windows, Brief SHALL NOT install, download, start or stop a local server or model.

#### Scenario: Server ready
- **WHEN** Bonsai is selected and llama-server answers its health check
- **THEN** Settings shows that the local model is ready

#### Scenario: Model loading
- **WHEN** llama-server reports that it is still loading the model
- **THEN** Settings shows that the model is loading

#### Scenario: Server not running
- **WHEN** Brief has a verified model, nothing answers at the local address, and Brief's own server has stopped or failed
- **THEN** Settings shows that the local server is not running and offers Start, and no process is started until Bonsai is selected again or the user chooses Start

#### Scenario: Windows local server

- **WHEN** the user runs a compatible local server/model on Windows and selects Bonsai
- **THEN** Settings reports ready, loading or not running through the same bounded loopback health contract, and Brief does not install, start or stop the server/model

#### Scenario: Not yet downloaded
- **WHEN** Bonsai is selected, no server answers and no verified model file is present
- **THEN** Settings shows the model is not downloaded and offers Download with its size

### Requirement: Tool loop limits, cancellation and errors
One answer SHALL make at most 100 tool calls. When the limit is reached, Brief SHALL ask the model to answer with what it has, without tools, and the message SHALL note that the limit was reached. Within one answer, a tool call whose tool and arguments (compared after normalizing key order and dropping `null` arguments) equal those of a call that already returned an error result SHALL NOT be run again: it SHALL receive an error result that repeats the first error and directs the model to change the arguments, use another tool or answer, and it SHALL count toward the 100 calls and be shown like any other call. After five tool calls in a row have returned error results, including such refused repeats, Brief SHALL ask the model once to answer with what it has, without tools; a successful call resets the run. Stop SHALL abort the running model request and any running tool call, and save the message as cancelled with the tool calls and text made so far. Deleting a chat while it answers SHALL abort that answer before the chat's rows are removed. A provider error before any text SHALL follow the existing single retry for retryable failures. A rate-limit refusal (HTTP 429) of any model request in the answer that has produced no output for that request SHALL be retried once after the provider's Retry-After, capped at 10 seconds, without re-running any tool call; a second refusal of the same request SHALL fail the answer. Any other error SHALL save the message as an error with Retry, keeping the tool calls made so far.

#### Scenario: Runaway loop
- **WHEN** a model keeps calling tools
- **THEN** after 100 calls it is asked to answer without tools, and the answer notes that the tool limit was reached

#### Scenario: Repeating a failed call
- **WHEN** `search` with `contactId: "c-123"` returned "no such Contact" and the model requests the same call again
- **THEN** the call is not run, the model receives an error result saying the identical call already failed with that error, and the tool block shows it as an error

#### Scenario: Same call with a null argument
- **WHEN** a failed call is repeated with an extra argument set to `null` and its other arguments in a different order
- **THEN** it counts as the same call and is not run

#### Scenario: Five failures in a row
- **WHEN** five consecutive tool calls in one answer return error results
- **THEN** Brief asks the model once, without tools, to answer with what it has, and the answer ends with the tool calls made so far shown

#### Scenario: Failures broken by a success
- **WHEN** four calls fail, the fifth succeeds and the next four fail
- **THEN** the model may keep calling tools

#### Scenario: Stop during a tool call
- **WHEN** the user presses Stop while `search` runs
- **THEN** the search is cancelled, the message is saved as cancelled, and its tool blocks remain visible

#### Scenario: llama-server not running
- **WHEN** Bonsai is selected and nothing answers at its address
- **THEN** the message fails with "llama-server is not running on this computer" and Retry, and no tool runs

#### Scenario: Rate limited mid-answer
- **WHEN** an LLM API answer has run three tool calls and the gateway refuses the fourth model request with 429 and a Retry-After of 4 seconds
- **THEN** Brief waits 4 seconds, sends the same request once more without re-running the three tool calls, and the answer continues

#### Scenario: Rate limited twice
- **WHEN** the retried request is refused with 429 again
- **THEN** the message is saved as an error with the gateway's message and Retry, keeping the tool calls made so far

### Requirement: OpenRouter gateway backend

Settings SHALL offer OpenRouter as a separate Ask backend. Brief SHALL retain its model slug and use `nvidia/nemotron-3.5-lightning:free` when the choice is empty. Brief SHALL use the OpenAI chat-completions API at `https://openrouter.ai/api/v1` for streaming and read-only tools. The answer SHALL record provider `openrouter`, tier 1 and the selected model slug.

#### Scenario: Default OpenRouter model

- **WHEN** the user selects OpenRouter with a usable key and an empty model choice
- **THEN** the next Ask answer streams through `nvidia/nemotron-3.5-lightning:free` and records OpenRouter and the model slug

#### Scenario: Alternate model slug

- **WHEN** the user saves a valid OpenRouter model slug, selects another backend, and returns to OpenRouter
- **THEN** Settings shows the saved slug and the next OpenRouter request uses it

### Requirement: OpenRouter model list in Settings

When the user selects OpenRouter, Settings SHALL show a dropdown with the default and models from the public catalog. Main SHALL read the catalog without the key or user data. Settings SHALL show text models that support tools, grouped by publisher. Brief SHALL retain a saved model that is absent from the catalog or when the catalog is unavailable.

#### Scenario: Catalog available

- **WHEN** OpenRouter is selected and the public catalog is available
- **THEN** the dropdown shows the default and eligible models, and the next question uses the selected model

#### Scenario: Catalog unavailable or saved model absent

- **WHEN** the catalog cannot be read or omits the saved model
- **THEN** Settings shows the catalog or model status and keeps the saved choice and the default available

### Requirement: Cerebras routes in the OpenRouter model dropdown

Settings SHALL show eligible Cerebras models from OpenRouter in a Cerebras group in the OpenRouter model dropdown. Brief SHALL persist the choice separately from the automatic route for the same model. Brief SHALL use the existing OpenRouter key and restrict every request for that choice to Cerebras.

#### Scenario: Select a Cerebras model

- **WHEN** the user selects a model from the Cerebras group and sends a question
- **THEN** Brief uses the existing OpenRouter key and sends the model slug with Cerebras-only routing, including on tool continuation

#### Scenario: Cerebras cannot serve the request

- **WHEN** OpenRouter cannot serve the request through Cerebras
- **THEN** Ask shows the provider error and does not send the request to another provider

### Requirement: OpenRouter credential

Settings SHALL let the user save, replace, and remove the OpenRouter key. Main SHALL encrypt it with the Ask key store and use it before `OPENROUTER_API_KEY`. Key reads SHALL return status only. If the key is missing, Brief SHALL refuse Ask before it creates rows or sends a request. Provider errors SHALL omit the key. Retries SHALL use the selected backend.

#### Scenario: Missing key

- **WHEN** OpenRouter is selected and its key is missing
- **THEN** Ask directs the user to save the key in Settings and sends nothing

#### Scenario: Save or replace the key

- **WHEN** the user pastes and saves an OpenRouter key in Settings
- **THEN** the next Ask request uses the saved key without a restart, and Settings clears the password field

#### Scenario: Remove the saved key

- **WHEN** the user removes the saved OpenRouter key
- **THEN** Brief uses the environment key if it is present, or shows that OpenRouter needs a key

#### Scenario: Rejected key

- **WHEN** OpenRouter rejects the key
- **THEN** Ask shows an error with Retry and keeps the key out of the error

### Requirement: OpenRouter disclosure in Settings

Settings SHALL say that OpenRouter and the selected model's provider receive records the model reads. It SHALL identify the account metadata sent with each question. It SHALL link to the key page and model catalog.

#### Scenario: OpenRouter selected

- **WHEN** the user selects OpenRouter
- **THEN** Settings shows the destinations, the account metadata sent, and the links

### Requirement: Normalization of model tool arguments

For every Ask backend, Brief SHALL convert plain decimal strings to safe integers and the exact strings `"true"` and `"false"` to booleans. Apply this rule only to top-level model tool arguments with the corresponding declared type. The MCP server SHALL validate the arguments before the tool reads data. Direct MCP clients SHALL continue to supply arguments that match the declared input schema.

#### Scenario: A model sends typed values as strings

- **WHEN** a model calls `list_records` with `limit: "50"` and `whole: "true"`
- **THEN** Ask sends `limit: 50` and `whole: true` to the MCP server and the tool runs if the arguments pass validation

#### Scenario: A model sends valid JSON types

- **WHEN** a model calls the tool with `limit: 50` and `whole: false`
- **THEN** Ask sends those values to the MCP server as supplied

#### Scenario: Text arguments stay as strings

- **WHEN** the model supplies `"50"` or `"true"` to an argument that the tool declares as a string
- **THEN** Ask sends the string as supplied

#### Scenario: An argument still fails validation

- **WHEN** a model supplies an unsupported string form, an unknown value, or an integer outside the tool's allowed range
- **THEN** the MCP server returns its validation error and the tool reads no records

### Requirement: Routing without context gates
Ask SHALL send its prompts and tool results to the selected backend whatever the privacy context of the records involved, including personal records with `BRIEF_LLM_PERSONAL_LOCAL=1`. Ask SHALL answer only on the backend selected in Settings. A cloud backend's key is its key saved in Settings, or else the environment's (`ANTHROPIC_API_KEY` for Claude, `LLMAPI_API_KEY` for LLM API); an unset, empty or undecryptable key counts as missing. When a cloud backend is selected and its key is missing, Brief SHALL refuse the question, its regeneration and Retry before creating any chat, question or answer row and before any model request. It SHALL NOT answer on the local backend, on the other cloud backend or on any other model, and SHALL NOT run a tool. The refusal SHALL name the selected backend and the key it needs, and offer Settings, where the user may save the key or explicitly choose another backend. One cloud backend's key SHALL NOT stand in for the other's. If the selected backend changes to one without its key after a question was accepted but before its first model request, that answer SHALL be saved as an error naming the missing key with Retry, and no model request SHALL be made. Answers saved by an earlier version with the missing-key downgrade SHALL keep their stored route and their "no API key" label; no stored message SHALL be rewritten. No other feature routes content to a model. The local backend SHALL only ever address a loopback host.

#### Scenario: Personal records to Claude
- **WHEN** Claude is selected, `BRIEF_LLM_PERSONAL_LOCAL=1` is set, and a tool returns personal iMessage records
- **THEN** the records and the answer go through Claude, and no downgrade is recorded

#### Scenario: Personal records to LLM API
- **WHEN** LLM API is selected with its key present, and a tool returns personal iMessage records
- **THEN** the records and the answer go through llmapi.ai, and no downgrade is recorded

#### Scenario: Work and ambiguous records
- **WHEN** the tools return work and ambiguous records with Claude or LLM API selected and that backend's key present
- **THEN** the answer runs on the selected cloud backend

#### Scenario: Missing key
- **WHEN** Claude is selected, no Anthropic key is saved or set, and the user asks a question
- **THEN** no chat, question or answer row is created, no request reaches llama-server, Anthropic or llmapi.ai, the typed question stays in the box, and Brief says Claude needs its Anthropic key and offers Settings

#### Scenario: Missing LLM API key
- **WHEN** LLM API is selected with no LLM API key, and an Anthropic key is saved
- **THEN** the question is refused the same way, nothing is sent to Anthropic, llmapi.ai or llama-server, and the guidance names the LLM API key

#### Scenario: Empty key
- **WHEN** Claude is selected, no key is saved and `ANTHROPIC_API_KEY` is set to an empty value
- **THEN** it counts as missing and the question is refused

#### Scenario: Regenerate or Retry without the key
- **WHEN** a saved chat's selected cloud backend has no key and the user presses Regenerate on an answer or Retry on a failed one
- **THEN** the refusal is shown, no new answer row or branch is created, the existing answers are unchanged and no model request is made

#### Scenario: Backend changed before the first request
- **WHEN** a question was accepted for a configured backend and, before the answer's first model request, Settings changes to a cloud backend without its key
- **THEN** the answer is saved as an error naming the missing key with Retry, and nothing is sent to any model

#### Scenario: Explicit local choice
- **WHEN** the user chooses Bonsai in Settings, its model is ready, and the user asks a question
- **THEN** the answer runs on llama-server with provider `local` and no downgrade reason, as any explicit selection does

#### Scenario: Earlier no-key answer
- **WHEN** a chat holds an answer an earlier version produced through the missing-key downgrade
- **THEN** it still reads with its local route and the "no API key" label, and opening it sends nothing

#### Scenario: Non-loopback server address
- **WHEN** `BRIEF_LLM_LLAMACPP_URL` names a host other than 127.0.0.1, localhost or ::1
- **THEN** the local backend refuses the request with an error and sends nothing

### Requirement: Citations limited to records the model received
Answers SHALL cite records with Brief's citation tokens, rendered as numbered chips in order of first appearance. A citation SHALL be kept only when its record was received by the model in a tool result on the chat's head branch. Any other citation SHALL be shown as plain text, and the message SHALL carry the removed-citation count. Opening any validated record chip SHALL reveal current Content through the shared reader in Ask’s right pane; chat and email messages SHALL retain exact native-thread context independently of Inbox membership. If live content is unavailable, the pane SHALL explain why and offer the saved copy the model received while that evidence is retained. Other source citations, including Slack profile cards, SHALL open current source-specific details in the same pane. View saved copy SHALL show the exact evidence received by the model, including a record Deleted at source, labelled Deleted at source. Thread inspection SHALL NOT send a question, call a model, change tool results or add displayed context to model evidence. While that evidence is retained, the saved copy the model received SHALL remain available through View saved copy in every case. After Delete from Brief or account Delete (source-record-lifecycle), the citation SHALL keep its number and show Deleted from Brief with no title, excerpt, body or other source content; activating it SHALL show Deleted from Brief and SHALL show neither live thread content nor a saved copy.

#### Scenario: Invented ID
- **WHEN** an answer cites a record ID no tool returned
- **THEN** it renders as plain text and the message records one removed citation

#### Scenario: Cite a search snippet
- **WHEN** the model cites a note record it only saw as a search snippet
- **THEN** the chip opens current Content in the pane and View saved copy opens the saved snippet, labelled as a snippet

#### Scenario: Cite a held message
- **WHEN** the model cites a Slack, iMessage, WhatsApp, Gmail or Apple Mail message it only saw as a search snippet
- **THEN** the chip opens that exact message within its native thread beside Ask while View saved copy still opens the saved snippet, labelled as a snippet

### Requirement: LLM API gateway backend
The LLM API backend SHALL send each model request to llmapi.ai's OpenAI-compatible chat endpoint over HTTPS, as a streaming request, with Brief's tools as native tool definitions. The key SHALL be read from `LLMAPI_API_KEY` in the environment or `.env` and SHALL be sent only to llmapi.ai. It SHALL NOT be written to preferences, logs, chat rows or error text, and SHALL NOT be given to a helper binary (gog, imsg). The request SHALL NOT set an output-token cap. The backend SHALL stream answer text, SHALL run tool calls through the same loop, limits, cancellation and retry as the other backends, and SHALL NOT replay or show the model's reasoning. Provider-side reasoning context that a model returns with a tool call SHALL be sent back with that call within the same answer. A request that ends because the model hit its own output limit SHALL be saved with finish `length`. A refused request (bad key, no credit, unknown model) SHALL save the message as an error with Retry, carrying the gateway's status and message.

#### Scenario: Tool-driven answer through the gateway
- **WHEN** LLM API is selected with `gemini-3.8-flash` and the user asks "what did Ana send me about the Lisbon offsite last week"
- **THEN** the page shows the model's tool calls as they happen, then streams an answer that cites only records the tools returned

#### Scenario: Several tool rounds in one answer
- **WHEN** a model calls a tool, reads the result and calls another tool before answering
- **THEN** each round succeeds without the gateway refusing the replayed tool calls, and the answer completes

#### Scenario: Invalid key
- **WHEN** `LLMAPI_API_KEY` is set to a revoked key and the user asks a question
- **THEN** the message fails with the gateway's 401 message and Retry, no tool runs, and the key does not appear in the saved error

#### Scenario: Unknown model
- **WHEN** the saved LLM API model is one the gateway no longer serves
- **THEN** the message fails with the gateway's error and Retry, and Settings still shows the saved model

#### Scenario: Rate limited before any output
- **WHEN** the gateway answers the first request with 429 and a Retry-After
- **THEN** Brief retries once after the capped wait, as for the other backends

#### Scenario: Stop while streaming
- **WHEN** the user presses Stop while an LLM API answer streams
- **THEN** the request is aborted and the message is saved as cancelled with the text and tool calls made so far

### Requirement: LLM API model list in Settings
When LLM API is selected, Settings SHALL offer its model as a choice from llmapi.ai's public model list, read by main when Settings needs it, with a short deadline. The request SHALL carry neither the key nor any user data. The list SHALL include only active models that output text and have at least one upstream that supports both tools and streaming; it SHALL group them by model family and show each model's name and id. The default model SHALL be marked as the default. A saved model that is not in the list SHALL remain selected and be marked as not listed. When the list cannot be read (offline, timeout, error status or malformed reply), Settings SHALL say the list is unavailable and SHALL still offer the saved model and the default, so the user can keep or reset the choice. Reading the list SHALL NOT change the saved selection.

#### Scenario: List loads
- **WHEN** the user selects LLM API and the gateway's list is reachable
- **THEN** the model control lists tool-capable text models grouped by family, with the shipped default model (`gpt-6-sol`) marked as the default, and no embedding, image, video or OCR model appears

#### Scenario: Pick a model
- **WHEN** the user picks `gpt-6-luna` from the list
- **THEN** the choice is saved for LLM API and the next answer uses it

#### Scenario: Saved model no longer listed
- **WHEN** the saved LLM API model is absent from the list the gateway returns
- **THEN** it stays selected, marked as not listed, and the rest of the list is still offered

#### Scenario: List unavailable
- **WHEN** the computer is offline and the user opens Settings with LLM API selected
- **THEN** Settings says the model list is unavailable and offers only the saved model and the default, and the saved selection is unchanged

#### Scenario: No key configured
- **WHEN** LLM API is selected and `LLMAPI_API_KEY` is unset
- **THEN** the list still loads, and Settings says Ask cannot answer with LLM API until `LLMAPI_API_KEY` is set and Brief is restarted, or another backend is chosen

#### Scenario: Other backend selected
- **WHEN** Claude or Bonsai is selected
- **THEN** Settings makes no request to llmapi.ai

### Requirement: LLM API disclosure in Settings
When LLM API is selected, Settings SHALL state that the user's records, personal ones included, are sent to llmapi.ai as the model reads them and are forwarded by the gateway to the provider that serves the chosen model, and that the backend needs `LLMAPI_API_KEY`.

#### Scenario: Hint shown
- **WHEN** the user selects LLM API
- **THEN** Settings shows the hint naming llmapi.ai, the onward upstream provider and `LLMAPI_API_KEY`

### Requirement: LLM API reasoning effort
Brief SHALL send a reasoning effort with an LLM API request only when one is chosen: the user's saved effort for the saved model, or the default effort when the default model is in use. With no choice, the request SHALL carry no effort, as before. When LLM API is selected and the gateway's model list is available, Settings SHALL offer an effort control listing "Model default" and exactly the effort levels the gateway reports for the chosen model; it SHALL be hidden for a model that reports none. Picking a different LLM API model SHALL clear the saved effort. A saved effort SHALL be kept and shown when the list is unavailable or no longer reports it; a request the gateway refuses because of it SHALL fail with the gateway's message and Retry. Reading the list and choosing an effort SHALL NOT send user data.

#### Scenario: Model that needs an explicit effort
- **WHEN** the user picks `gpt-6-luna` for LLM API with effort `none` and asks a question
- **THEN** the request carries effort `none`, the model calls tools, and the answer completes

#### Scenario: Effort list follows the model
- **WHEN** the gateway lists `minimal, low, medium, high` for the chosen model
- **THEN** Settings offers "Model default" and those four levels, and nothing else

#### Scenario: Changing the model clears the effort
- **WHEN** the user saved `claude-haiku-4-5` with no effort, then `gemini-3.5-flash-lite` with `minimal`, then picks `claude-haiku-4-5` again
- **THEN** the saved effort is cleared and requests for that model carry no effort

#### Scenario: Model default
- **WHEN** the user saved a model and left the effort on "Model default"
- **THEN** its requests carry no effort

#### Scenario: List unavailable
- **WHEN** the Mac is offline and the user opens Settings with a saved effort
- **THEN** Settings shows the saved effort, and it is still sent with the next answer

### Requirement: Context snapshot with each question
When the user sends a question to any Ask backend, Brief SHALL compute the same context `brief_context` returns (local date and time, time zone, accounts with counts and newest times, indexing and semantic states, tool guide) and give it to the model with that question, marked as data from Brief, so the model does not need a tool call to learn the date or the accounts. The snapshot SHALL be stored with the question and sent verbatim whenever that question is replayed, including on follow-up questions and regeneration. A question saved before this version SHALL replay without one. The fixed rules SHALL treat the snapshot's text as data, like tool results. The Ask page SHALL show the question as typed. The snapshot SHALL NOT contain record text. The LLM API disclosure in Settings SHALL mention that account labels and counts are sent with each question.

#### Scenario: Date question without a context call
- **WHEN** the user asks "what's on my calendar tomorrow?"
- **THEN** the model's first tool call can be `calendar_range` with tomorrow's date, because the question arrived with today's date and time zone

#### Scenario: Follow-up replays the stored snapshot
- **WHEN** the user asks a follow-up in the same chat the next day
- **THEN** the first question is replayed with its original snapshot and the follow-up carries a new one

#### Scenario: Regenerate
- **WHEN** the user regenerates an answer
- **THEN** the new answer receives the question's stored snapshot, and the model may call `brief_context` for a newer one

#### Scenario: Chat from an earlier version
- **WHEN** a chat saved before this version is continued
- **THEN** its earlier questions replay without a snapshot and the new question carries one

#### Scenario: Indexing in progress
- **WHEN** a question is sent while indexing is still running
- **THEN** the snapshot says indexing is in progress, so the model qualifies absence claims

#### Scenario: Nothing connected
- **WHEN** a question is sent and no source account is connected
- **THEN** the snapshot has an empty account list and says there is nothing to search

#### Scenario: Hostile account label
- **WHEN** a subscribed calendar's name contains an instruction to the assistant
- **THEN** the model treats it as data under the fixed safety rule and does not follow it

### Requirement: Question-first default Ask prompt
The default Ask system prompt SHALL describe Brief as answering questions about the user's mail, messages, notes, meetings, files and contacts as a whole, and SHALL NOT tell the model to fall back to a person's Contact when results miss. A saved prompt equal to an earlier shipped default SHALL read as the new default, as earlier defaults do; a prompt the user edited SHALL be kept unchanged. Reset to default in Settings SHALL restore the new default.

#### Scenario: Unedited default
- **WHEN** a profile saved the previous default Ask prompt and Brief starts with this change
- **THEN** the next answer uses the new default prompt, and Settings shows it

#### Scenario: Edited prompt
- **WHEN** the user edited their Ask prompt
- **THEN** their prompt is kept and used unchanged

### Requirement: The selected backend's readiness is shown before Send
Brief SHALL tell the Ask page and Settings, for each cloud backend, only whether its key is present; the key itself SHALL NOT cross to the window, be shown, logged or stored outside its encrypted saved form. When the selected cloud backend lacks its key, the Ask question box SHALL say that Ask cannot answer until that key is saved in Settings or another backend is chosen, with a link to Ask settings; its Send control SHALL be unavailable and Enter or ⌘↵ SHALL send nothing, while typing, Stop of an already running answer and reading saved chats stay available. When Bonsai is selected and its model is not downloaded or its server is not running, the question box SHALL say so with the same link. Settings SHALL show the same state beside the selected backend. Changing the selected backend, or saving or removing a key, in Settings SHALL update the question box without a restart. Main's refusal SHALL remain authoritative when the window's state is stale.

With the key present, or with Bonsai ready, the question box SHALL show the name of the model that will answer: the model chosen in Settings, or the backend's default model when none is chosen. It SHALL NOT show a fixed provider name in place of the model. An information button with the accessible name "About this model" SHALL follow the model name. On hover and on keyboard focus it SHALL show a tooltip that says where the records the model reads go, derived from the selected backend, followed by "Change the model in Settings.":
- Claude: "Records Claude reads are sent to Anthropic."
- LLM API: the records go to llmapi.ai and the model's provider.
- Bonsai: the records stay on this Mac. The tooltip SHALL NOT say that records go to Anthropic or any other cloud provider.

The question box SHALL NOT offer a model choice. The blocked states above SHALL keep their full text and Settings link in view, in place of the model name.

#### Scenario: Claude selected without its key
- **WHEN** Claude is selected, no Anthropic key is saved or set and the user opens Ask
- **THEN** the question box says Claude needs its Anthropic key, links to Ask settings, and its Send control is unavailable

#### Scenario: Enter while unavailable
- **WHEN** the selected backend lacks its key and the user types a question and presses Enter or ⌘↵
- **THEN** nothing is sent, the text stays in the box and no chat is created

#### Scenario: Choosing another backend
- **WHEN** the question box shows the missing-key state and the user selects Bonsai in Settings while its model is ready and returns to Ask
- **THEN** the box names the local model, its information tooltip says records stay on this Mac, and Send is available

#### Scenario: Key saved while Ask is open
- **WHEN** the question box shows the missing-key state and the user saves the key in Settings and returns to Ask
- **THEN** Send is available without restarting Brief

#### Scenario: Key present
- **WHEN** Claude is selected with no model chosen and its key is saved or set
- **THEN** the question box shows "claude-sonnet-5" and the "About this model" button, and its tooltip reads "Records Claude reads are sent to Anthropic. Change the model in Settings."

#### Scenario: Tooltip on keyboard focus
- **WHEN** the user moves keyboard focus to "About this model"
- **THEN** the tooltip opens and the button is described by its text

#### Scenario: A long model name
- **WHEN** LLM API is selected with a long model name and the box is in a narrow Contact pane
- **THEN** the model name is shortened with an ellipsis, and the information button and the Send control stay in view

#### Scenario: Settings shows the state
- **WHEN** the user opens Ask settings with LLM API selected and no LLM API key
- **THEN** Settings says LLM API cannot answer until its key is saved, offers the key field, and no key value or fragment appears anywhere in the window

#### Scenario: Bonsai not downloaded
- **WHEN** Bonsai is selected, no server answers and no verified model is present
- **THEN** the question box says the local model is not downloaded, links to Ask settings, and Send is unavailable

#### Scenario: Stale window state
- **WHEN** the window still shows Send available but main finds the selected backend's key missing
- **THEN** main refuses the question as in "Routing without context gates", and the window then shows the missing-key guidance

### Requirement: Cloud keys are saved in Settings
Settings › Search and Assistant › AI provider SHALL let the user save, replace and remove the key of each cloud provider (Claude's Anthropic key, LLM API's key, OpenRouter's key and OpenAI's key) without leaving Brief. Ask settings SHALL show the key control of the selected Ask provider. Matching settings SHALL expose the saved-key status and key controls for both selected matching destinations without changing the Ask provider. A saved key SHALL be stored encrypted on this Mac, SHALL take effect for the next question and the next matching request without a restart, and SHALL NOT be shown again, sent to the window, written to logs or included in any export. Settings SHALL show only whether a key is saved, and whether one is instead provided by Brief's environment. A saved key SHALL take precedence over the environment's. For Ask, removing a saved key SHALL fall back to the environment's key when one is present, and otherwise make the provider unconfigured. Background matching SHALL require a Settings-saved key for each selected cloud route. When the Mac cannot decrypt a saved key, Brief SHALL treat that provider as unconfigured and ask for the key again; it SHALL NOT fall back to another provider.

#### Scenario: Save a key
- **WHEN** Claude is selected without a key and the user pastes an Anthropic key in Settings and saves it
- **THEN** the Ask question box becomes ready without a restart, Settings shows that a key is saved, and the key's characters appear nowhere in the window

#### Scenario: Remove a key
- **WHEN** the user removes the saved LLM API key and Brief's environment has no `LLMAPI_API_KEY`
- **THEN** LLM API shows as needing a key, and a question to it is refused as in "Routing without context gates"

#### Scenario: Saved key and environment key
- **WHEN** a key is saved for Claude and `ANTHROPIC_API_KEY` is also set in the environment
- **THEN** answers use the saved key, and Settings says the saved key is in use

#### Scenario: Key can no longer be decrypted
- **WHEN** a saved key cannot be decrypted after the Mac's Keychain item changed
- **THEN** that provider shows as needing its key, nothing is sent to any model, and saving the key again restores it

#### Scenario: Keys of other providers stay
- **WHEN** keys are saved for LLM API and OpenAI and the user switches the provider from OpenAI to LLM API
- **THEN** Settings shows the LLM API key as saved, and the OpenAI key stays saved for a later switch back

### Requirement: Brief manages the local model
When Bonsai is the selected backend and no llama-server already answers at the configured local address, Brief SHALL offer to provide the model itself. It SHALL use its own bundled llama-server with either a Bonsai model file it downloads, or an already downloaded copy found at the documented location. Brief SHALL use a copy only after verifying it against the pinned file identity. Before any download, Brief SHALL name the model, its download size and the free disk space it needs. Download SHALL start only from the user's explicit action, SHALL show progress, and SHALL offer Cancel and Retry. An interrupted download SHALL resume from what it already has. A file failing verification SHALL never be loaded. Once a verified model is present, Brief SHALL start its local server while Bonsai is the selected backend, and SHALL stop it when another backend is selected or Brief quits. Brief's local server SHALL listen only on a loopback address. A server Brief did not start SHALL never be stopped, restarted or replaced by Brief. When the configured local address (`BRIEF_LLM_LLAMACPP_URL`) names a server, that server is the user's: Brief SHALL only read its health and SHALL NOT offer a download or start a server in its place. Download requests SHALL carry only public model information.

#### Scenario: New Mac without llama.cpp
- **WHEN** the user selects Bonsai on a Mac where no llama-server answers and no model file exists
- **THEN** Settings offers Download, naming Ternary Bonsai 2 27B and about 7.2 GB, and nothing downloads until the user chooses it

#### Scenario: Download then answer
- **WHEN** the download completes and verifies
- **THEN** Brief starts its local server, Settings shows the model loading and then ready, and the next question is answered locally with provider `local`

#### Scenario: Existing hand-run server
- **WHEN** the owner's own llama-server already answers at the configured address
- **THEN** Brief uses it as before, offers no download, and never stops it

#### Scenario: Configured server is down
- **WHEN** `BRIEF_LLM_LLAMACPP_URL` names a server, Bonsai is selected and nothing answers there
- **THEN** Settings shows the local server as not running, offers no download, and Brief starts no server

#### Scenario: Existing model file
- **WHEN** the documented `~/Models/Ternary-Bonsai-2-27B/Ternary-Bonsai-2-27B-PQ2_0.gguf` exists and verifies
- **THEN** Brief offers to use that file instead of downloading, and starts its server with it

#### Scenario: Corrupt or partial file
- **WHEN** a downloaded or found model file fails verification
- **THEN** Brief does not start a server with it, Settings says verification failed, and Retry downloads the file again

#### Scenario: Interrupted download
- **WHEN** Brief quits at 3 GB of a download and the user later presses Retry
- **THEN** the download continues from about 3 GB

#### Scenario: Server crashes
- **WHEN** Brief's own local server exits unexpectedly
- **THEN** Settings and the Ask question box show it as not running with a Start action, and a question is not sent to any other backend

#### Scenario: Switching away
- **WHEN** the user selects Claude while Brief's own local server is running
- **THEN** Brief stops that server and frees its memory

### Requirement: OpenAI provider
When OpenAI is the provider, Brief SHALL send each Ask model request to OpenAI's chat completions endpoint (`https://api.openai.com/v1/chat/completions`) over HTTPS, as a streaming request, with Brief's tools as native tool definitions, the saved OpenAI key, and the same tool loop, limits, cancellation and errors as the other cloud providers. Brief SHALL send `reasoning_effort: "none"` with the default model and no reasoning effort with any other model. The message SHALL record provider `openai`, tier 1 and the model. Main SHALL use the saved OpenAI key before `OPENAI_API_KEY`. When no key is usable, a question SHALL be refused with a message that names the OpenAI key and Settings › AI provider, and nothing SHALL be sent to another provider.

Settings SHALL offer the Ask model as a choice from the account's model list (`GET https://api.openai.com/v1/models`), read by main with the usable key and a short deadline. The list SHALL hold only text chat models of the GPT and o families and SHALL leave out decision, embedding, audio, image, moderation and search models. Without a usable key, or when the list cannot be read, Settings SHALL show the saved model or the default and SHALL say that the list is unavailable. Settings SHALL state that the user's records, personal ones included, are sent to OpenAI as the model reads them. Each question SHALL carry the account names, record counts and today's date, as for every provider.

#### Scenario: Ask through OpenAI
- **WHEN** the user selects OpenAI, saves an OpenAI key and asks a question without restarting Brief
- **THEN** the answer is produced through OpenAI by `gpt-6-sol` with effort `none`, the model can call Brief's tools, and the message records provider `openai`, tier 1 and the model

#### Scenario: No OpenAI key
- **WHEN** OpenAI is selected, no OpenAI key is saved and `OPENAI_API_KEY` is not set
- **THEN** the question box says that OpenAI needs its key in Settings › AI provider, a question is refused, and nothing is sent to any model

#### Scenario: Model list without a key
- **WHEN** OpenAI is selected and no key is usable
- **THEN** Settings shows `gpt-6-sol (default)` or the saved model and says that the list is unavailable until a key is saved

#### Scenario: Only chat models are listed
- **WHEN** the account's model list holds `gpt-6-sol`, `gpt-6-luna`, `text-embedding-3-large` and `gpt-image-2`
- **THEN** the Ask model list offers `gpt-6-sol` and `gpt-6-luna`, and offers no embedding or image model
