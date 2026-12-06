# Brief backend reuse — CEO review checkpoint

Date: 2026-09-19. Status: research complete enough for approach selection; deep CEO review and architecture approval pending. This is an addendum to the existing product direction and SQLite master plan, not a replacement or implementation authorization.

## Baseline and provenance

The installed gstack CEO skill specifies `~/.gstack/projects/<repo-slug>/ceo-plans/<date>-<feature>.md`. Searches of both `brief-assistant` and `mmarco-brief-assistant`, including archived/checkpoint filenames, found engineering reports but no standalone CEO plan. The Claude plans directory contains later engineering plans. Do not claim the original CEO transcript was recovered.

The earliest committed product direction is `docs/PRODUCT.md` at `0427329`, alongside `docs/BUILD_PLAN.md` and `docs/ARCHITECTURE.md`. Its baseline is relationship intelligence, people/topic/meeting views, local-first privacy, personal accounts first, and read-only v1. Its market-history assertions are historical premises, not independently verified research. Use this durable product baseline and subsequent approved decisions for revision.

Current main has advanced beyond this worktree: `e805a8c` adds source foundations and suspends background Brief generation; `e7d664b` lands Gmail source storage; `fa7b857` lands Apple Mail source storage; `a5d39c1` improves Content account expansion. Existing ingestion, permissions, attachment ownership, identity, UI and Ask code are assets to reuse. New mail is intentionally absent from legacy Search/Ask until later cutovers. This research did not merge branches, run the app, reset data, or change implementation.

Existing master: `openspec/changes/sqlite-source-search-master-plan/design.md`. Preserve source-specific authority, derived SQLite search, local Nomic embedding direction, distinct message/note/calendar/card increments, and disconnect keep/delete choices until explicitly superseded. QMD remains transitional runtime code; it is not the approved target. Automatic background Briefs remain suspended.

## Design inspected first

