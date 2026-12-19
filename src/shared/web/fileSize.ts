const UNITS = ['KB', 'MB', 'GB'] as const;

/**
 * A file size for a chip or a list: whole bytes below 1 KB, else one decimal in KB, MB or GB (1024 steps).
 * `1258291` gives `1.2 MB` and `950` gives `950 B`. A value that rounds up to 1024.0 moves to the next unit.
 */
export function formatShortSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024)
    return `${Math.max(0, Math.round(Number.isFinite(bytes) ? bytes : 0))} B`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1023.95 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}
