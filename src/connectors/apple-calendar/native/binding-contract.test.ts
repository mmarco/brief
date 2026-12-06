/**
 * The EventKit binding's contract, pinned against its own source.
 *
 * The compiled `.node` cannot be loaded here (darwin-only, and a checkout
 * that has not run `npm run rebuild:electron` has no artifact), so these
 * tests read `src/calendar.mm` instead. That is enough for the two things
 * that must never drift silently:
 *
 *   - the exported surface stays exactly the read-only set (§3 reserved,
 *     CLAUDE.md core rule 1: Brief never writes the user's Calendar);
 *   - an empty `calendarIdentifiers` array is REJECTED. EventKit reads
 *     `calendars:nil` as every calendar, so widening an empty scope would
 *     import one account's events under another account.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'src', 'calendar.mm'), 'utf8');

const exported = (): string[] => [...source.matchAll(/exports\.Set\("([^"]+)"/g)].map((m) => m[1] as string);

describe('EventKit binding contract', () => {
  it('exports exactly the read-only surface', () => {
    expect(exported().sort()).toEqual([
      'diagnostics',
      'fetchEventsInRange',
      'getAuthStatus',
      'listCalendars',
      'subscribeChanges',
    ]);
  });

  it('has no write entry point', () => {
    // §3 documents the future writers in a comment; nothing calls them.
    const code = source.split('§4  Exported entry points')[1] ?? '';
    expect(code).not.toMatch(/\[store saveEvent:/);
    expect(code).not.toMatch(/\[store removeEvent:/);
    expect(code).not.toMatch(/commit:YES/);
  });

  it('rejects an empty calendar scope instead of reading every calendar', () => {
    expect(source).toContain('calendarIdentifiers must not be empty');
    // The rejection must come before the predicate is built.
    const rejection = source.indexOf('calendarIdentifiers must not be empty');
    const predicate = source.indexOf('predicateForEventsWithStartDate');
    expect(rejection).toBeGreaterThan(-1);
    expect(rejection).toBeLessThan(predicate);
  });

  it('never builds a predicate from an empty resolved scope', () => {
    expect(source).toContain('if (scope == nil || scope.count > 0)');
  });

  it('keeps the store alive across the conversion', () => {
    // A released store left every event with an empty calendar and no
    // participants on the real profile (calendar-data.md, 2026-09-13).
    expect(source).toContain('NS_VALID_UNTIL_END_OF_SCOPE');
  });

  it('reads the account identity, occurrence start and recurrence rules', () => {
    for (const field of ['sourceIdentifier', 'sourceType', 'calendarType', 'occurrenceStartMs', 'recurrenceRules'])
      expect(source).toContain(`o.Set("${field}"`);
  });
});
