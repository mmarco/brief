/**
 * The facts a record row adds to its place line (docs/DESIGN.md "Record
 * Row"): the context only when it is not Mixed (the default), who sent a
 * message, a Slack thread reply, and a deleted, cancelled or removed record. Shared by Content and
 * Inbox so both lists say the same thing about the same record.
 */
import type { InspectionItem } from '../../../../shared/web/sourceInspection.js';
import { sourceStatusLabel } from '../SourceStatus.js';

const CONTEXT: Record<InspectionItem['context'], string | null> = {
  personal: 'Personal',
  work: 'Work',
  ambiguous: null,
};

/** A stored context as the reader and rows say it: Mixed, the default, says nothing. */
export function contextLabel(context: string): string | null {
  return context in CONTEXT ? CONTEXT[context as InspectionItem['context']] : context;
}

export function rowFacts(row: InspectionItem): string[] {
  return [
    CONTEXT[row.context],
    row.direction === 'outgoing' ? 'Sent' : null,
    // A record retained Deleted at source says so through the one shared mapping; an older tombstone says Deleted.
    sourceStatusLabel(row.sourceStatus) ?? (row.deleted ? 'Deleted' : null),
    row.thread === 'reply' ? 'Thread reply' : null,
    row.cancelled ? 'Cancelled' : null,
    row.removed ? (row.source === 'obsidian' ? 'No longer in the vault' : 'No longer on the calendar') : null,
  ].filter((fact): fact is string => fact !== null);
}

export function RowBadges({ row }: { row: InspectionItem }): JSX.Element | null {
  const facts = rowFacts(row);
  return facts.length ? <span className="search-row__badge record-row__facts">{facts.join(' · ')}</span> : null;
}
