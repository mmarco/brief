# Profile Compatibility Specification

## Purpose
How Brief opens a profile safely: every migration records itself, migration numbers are unique, a profile newer than the build is refused before anything is written, and the legacy storage is dropped only from a profile whose legacy cleanup completed.

## Requirements

### Requirement: Each schema change is applied once and recorded
When Brief opens a profile, it SHALL apply every schema change the profile has not recorded, in order, each one all-or-nothing. A schema change that completes without recording its version SHALL fail, and nothing it did SHALL be kept. Brief SHALL refuse to open any profile if two of its schema changes share a version, before applying any change. The main process and both utility processes SHALL follow the same rules.

#### Scenario: Upgrade applies pending changes once
- **WHEN** a profile at schema 034 is opened by a build that knows 035
- **THEN** 035 is applied and recorded, and the next launch applies nothing

#### Scenario: A change that forgets to record itself
- **WHEN** a schema change runs but does not record its version
- **THEN** the open fails and names that change, the profile is left exactly as it was before that change, and the next launch does not repeat a partial change

#### Scenario: Two changes share a version
- **WHEN** a build contains two schema changes with the same version
- **THEN** Brief refuses to open any profile and reports the duplicate version, and no schema change is applied

#### Scenario: Interrupted upgrade
- **WHEN** Brief quits or crashes while a schema change is being applied
- **THEN** the next launch finds that change unapplied and applies it in full

### Requirement: A newer profile is refused without changes
Before opening the profile for writing, Brief SHALL read the highest version recorded in the profile through a read-only connection and compare it with the highest version this build knows. If the profile's version is higher, Brief SHALL show an error naming both versions and quit. It SHALL change nothing in the profile: no journal-mode change, no table creation, no row and no WAL frame (SQLite may create its empty `-wal`/`-shm` files to read a WAL profile, as any reader does, and Brief leaves them), start no utility process on it, and resume no source. A build that predates this requirement cannot detect a newer profile, and SHALL NOT be used on one.

#### Scenario: Profile written by a newer build
- **WHEN** a build that knows versions up to 035 opens a profile that has recorded 036
- **THEN** Brief shows that the profile belongs to a newer version and quits, the database and every WAL frame are byte-for-byte unchanged, and no source or worker starts

#### Scenario: Same or older profile
- **WHEN** the profile's highest version is equal to or lower than the build's
- **THEN** Brief opens normally, applying any pending changes

### Requirement: Legacy data leaves the profile by migration
Schema 035 SHALL remove Brief's retired legacy storage. That is the legacy Content, Contact-identifier, Topic, Group and Brief tables, their link tables, the retired Brief job queue, the legacy-content cleanup journal and the legacy cleanup marker, and legacy-only Contact rows whose ID no Contact identity, projected card, participant association or ID redirect references. The per-account import state that Content reports as coverage (last success, import window, walk completion) is current data and SHALL be kept. The upgrade SHALL NOT remove or change:
- source accounts, connections, generations or records;
- checkpoints, receipts, schedules or file jobs, or private file copies;
- projected Contacts, their identities, user decisions, kinds or ID redirects;
- per-account import state and coverage;
- chats, messages, tool calls or saved copies;
- the search index or its model state.

After the upgrade commits, Brief SHALL delete its own legacy derived files. These are the legacy Markdown corpus directories (`content-md/`, `contact-md/`), which can still hold readable message text, the retired QMD index directory (`qmd/`), the legacy connector cursor files that only retired code read, and the retired cleanup's manifest. A cursor path under a symlinked directory is left alone. It SHALL NOT delete any other file. In particular it SHALL NOT delete `source-files/`, `connector-state/` files still read by current sources, credentials, preferences or anything under `backups/`. The upgrade SHALL NOT enable a source, reset a current source's checkpoint, or start an import. After it, Content, Search, Ask, Contacts and Today SHALL show the same records they showed before.

#### Scenario: Upgrading the cleaned normal profile
- **WHEN** a copy of the normal profile at 034 is upgraded to 035
- **THEN** the legacy tables are gone, every source record, account, projected Contact, decision, redirect, chat and saved copy is unchanged, and Content lists and Search results match their pre-upgrade counts

#### Scenario: A Contact kept only by an identity or redirect
- **WHEN** a Contact row is referenced by a Contact identity or an ID redirect but by no legacy table
- **THEN** it survives the upgrade and a saved chat copy that names it still opens it

#### Scenario: A profile whose legacy data was never cleaned
- **WHEN** a profile holds legacy Content, Topic, Group, Brief or Contact-identifier rows and has no completed legacy-cleanup marker
- **THEN** the upgrade to 035 is refused before any table is dropped, Brief reports that the profile needs the retired legacy cleanup, and the profile is unchanged

#### Scenario: A fresh profile
- **WHEN** a profile created by a current build, with no legacy rows and no cleanup marker, is upgraded to 035
- **THEN** 035 applies

