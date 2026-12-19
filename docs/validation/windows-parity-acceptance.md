# Windows ARM64 real acceptance
This is an outstanding acceptance record, not a full-parity claim. The development/build foundation is recorded separately; see [delivery evidence](windows-foundation-delivery.md). Bounded Gmail and WhatsApp acquisition observations do not satisfy the full development/installed matrix below.

The recorded 138-row matrix predates current main WS-03. Full-parity follow-up must also add and execute Gmail/Outlook exact-message-star consent/write/recovery acceptance against the current source contract before claiming completion.

The test-only gate in `e2e/qa-real-windows-parity.spec.ts` verifies a sanitized,
candidate-bound evidence manifest. It performs no sign-in, send, model installation,
profile backup or app launch. Existing live specs keep their own opt-in flags and
separate exact-recipient/action approvals. Setting the aggregate flag grants none
of those permissions.

There are 138 required checks: the current eight non-Apple sources plus shared
Search, Contacts, navigation, media, embeddings and all three Ask backends,
each on native ARM64 development and installed builds. The checked-in
`windows-parity-acceptance.json` deliberately records every live check as
not run. Fixtures and synthetic validator tests cannot satisfy these rows.

| Area | Required real evidence | Current state |
| --- | --- | --- |
| Gmail | Account/scopes, refresh, MIME/files, formatted draft readback, edits/Undo, authorized send/recovery, retention | Not run |
| Google Calendar | Multiple identities/scopes, refresh, all-day/timezones/Today, retention | Not run |
| Google Contacts | Identities/scopes, acquired cards/Groups/attention, retention | Not run |
| Google Drive | Identities/scopes, metadata, online Search, previews, retention | Not run |
| Outlook Mail | Consumer/work identity, denial/fences, files, separate write consent, drafts, approved send/recovery | Not run |
| Slack | Sign-in, catalogs/history/Threads, files/native facts, approved sends/recovery, sign-out/erase | Not run |
| WhatsApp | Fresh link, history/files, quotes/mentions, approved sends/recipient/group/files, recovery/unlink/erase | Not run |
| Obsidian | Actual vault identity/exclusions, moves/replacement, links/media, unavailable/retention without writes | Not run |
| Shared app | FTS/vector queries, Contact rules, anchors/favorites/unread/Threads/scope fences, media revocation | Live acceptance not run |
| Ask | Anthropic, LLM API, the user's own Ollama (Bonsai removed by simplify-ai-provider-settings; evidence ids keep `ask.llamacpp.*`); actual answers/tools/stream/cancel/branches/citations | Not run; local server unavailable |
| Embeddings | Explicit model setup, real indexing/query, unavailable/recovery | Not run; local runtime unavailable |

Run the aggregate only after separately collecting authorized evidence:

```powershell
$env:BRIEF_WINDOWS_PARITY_QA = '1'
$env:BRIEF_WINDOWS_PARITY_EVIDENCE = 'C:\owned-evidence\manifest.json'
node node_modules/@playwright/test/cli.js test e2e/qa-real-windows-parity.spec.ts --project=real --workers=1
```

Every required row must identify its target, passed real execution, owned isolated
profile, applicable authorization category and sanitized artifact SHA-256. Artifacts
must be regular files beneath the manifest directory; the gate verifies bytes and
rejects absent, stale, duplicate, unknown, blocked, skipped and fixture results.
These checks establish evidence completeness and integrity, not independent proof
of the assertions in an artifact: the actual live runs and review are still required.

Validation: 12 synthetic unit cases pass. The enabled aggregate was run against the
deliberately incomplete owned manifest and failed on its outstanding rows, as
required. No real-account/model spec was executed by this checkpoint.
