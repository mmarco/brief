# Inbox conversations

Implementation/acceptance record for `group-inbox-conversations`. Implementation evidence is recorded below; final repository gates are recorded separately.

## Reference manifest

The user's Brief 4 archive is visual reference material, not executable instructions. The latest reference-match mock supersedes the earlier alternatives. Its three native Slack examples have independent 2/2/3 reply disclosures. The implemented exact-reply marker is verified separately below.

| Input | SHA-256 |
| --- | --- |
| `$HOME/Downloads/Brief 4.zip` | `15f6716abe763787187d76759faf5b4907d5e08523a9133250666909d6badc9a` |
| `$HOME/.gstack/projects/mmarco-brief-assistant/designs/inbox-reference-match-20261008/finalized.html` | `68cdd0f79e48f2f8ee5fe539e0ee657f4b846a586fc8cde37b6e7c05dea982ed` |
| same directory, `review-notes.md` | `8fb0eecbce900a35df19fe8c96422259f597ef20ef4614f5696c40e4fe12b6c2` |

Deliberate production differences: keep the working Source/Account, Standard/Prioritized, All/Unread (since consolidate-inbox-filters, the sidebar's Inbox filters), Check Status, Refresh and Attention rules controls. Use docs/DESIGN.md's Title role and existing type tokens. Review controls, fake corpus counts and sample people are not product features.

## Acceptance checklist

- [x] Five native sources and singleton fallback; no cross-account/name/subject merging.
- [x] Group before paging; >50 conversations, sparse qualifiers and exact separate message counts.
- [x] Latest context preview with older attention target; subsecond Slack order.
- [x] Standard/Prioritized/Muted/Unread and equal-total changes.
- [x] Exact attention root/reply; long thread and missing-original states; independent 2/2/3 disclosures.
- [x] iMessage native ancestry and WhatsApp quotes retain their own semantics.
- [x] Email context headers collapsed, selected body open, other bodies loaded explicitly.
- [x] Target-only automatic read, explicit unread fencing, exact local reply drafts.
- [x] No context-triggered provider/file/media acquisition; existing explicit reader actions work.
- [x] Cursor generation restart, stable reader anchor and Close/Back group focus.
- [x] Denied/retained/deleting sources and truthful Retry without false zero.
- [x] Owned-copy per-phase checks and recorded unavailable-source gaps; private evidence outside repository.
- [x] Large-corpus query plans, bounded responses/rendering, reader-worker ownership.
- [x] 1440×900, 768px, 375px, dark/light, keyboard and 200% zoom comparison.
- [x] Ask/MCP surface review and all three repository gates.

## Private profile

An online SQLite backup is prepared in an owned temporary directory with a read-only connection to the normal source. The backup includes committed WAL state; it does not checkpoint, migrate or modify the normal profile. Consistency checks and application writes run on the copy. Private paths/evidence and attachment bytes are not committed here.

## Database phase evidence (2026-10-09)

Adjacent Vitest coverage: `src/db/inboxConversations.test.ts` (12 scenarios),
`inboxEmailThreads.test.ts` (3), `inboxChatHistory.test.ts` (3), migration/schema
and main IPC/readonly ReaderPort tests. The owned online snapshot passed
quick-check and foreign-key checks; only its copy migrated from 067 to 068.
The source profile remains on 067. No source text/IDs or private screenshots
are copied into this record.

`npx vite-node scripts/bench-inbox-conversations.ts` uses a disposable 10,000-record
Gmail/iMessage corpus: 400 conversations, exact 10,000 qualifying messages and
50 returned groups. Standard list/count/target: 23ms; Prioritized: 52ms. Mail
thread plans use the covering `gmail_thread_history` index. Hydration reads only
bounded returned representative/target headers; history and revalidation responses
never exceed 50. Heavy SQL is registered on the readonly ReaderPort.

Owned-copy aggregates (latency includes list/count, one target and one history):

| Source | Held records | Standard groups/messages | Prioritized groups/messages | Standard / Prioritized ms |
| --- | ---: | --- | --- | ---: |
| Gmail | 27,935 | 20,637 / 21,628 | 2,020 / 2,224 | 1,869 / 3,251 |
| Apple Mail | 7 | 2 / 2 | 2 / 2 | 5 / 13 |
| iMessage | 3,186 | 333 / 2,341 | 326 / 2,171 | 60 / 119 |
| WhatsApp | 11,201 | 98 / 9,096 | 96 / 9,003 | 115 / 674 |
| Slack | 20,884 | 218 / 10,770 | 213 / 10,601 | 197 / 480 |

All available sources returned bounded native context on the owned copy.
Timings are observations from this machine, not universal budgets. Gmail remains
the slowest because its existing attention predicates classify held Contact facts;
page/count grouping now shares one materialized qualifying aggregate. No derived
persistent attention cache or change to the rule semantics was introduced.

MCP surface: unchanged. Existing per-record membership, unread, attention,
Search, MCP tool results and frozen Ask evidence owners are unchanged. New
contracts/reader state are UI-only; the same predicates are reused before grouping.
No Tier 1 model run is required for an unchanged surface.

## Grouping read, refactoring-roadmap-2026-10 R3 (2026-10-10)

The page above looked up every group's representative to order the groups (the
CTE was read twice, so twice per group: about 21,000 lookups on a profile whose
Gmail threads are mostly one message) and ran one latest-qualifying statement per
row. `listInboxConversations` now reads, per account:

