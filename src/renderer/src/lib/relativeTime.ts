/** Compact for sidebar rows, or named units for Settings status lines. */
export function relativeTime(then: number, now: number, style: 'compact' | 'named' = 'compact'): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return style === 'named' ? `${minutes} min` : `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return style === 'named' ? `${hours} h` : `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return style === 'named' ? `${days} ${days === 1 ? 'day' : 'days'}` : `${days}d`;
  const weeks = Math.round(days / 7);
  return style === 'named' ? `${weeks} ${weeks === 1 ? 'week' : 'weeks'}` : `${weeks}w`;
}
