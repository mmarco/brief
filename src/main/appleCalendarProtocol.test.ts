/**
 * What crosses the worker boundary for Apple Calendar: a serializable account
 * and its generation, never an EventKit object, and a discovery reply that
 * carries metadata and the raw access status only.
 *
 * The binding is loaded inside the worker (a utilityProcess is a Node
 * environment with the same ABI); an `EKEventStore`, an `EKEvent` or the
 * `NativeCalendar` itself cannot be structured-cloned, so a spec that tried to
 * carry one would fail at the postMessage, not here — which is why this test
 * pins the spec's shape instead.
 */
import { describe, expect, it } from 'vitest';
import type { BackfillSpec, CalendarAccountsMessage, WorkerToMain } from './workers/backfill-protocol';

const clone = <T>(value: T): T => structuredClone(value);

describe('Apple Calendar backfill protocol', () => {
  it('carries the account and generation, and nothing native', () => {
    const spec: BackfillSpec = {
      kind: 'apple-calendar',
      sourceAccount: { id: 'acc-1', key: 'calendar-account:ICLOUD-1', label: 'iCloud', generation: 3 },
      workDomains: ['acme.test'],
      selfEmail: 'me@acme.test',
    };
    expect(clone(spec)).toEqual(spec);
    expect(Object.keys(spec).sort()).toEqual(['kind', 'selfEmail', 'sourceAccount', 'workDomains']);
  });

  it('answers discovery with accounts and the raw status, never an event', () => {
    const message: CalendarAccountsMessage = {
      id: 7,
      type: 'calendar-accounts',
      status: 'fullAccess',
      accounts: [{ sourceIdentifier: 'ICLOUD-1', title: 'iCloud', calendars: 4 }],
    };
    expect(clone(message)).toEqual(message);
    const routed: WorkerToMain = message;
    expect(routed.type).toBe('calendar-accounts');
    // A refusal is a status, not an empty list pretending to be an answer.
    const denied: CalendarAccountsMessage = { ...message, status: 'denied', accounts: [] };
    expect(denied.status).toBe('denied');
    expect(JSON.stringify(message)).not.toMatch(/title":"Quarterly|notes|attendee/);
  });
});
