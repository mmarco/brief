# Ask Backends Specification

## Purpose
Let the user choose one AI vendor for Ask: OpenRouter, Claude, OpenAI, Ollama · this Mac, or LLM API. The selected model gathers sources through Brief's MCP tools.

## Requirements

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
- **WHEN** LLM API is selected and no LLM API key is saved or set
- **THEN** the list still loads, and Settings says Ask cannot answer with LLM API until its key is saved, or another vendor is chosen

#### Scenario: Other backend selected
- **WHEN** Claude or Ollama is selected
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

### Requirement: Cloud keys are saved in Settings
Settings › Search and Assistant › AI provider SHALL let the user save, replace and remove the key of each cloud vendor (Claude's Anthropic key, LLM API's key, OpenRouter's key and OpenAI's key) without leaving Brief. Settings SHALL show only the key control of the selected vendor. Ask and matching SHALL use that one key. A saved key SHALL be stored encrypted on this Mac, SHALL take effect for the next question and the next matching request without a restart, and SHALL NOT be shown again, sent to the window, written to logs or included in any export. Settings SHALL show only whether a key is saved, and whether one is instead provided by Brief's environment. A saved key SHALL take precedence over the environment's. For Ask, removing a saved key SHALL fall back to the environment's key when one is present, and otherwise make the vendor unconfigured. Background matching SHALL require a Settings-saved key for the selected cloud vendor. When the Mac cannot decrypt a saved key, Brief SHALL treat that vendor as unconfigured and ask for the key again; it SHALL NOT fall back to another vendor.

#### Scenario: Save a key
- **WHEN** Claude is selected without a key and the user pastes an Anthropic key in Settings and saves it
- **THEN** the Ask question box becomes ready without a restart, Settings shows that a key is saved, and the key's characters appear nowhere in the window

#### Scenario: Remove a key
- **WHEN** the user removes the saved LLM API key and Brief's environment has no `LLMAPI_API_KEY`
- **THEN** LLM API shows as needing a key, and a question to it is refused as in "Routing to the selected vendor without context gates"

#### Scenario: Saved key and environment key
- **WHEN** a key is saved for Claude and `ANTHROPIC_API_KEY` is also set in the environment
- **THEN** answers use the saved key, and Settings says the saved key is in use

#### Scenario: Key can no longer be decrypted
- **WHEN** a saved key cannot be decrypted after the Mac's Keychain item changed
- **THEN** that vendor shows as needing its key, nothing is sent to any model, and saving the key again restores it

#### Scenario: Keys of other providers stay
- **WHEN** keys are saved for LLM API and OpenAI and the user switches the vendor from OpenAI to LLM API
- **THEN** Settings shows only the LLM API key, as saved, and the OpenAI key stays saved for a later switch back

#### Scenario: One key field
- **WHEN** OpenRouter is selected and matching is on
- **THEN** Settings shows one key field, for OpenRouter, and no key field for any other vendor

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

### Requirement: One AI vendor for every model feature
Settings SHALL let the user pick one AI vendor. Ask, Inbox priority matching, Prioritized Inbox row summaries, group suggestions and file analysis SHALL all use the selected vendor and no other. Row summaries SHALL use the vendor's Ask model, and SHALL run on OpenRouter, OpenAI, LLM API and Ollama; Claude offers no row summaries. Brief ships five vendors, in this order: OpenRouter (the default when no valid vendor is saved), Claude (Anthropic API), OpenAI (the OpenAI API), Ollama (the Ollama that runs on this Mac) and LLM API (the llmapi.ai gateway). Settings SHALL show the five vendors as one row of options at the top of Settings › Search and Assistant › AI provider, with exactly one active. Browsing another tab SHALL leave the active provider unchanged. Only **Activate vendor** SHALL switch the provider in Settings. On the active tab, Settings SHALL show only the controls that the active vendor supports: its key or its local status, its Ask settings, its matching settings and its file analysis settings. The user SHALL pick the Ask model of the vendor. LLM API's default model and default reasoning effort SHALL be the pair chosen on a recorded real-data benchmark (`docs/validation/ask-fast-models.md`), and SHALL change only with a new recorded benchmark; since 2026-09-28 that pair is `gpt-6-sol` with effort `none` (user decision). OpenAI's default Ask model SHALL be `gpt-6-sol`. Claude's Ask model SHALL be a choice from Brief's list of Claude models, with `claude-sonnet-5` as the default. Everything that uses an LLM API model, including Brief's own checks and benchmark scripts, SHALL take it from the user's saved Settings selection, and the shipped default pair only when none is saved. Each vendor SHALL keep its own model choices; an empty choice means that vendor's default model. Changing the vendor SHALL NOT remove a saved key or a saved model of another vendor. The Ask system prompt SHALL stay editable, with a reset to the default. The selection SHALL persist across launches and apply to the next answer and the next matching request without a restart. Adding a vendor in a later change SHALL NOT require changing chat storage, citations or the Ask page.