Inspected the supplied [design](https://claude.ai/design/p/019e0e88-ed99-7ebd-80f9-be0f33c92642?file=Brief+-+Inbox.html&present=1) through the user's current Chrome session: Inbox and Person detail, including a screenshot of Inbox. Returned the tab to Inbox afterward.

The design combines cross-channel attention ranking, work/personal scope, person/topic relationships, cited synthesis, follow-up chat, commitments, source filters and links. It also depicts draft/respond/archive/mute actions. Those actions require a separate decision: local Brief organization versus changes to upstream services. A prototype is not authorization to reverse read-only v1 or restore automatic LLM generation.

The differentiator is useful relationship context over existing services. A backend suite reduces custom code only where its data model and supported API replace a subsystem Brief actually needs.

## Requirement fit

| Requirement | Finding | Consequence for Brief |
|---|---|---|
| Standalone custom UI over NC | Supported in principle through client APIs, WebDAV and app-specific APIs [1] | Feasible adapters, not a ready-made Brief backend schema. |
| Arbitrary source imports | NC accepts files; its apps handle particular domains | Arbitrary file storage is not arbitrary semantic ingestion. Parsing, provenance, identities and provider permissions still need adapters. No verified universal NC importer for iMessage, Apple Notes, WhatsApp, Slack and Salesforce. |
| Local-first relational database | NC AIO local deployment is a locally reachable server [2] | It does not establish local relational replication or offline conflict resolution. Do not sync the live SQLite/WAL files as a multiwriter database. |
| Mix Apple, Google, Microsoft and NC | Distinguish source accounts from Brief replica storage | Multiple connectors can coexist. Provider calendars/files/mail are not interchangeable replicas of the Brief DB; full bidirectional cloud-to-cloud synchronization would be additional scope. |
| Private always-available sync | NC E2EE protects files, explicitly not calendar/app data [3] | An encrypted Brief object/change transport is plausible; NC native app data does not inherit device-only confidentiality. |
| Mobile/web while desktop offline | A separately hosted service can deliver already-uploaded state | Local-only source acquisition still depends on the Mac. Fresh cloud ingestion while all devices are offline needs a separate trust/execution decision. |
| Headless app reuse | Notes exposes REST; Deck exposes REST; Calendar uses a server CalDAV backend; Mail is multi-account IMAP [4–7] | Genuine savings for those domains, but not automatic replacement of Brief's people graph, source tables or cross-source retrieval. |
| NC AI reuse | AIquila offers independent MCP server and NC app, local or hosted model choices [8] | Potential tool adapter reuse. Server-resident plaintext processing does not satisfy device-only decryption. Hosting a model privately still allows its host to process plaintext. |
| Brief within NC UI | App development and non-PHP ExApps are supported [9] | Technically plausible later; requires packaging, auth and deployment integration. It does not remove offline or privacy work. |

## What can actually be reused

- Files: WebDAV transport, NC user/account handling, file versions and storage operations through documented APIs. Custom Brief ownership/deletion semantics still apply.
- Notes: Markdown file storage and a documented third-party REST API. Apple Notes decoding and attachment fidelity remain distinct ingestion work.
- Calendar/contacts: protocol integrations can reuse mature clients; NC Calendar's UI is separate from the server CalDAV backend. A custom Brief UI does not benefit automatically from replacing its frontend with NC's.
- Mail: NC Mail already supplies multi-account IMAP and priority inbox features, built on Horde. Before replacing Brief's shipped Gmail/Apple Mail paths, prove a supported headless API preserves full bodies, attachments, stable IDs, OAuth, incremental changes and deletion semantics. Its README establishes IMAP functionality, not that entire replacement contract.
- Deck: documented REST API and task/board behavior. Brief contact cards are not Deck task cards; similar names do not imply equivalent tables. Deck itself documents large-board query costs.
- AIquila: its independently usable MCP server may avoid hand-writing some NC tool bindings. Do not treat the number of tools as evidence of stable Brief data contracts; validate only required tools against pinned versions. Existing Brief AI routing/citations/privacy remain relevant.
- The supplied Beaver Notes integration is a small WebDAV wrapper using axios/xml2js for file operations [10]. It demonstrates transport reuse, not SQLite replication, conflict resolution, key distribution or database encryption.

## Privacy boundary

For data encrypted so only user devices hold keys, NC can store opaque files but cannot use ordinary server-side Notes/Calendar/search/AI functionality over their plaintext. Choosing a user-controlled NC server can remove Brief staff from normal server administration, but this is a different assurance from cryptographic device-only access. These are valid different products; the plan must state which is promised.

NC's current E2EE documentation includes browser support; it would be inaccurate to claim web decryption is universally impossible. It also lists web operation restrictions and explicitly excludes application data such as calendars. A web client needs its own secure key enrollment/recovery and code-delivery threat model.

Future encrypted replication must address device enrollment/revocation, recovery, attachments, source provenance, deletion tombstones and retained data. Do not synchronize local paths, credentials or derived search files as ordinary shared records. Rebuild local search and embeddings from authoritative data unless a separate benchmark justifies vector transfer.

## Alternatives and approach decision

Completeness scores below are judgment of coverage of the entire stated vision, not measurements of implementation readiness or vendor quality. Effort is incremental relative to current Brief.

**A — Keep the local core; selective reuse (recommended).** Finish the existing SQLite transition and launch relationship workflows on existing sources. Add an optional NC connector through documented protocols/APIs; defer always-on sync implementation behind a narrow technical spike. Reuses the most shipped Brief code and maintains optional cloud choice. Effort M for the launch-focused revision; risk medium; completeness 7/10 because future mobile sync remains deferred. This is the minimal viable approach. Main drawback: importer and domain logic remain ours, and NC app reuse is selective.

**B — NC as the primary backend.** A custom Brief client over NC Files/Notes/Calendar/Mail/Deck, with a local cache and Mac acquisition agent. Effort XL; risk high; completeness 5/10 under the stated device-only privacy requirements. Reuses substantial NC server functionality and administration, but adds schema adaptation, server operations, app-version compatibility, and local-cache sync. Requires changing the trust model to a trusted user server for native app plaintext, or forfeiting much of the intended headless reuse. Not recommended as a shortcut to this product.

**C — Local SQLite plus a dedicated encrypted replication layer.** Retain the Brief client/domain model, use a sync engine for encrypted envelopes and attachments, and keep decrypted source/search tables local. PowerSync is the leading candidate from this research: it synchronizes backend records with client SQLite and explicitly documents encrypted payload sync plus separate local decrypted tables [11–12]. Effort L/XL; risk medium-high; completeness 9/10 as an architectural direction, conditional on proof. It does not supply provider importers, keys/recovery, or Brief relationship intelligence. This is the strongest long-term architecture, but making it a launch prerequisite expands work. PowerSync's backend requirements and mobile/Electron compatibility need a spike; it is not a drop-in replacement for better-sqlite3.

Jazz was also checked [13]. Its current front page announces a v2 alpha and a revised relational architecture. Do not carry forward older E2EE claims without version-specific validation. It is not recommended for this plan based only on the overview.

## Proposed next checkpoint — not yet approved

Choose A, B or C before revising master architecture. If A is selected, record C as the future sync direction to evaluate, not a commitment to PowerSync. Scope a bounded proof around two clients, one source record plus attachment, offline concurrent edits, reconnect, deletion/retention, a revoked device and ciphertext-only server inspection. Judge reuse by custom modules eliminated and operational burden, not app count. Pin NC/app versions: the `latest` developer manual observed during research identifies itself as version 36, which is not evidence that every deployed stable server supports every listed API.

No deep CEO review, implementation test, deployment test or compatibility claim is complete at this checkpoint.

## Sources consulted (Chrome except the earlier AIO page read)

1. [NC client APIs](https://docs.nextcloud.com/server/latest/developer_manual/client_apis/index.html)
2. [AIO local instance](https://github.com/nextcloud/all-in-one/blob/main/local-instance.md)
3. [NC E2EE official repository and limitations](https://github.com/nextcloud/end_to_end_encryption)
4. [Notes and REST API](https://github.com/nextcloud/notes)
5. [Calendar and CalDAV backend boundary](https://github.com/nextcloud/calendar)
6. [Mail](https://github.com/nextcloud/mail)
7. [Deck and REST documentation link](https://github.com/nextcloud/deck)
8. [AIquila repository](https://github.com/elgorro/aiquila), reached from the supplied [App Store listing](https://apps.nextcloud.com/apps/aiquila)
9. [ExApp development introduction](https://docs.nextcloud.com/server/latest/developer_manual/exapp_development/Introduction.html)
10. [WebDavService API example](https://github.com/Daniele-rolli/WebDavService-API)
11. [PowerSync architecture overview](https://www.powersync.com)
12. [PowerSync encryption documentation](https://docs.powersync.com/client-sdks/advanced/data-encryption)
13. [Jazz current overview](https://jazz.tools)
