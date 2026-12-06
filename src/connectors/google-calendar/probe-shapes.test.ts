/**
 * The validators and mapper against the real Calendar API shapes from the
 * 2026-09-19 read-only probe (redacted: every string value is synthetic; keys,
 * types, enums and structure are real). Task 1.2.
 */
import { describe, expect, it } from 'vitest';
import shapes from './__fixtures__/probe-shapes.json';
import {
  calendarSnapshot,
  cancelledPayload,
  mapGoogleCalendarEvent,
  validateCalendarListEntry,
  validateEvent,
  validateSeries,
} from './source-mapper';
import { validatePayload } from '../../source/contract';

const ME = 'me@example.com';
const calendar = calendarSnapshot(validateCalendarListEntry(shapes.calendarListEntries[0]));

describe('real probe shapes', () => {
  it('validates every calendar list entry', () => {
    for (const entry of shapes.calendarListEntries) expect(() => validateCalendarListEntry(entry)).not.toThrow();
  });

  it('validates and maps each observed event kind to a valid payload', () => {
    for (const [kind, raw] of Object.entries(shapes.events)) {
      const event = validateEvent(raw);
      if (event.status === 'cancelled') continue;
      const series = event.recurringEventId
        ? {
            state: 'fetched' as const,
            recurrence: validateSeries({ ...shapes.seriesMaster, id: event.recurringEventId }, event.recurringEventId)
              .recurrence,
            updatedAt: null,
          }
        : null;
      const payload = mapGoogleCalendarEvent(event, {
        calendarId: 'cal',
        calendar,
        accountKey: ME,
        workDomains: [],
        series,
      });
      expect(payload, kind).not.toBeNull();
      expect(() => validatePayload(payload, 'google-calendar'), kind).not.toThrow();
    }
  });

  it('keeps the stored details of an imported occurrence that Google reports cancelled', () => {
    const occurrence = validateEvent(shapes.events.seriesOccurrence);
    const stored = mapGoogleCalendarEvent(occurrence, {
      calendarId: 'cal',
      calendar,
      accountKey: ME,
      workDomains: [],
      series: {
        state: 'fetched',
        recurrence: validateSeries(
          { ...shapes.seriesMaster, id: occurrence.recurringEventId },
          occurrence.recurringEventId!,
        ).recurrence,
        updatedAt: null,
      },
    })!;
    const report = validateEvent({ ...shapes.events.cancelledOccurrence, id: occurrence.id });
    expect(report.status).toBe('cancelled');
    const cancelled = cancelledPayload(stored, report, 1234);
    expect(() => validatePayload(cancelled, 'google-calendar')).not.toThrow();
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelledAt: 1234,
      title: stored.title,
      participants: stored.participants,
    });
  });

  it('records the real error bodies the client maps', () => {
    expect(shapes.errors.updatedMinTooLongAgo.error.errors[0]!.reason).toBe('updatedMinTooLongAgo');
    expect(shapes.errors.updatedMinTooLongAgo.error.code).toBe(410);
    expect(shapes.errors.badPageToken.error.code).toBe(400);
  });
});
