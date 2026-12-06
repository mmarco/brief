import { resolveToolScope } from './scope';
/** `calendar_range`: occurrences of both calendar sources between two dates. */
import { listSourceEventsInRange } from '../../db/source/sourceCalendar';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { readRetrievalSource } from '../../db/source/sourceRetrieval';
import { sourceEntryFromRead } from '../sources';
import { formatLocal, resolveBounds } from './dates';
import { citeToken } from './records';
import { fail, type SentRecord, type ToolDeps, type ToolOutcome } from './types';

export const CALENDAR_RANGE_DESCRIPTION =
  "For Ask, use both bounds for past activity. Upcoming reads select one occurrence per series unless the user asks for a full schedule. List eligible Apple and Google Calendar events that overlap from/to (ISO 8601; a date alone means local midnight; to exclusive; at most 366 days; take today and tomorrow from Brief's context, local date and time zone, not UTC), in start order, with attendees, organizer, location, calendar and cancellation/removal state. Retained records of disconnected accounts remain readable; unimported or permission-denied calendar history cannot be ruled out.";
export const CALENDAR_RANGE_MAX_DAYS = 366;

export async function calendarRange(
  deps: ToolDeps,
  args: {
    from: string;
    to: string;
    contactId?: string | undefined;
    title?: string | undefined;
    occurrences?: 'next' | 'all' | undefined;
  },
): Promise<ToolOutcome> {
  const bounds = resolveBounds(args, deps.zone);
  if ('error' in bounds) return fail(bounds.error);
  const { from, to } = bounds as { from: number; to: number };
  if (to - from > CALENDAR_RANGE_MAX_DAYS * 86_400_000 + 3_600_000)
    return fail(`to: the range can span at most ${CALENDAR_RANGE_MAX_DAYS} days`);
  const scope = resolveToolScope(deps.db, args, deps.zone);
  if (scope && 'error' in scope) return fail(scope.error);
  const meetings =
    deps.meetings && args.occurrences ? { ...deps.meetings, expand: args.occurrences === 'all' } : deps.meetings;
  const events = listSourceEventsInRange(
    deps.db,
    Math.max(from, meetings?.from ?? from),
    Math.min(to, meetings?.to ?? to),
    deps.zone,
    {
      includeCancelled: !meetings || meetings.intent === 'past',
      ...(meetings ? { meetings } : {}),
      ...(scope?.contactId ? { contactId: scope.contactId } : {}),
      ...(args.title ? { title: args.title } : {}),
    },
  );
  const sent: SentRecord[] = [];
  const out = events.map((e) => {
    const parties = e.attendeeParties ?? [];
    const organizer = parties.find((p) => p.role === 'organizer');
    const view = {
      id: e.id,
      cite: citeToken(e.id),
      title: e.title,
      source: e.source,
      account: e.accountLabel ?? null,
      calendar: e.calendar,
      start: e.allDay ? e.startDate : formatLocal(e.start, deps.zone),
      end: e.allDay ? e.endDate : formatLocal(e.end, deps.zone),
      allDay: e.allDay === true,
      location: e.location,
      organizer: organizer ? (organizer.name ?? organizer.value) : null,
      attendees: parties
        .filter((p) => p.role !== 'organizer' && !p.resource)
        .map((p) => ({ name: p.name, value: p.value, ...(p.self ? { self: true } : {}) })),
      ...(e.cancelled ? { cancelled: true } : {}),
      ...(e.removed ? { removed: true } : {}),
    };
    const record = getSourceRecord(deps.db, e.id);
    const read = record ? readRetrievalSource(deps.db, record) : undefined;
    if (read) {
      const entry = sourceEntryFromRead(read);
      // The model received the event's fields, not its notes: frozen as a snippet of those fields.
      const snippet = { ...entry, bodyMd: entry.metadataLines.join('\n') };
      // The snippet text is not the stored body, so the copy has no body format.
      delete snippet.bodyFormat;
      sent.push({ entry: snippet, sentAs: 'snippet' });
    }
    return view;
  });
  return { ok: true, sent, data: { events: out } };
}
