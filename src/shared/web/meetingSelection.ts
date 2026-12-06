/** Local evidence selection for a single Ask question. Times are Unix milliseconds. */
export interface MeetingSelection {
  at: number;
  zone: string;
  intent: 'past' | 'upcoming' | 'mixed' | 'unresolved';
  expand: boolean;
  from?: number;
  to?: number;
}

export function isMeetingSelection(value: unknown): value is MeetingSelection {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  if (
    !Number.isSafeInteger(s.at) ||
    typeof s.zone !== 'string' ||
    typeof s.expand !== 'boolean' ||
    !['past', 'upcoming', 'mixed', 'unresolved'].includes(String(s.intent))
  )
    return false;
  for (const t of [s.at, s.from, s.to])
    if (t !== undefined && (!Number.isSafeInteger(t) || Math.abs(Number(t)) > 8.64e15)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: s.zone });
  } catch {
    return false;
  }
  return true;
}
