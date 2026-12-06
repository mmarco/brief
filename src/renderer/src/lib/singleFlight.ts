/**
 * One request outstanding at a time; the newest query wins
 * (docs/designs/search-ask-chats.md §4.2, D30).
 *
 *   idle ───────────── request(q1) ─────────────▶ outstanding(q1)
 *   outstanding(q1) ── request(q2), request(q3) ─▶ outstanding(q1), newest = q3
 *   q1 settles ─────── newest ≠ q1 ──────────────▶ drop its reply, send q3
 *   q3 settles ─────── newest = q3 ──────────────▶ deliver (or report the failure)
 *   cancel() ──────────────────────────────────────▶ newest = none: the outstanding
 *                                                    reply is dropped, nothing more is sent
 *
 * Each search surface (the SearchBar dropdown, SearchPage) owns one. Typing
 * faster than replies come back therefore costs at most one request in flight
 * and the newest one waiting, per surface, and a reply for a query the input
 * has moved past never reaches the screen. Nothing is coalesced in main.
 */

export interface SingleFlight {
  /** Ask for `query`. Sent at once when nothing is outstanding, otherwise when the outstanding request settles. */
  request(query: string): void;
  /** A committed-data hint invalidates even an outstanding identical query. */
  refresh(query: string): void;
  /** Forget every asked query: the outstanding reply is dropped and nothing more is sent. */
  cancel(): void;
}

export function createSingleFlight<T>(
  run: (query: string) => Promise<T>,
  deliver: (query: string, result: T) => void,
  fail: (query: string, err: unknown) => void,
): SingleFlight {
  let outstanding: { query: string; sequence: number } | null = null;
  let newest: { query: string; sequence: number } | null = null;
  let sequence = 0;

  const settle = (request: { query: string; sequence: number }, report: () => void): void => {
    outstanding = null;
    if (newest === null) return;
    if (newest.sequence === request.sequence) {
      report();
      return;
    }
    start(newest);
  };

  const start = (request: { query: string; sequence: number }): void => {
    outstanding = request;
    // The Promise constructor turns a synchronous throw from run() into a rejection.
    new Promise<T>((resolve) => resolve(run(request.query))).then(
      (result) => settle(request, () => deliver(request.query, result)),
      (err: unknown) => settle(request, () => fail(request.query, err)),
    );
  };

  return {
    request(query) {
      if (outstanding?.query === query) {
        newest = outstanding;
        return;
      }
      newest = { query, sequence: ++sequence };
      if (outstanding === null) start(newest);
    },
    refresh(query) {
      newest = { query, sequence: ++sequence };
      if (outstanding === null) start(newest);
    },
    cancel() {
      newest = null;
    },
  };
}
