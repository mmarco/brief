/**
 * The text of a search result row (search-ask-together): the ONE owner of
 * how a row's two lines read, for the dropdown, the Search page and Ask's
 * Sources rail. Main says where a record lives (SearchHitPlace, from
 * src/db/searchPlace.ts); this module turns it into words.
 *
 *   line 1  lead + separator + excerpt   "Dev Patel: can we lock…" / "Re: budget — Attached is…"
 *   line 2  source › where · people      date (right-aligned, formatListDate)
 *
 * Nothing here returns markup: `markTerms` splits text into runs that React
 * renders, so source text never reaches dangerouslySetInnerHTML.
 */
import type { ContactMatch, ContactSummary, SearchHit, SearchHitPlace } from '../../../shared/web/types.js';
import { formatListDate } from './listDate.js';
import type { DriveOnlineHit } from '../../../shared/web/googleDriveSearch.js';

/** Sources whose rows lead with the sender, like a chat: Slack's messages too (its profiles fold into Contacts). */
const MESSAGING = new Set(['imessage', 'whatsapp', 'slack']);

/** What an online-only Drive match says where an excerpt would be (no content was read). */
export const DRIVE_ONLINE_NOTE = 'Matched inside the file · no preview';
/** The chip on a local Drive row Google also matched inside the file. */
export const DRIVE_ALSO_IN_FILE = 'also matched inside the file';

/** Line 1's lead: messaging leads with the sender ("You" for the user), everything else with its title. */
export function rowLead(hit: { source: string; title: string | null; place?: SearchHitPlace | null | undefined }): {
  lead: string;
  separator: string;
} {
  if (MESSAGING.has(hit.source)) {
    const sender = hit.place?.sender;
    const lead = sender ? (sender.self ? 'You' : sender.name) : hit.title?.trim() || '';
    return { lead, separator: lead ? ': ' : '' };
  }
  return { lead: hit.title?.trim() || '(no title)', separator: ' — ' };
}

/** Line 2's place: a DM, a group, or a mailbox, calendar, folder, vault or Drive location. */
export function rowWhere(place: SearchHitPlace | null | undefined): string | null {
  const where = place?.where;
  if (!where) return null;
  switch (where.kind) {
    case 'dm':
      return where.with ? `DM with ${where.with}` : 'DM';
    case 'group': {
      if (where.name) return where.name;
      const rest = where.members - 1 - where.firstNames.length;
      return `${where.firstNames.join(', ')}${rest > 0 ? ` +${rest}` : ''}` || 'Group';
    }
    case 'label':
      return where.label;
  }
}

/**
 * Line 2's people, shortened to `maxNames` leading names plus `+N` (people
 * shorten first; the source, place and date never do). A named group shows
 * its member count here instead.
 */
export function rowPeople(place: SearchHitPlace | null | undefined, maxNames: number): string | null {
  if (place?.where?.kind === 'group' && place.where.name) return `${place.where.members} people`;
  const people = place?.people;
  if (!people || !people.names.length) return null;
  const shown = people.names.slice(0, Math.max(1, maxNames));
  const rest = people.total - shown.length;
  return `${shown.join(', ')}${rest > 0 ? ` +${rest}` : ''}`;
}

/**
 * A saved copy's one-line name, for a citation pill and Copy: a message is
 * its sender ("You" for the user) and where it lived ("Karen Larson · Slack ›
 * DM"), from the place frozen with the copy; anything else is its title, else
 * the source's label. Never the source's id.
 */
export function copyTitle(
  entry: { source: string; title: string | null; place?: SearchHitPlace | null | undefined },
  sourceLabel: string,
): string {
  if (MESSAGING.has(entry.source)) {
    const sender = entry.place?.sender;
    const lead = sender ? (sender.self ? 'You' : sender.name.trim()) : '';
    const where = rowWhere(entry.place);
    return [lead, where ? `${sourceLabel} › ${where}` : sourceLabel].filter(Boolean).join(' · ');
  }
  return entry.title?.trim() || sourceLabel;
}

/** A run of text, marked when it matches a typed word. */
export interface TextRun {
  text: string;
  marked: boolean;
}