#### Scenario: Coverage survives the upgrade
- **WHEN** Gmail, iMessage, Apple Mail and Apple Notes accounts have completed imports before the upgrade
- **THEN** after it Content shows the same last successful import, import window and completion for each account

#### Scenario: Chats that cite retired Content
- **WHEN** a saved chat holds a copy of a record whose legacy row existed before the upgrade
- **THEN** the chat and its copy remain readable after the upgrade

#### Scenario: Legacy files removed, current files kept
- **WHEN** a profile with `content-md/`, a legacy `gmail-backfill.json`, private attachment copies under `source-files/`, `imessage-config.json` and a `backups/` directory is upgraded
- **THEN** `content-md/` and the legacy cursor are gone, and the attachment copies, the iMessage config and `backups/` are untouched
- **AND** if deleting a legacy file fails, the upgrade is still complete and the next launch tries the deletion again

#### Scenario: Upgrade does not activate or refetch
- **WHEN** a profile with a disabled source and retained data is upgraded
- **THEN** that source stays disabled, its retained records stay readable, and no import, cleanup job or helper process starts because of the upgrade

### Requirement: Preferences read forward to version 13
Preferences version 13 SHALL drop the Briefs model entry. A version 12 or older file SHALL read forward with its Ask backend, per-backend models, Ask system prompt, permission flags, backfill windows and embedding selection unchanged. A saved Briefs entry SHALL be ignored, and removed at the next write.

#### Scenario: Version 12 file with a Briefs entry
- **WHEN** Brief reads a version 12 preferences file that has an `llm.briefs` entry and Ollama selected for Ask with `qwen2.5:14b`
- **THEN** Ask still uses Ollama with `qwen2.5:14b`, the next save writes version 13 without a Briefs entry, and nothing else changes

#### Scenario: Malformed preferences
- **WHEN** the preferences file is unreadable or not valid JSON
- **THEN** Brief starts with default preferences rather than failing to launch, as before

### Requirement: Preferences read forward to version 15
Preferences version 15 SHALL replace the Ollama Ask backend with the llama.cpp (Bonsai) backend. A version 14 or older file that saved Ollama for Ask, or a pre-version-11 file that saved the `local` provider, SHALL read as the Bonsai backend with its default model. The saved Ollama model tag SHALL be dropped, and it SHALL be removed at the next write. The saved Claude model, Ask system prompt, permission flags and embedding selection SHALL read forward unchanged.

#### Scenario: Version 14 file with Ollama selected
- **WHEN** Brief reads a version 14 preferences file with Ollama selected for Ask with `qwen2.5:14b` and a custom Claude model
- **THEN** Ask uses Bonsai with its default model, the Claude model is kept, and the next save writes version 15 without an Ollama entry

#### Scenario: Version 14 file with Claude selected
- **WHEN** Brief reads a version 14 preferences file with Claude selected
- **THEN** Ask still uses Claude with the same model and prompt

### Requirement: Preferences read forward to version 16
Preferences version 16 SHALL add the LLM API model slot to the Ask entry. A version 15 or older file SHALL read with no LLM API model saved, which means the LLM API default, and every other Ask field (backend, Claude model, Bonsai model, system prompt), the permission flags and the embedding selection SHALL read forward unchanged. The next save SHALL write the current version. A saved LLM API model SHALL be trimmed, and an empty or non-string value SHALL read as the default. A build that predates version 16 and opens a version 16 file SHALL treat a saved LLM API backend as an unavailable backend and use Claude, and SHALL keep reading every field it knows.

#### Scenario: Version 15 file with Claude selected
- **WHEN** Brief reads a version 15 preferences file with Claude selected and a custom Claude model
- **THEN** Ask still uses Claude with that model, Settings shows the LLM API default for LLM API, and the next save writes the current version

#### Scenario: Version 15 file with Bonsai selected
- **WHEN** Brief reads a version 15 preferences file with Bonsai selected
- **THEN** Ask still uses Bonsai with the same model and prompt

#### Scenario: Hand-edited empty LLM API model
- **WHEN** a version 16 file saves LLM API with a model of `"  "`
- **THEN** Ask uses LLM API with the shipped default model and its default effort (`gpt-6-sol`, `none`)

#### Scenario: Older build opens a version 16 file
- **WHEN** a version 15 build reads a version 16 file that saved LLM API for Ask
- **THEN** it shows that the saved choice is unavailable, Ask uses Claude, and the saved Claude model and prompt are kept

