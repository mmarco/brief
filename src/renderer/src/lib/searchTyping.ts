/**
 * The typing rules SearchBar and SearchPage share
 * (docs/designs/search-ask-chats.md §4.2).
 *
 *   keystroke ─▶ SEARCH_DEBOUNCE_MS of quiet ─▶ isSearchable(query)?
 *                                              ├─ no  ─▶ nothing is sent
 *                                              └─ yes ─▶ brief:search(searchQueryOf(input))
 *
 * A trailing space is kept in what is sent: search() reads it as "the last word
 * is finished", which decides how an email address typed as the last word is
 * matched (toQmdQuery in src/db/search.ts, D20).
 */

// gstack-shortcut(dec-b1ae0a7f): no latency measurement. The debounce is a
// fixed 150 ms with no keystroke-to-first-row probe, no e2e p95 budget and no
// indicator while a reply is pending over results already on screen, so R3's
// 200 ms p95 target is unverified in the app. Upgrade when typing in the search
// bar feels laggy, or a qmd bump changes searchLex. Fix: restore the probe from
// commit 07a036d stamped when the debounce fires, assert p95 < 200 ms over 20
// queries in e2e/increment-3.spec.ts, show the samples on the Debug page, and
// show "Searching…" after 200 ms.
export const SEARCH_DEBOUNCE_MS = 150;

/** The fewest code points a trimmed query needs before it is sent. */
export const MIN_QUERY_CODE_POINTS = 2;

/** The query as it is sent and put in `?q=`: leading whitespace dropped, a trailing space kept. */
export function searchQueryOf(input: string): string {
  return input.trimStart();
}

/** True when the trimmed query has at least MIN_QUERY_CODE_POINTS code points (an emoji counts once). */
export function isSearchable(query: string): boolean {
  return Array.from(query.trim()).length >= MIN_QUERY_CODE_POINTS;
}
