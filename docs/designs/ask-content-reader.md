# Design: Ask uses the shared current-content reader

Approved 2026-10-24. The user selected the complete shared-reader approach, current Content and **View saved copy** retained. Implementation is tracked in the share-ask-content-reader OpenSpec change.

## Context

Ask prioritizes the answer workspace and opens a reader only on source activation. AskPage currently always mounts SavedSourcesRail, replacing it with AskThreadPane for message citations. AskThreadPane already delegates chat/email bodies to InboxChatReader and InboxEmailThreadReader through ConversationReaderPort, but duplicates their surrounding assembly. Non-message citations navigate to frozen saved copies. Inbox's qualification wrapper cannot be reused directly because an Ask citation may legitimately be outside the current Inbox filter.

## Goals / Non-Goals

**Goals:** Answer-only Ask until source activation; complete shared reader composition; current Content for every authorized record citation; exact saved evidence one action away; Close restores the preserved Ask screen.

**Non-goals:** New reader controls, a new visual style, new acquisition or model capabilities, changes to Inbox membership, or changes to saved evidence and answer text. Duplicating an Inbox-looking reader in Ask would fail the shared-code requirement.

## Approaches

1. **Complete shared reader with host adapters — selected by the user.** Share the frame, source dispatch, content, actions, loading/error presentation and cleanup. Inbox and Ask supply their existing authorization, selection and navigation context. More initial extraction, one owner for future reader behavior.
2. **Shared bodies with separate reader orchestration — rejected.** Smaller initial patch, but preserves the duplicated assembly and allows control behavior to diverge.

## Decisions

### D1. Start without a right pane

New and saved Ask conversations use the available workspace with existing typography and reading-width rules. Remove the Sources rail, its reserved column and rail-specific explanatory copy. Hover/focus continues to show the existing frozen preview; only activating the citation or its open action opens the reader. No blank rail or third pane remains.

### D2. Reuse the complete reader

Extract the host-neutral assembly from the existing Inbox/Ask reader paths into their shared reader area; both hosts render it. Reuse ConversationReaderFrame, InboxChatReader, InboxEmailThreadReader and InspectedContentReader rather than introducing alternate source renderers. Non-message records use the existing Content detail presentation for their source. All supported controls retain their existing implementation, capability/grant checks and explicit-action behavior.

Inbox keeps its filter qualification and list-selection effects. Ask's adapter retains displayed-branch citation authorization, supports held records outside Inbox, and automatically marks only the selected displayed message locally read. Surrounding context does not mark a conversation read. Existing Inbox-only list controls stay with Inbox; this is reader sharing, not an Inbox page embedded in Ask.

### D3. Show current Content and retain exact evidence

Every authorized source citation opens its current detail in the pane, including notes, documents, events and cards. Chat and mail preserve native thread context and exact-message anchoring. Branch validation happens before exposing live details. The pane retains **View saved copy**, pointing to the exact authorized evidence representation; it never substitutes current text into that copy or adds displayed content to Ask evidence.

Unavailable current content shows the ordinary honest reason and Retry where appropriate, with the saved copy available while retained. Deleted at source and Access lost use existing Content lifecycle behavior. Delete from Brief/account Delete exposes neither current details nor a saved copy. Late reads and stale media grants cannot survive replacement, branch changes or removal.

### D4. Restore the answer on Close

Use Inbox's existing desktop split and compact reader behavior. Keep Ask mounted during source inspection. Close or unhandled Escape removes the reader and restores answer-only width, the semantic reading anchor and focus to the activating citation or a stable Ask target. Preserve the draft, selected branch and active stream. Inner menus/dialogs/media retain their Escape handling. Opening another citation replaces the reader; Back/Forward retain the existing trail semantics. Existing message-pane deep links remain supported.

## Ownership and boundaries

Renderer changes center on AskPage.tsx, AskThreadPane.tsx, citation previews/destinations, the Inbox reader assembly and their styles. useAskSession remains the sole send/stream/branch owner. Generalize src/db/ask/askThreadReader.ts and src/main/ipc/askThreads.ts only as needed to authorize non-message current details through the typed IPC contract and readonly reader catalog. Initial/explicit reads remain foreground; held-data revalidation remains background. Main retains account/lifecycle checks, mutations and verified media ownership; the existing media worker retains conversions. No schema, dependency, connector, helper, permission or bundle change is needed.

## Risks / Trade-offs

- Shared extraction could regress Inbox controls → test both hosts against the same reader and preserve Inbox qualification tests.
- Removing the rail conflicts with several existing specs → update every affected delta, navigation expectation and user-facing documentation before implementation is considered complete.
- Reflow or compact mode could lose the answer position → retain Ask's mounted state and semantic anchors; verify wide, compact, zoom and focus restoration.
- Non-message activation could bypass historical evidence authorization → extend the existing Ask boundary, with invalid-branch, purged-record and stale-response coverage.

## Acceptance and rollout

Cover message and non-message citation activation, current-versus-saved content, unavailable and purged sources, repeated selection, read-state boundaries, media cleanup, Close/Escape and Back/Forward. Verify preserved draft/branch/stream and semantic position at desktop and compact sizes. Use owned isolated profiles and existing test fixtures. Run npm run check, npm test and npm run test:e2e before merge; record the Ask MCP-surface assessment. See the change validation record for executed checks.

## Card ownership

Imported Apple and Google cards reuse ImportedCardDetail in their existing pages and in Ask. Slack profiles use the same SourceCardReader with their acquired profile fields. Their current snapshots and Contact associations are resolved in the branch-authorized reader transaction, fenced by main before return; no frozen metadata can choose the current Slack subtype.