#### Scenario: Default vendor
- **WHEN** a fresh profile, or an upgraded profile without a valid saved vendor, opens Settings
- **THEN** Settings shows OpenRouter selected with its default model

#### Scenario: Vendor order
- **WHEN** the user opens Settings › Search and Assistant › AI provider
- **THEN** the row shows OpenRouter, Claude, OpenAI, Ollama · this Mac and LLM API, in that order, with one of them selected

#### Scenario: Only the selected vendor's controls show
- **WHEN** Claude is selected
- **THEN** Settings shows the Anthropic key, the Claude Ask model, the instructions and Claude's matching settings, and shows no other vendor's key, model list or shortlist control

#### Scenario: One vendor drives every feature
- **WHEN** the user activates OpenAI with a saved OpenAI key and matching is on
- **THEN** Ask answers, matching requests, row summaries and group suggestions go to OpenAI, and no request goes to another vendor

#### Scenario: Saved Bonsai or older local choice on upgrade
- **WHEN** an upgraded profile saved Bonsai (`llamacpp`), `ollama` or `local` for Ask
- **THEN** Settings shows Ollama selected with no Ollama model saved

#### Scenario: Switch to Ollama
- **WHEN** the user activates Ollama, Ollama runs on this Mac with an installed model that can use tools, and the user asks a question
- **THEN** the answer is produced by that model on this Mac and the message records provider `local` and the model name

#### Scenario: Switch to LLM API
- **WHEN** the user activates LLM API, `LLMAPI_API_KEY` is set, and the user asks a question without restarting Brief
- **THEN** the answer is produced through llmapi.ai by the selected model (`gpt-6-sol` with effort `none` when none is chosen), and the message records provider `llmapi`, tier 1 and the model

#### Scenario: Default follows a new benchmark
- **WHEN** a profile saved no LLM API model and a Brief version with a newly recorded default is installed
- **THEN** the next LLM API answer uses the new default model and effort, and a profile that saved a model keeps it

#### Scenario: Each vendor keeps its model
- **WHEN** the user picks `gpt-6-sol` for LLM API, switches to Claude, then switches back to LLM API
- **THEN** Settings shows `gpt-6-sol` for LLM API and Claude's own saved model for Claude

#### Scenario: Saved Claude model not in the list
- **WHEN** an upgraded profile saved a Claude model name that Brief's Claude list does not hold
- **THEN** Settings keeps it selected, marks it as not listed, and the next answer uses it

#### Scenario: Unsupported saved vendor
- **WHEN** preferences name a vendor this build does not know
- **THEN** Settings shows OpenRouter selected and a note that the saved choice is unavailable

#### Scenario: Preview and activate
- **WHEN** OpenRouter is active and a user opens the OpenAI tab
- **THEN** OpenRouter stays active until the user selects **Activate vendor** and the save succeeds
- **AND** leaving the page without activation discards the tab choice

