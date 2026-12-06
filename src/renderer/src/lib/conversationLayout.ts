/**
 * How a Contact's conversation lays out its records (redesign-contact-page,
 * D105): oldest at the top, newest at the bottom, under day separators, with
 * runs of messages from one sender sharing one avatar and one footer, and a
 * group chat named before its messages. Pure: the clock and zone are injected.
 */
import type { ContactInteraction } from '../../../shared/web/types.js';
import { dateOfAllDayKey } from '../../../shared/web/allDayDate.js';

/** Messages from one sender on one source this close together are one run. */
export const RUN_GAP_MS = 5 * 60_000;

export type ConversationEntry =
  | { type: 'day'; key: string; label: string }
  | { type: 'group'; key: string; name: string; source: ContactInteraction['source']; memberCount: number }
  | {
      type: 'record';
      key: string;
      row: ContactInteraction;
      runStart: boolean;
      runEnd: boolean;
      provenanceStart: boolean;
    };

export interface LayoutClock {
  now: number;
  timeZone: string;
  locale?: string | undefined;
}

const MESSAGE_SOURCES = new Set<ContactInteraction['source']>(['imessage', 'whatsapp', 'slack']);

/** A record's day as `YYYY-MM-DD` in the Mac's zone; an all-day record's own date; null when undated. */
export function dayOf(row: Pick<ContactInteraction, 'timestamp' | 'allDay'>, timeZone: string): string | null {
  if (row.timestamp === null) return null;
  if (row.allDay) return dateOfAllDayKey(row.timestamp);
  return dateKey(row.timestamp, timeZone);
}

function dateKey(instant: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function shiftDay(day: string, by: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + by)).toISOString().slice(0, 10);
}

/** "Mon 21 Sep", with the year when it is not the current one. */
function dayName(day: string, withYear: boolean, locale?: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const parts = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
  }).formatToParts(new Date(Date.UTC(y!, m! - 1, d!)));
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return [part('weekday'), part('day'), part('month'), withYear ? part('year') : undefined].filter(Boolean).join(' ');
}

/** "Today", "Yesterday · Mon 28 Sep", "Mon 21 Sep", "Mon 21 Sep 2025" or "Date not recorded". */
export function dayLabel(day: string | null, clock: LayoutClock): string {
  if (day === null) return 'Date not recorded';
  const today = dateKey(clock.now, clock.timeZone);
  if (day === today) return 'Today';
  const named = dayName(day, day.slice(0, 4) !== today.slice(0, 4), clock.locale);
  return day === shiftDay(today, -1) ? `Yesterday · ${named}` : named;
}

const senderKey = (row: ContactInteraction): string => `${row.sender.kind}:${row.sender.identity ?? ''}`;
const chatKey = (row: ContactInteraction): string | null =>
  row.conversation?.kind === 'group' ? `${row.source}:${row.accountId}:${row.conversation.key}` : null;
const provenanceKey = (row: ContactInteraction): string =>
  JSON.stringify([row.source, row.accountId, row.conversationKey ?? row.conversation?.key ?? row.recordId]);

function continues(prev: ContactInteraction | undefined, row: ContactInteraction): boolean {
  if (
    !prev ||
    !MESSAGE_SOURCES.has(row.source) ||
    provenanceKey(prev) !== provenanceKey(row) ||
    senderKey(prev) !== senderKey(row)
  )
    return false;
  if (chatKey(prev) !== chatKey(row) || prev.timestamp === null || row.timestamp === null) return false;
  return row.timestamp - prev.timestamp <= RUN_GAP_MS;
}

/**
 * Lays out rows given newest first (as history pages arrive) oldest first,
 * undated records at the oldest end.
 */
export function layoutConversation(
  newestFirst: readonly ContactInteraction[],
  clock: LayoutClock,
): ConversationEntry[] {
  const rows = [...newestFirst].reverse();
  const entries: ConversationEntry[] = [];
  let day: string | null | undefined;
  let prev: ContactInteraction | undefined;
  rows.forEach((row, index) => {
    const rowDay = dayOf(row, clock.timeZone);
    if (rowDay !== day) {
      entries.push({ type: 'day', key: `day:${rowDay ?? 'undated'}`, label: dayLabel(rowDay, clock) });
      day = rowDay;
      prev = undefined;
    }
    const provenanceStart = !prev || provenanceKey(prev) !== provenanceKey(row);
    const runStart = !continues(prev, row);
    const chat = chatKey(row);
    if (chat && !row.chatMessage && MESSAGE_SOURCES.has(row.source) && (!prev || chatKey(prev) !== chat))
      entries.push({
        type: 'group',
        key: `group:${row.recordId}`,
        name: row.conversation!.name,
        source: row.source,
        memberCount: row.conversation!.memberCount,
      });
    const next = rows[index + 1];
    const runEnd = !next || dayOf(next, clock.timeZone) !== rowDay || !continues(row, next);
    entries.push({ type: 'record', key: row.recordId, row, runStart, runEnd, provenanceStart });
    prev = row;
  });
  return entries;
}
