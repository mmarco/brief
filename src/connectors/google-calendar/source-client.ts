/**
 * The Google Calendar seam (add-browser-session-sources D14): the reads that Calendar acquisition makes, in the
 * Calendar API's own terms. The browser client (`browser/client.ts`) implements it. The value types are the mapper's
 * input types.
 */
import type { GcalCalendarEntry, GcalEvent } from './source-mapper';

export interface Page<T> {
  items: T[];
  nextPageToken: string | null;
  serverTime: number | null;
  /**
   * The elements of the page whose form is not the expected one (make-source-imports-resilient D2): the id and the
   * UTC start day (`YYYY-MM-DD`) that each one gives, or null, and the digest of its stable fields (`eventDigest`),
   * which keys an element with no id or no day. Only an events page has them.
   */
  bad?: ReadonlyArray<{ id: string | null; day: string | null; digest: string }>;
}

export interface GoogleCalendarEventsQuery {
  timeMin: number;
  timeMax: number;
  updatedMin?: number;
  pageToken?: string;
}

/** The reads that Google Calendar acquisition makes. */
export interface GoogleCalendarSourceClient {
  /** The account's primary calendar; its id is the account address. */
  primaryCalendar(): Promise<{ id: string }>;
  listCalendars(pageToken?: string): Promise<Page<GcalCalendarEntry>>;
  listEvents(calendarId: string, q: GoogleCalendarEventsQuery): Promise<Page<GcalEvent>>;
  getSeries(calendarId: string, seriesId: string): Promise<{ recurrence: string[]; updatedAt: number | null }>;
}