### Requirement: Ollama status
When Ollama is selected, Settings SHALL show whether Ollama runs on this Mac, and how many installed models it offers. Brief SHALL read the status from the Ollama at the standard loopback address (`127.0.0.1:11434`) with a short deadline. Settings SHALL show one of four states: running with the count of installed models, not running, running but older than the minimum version Brief supports, or running with no model that Ask can use. For an Ollama older than the minimum version, Settings SHALL say that Ollama needs an update and SHALL offer "Get Ollama" and "Check again", and Ask and matching SHALL send nothing to it. "Check again" SHALL read the status and the model lists again. When Ollama is not running, Settings SHALL offer "Open Ollama" if the Ollama app is installed on this Mac, and otherwise "Get Ollama", which opens Ollama's download page in the browser. Brief SHALL NOT download, install, start, stop or update Ollama or any of its models. Brief SHALL NOT use its own embedding runtime for Ask or matching. On Windows, Settings SHALL offer only "Check again" and "Get Ollama".

#### Scenario: Ollama running
- **WHEN** Ollama is selected and answers at the standard address with 6 installed models
- **THEN** Settings shows that Ollama is running with 6 models installed, and offers "Check again"

#### Scenario: Ollama installed but not running
- **WHEN** Ollama is selected, nothing answers at the standard address, and the Ollama app is installed
- **THEN** Settings shows that Ollama is not running on this Mac, offers "Open Ollama" and "Check again", and Brief starts no process by itself

#### Scenario: Ollama not installed
- **WHEN** Ollama is selected, nothing answers, and the Ollama app is not installed
- **THEN** Settings offers "Get Ollama" and "Check again", and "Get Ollama" opens Ollama's download page in the browser

#### Scenario: Ollama too old
- **WHEN** Ollama answers with a version older than the minimum that Brief supports
- **THEN** Settings says that Ollama needs an update, offers "Get Ollama" and "Check again", and does not show "No usable model"

#### Scenario: No usable model
- **WHEN** Ollama answers but holds only embedding models
- **THEN** Settings says that no installed model can answer Ask, and the Ask model list is empty

#### Scenario: Only Brief's embedding runtime runs
- **WHEN** the user's Ollama does not answer and Brief's own Ollama runs on a private port for Search
- **THEN** Settings shows Ollama as not running, and Ask and matching send nothing to Brief's own Ollama

#### Scenario: Model pulled while Settings is open
- **WHEN** the user pulls a new model in Ollama and presses "Check again"
- **THEN** the new model appears in the lists that its capabilities allow

### Requirement: Ask tool loop limits, cancellation and errors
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

#### Scenario: Ollama not running
- **WHEN** Ollama is selected and nothing answers at its address
- **THEN** the message fails with "Ollama is not running on this Mac" and Retry, no tool runs, and nothing is sent to another vendor

#### Scenario: Rate limited mid-answer
- **WHEN** an LLM API answer has run three tool calls and the gateway refuses the fourth model request with 429 and a Retry-After of 4 seconds
- **THEN** Brief waits 4 seconds, sends the same request once more without re-running the three tool calls, and the answer continues

#### Scenario: Rate limited twice
- **WHEN** the retried request is refused with 429 again
- **THEN** the message is saved as an error with the gateway's message and Retry, keeping the tool calls made so far

### Requirement: Routing to the selected vendor without context gates
Ask SHALL send its prompts and tool results to the selected vendor whatever the privacy context of the records involved, including personal records with `BRIEF_LLM_PERSONAL_LOCAL=1`. Ask SHALL answer only on the vendor selected in Settings. A cloud vendor's key is its key saved in Settings, or else the environment's (`ANTHROPIC_API_KEY` for Claude, `LLMAPI_API_KEY` for LLM API, `OPENROUTER_API_KEY` for OpenRouter, `OPENAI_API_KEY` for OpenAI); an unset, empty or undecryptable key counts as missing. When a cloud vendor is selected and its key is missing, Brief SHALL refuse the question, its regeneration and Retry before creating any chat, question or answer row and before any model request. It SHALL NOT answer on Ollama, on another cloud vendor or on any other model, and SHALL NOT run a tool. The refusal SHALL name the selected vendor and the key it needs, and offer Settings, where the user may save the key or explicitly choose another vendor. One cloud vendor's key SHALL NOT stand in for another's. If the selected vendor changes to one without its key after a question was accepted but before its first model request, that answer SHALL be saved as an error naming the missing key with Retry, and no model request SHALL be made. Answers saved by an earlier version with the missing-key downgrade SHALL keep their stored route and their "no API key" label; no stored message SHALL be rewritten. No other feature routes content to a model. The Ollama vendor SHALL only ever address a loopback host.

