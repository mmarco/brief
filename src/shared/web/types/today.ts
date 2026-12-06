/** Calendar events. Part of the shared types (src/shared/web/types.ts re-exports every file here). */
import type { ContactSummary, EventAttendeeParty } from './contacts.js';

// ─── Increment 4: Calendar / Groups / Briefs IPC payloads ─────────────────

/**
 * One calendar event surfaced to the renderer. Times in unix-ms; the
 * UI formats with `Intl.DateTimeFormat`.
 */
export interface TodayEvent {
  id: string;
  title: string;
  start: number;
  end: number;
  location: string | null;
  /**
   * Resolved attendees with their canonical contact records. Empty
   * when an event has no attendees (e.g., personal reminders).
   */
  attendees: ContactSummary[];
  source?: 'apple-calendar' | 'google-calendar';
  accountId?: string;
  accountLabel?: string;
  accountEnabled?: boolean;
  allDay?: boolean;
  startDate?: string | null;
  endDate?: string | null;
  floating?: boolean;
  attendeeParties?: EventAttendeeParty[];
}
