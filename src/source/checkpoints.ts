/**
 * The checkpoint shapes the calendar connectors write and inspection reads.
 * They live in the source core so a reader never imports connector runtime
 * (refactor-reliability-foundation task 10.1).
 */
import { requireSource, type JsonValue } from './contract';

export const APPLE_CALENDAR_STREAM = 'apple-calendar-v1';
export const GOOGLE_CALENDAR_STREAM = 'google-calendar-v1';

export interface AppleCalendarCheckpoint {
  version: 1;
  /** Identifies this walk: what the driver's completion pass compares sightings against. */
  walkId: string;
  lower: number;
  upper: number;
  /** Where the next slice starts. Equal to `upper` once the walk is complete. */
  sliceStart: number;
  slicesDone: number;
  /** This walk has read at least one occurrence: the "verified, non-empty" gate. */
  sawEvents: boolean;
  firstWalkCompletedAt: number | null;
  lastSuccessAt: number | null;
  /**
   * This walk set aside an occurrence with no usable key (make-source-imports-resilient review M5). The completion pass
   * then marks nothing: the occurrence may be a held one.
   */
  unkeyedAside?: true;
}

export function parseAppleCalendarCheckpoint(value: JsonValue): AppleCalendarCheckpoint | null {
  if (value === null) return null;
  requireSource(typeof value === 'object' && !Array.isArray(value), 'invalid-apple-calendar-checkpoint');
  requireSource(value.version === 1 && typeof value.walkId === 'string', 'invalid-apple-calendar-checkpoint');
  for (const k of ['lower', 'upper', 'sliceStart', 'slicesDone'])
    requireSource(typeof value[k] === 'number', 'invalid-apple-calendar-checkpoint');
  requireSource(typeof value.sawEvents === 'boolean', 'invalid-apple-calendar-checkpoint');
  for (const k of ['firstWalkCompletedAt', 'lastSuccessAt'])
    requireSource(value[k] === null || typeof value[k] === 'number', 'invalid-apple-calendar-checkpoint');
  return value as unknown as AppleCalendarCheckpoint;
}

export type CalendarPhase = 'walk' | 'changes' | 'horizon' | 'synced';
export interface CalendarProgress {
  id: string;
  listing: 'listed' | 'unlisted' | 'unavailable';
  phase: CalendarPhase;
  /** Continuation of the current phase's listing. */
  page: string | null;
  /** The future edge the first walk aims for. */
  walkUpper: number | null;
  /** The window's future edge this calendar has fully covered; null until its first walk ends. */
  coveredUpper: number | null;
  /** Server time from which the next catch-up asks for changes. */
  syncPoint: number | null;
  /** The current catch-up's target future edge and the server time it started at. */
  runUpper: number | null;
  runStart: number | null;
}
export interface GoogleCalendarCheckpoint {
  version: 1;
  lower: number;
  calendars: CalendarProgress[];
  walkCompletedAt: number | null;
  lastSuccessAt: number | null;
}

export function parseGoogleCalendarCheckpoint(value: JsonValue): GoogleCalendarCheckpoint | null {
  if (value === null) return null;
  requireSource(typeof value === 'object' && !Array.isArray(value), 'invalid-google-calendar-checkpoint');
  requireSource(
    value.version === 1 && typeof value.lower === 'number' && Array.isArray(value.calendars),
    'invalid-google-calendar-checkpoint',
  );
  for (const k of ['walkCompletedAt', 'lastSuccessAt'])
    requireSource(value[k] === null || typeof value[k] === 'number', 'invalid-google-calendar-checkpoint');
  for (const c of value.calendars) {
    requireSource(
      c !== null && typeof c === 'object' && !Array.isArray(c) && typeof c.id === 'string',
      'invalid-google-calendar-checkpoint',
    );
    requireSource(
      ['listed', 'unlisted', 'unavailable'].includes(c.listing as string) &&
        ['walk', 'changes', 'horizon', 'synced'].includes(c.phase as string),
      'invalid-google-calendar-checkpoint',
    );
    requireSource(c.page === null || typeof c.page === 'string', 'invalid-google-calendar-checkpoint');
    for (const k of ['walkUpper', 'coveredUpper', 'syncPoint', 'runUpper', 'runStart'])
      requireSource(c[k] === null || typeof c[k] === 'number', 'invalid-google-calendar-checkpoint');
  }
  return value as unknown as GoogleCalendarCheckpoint;
}