#### Scenario: Personal records to Claude
- **WHEN** Claude is selected, `BRIEF_LLM_PERSONAL_LOCAL=1` is set, and a tool returns personal iMessage records
- **THEN** the records and the answer go through Claude, and no downgrade is recorded

#### Scenario: Personal records to LLM API
- **WHEN** LLM API is selected with its key present, and a tool returns personal iMessage records
- **THEN** the records and the answer go through llmapi.ai, and no downgrade is recorded

#### Scenario: Work and ambiguous records
- **WHEN** the tools return work and ambiguous records with a cloud vendor selected and that vendor's key present
- **THEN** the answer runs on the selected cloud vendor

#### Scenario: Missing key
- **WHEN** Claude is selected, no Anthropic key is saved or set, and the user asks a question
- **THEN** no chat, question or answer row is created, no request reaches Ollama, Anthropic or any other vendor, the typed question stays in the box, and Brief says Claude needs its Anthropic key and offers Settings

#### Scenario: Missing LLM API key
- **WHEN** LLM API is selected with no LLM API key, and an Anthropic key is saved
- **THEN** the question is refused the same way, nothing is sent to Anthropic, llmapi.ai or Ollama, and the guidance names the LLM API key

#### Scenario: Empty key
- **WHEN** Claude is selected, no key is saved and `ANTHROPIC_API_KEY` is set to an empty value
- **THEN** it counts as missing and the question is refused

#### Scenario: Regenerate or Retry without the key
- **WHEN** a saved chat's selected cloud vendor has no key and the user presses Regenerate on an answer or Retry on a failed one
- **THEN** the refusal is shown, no new answer row or branch is created, the existing answers are unchanged and no model request is made

#### Scenario: Vendor changed before the first request
- **WHEN** a question was accepted for a configured vendor and, before the answer's first model request, Settings changes to a cloud vendor without its key
- **THEN** the answer is saved as an error naming the missing key with Retry, and nothing is sent to any model

#### Scenario: Explicit local choice
- **WHEN** the user chooses Ollama in Settings, it runs with a usable model, and the user asks a question
- **THEN** the answer runs on the user's Ollama with provider `local` and no downgrade reason, as any explicit selection does

#### Scenario: Earlier no-key answer
- **WHEN** a chat holds an answer an earlier version produced through the missing-key downgrade
- **THEN** it still reads with its local route and the "no API key" label, and opening it sends nothing

#### Scenario: Earlier Bonsai answer
- **WHEN** a chat holds an answer that Bonsai produced in an earlier version
- **THEN** it still reads with provider `local` and its model name, and opening it sends nothing

### Requirement: The selected vendor's readiness is shown before Send
Brief SHALL tell the Ask page and Settings, for each cloud vendor, only whether its key is present; the key itself SHALL NOT cross to the window, be shown, logged or stored outside its encrypted saved form. When the selected cloud vendor lacks its key, the Ask question box SHALL say that Ask cannot answer until that key is saved in Settings or another vendor is chosen, with a link to AI provider settings; its Send control SHALL be unavailable and Enter or ⌘↵ SHALL send nothing, while typing, Stop of an already running answer and reading saved chats stay available. When Ollama is selected and it is not running or has no model that Ask can use, the question box SHALL say so with the same link. Settings SHALL show the same state beside the selected vendor. Changing the selected vendor, or saving or removing a key, in Settings SHALL update the question box without a restart. Main's refusal SHALL remain authoritative when the window's state is stale.

