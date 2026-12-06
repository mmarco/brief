/**
 * A count as the collapsed rail's badge shows it. The badge sits on a 40px control, so a count above 999 reads as
 * whole thousands with a K: 1,999 is "1K", never rounded up to a thousand it has not reached. The full number stays
 * in the control's accessible name.
 */
export function railCount(count: number): string {
  return count > 999 ? `${Math.floor(count / 1000)}K` : String(count);
}
