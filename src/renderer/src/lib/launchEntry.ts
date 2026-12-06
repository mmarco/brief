/**
 * The document entry (complete-uat-ws10-navigation-recovery D5, REV-23): the visit a renderer document starts at is
 * an address Brief opened by itself (launch restoration, or the reload of a crashed window; the error page's Reload
 * goes to Priorities). Its first opening marks nothing read on display: the user did not choose it. The entry ends once
 * the trail leaves that visit or another opening is made in it, so Previous/Next, a chosen row, Back and Forward keep
 * their ordinary marking. One per document: NavigationHistoryProvider begins it with its first visit.
 */
let entry: { visitId: string; opening: string | null } | null = null;

export function beginDocumentEntry(visitId: string): void {
  entry = { visitId, opening: null };
}

/** The trail left the entry visit: a later return to it (Back, Forward) marks as any return does. */
export function endDocumentEntry(visitId: string): void {
  if (entry?.visitId === visitId) entry = null;
}

/** Whether displaying `opening` in `visitId` is the document's entry opening, which marks nothing on display. */
export function holdsEntryOpening(visitId: string | undefined, opening: string): boolean {
  if (!entry || visitId === undefined || visitId !== entry.visitId) {
    entry = null;
    return false;
  }
  if (entry.opening === null) entry.opening = opening;
  if (entry.opening === opening) return true;
  entry = null;
  return false;
}
