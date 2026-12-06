/**
 * The one row for a source record (docs/DESIGN.md "Record Row"), shared by
 * Inbox, Content, the Search page and the Search dropdown: Search's two lines
 * (D110). Line 1 is what it says (the lead, then the excerpt); line 2 is where
 * it lives (source › where · people, badges, the date at the end).
 *
 * Callers own the element (a Link, a button or an option) and its behavior;
 * this owns the content and the classes, so every list reads the same.
 */
import type { ReactNode } from 'react';
import { SourceLogo } from './ui/SourceLogo.js';

export interface RecordRowState {
  /** The open record (Inbox's reader): Hover Wash and the 2px Rubric rule. */
  selected?: boolean | undefined;
  /** The keyboard-highlighted option in a listbox. */
  highlighted?: boolean | undefined;
  /** The Search dropdown's tighter rows. */
  dense?: boolean | undefined;
}

export function recordRowClass({ selected, highlighted, dense }: RecordRowState, extra = ''): string {
  return [
    'search-row',
    'search-row--content',
    'record-row',
    dense ? 'search-row--dense' : '',
    highlighted ? 'search-row--highlighted' : '',
    selected ? 'record-row--selected' : '',
    extra,
  ]
    .filter(Boolean)
    .join(' ');
}

export function RecordRowContent({
  source,
  lead,
  separator = ' — ',
  excerpt,
  excerptClassName,
  label,
  where,
  people,
  date,
  dense,
  children,
}: {
  source: string;
  lead: ReactNode;
  separator?: string;
  excerpt?: ReactNode;
  excerptClassName?: string | undefined;
  /** The source's name as rows show it ("Gmail", "Messages"). */
  label: string;
  where?: string | null | undefined;
  people?: string | null | undefined;
  /** Already formatted through lib/listDate.ts. */
  date: string;
  dense?: boolean | undefined;
  /** Badges on line 2, before the date. */
  children?: ReactNode;
}): JSX.Element {
  return (
    <>
      <span className="search-row__logo" aria-hidden="true">
        <SourceLogo source={source} size={dense ? 18 : 22} />
      </span>
      <span className="search-row__body">
        <span className="search-row__line1">
          {lead ? <span className="search-row__lead">{lead}</span> : null}
          {excerpt ? (
            <span className={`search-row__excerpt${excerptClassName ? ` ${excerptClassName}` : ''}`}>
              {lead ? separator : ''}
              {excerpt}
            </span>
          ) : null}
        </span>
        <RecordRowPlace label={label} where={where ?? null} people={people ?? null} date={date}>
          {children}
        </RecordRowPlace>
      </span>
    </>
  );
}

/** Line 2: source › where · people, badges, and the date at the end. People shorten first. */
export function RecordRowPlace({
  label,
  where,
  people,
  date,
  children,
}: {
  label: string;
  where: string | null;
  people: string | null;
  date: string;
  children?: ReactNode;
}): JSX.Element {
  return (
    <span className="search-row__line2">
      <span className="search-row__source">{label}</span>
      {where ? (
        <>
          <span className="search-row__chevron" aria-hidden="true">
            ›
          </span>
          <span className="search-row__where">{where}</span>
        </>
      ) : null}
      {people ? (
        <>
          <span className="search-row__dot" aria-hidden="true">
            ·
          </span>
          <span className="search-row__people">{people}</span>
        </>
      ) : null}
      {children}
      {date ? <span className="search-row__ts">{date}</span> : null}
    </span>
  );
}