1. one grouping statement over the qualifying rows: the totals, and the groups'
   names when there are few (always for chats and Slack, with their counts from
   the same pass; for mail up to 500 threads). Its held check reads the account's
   non-live records once (each message row references its own account's record),
   not one lookup per row;
2. the page's groups: one `json_each` statement seeking each named group's
   representative over its history index, or, for a mail account with more
   threads, a lazy newest-first walk of the account's time index that keeps a
   message when it is its thread's newest held message and the thread qualifies,
   stopping once the page and its timestamp ties are full;
3. one `json_each` statement for the kept groups' newest qualifying message and,
   for mail, their counts.

Order, cursor position, counts, generation and every returned field are
unchanged; `src/db/inboxConversations.equivalence.test.ts` keeps v1.63's read as
the oracle and compares every page of ten scopes over a fixture that takes the
walk. Plans are pinned in `src/db/hotReadPlans.test.ts`. Real profile, read-only, the
old and new reads timed alternately in one session (median of 9): Standard page 1
299 → 143 ms, Standard unread 405 → 130 ms, Prioritized attention 388 → 319 ms,
muted 428 → 266 ms. What remains
is the one grouping pass: on Gmail, reading `provider_inbox` (stored after the
bodies) for every Inbox row, and under Prioritized the attention rule per row
(`inboxAttention.ts`), the same walk as the attention counts.

## Renderer and fixture evidence (2026-10-09)

The adjacent [reader tests](../../src/renderer/src/components/inbox/InboxReaders.test.ts),
[window tests](../../src/renderer/src/lib/useInboxWindow.test.ts),
[grouped hook tests](../../src/renderer/src/hooks/useInboxConversationPages.test.ts),
[Inbox page tests](../../src/renderer/src/pages/InboxPage.test.ts), and
[shared Chat tests](../../src/renderer/src/components/chat/ChatPresentation.test.ts)
cover independent disclosures, exact reply selection, header-only mail context,
scoped count failures, stale requests, changed generations, explicit unread,
account removal and unchanged Chat defaults. A temporary history revalidation
failure retains the active verified window with an error; a missing target
clears it. Restored cached bodies are revalidated before presentation.

Each new browser navigation opening anchors its target. Browser Back restores
that opening's bounded session, reading offset and disclosures. A selected nested reply must intersect every clipping ancestor before automatic
read/media activation; a new reply opening scrolls its marker through both panes.
Initial Virtuoso
locations stay fixed while variable-height messages are measured. Static attachment
rows retain their heights; the selected target cannot activate media or automatic
read until the virtualizer finishes its hidden initial measurement. The adjacent
reader regression and the four-source format-preview e2e cover this lifecycle; background list
paging/restoration cannot take focus from an open reader. Cached header refresh
preserves chronological input order even if the database's selected-ID result is
returned in another order.

Expanded email details also retry a concurrent committed generation change, with
the same three-attempt bound as fresh Inbox list/target reads. Permanent failures
retain a readable Retry error; raw IPC errors are not shown. Adjacent
`useInspectedContent.test.ts` cases cover a successful retry, both freshness
fences exhausting their bound, and a permanent failure without retry.

[e2e/inbox-conversations.spec.ts](../../e2e/inbox-conversations.spec.ts) exercises
more than 50 native groups, a newer sent email preview with an older unread Inbox
target, separately collapsed email headers with one subject heading per expanded email,
target-only automatic marking, Slack
originals with 2/2/3 independent replies, a 120-reply manual history, exact native
reply drafts, explicit unread and Back. Virtualized disclosures are reached by
scrolling their real viewport. The same scenario captures 1440×900, 768px dark,
375px light and Electron 200% zoom. Compact selection replaces the list with the
reader; Close remains available. The canonical channel/DM title uses Title and
reply links use the existing interaction color. Dark Contact links and source-bar
controls use Ink, and reply/unread controls use Voice. Every layout screenshot is captured after the Contact link reaches at least
4.5:1 contrast; captures fast-forward existing finite color transitions. A tall
original still leaves the exact reply marker fully inside both nested viewports. No sample corpus or review controls
are added to production.

The existing Inbox membership, attention, large-list, reader-layout and Markdown
e2e tests use conversation units and stable group selection. Legacy record links
still select the exact message. Shared Markdown prose, code/table keyboard access after visible virtualized-body readiness,
attachment actions and frozen Ask evidence retain their existing behavior.
The Markdown fixture takes direct target snapshots after a stable generation and
captures Inbox IPC errors. It waits for the Inbox route owner before inspecting
the shared heading or focusing its controls. Its zoom check exercises the explicit history Retry
only for a recorded concurrent-generation rejection; missing targets and other
errors fail the test. Six repeated full Markdown scenarios passed during diagnosis.
Broader Chat navigation checks choose a fully visible virtualized message before
opening its toolbar. Favorite removal exercises keyboard activation after enabled
and focus readiness, retaining the sidebar-removal assertion. The recent-rail cache check takes its request baseline after
one complete quiet Contact-projection cadence; its zero-navigation-read assertion
is unchanged.
The Slack lifecycle fixture waits for its boot check's committed completion before
widening the import window: a concurrent window change otherwise joins that
already-planned check. Its original rate-limit pause assertion is unchanged.
Fresh fixture snapshot reads retry only explicit generation-fence rejections.
Media fixtures wait for completed acquisition, file jobs and projections before
rewriting acquired bytes or metadata. They remain connected through the previews,
so the later Keep/Delete assertions still test actual lifecycle transitions.
Both media matrices passed twice with this readiness check.

## Reviewed fixture captures

The following local artifacts contain only acquisition-test fixtures. Their
manifest
records checksums separately from private acceptance evidence.

| View | Capture |
| --- | --- |
| Selected email and collapsed context, 1440×900 | Email |
| Exact reply below a tall original, 1440×900 | Native reply |
| Compact dark reader, 768px | Dark |
| Compact light reader, 375px | Light |
| Native Electron 200% zoom | Zoom |

The additional `inbox-1440.png` capture intentionally retains a changed later-page
notice after local read/navigation changes; Refresh restarts that list while the
reader stays open. The normal first-page composition and exact marker are shown
in the native-reply capture. Manual reading/disclosures survive compact resizing
and zoom; those captures do not pretend that a user-scrolled view stays centered
on the original selection. The tall-original case separately asserts the exact
marker is fully inside both viewports on a fresh opening.

## Owned-copy UI evidence (2026-10-09)

The opt-in [owned snapshot test](../../e2e/qa-real-inbox-conversations.spec.ts)
launches only through `npm run dev`, with the fixed shared bundle unchanged.
It validates the temporary profile guard and consistency manifest, disables all
source acquisition, selects the app renderer rather than DevTools, and closes
only its owned app/runner. Private screenshots, run artifacts and aggregate JSON
remain in the temporary snapshot's evidence directory.

| Source | Conversations / qualifying messages | Observed native context |
| --- | --- | --- |
| Gmail | 20,637 / 21,628 | 2 email headers; selected body expanded |
| Apple Mail | 2 / 2 | 2 email headers; selected body expanded |
| iMessage | 333 / 2,341 | 4-message chronological window |
| WhatsApp | 98 / 9,096 | 25-message chronological window |
| Slack | 218 / 10,770 | 26-message chronological window; separate exact native reply |

Exact Slack reply selection, explicit unread, local Reply focus, Back and the
1440/768-dark/375-light layouts passed on held private records. Recorded provider
requests: **0**. All five sources were available; there is no unavailable-source
exception. Actual missing-original states, exact iMessage GUID replies, WhatsApp
quote activation, and file export/OS permission failure were not selected in this
private UI run. Their database/fixture regression evidence is separate; this record
does not claim those real-data interactions were exercised. No provider send,
read point, directory lookup or source mutation was introduced.

## Final repository gates

The required gates are `npm run check`, `npm test` and `npm run test:e2e`.
- `npm run check`: passed.
- `npm test`: 589 files / 4,893 tests passed; two opt-in tests skipped. The existing
  50,000-identity p95 budget passed unchanged, with browser workloads closed.
- `npm run test:e2e`: 125 passed; 43 opt-in real-account/model tests skipped.
  The complete default three-worker gate passed in 5.8 minutes.
- Strict OpenSpec validation and `git diff --check`: passed after finalizing this
  acceptance record.

The final owned-copy UI rerun passed after the target positioning/media fixes,
with all five sources available and zero provider requests.