With the key present, or with Ollama ready, the question box SHALL show the name of the model that will answer: the model chosen in Settings, or the vendor's default model when none is chosen. For Ollama with no saved model, this is the model that "Ollama model lists" selects. It SHALL NOT show a fixed vendor name in place of the model. An information button with the accessible name "About this model" SHALL follow the model name. On hover and on keyboard focus it SHALL show a tooltip that says where the records the model reads go, derived from the selected vendor, followed by "Change the model in Settings.":
- Claude: "Records Claude reads are sent to Anthropic."
- LLM API: the records go to llmapi.ai and the model's provider.
- OpenRouter: the records go to OpenRouter and the model's provider.
- OpenAI: the records go to OpenAI.
- Ollama: the records stay on this Mac. The tooltip SHALL NOT say that records go to Anthropic or any other cloud vendor.

The question box SHALL NOT offer a model choice. The blocked states above SHALL keep their full text and Settings link in view, in place of the model name.

#### Scenario: Claude selected without its key
- **WHEN** Claude is selected, no Anthropic key is saved or set and the user opens Ask
- **THEN** the question box says Claude needs its Anthropic key, links to AI provider settings, and its Send control is unavailable

#### Scenario: Enter while unavailable
- **WHEN** the selected vendor lacks its key and the user types a question and presses Enter or ⌘↵
- **THEN** nothing is sent, the text stays in the box and no chat is created

#### Scenario: Choosing another backend
- **WHEN** the question box shows the missing-key state and the user selects Ollama in Settings while it runs with a usable model and returns to Ask
- **THEN** the box names the Ollama model, its information tooltip says records stay on this Mac, and Send is available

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
- **WHEN** the user opens AI provider settings with LLM API selected and no LLM API key
- **THEN** Settings says LLM API cannot answer until its key is saved, offers the key field, and no key value or fragment appears anywhere in the window

#### Scenario: Ollama not running
- **WHEN** Ollama is selected and nothing answers at the standard address
- **THEN** the question box says Ollama is not running on this Mac, links to AI provider settings, and Send is unavailable

#### Scenario: Stale window state
- **WHEN** the window still shows Send available but main finds the selected vendor's key missing
- **THEN** main refuses the question as in "Routing to the selected vendor without context gates", and the window then shows the missing-key guidance

### Requirement: Ollama model lists
When Ollama is selected, Settings SHALL offer the Ask model and the Matching model as choices from the models installed in the user's Ollama. Main SHALL read the installed models and each model's declared capabilities from the Ollama at the standard loopback address, with a short deadline. The Ask model list SHALL hold only models that declare tool use. The Matching model list SHALL hold only models that declare text completion. A model that declares only embedding SHALL appear in neither list. When no model is saved for a list, Brief SHALL use the most recently modified model in that list, and Settings SHALL show it as selected. A saved model that is no longer installed SHALL stay selected and be marked as not installed, and a question to it SHALL fail with a message that names the model and Settings. Reading the lists SHALL NOT change a saved selection. The read SHALL carry no user data.

#### Scenario: Lists filter by capability
- **WHEN** Ollama holds `qwen3:14b` (tools, completion), `gemma3:4b` (completion) and `nomic-embed-text` (embedding)
- **THEN** the Ask model list offers `qwen3:14b`, the Matching model list offers `qwen3:14b` and `gemma3:4b`, and neither list offers `nomic-embed-text`

#### Scenario: No saved model
- **WHEN** the user selects Ollama for the first time and `qwen3:14b` is the most recently modified model that can use tools
- **THEN** Settings shows `qwen3:14b` as the Ask model and the next answer uses it

#### Scenario: Saved model removed
- **WHEN** the saved Ask model was removed from Ollama
- **THEN** Settings keeps it selected and marked as not installed, and a question fails with a message that names the model and Settings, and nothing is sent to another model

### Requirement: Background analysis uses the selected vendor
Brief SHALL enable file analysis by default with the selected provider and remember its analysis model. Settings SHALL identify the active app-wide provider and group its vision model with its other models. Explain automatic sending, exclusions, workload and cost uncertainty. Preserve pauses and local-only choices.

