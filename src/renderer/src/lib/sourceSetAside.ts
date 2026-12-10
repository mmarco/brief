/**
 * The set-aside list of 1 account for Settings (make-source-imports-resilient task 2.5), and the words of its list
 * view (clarify-source-connection-settings D7). A row holds its plain reason, never the code.
 */
import type { SetAsideEntry, SetAsideKind } from '../../../shared/web/setAsideKinds.js';
import type { SourceKind } from '../../../shared/web/sourceDescriptors.js';
import { failureWhat, setAsideFragment, setAsideNoun } from '../../../shared/web/sourceFailureCopy.js';
import { brief } from './brief.js';
import { relativeTime } from './relativeTime.js';

export interface SetAsideRow {
  kind: SetAsideKind;
  reason: string;
  firstFailedAt: number;
  nextTryAt: number | null;
}

/** The set-aside counts of 1 account, by kind (the status facts give them). */
export type SetAsideCounts = Partial<Record<SetAsideKind, number>>;

export function setAsideRows(entries: readonly SetAsideEntry[]): SetAsideRow[] {
  return entries.map((e) => ({
    kind: e.kind,
    reason: failureWhat(e.reasonCode),
    firstFailedAt: e.firstFailedAt,
    nextTryAt: e.nextTryAt,
  }));
}

/** Read the set-aside list of `accountId`. */
export async function readSourceSetAside(accountId: string): Promise<SetAsideRow[]> {
  return setAsideRows(await brief().sourceSetAside(accountId));
}

/** How many parts are set aside, of all kinds. */
export function setAsideTotal(counts: SetAsideCounts | undefined): number {
  return counts ? Object.values(counts).reduce((sum, n) => sum + Math.max(0, n ?? 0), 0) : 0;
}

/** The action that shows the list: "Show the 2", or "Show it" for 1 part. */
export function setAsideActionLabel(total: number): string {
  return total === 1 ? 'Show it' : `Show the ${total.toLocaleString('en-US')}`;
}

/**
 * The accessible name of the action: its words and what it shows, with the app's name ("Show the 2: 2 conversations set
 * aside in Outlook Mail").
 */
export function setAsideActionName(appName: string, counts: SetAsideCounts, source: SourceKind): string {
  return `${setAsideActionLabel(setAsideTotal(counts))}: ${setAsideFragment(counts, source)} in ${appName}`;
}

/** The title of the list: "Outlook Mail: 2 conversations set aside". */
export function setAsideSheetTitle(appName: string, counts: SetAsideCounts, source: SourceKind): string {
  return `${appName}: ${setAsideFragment(counts, source)}`;
}

/** The fixed words of the list while it reads, after a failed read, and when nothing is left. */
export const SET_ASIDE_SHEET_TEXT = {
  loading: 'Reading the list…',
  failed: 'Brief could not read the list. Close this and try again.',
  empty: 'Nothing is set aside now.',
} as const;

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The words of 1 line of the list: the kind in the source's noun, the reason, and when it failed and is tried again. */
export interface SetAsideLineText {
  kind: string;
  reason: string;
  when: string;
}

export function setAsideLine(row: SetAsideRow, source: SourceKind, now: number): SetAsideLineText {
  const ago = relativeTime(row.firstFailedAt, now);
  const first = ago === 'just now' ? 'First failed just now.' : `First failed ${ago} ago.`;
  let next: string;
  if (row.nextTryAt === null) next = 'Brief cannot try this one again. It leaves the list after 30 days.';
  else if (row.nextTryAt - now < 60_000) next = 'Brief tries it again at the next check.';
  else next = `Brief tries it again in ${relativeTime(now, row.nextTryAt)}.`;
  return { kind: capital(setAsideNoun(row.kind, source)), reason: `${capital(row.reason)}.`, when: `${first} ${next}` };
}