### Requirement: Preferences read forward to version 17
Preferences version 17 SHALL add the LLM API reasoning effort to the Ask entry. A version 16 or older file SHALL read with no effort saved, and every other field SHALL read forward unchanged; the next save SHALL write version 17. A saved effort SHALL be one of the known levels (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`); anything else SHALL read as none saved. Saving a different LLM API model SHALL clear the saved effort unless the same save sets one. A build that predates version 17 and opens a version 17 file SHALL ignore the effort and keep reading every field it knows.

#### Scenario: Version 16 file
- **WHEN** Brief reads a version 16 preferences file with LLM API selected and a saved model
- **THEN** Ask uses that model with no effort sent, and the next save writes version 17 with the model kept

#### Scenario: Unknown saved effort
- **WHEN** a version 17 file saves an LLM API effort of `"turbo"`
- **THEN** it reads as no effort saved

#### Scenario: Older build opens a version 17 file
- **WHEN** a version 16 build reads a version 17 file with an effort saved
- **THEN** it ignores the effort and keeps the backend, models and prompt

### Requirement: Preferences read forward to version 22
Preferences version 22 SHALL add a saved decision model for each provider that has decision models (LLM API, OpenRouter and OpenAI) and a saved Ask model for OpenAI. A version 21 or older file SHALL read with no decision model and no OpenAI model saved, so each provider uses its default. The saved Ask backend SHALL read forward unchanged as the AI provider, and the matching switch SHALL keep its saved value. The next save SHALL write version 22. A saved decision model or OpenAI model that is not a valid model id SHALL read as none saved. A saved provider of `openai` SHALL be read by a build that predates version 22 as a backend that this build does not know. A build that predates version 22 SHALL ignore the decision models and keep reading every field it knows.

#### Scenario: Version 21 file on Claude
- **WHEN** Brief reads a version 21 file with Claude selected for Ask and the matching switch on
- **THEN** Claude is the provider, the switch reads as on, matching is unavailable because Claude has no decision models, and the next save writes version 22

#### Scenario: Version 21 file on LLM API
- **WHEN** Brief reads a version 21 file with LLM API selected for Ask and a saved LLM API key
- **THEN** LLM API is the provider, matching uses `jev-latest`, and Ask keeps its saved model and effort

#### Scenario: Invalid saved decision model
- **WHEN** a version 22 file saves a decision model of `""` for OpenRouter
- **THEN** it reads as none saved, and OpenRouter matching uses `~typesafe/jev-latest`

#### Scenario: Older build opens a version 22 file
- **WHEN** a version 21 build reads a version 22 file with OpenAI selected
- **THEN** it shows that the saved choice is unavailable, Ask uses Claude, and it keeps the other models and the prompt

### Requirement: Preferences read forward to version 24
Preferences version 24 SHALL store one vendor for Ask and matching, one saved Matching model for each vendor, and one saved Shortlist model for OpenRouter. They SHALL replace the separate reranker and classifier routes. A version 23 or older file SHALL read forward as follows:
- The saved Ask backend SHALL be the vendor. A saved `llamacpp`, `ollama` or `local` backend SHALL read as Ollama with no Ollama model saved.
- When the saved classifier's provider equals the vendor, its model SHALL become that vendor's Matching model. Otherwise, the vendor's Matching model SHALL read as none saved.
- When the vendor is OpenRouter and a supported reranker model is saved, it SHALL become the Shortlist model.
- The matching switch and matching consent SHALL read as on, whatever their saved values (owner decision, 2026-12-12). After the upgrade, a choice the user makes SHALL persist.
- Every Ask model, the efforts and the prompt SHALL keep their saved values.

The next save SHALL write version 24. A build that predates version 24 SHALL read a saved Ollama vendor as its own local backend (Bonsai), and SHALL read the missing routes as its defaults with consent not given.

#### Scenario: Version 23 file with matching on the Ask vendor
- **WHEN** Brief reads a version 23 file with OpenRouter for Ask, an OpenRouter reranker, an OpenRouter classifier `~typesafe/jev-latest` and consent given
- **THEN** OpenRouter is the vendor, its Matching model is `~typesafe/jev-latest`, its Shortlist model is the saved reranker, consent is given, and the next save writes version 24

#### Scenario: Version 23 file with matching on another vendor
- **WHEN** Brief reads a version 23 file with Claude for Ask, an OpenRouter reranker, an OpenRouter classifier and consent given
- **THEN** Claude is the vendor, its Matching model is the default, consent is given, and the next matching requests go to Claude and no longer to OpenRouter

#### Scenario: Version 23 file on Bonsai
- **WHEN** Brief reads a version 23 file with `llamacpp` for Ask and the Bonsai model saved
- **THEN** Ollama is the vendor with no Ollama model saved, and the other vendors' models stay

#### Scenario: Older build opens a version 24 file
- **WHEN** a version 23 build reads a version 24 file with Ollama selected
- **THEN** it shows Bonsai selected, starts matching only after consent is given again, and keeps the other models and the prompt

#### Scenario: Version 23 file with matching off and no consent
- **WHEN** Brief reads a version 23 file with Claude for Ask, the matching switch off and consent not given
- **THEN** the matching switch and consent read as on, and matching sends to Claude once the Anthropic key is saved in Settings

#### Scenario: A choice after the upgrade
- **WHEN** the user turns "Allow background matching" off after the upgrade and Brief starts again
- **THEN** consent stays off