#### Scenario: Upgrade with a saved key
- **WHEN** a user has already configured Ask and automatic downloads
- **THEN** Brief starts eligible analysis automatically unless the user has paused it or selected local processing

#### Scenario: Unsupported selection
- **WHEN** the selected route lacks credentials or image input
- **THEN** Brief explains the limitation, keeps local results available and sends no request to another route

#### Scenario: Change vendor
- **WHEN** the user changes the AI vendor
- **THEN** Brief preserves authorized prior analysis with model labels and uses the selected vendor for new work

#### Scenario: Minimum payload
- **WHEN** the selected model analyzes a PDF page
- **THEN** Brief sends only the bounded page image and extraction instructions as model input without tools or unrelated message context

#### Scenario: Separate controls
- **WHEN** a user changes the vision model for the active provider
- **THEN** Brief preserves other providers’ models, account choices, pause state and the shared request allowance
- **AND** Search retains local Nomic Vision controls and usage details

### Requirement: Automatic cloud usage limit
Brief SHALL default to 1,000 requests per local month across providers. Settings SHALL show remaining requests and allow a new limit or unlimited usage. Count retries and uncertain sends. Exclude local operations and cache hits. Show that limits cannot guarantee a price.

#### Scenario: Concurrent jobs at the limit
- **WHEN** two pages compete for one remaining request
- **THEN** Brief dispatches at most one and shows why further cloud work is paused

#### Scenario: Restart or switch provider
- **WHEN** the monthly limit has been reached and the app restarts or changes vendor
- **THEN** the allowance stays exhausted until the user raises it or the next month starts

### Requirement: Persistent provider actions in Settings
Settings SHALL keep the viewed vendor, the active vendor, one Save button and the activation control visible while the form scrolls. The viewed tab SHALL stay distinct from the active provider. Only explicit activation of a clean inactive tab SHALL change the active provider.

#### Scenario: Browse and activate
- **WHEN** OpenRouter is active and a user browses OpenAI
- **THEN** the active label still says OpenRouter and the selected tab says OpenAI
- **AND** Save is disabled until a field changes
- **AND** Activate vendor remains available for a clean inactive tab under the existing key rules

#### Scenario: Scroll or resize
- **WHEN** a user scrolls to priority matching or narrows the detail pane
- **THEN** the tabs and actions remain reachable by keyboard without horizontal page overflow
- **AND** the header covers no focused field or validation error

### Requirement: One submission for the viewed provider
Settings SHALL stage edits to keys, Ask, vision, matching and conversation history. Save SHALL submit only the changed fields of the viewed form, preserving the scope of shared preferences. Saving SHALL NOT activate a provider. First-run Setup SHALL keep its current behavior.

#### Scenario: Edit and revert
- **WHEN** a user changes a model, restores instructions or stages key removal
- **THEN** the form shows a pending change and no preference write occurs
- **AND** restoring all saved values disables Save again

#### Scenario: Submit several changes
- **WHEN** a user submits valid edits to the active vendor
- **THEN** one submission applies the changes and keeps unrelated settings intact
- **AND** Save stays disabled while saving and after the confirmed values load
- **AND** duplicate clicks and keyboard shortcuts cause no additional writes

#### Scenario: Save an inactive key
- **WHEN** a user saves a key on an inactive provider tab
- **THEN** only that key changes, the active provider keeps its settings, and no records go to the inactive provider

#### Scenario: Validate and retry
- **WHEN** a field is invalid or the saved state has changed elsewhere
- **THEN** Brief explains the issue, preserves the pending non-secret edits and prevents an unintended overwrite
- **AND** a partial failure identifies which changes succeeded and which still need attention
- **AND** a submitted secret is never displayed or stored in the draft

#### Scenario: Leave with changes
- **WHEN** a user tries to change tabs, navigate away or close Settings with pending edits
- **THEN** Brief offers to keep editing or discard those edits before leaving
- **AND** activation stays unavailable until the form is saved or discarded
