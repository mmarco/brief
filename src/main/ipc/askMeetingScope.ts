import { civilDateAt, zonedMidnightMs } from '../../shared/node/time';
import type { MeetingSelection } from '../../shared/web/meetingSelection';

/** Resolve common relative periods before the first Contact read. The model supplies other periods as tool bounds. */
export function meetingScopeForQuestion(text: string, at: number, zone: string): MeetingSelection {
  const past =
    /\b(yesterday|recent(?:ly)?|latest|last|past|previous|earlier|ago|did|was|were|discussed|happened)\b/i.test(text);
  const upcoming = /\b(upcoming|coming up|next|tomorrow|will|future|ahead)\b/i.test(text);
  // The complete-schedule tool can also express explicit inventory intent in other wording or languages.
  const calendarInventory =
    /\b(?:all|every|each)\s+(?:(?:of\s+)?(?:my|our|the|their)\s+)?(?:meetings?|events?|appointments?|occurrences?|sessions?)\b/i;
  const namedInventory =
    /\b(?:list|show|give me|when (?:is|are))\s+(?:me\s+)?(?:every|each|all)\s+(?!emails?\b|messages?\b|notes?\b)[^?!.]+?\s+(?:next|this|in|during|between)\b/i;
  const fullSchedule = /\b(?:full|complete|entire)\s+(?:(?:meeting|calendar)\s+)?schedule\b/i;
  const expand = calendarInventory.test(text) || namedInventory.test(text) || fullSchedule.test(text);
  const intent = past && upcoming ? 'mixed' : past ? 'past' : upcoming ? 'upcoming' : 'unresolved';
  const selection: MeetingSelection = { at, zone, intent, expand };
  if (intent === 'mixed') return selection;
  const today = new Date(civilDateAt(at, zone) + 'T00:00:00Z');
  const midnight = (days: number, months = 0, first = false) => {
    const date = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + months, (first ? 1 : today.getUTCDate()) + days),
    );
    return zonedMidnightMs(date.toISOString().slice(0, 10), zone);
  };
  const days = text.match(/\b(?:last|past|previous)\s+(\d{1,4}|one|two|three|four|five|six|seven)\s+days?\b/i);
  if (/\byesterday\b/i.test(text)) {
    const throughNow = /\b(?:since yesterday|today)\b/i.test(text);
    return { ...selection, from: midnight(-1), to: throughNow ? at : midnight(0) };
  }
  if (/\btomorrow\b/i.test(text)) return { ...selection, from: midnight(1), to: midnight(2) };
  const week = text.match(/\b(next|last|this|previous) week\b/i);
  if (week) {
    const offset = week[1]!.toLowerCase() === 'next' ? 7 : week[1]!.toLowerCase() === 'this' ? 0 : -7;
    const first = offset - ((today.getUTCDay() + 6) % 7);
    return {
      ...selection,
      from: Math.max(midnight(first), intent === 'upcoming' ? at : -Infinity),
      to: Math.min(midnight(first + 7), intent === 'past' ? at : Infinity),
    };
  }
  const month = text.match(/\b(next|last|this|previous) month\b/i);
  if (month) {
    const offset = month[1]!.toLowerCase() === 'next' ? 1 : month[1]!.toLowerCase() === 'this' ? 0 : -1;
    return {
      ...selection,
      from: Math.max(midnight(0, offset, true), intent === 'upcoming' ? at : -Infinity),
      to: Math.min(midnight(0, offset + 1, true), intent === 'past' ? at : Infinity),
    };
  }
  if (days) {
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];
    return {
      ...selection,
      from: midnight(-(Number(days[1]) || Math.max(0, words.indexOf(days[1]!.toLowerCase())))),
      to: at,
    };
  }
  if (/\btoday\b/i.test(text))
    return { ...selection, from: intent === 'upcoming' ? at : midnight(0), to: intent === 'past' ? at : midnight(1) };
  if (intent === 'past') selection.to = at;
  if (intent === 'upcoming') selection.from = at;
  return selection;
}

/** Older messages may have no snapshot or a snapshot without a zone. */
export function questionZone(snapshot: string | null | undefined): string {
  if (snapshot) {
    try {
      const zone: unknown = JSON.parse(snapshot).timeZone;
      if (typeof zone === 'string') return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
    } catch {
      /* Legacy snapshot. */
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
