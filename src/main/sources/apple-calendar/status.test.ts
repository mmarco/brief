import { describe, expect, it } from 'vitest';
import {
  appleCalendarFailure,
  appleCalendarRowState,
  calendarAccessMessage,
  calendarPermissionState,
  type AppleCalendarRowFacts,
  type CalendarAccessStatus,
} from './status';
import { AppleCalendarSourceError } from '../../../connectors/apple-calendar/errors';

const facts = (over: Partial<AppleCalendarRowFacts> = {}): AppleCalendarRowFacts => ({
  present: true,
  enabled: true,
  deleting: false,
  running: false,
  firstWalkComplete: true,
  hasRecords: true,
  access: 'fullAccess',
  ...over,
});

describe('Apple Calendar failures', () => {
  it('reports the actual access state, never an empty import', () => {
    for (const status of ['writeOnly', 'denied', 'restricted', 'notDetermined'] as const) {
      const failure = appleCalendarFailure(new AppleCalendarSourceError('apple-calendar-access-denied', status));
      expect(failure).toEqual({ kind: 'access', status, message: calendarAccessMessage(status) });
      expect(failure.message).not.toMatch(/0 events|no events found/i);
    }
  });

  it('distinguishes an absent account, a failed read and an empty read', () => {
    expect(appleCalendarFailure(new AppleCalendarSourceError('apple-calendar-account-unavailable')).kind).toBe(
      'account-unavailable',
    );
    expect(appleCalendarFailure(new AppleCalendarSourceError('apple-calendar-read-failed', 'EIO'))).toMatchObject({
      kind: 'error',
      logCode: 'apple-calendar-read-failed',
    });
    expect(appleCalendarFailure(new Error('apple-calendar-empty-read')).message).toMatch(/nothing was changed/);
    expect(appleCalendarFailure(new Error('boom'))).toEqual({
      kind: 'error',
      logCode: null,
      message: 'Calendar import failed',
    });
  });

  it('survives the worker boundary, where only the message crosses', () => {
    const crossed = new Error(new AppleCalendarSourceError('apple-calendar-access-denied', 'denied').message);
    expect(appleCalendarFailure(crossed)).toMatchObject({ kind: 'access', status: 'denied' });
  });

  it('maps the access status onto the stored permission preference', () => {
    expect(
      ['fullAccess', 'denied', 'restricted', 'writeOnly', 'notDetermined'].map((s) =>
        calendarPermissionState(s as never),
      ),
    ).toEqual(['granted', 'denied', 'denied', 'denied', 'unprompted']);
  });
});

describe('Apple Calendar row state', () => {
  it('names each state a user can be in', () => {
    expect(appleCalendarRowState(facts())).toBe('connected');
    expect(appleCalendarRowState(facts({ running: true }))).toBe('importing');
    expect(appleCalendarRowState(facts({ firstWalkComplete: false }))).toBe('interrupted');
    expect(appleCalendarRowState(facts({ enabled: false }))).toBe('disconnected-retained');
    expect(appleCalendarRowState(facts({ enabled: false, hasRecords: false }))).toBe('available');
    expect(appleCalendarRowState(facts({ deleting: true }))).toBe('cleanup-pending');
    expect(appleCalendarRowState(facts({ present: false }))).toBe('account-missing');
  });

  it('shows a refusal ahead of every other state, and cleanup ahead of that', () => {
    expect(appleCalendarRowState(facts({ access: 'denied' }))).toBe('permission-denied');
    expect(appleCalendarRowState(facts({ access: 'denied', enabled: false, hasRecords: false }))).toBe(
      'permission-denied',
    );
    expect(appleCalendarRowState(facts({ access: 'denied', deleting: true }))).toBe('cleanup-pending');
  });
});

describe('calendarAccessMessage', () => {
  it('tells a write-only grant exactly what to change', () => {
    expect(calendarAccessMessage('writeOnly')).toBe(
      'Brief can add events but not read them. Allow Full Access in System Settings.',
    );
  });

  it('points a missing grant at Reconnect and Full Access', () => {
    expect(calendarAccessMessage('notDetermined')).toMatch(/Reconnect and choose Full Access/);
  });

  it('every status has its own copy', () => {
    expect(calendarAccessMessage('denied')).toBe('Calendar access is denied. Allow Full Access in System Settings.');
    expect(calendarAccessMessage('restricted')).toBe('Calendar access is restricted on this Mac.');
    expect(calendarAccessMessage('fullAccess')).toBe('Calendar access is granted.');
    const all: CalendarAccessStatus[] = ['fullAccess', 'writeOnly', 'denied', 'restricted', 'notDetermined'];
    expect(new Set(all.map((s) => calendarAccessMessage(s))).size).toBe(all.length);
  });
});