function fold(char: string): string {
  return char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * The typed words as the engine matches them: letters and digits only, each
 * a prefix of a word in the text. Words of one character are not marked.
 */
export function queryTerms(query: string): string[] {
  const terms = fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => [...t].length >= 2);
  return [...new Set(terms)].sort((a, b) => b.length - a.length);
}

/** `text` split into runs, marking each place a typed word begins a word (case- and accent-insensitive). */
export function markTerms(text: string, query: string): TextRun[] {
  const terms = queryTerms(query);
  if (!text || !terms.length) return text ? [{ text, marked: false }] : [];
  // Fold character by character, remembering where each folded unit came from.
  const chars = [...text];
  let folded = '';
  const origin: number[] = [];
  const offsets: number[] = [];
  let at = 0;
  for (const [i, ch] of chars.entries()) {
    offsets.push(at);
    const f = fold(ch);
    for (let k = 0; k < f.length; k++) origin.push(i);
    folded += f;
    at += ch.length;
  }
  offsets.push(at);
  const marked = new Array<boolean>(chars.length).fill(false);
  const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  for (const term of terms) {
    let from = 0;
    for (;;) {
      const hit = folded.indexOf(term, from);
      if (hit < 0) break;
      if (!isWordChar(folded[hit - 1])) {
        const first = origin[hit]!,
          last = origin[hit + term.length - 1]!;
        for (let i = first; i <= last; i++) marked[i] = true;
      }
      from = hit + 1;
    }
  }
  const runs: TextRun[] = [];
  for (const [i, ch] of chars.entries()) {
    const prev = runs[runs.length - 1];
    if (prev && prev.marked === marked[i]) prev.text += ch;
    else runs.push({ text: ch, marked: marked[i]! });
  }
  return runs;
}

/** One Content row: a local record, or a file Google matched online. */
export type ContentRow =
  { kind: 'local'; hit: SearchHit; alsoInFile: boolean } | { kind: 'online'; hit: DriveOnlineHit };

/**
 * Local rows first, in their order; an online match of a file that is already
 * a local row marks that row instead of adding one; other online matches are
 * appended in Google's order, so rows already shown never move. Online
 * results for another query than the local ones are ignored.
 */
export function mergeDriveMatches(
  local: readonly SearchHit[],
  online: readonly DriveOnlineHit[] | null,
  sameQuery: boolean,
): ContentRow[] {
  const matches = sameQuery && online ? online : [];
  const byRecord = new Set(matches.flatMap((m) => (m.recordId ? [m.recordId] : [])));
  const localIds = new Set(local.map((h) => h.recordId));
  return [
    ...local.map((hit) => ({
      kind: 'local' as const,
      hit,
      alsoInFile: hit.source === 'google-drive' && byRecord.has(hit.recordId),
    })),
    ...matches.filter((m) => !m.recordId || !localIds.has(m.recordId)).map((hit) => ({ kind: 'online' as const, hit })),
  ];
}

/** The place an online-only Drive match shows: its owners other than the user. */
export function onlinePlace(hit: DriveOnlineHit): SearchHitPlace {
  return {
    sender: null,
    where: null,
    people: hit.ownerNames.length ? { names: hit.ownerNames.slice(0, 5), total: hit.ownerNames.length } : null,
  };
}

/** What a Contact matched through, when it was not its name: "email ana@work.com". */
export function matchHint(match: ContactMatch): string {
  return match.kind === 'card' ? `card ${match.value}` : `${match.kind} ${match.value}`;
}

/**
 * A People card's or chip's one line (add-search-source-filters): what matched
 * when it was not the name, else how many records Brief holds for them and
 * when they last interacted ("12 items · last Mar 4").
 */
export function personLine(contact: ContactSummary, now: number): string {
  if (contact.matched) return matchHint(contact.matched);
  const items = `${contact.contentCount.toLocaleString()} ${contact.contentCount === 1 ? 'item' : 'items'}`;
  if (contact.lastInteractionAt === null) return items;
  return `${items} · last ${formatListDate(contact.lastInteractionAt, contact.lastInteractionAllDay === true, now)}`;
}
