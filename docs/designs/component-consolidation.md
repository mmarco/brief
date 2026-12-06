# Component consolidation and adoption

## Overall plan

The source plan is Component consolidation and adoption plan in Subframe project, dated 1 November 2026. Read it with **Brief library import — provenance & gaps** in the same project's Docs library.

Brief's code owns the implementation. Subframe records visual intent and import limitations. Do not use a blanket CLI sync or replace working controls with imported approximations.

## Phase map

| Phase | Scope | Continuation |
| --- | --- | --- |
| 0 | Map existing patterns and capture baselines | The archived remaining-migration change records a reproducible 8-tag census: 537 baseline JSX elements. Counts describe inventory, not debt. See its exact call-site map. |
| 1 pilot | Shared icon actions and field structure | Implemented and archived: Back, Forward, Open navigation, and New contact Name/Identities. Targeted checks: 60 unit tests and 2 native Electron tests passed. Full gates remain unverified. |
| 2 pilot | Contacts and Inbox | Implemented: 2 Contacts fields, 2 Inbox star controls and 4 mail-attachment actions. The change record keeps the allowlist and exceptions. Targeted checks: 105 unit tests and 8 native cases passed. Review found no behavior defect. Real-copy/macOS acceptance and full gates remain open. |
| 3 | Broader adoption | Implemented and archived with 2 recorded acceptance gaps: 7 native import-window selects and 3 text-labeled More triggers through 2 existing helpers. The Settings record holds the allowlist. Targeted checks: 139 unit tests and 6 distinct native cases passed. Real-copy/macOS acceptance remains open. The implemented and archived Search pilot implements Clear search and the dropdown's All results and Ask Brief through 3 owned primitive uses. Its targeted checks pass 160 units and 7 distinct native cases, with 1 macOS-only skip. Real-copy/macOS acceptance remains open. The implemented and archived Ask pilot migrated 5 shared answer-action elements. Targeted checks: 123 units and 4 native cases passed. Real-copy/macOS acceptance remains open. The archived remaining-migration change implements the remaining mapped adoption. Acceptance gaps remain explicit. |
| 4 | Recipients and composers | The implemented and archived first bounded pilot migrated 2 recipient Remove sites and the existing `ComposerControls` renderer. Targeted checks: 270 units and 3 native cases passed, with 2 macOS-only skips. Preserve parsing, IME, drafts, source permissions and sending controllers. Broader recipient/editor adoption remains outside this pilot. |
| Finish | Residue, overrides and acceptance | All 10 finishing changes are archived on 8 November 2026 with their full-gate tasks unchecked. The closeout record preserves acceptance gaps and actual checks. The Subframe document **Component consolidation — finishing work plan** (2 November 2026) holds 6 work packages. Work package 1, remove-legacy-button-classes, removes the global `secondary`/`compact` classes from 21 shared Button callers and adds a `legacy-skin-class` guard issue. Measured appearance is unchanged. Work package 2, unify-inline-action-tones, gives `InlineAction` tone, size and strong props and region tones, and converts 5 ghost Buttons used as text actions. Chat keeps Answer Blue, and the contact conversation's text actions become Answer Blue, by the user's 2 November decisions. Work package 3, fix-reader-attachment-row-layout, gives `ReaderAttachmentRow` a named filename part and 1 action group, so every reader shows the filename, the actions together, then the facts. It repairs the standalone WhatsApp Content view, where the actions rendered above the filename, and the ragged wrap in chat bubbles. Work package 4, record-button-style-overrides, makes the adoption guard check stylesheets: 15 rules that restyle shared controls are recorded with a pattern and reason in [component-style-exceptions.json](component-style-exceptions.json). It removes the Inbox reader-actions rule, which made icon hover Ink on Press Blue. The follow-up settle-button-variants adds `unavailableReason` and the inline icon size, makes 4 row, disclosure and field-trigger controls native recorded buttons, and turns 3 quiet ghost actions into `InlineAction`. It leaves 4 recorded style overrides. Work package 5 stage 1, scope-global-button-skin, scopes the global native-button skin away from shared controls with no measured change, deletes 16 rules of retired features, and records 56 region button rules as the stage 2 backlog. Stage 2 for Chat, migrate-chat-button-rules, gives 35 Chat Buttons explicit Secondary compact variants, makes Follow/Unfollow an InlineAction, keeps Chat rules on native controls, and leaves 35 region rules. The user approved the before and after on 2 November 2026. Stage 2 for Ask, migrate-ask-button-rules, makes answer actions default Secondary Buttons (small strong InlineActions in a Contact's Ask pane), Send a Primary IconButton and the sources pager compact icon buttons, and leaves 25 region rules. The user approved the before and after. Stage 2 for Inbox, migrate-inbox-button-rules, gives Inbox reader Buttons compact Secondary variants, makes the held-replies and starred toggles InlineActions and the email header toggle and starred rows recorded native controls, standardizes the message toolbar, and leaves 11 region rules. The user approved the before and after. The last batch, migrate-remaining-button-rules, standardizes attachment actions at compact Ghost, makes the attention Reset an InlineAction, and leaves 1 region rule: the reviewed outgoing-bubble inverse exception. The user approved the before and after. |

The earlier pilots do not complete all shared foundations. The remaining-migration archive records completed inline actions, field uses and legacy control adoption.

The Phase 2 change remains active by the user's decision. No authorized real-data copy is available, so task 4.4 stays open. Complete that acceptance before archive unless the user changes this decision.

## Completed remaining migration

The user authorized the remaining migration and implementation on 1 November 2026. Use complete-component-consolidation, its exact call-site map, design and one task list.

The map covers every non-test renderer TSX occurrence of 8 audited control tags at `d0b6c615`. It records 269 native buttons, 140 Button uses, 8 IconButton uses, 5 FormField uses, 43 inputs, 14 selects, 4 textareas and 54 labels. These counts do not classify all native controls as debt. Imported wrappers and third-party internal DOM are outside these counts.

The mapped implementation is complete. It migrates 209 ordinary action elements, 21 inline actions, 9 native field structures and 4 private icon-class callers. The 4 Mail, Messages, Slack and WhatsApp attachment rows share `ReaderAttachmentRow`, including 13 formerly native action elements and Mail's 4 existing shared action elements. Existing state predicates, callback IDs, source permissions and transfer owners remain intact.

People group pills now occupy the identity region without moving activity or the navigation arrow. Recipient controllers, native inputs, source-specific composer frames, `ComposerActions` and `ComposerControls` retain their existing ownership. Those audited distinctions do not justify a new general frame or send controller.

The separate gallery and adoption guard are implemented. After integration with main, the census has 525 JSX elements, including 27 native button elements: the 26 recorded specialized controls and the canonical inline-action renderer. Main added Show email and 2 Contact email Retry actions. Those 3 sites use shared Buttons. The [exception record](component-control-exceptions.json) gives exact shapes, counts and reasons. Native fields and necessary global/Radix/editor skins remain deliberate consumers. No blanket Subframe sync or unrelated cleanup ran.

The user authorized archive, commit, push and merge with essential targeted tests only on 1 November 2026. The archive preserves acceptance tasks 8.6 and 8.7 as unchecked. No implementation group remains planned under this map. Real-data-copy and native macOS acceptance are still unavailable. See actual checks and limitations.

The gallery demonstrates actual component parts. Its People example does not replace the native product-row layout test. The adoption guard checks selected attribute shapes and counts. It cannot replace review of specialized roles, callbacks or disabled policy.

## Earlier pilots and acceptance

The Phase 2 change remains active by the user's decision. No authorized real-data copy is available, so task 4.4 stays open. Do not archive it through this migration.

The Settings, Search and Ask pilots are archived with their real-copy and native macOS acceptance tasks unchecked. The first recipient/composer pilot is archived on the same basis. The archives preserve their exact allowlists and evidence. Their completion does not complete all adoption.

The Ask and first Phase 4 pilots together cover 379 distinct unit tests and 7 distinct native passes, with 2 macOS-only skips. These are historical results for their tested inputs. Use the current change's evidence for the new reader batch. Full gates remain unverified under the user's targeted-only instruction.

The active email-compose change retains its behavior, provider and acceptance tasks. This presentation migration does not complete them.

## Record locations

- Remaining migration: Design, tasks, call-site map and targeted checks.
- Canonical control guidance: [Design system](../DESIGN.md).
- Phase 1 evidence and exceptions: Component foundations validation.
- Phase 1 OpenSpec record: Archived design and completed tasks.
- Phase 2 OpenSpec record: Design and tasks.
- Phase 3 Settings record: Design and tasks.
- Phase 3 Search record: Design and tasks.
- Phase 3 Ask record: Design and tasks.
- Phase 4 recipient/composer record: Design and tasks.
- Main behavior contract: `openspec/specs/manuscript-design-system/spec.md`.

Update this pointer when another phase ships. Record actual adoption and checks, not a target number of components.

## Finishing closeout, 8 November 2026

The user authorized archive of the 10 implemented finishing changes with essential targeted checks only.
All 10 full-gate tasks remain unchecked in the archives. The visual-role spec delta is synced.
No mapped migration implementation remains. Real-data-copy acceptance, native macOS acceptance and a clean complete Electron gate remain unresolved.
Phase 2 stays open under its separate keep-open decision. The email-compose and Inbox toolbar changes retain their independent work.
Use the closeout record for actual checks, known limitations and later acceptance.
