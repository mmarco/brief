import type { ReactNode } from 'react';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { InboxPeopleFilter, type InboxPeopleChoice } from './InboxPeopleFilter';
import { StarGlyph } from './InboxStar';

/** An on/off filter of All (move-unread-starred-to-filters D3). It shows no count: Sources and the sidebar hold them. */
export interface InboxFilterToggle {
  on: boolean;
  onToggle(): void;
}

/** A filter toggle in the Filters row (docs/DESIGN.md "Unread and Starred toggles"). */
function FilterToggle({
  toggle,
  label,
  testId,
  glyph,
}: {
  toggle: InboxFilterToggle;
  label: string;
  testId: string;
  glyph?: ReactNode;
}): JSX.Element {
  return (
    <Button
      variant="ghost"
      size="compact"
      className={`brief-inbox__source-trigger brief-inbox__filter${toggle.on ? ' brief-inbox__filter--active' : ''}`}
      aria-label={label}
      aria-pressed={toggle.on}
      data-testid={testId}
      onClick={toggle.onToggle}
    >
      {glyph}
      <span className="brief-inbox__source-text">{label}</span>
    </Button>
  );
}

export function InboxFiltersRow({
  onClear,
  active,
  unread,
  starred,
  people,
  attachments,
  children,
}: {
  onClear(): void;
  /** Whether any filter narrows the list, including the Sources choice. */
  active: boolean;
  /** The Unread filter; absent on Threads, Drafts and Sent. */
  unread?: InboxFilterToggle | undefined;
  /** The Starred filter; absent on Threads, Drafts and Sent. */
  starred?: InboxFilterToggle | undefined;
  /** The People filter; absent on Threads, Drafts and Sent. */
  people?: InboxPeopleChoice | undefined;
  /** The Attachments filter, on or off; absent on Threads, Drafts and Sent. */
  attachments?: { on: boolean; onToggle(): void; unavailableReason?: string | undefined } | undefined;
  children?: ReactNode;
}): JSX.Element {
  return (
    <div
      id="inbox-filters-row"
      className="brief-inbox__filters-row"
      data-testid="inbox-filters-row"
      role="group"
      aria-label="Filters"
    >
      {unread ? <FilterToggle toggle={unread} label="Unread" testId="inbox-filter-unread" /> : null}
      {starred ? (
        <FilterToggle
          toggle={starred}
          label="Starred"
          testId="inbox-filter-starred"
          glyph={<StarGlyph filled size={16} />}
        />
      ) : null}
      {people ? <InboxPeopleFilter {...people} /> : null}
      {attachments ? (
        // A toggle (pressed while on), with the active filter treatment while it narrows the list (docs/DESIGN.md).
        // While unavailable (with Starred) it stays in place, off, with its reason.
        <Button
          variant="ghost"
          size="compact"
          className={`brief-inbox__source-trigger brief-inbox__filter${attachments.on && !attachments.unavailableReason ? ' brief-inbox__filter--active' : ''}`}
          aria-label="Attached"
          aria-pressed={attachments.on && !attachments.unavailableReason}
          data-testid="inbox-attachments"
          title={attachments.unavailableReason}
          unavailableReason={attachments.unavailableReason}
          onClick={attachments.onToggle}
        >
          <Icon name="attach_file" size={16} />
          <span className="brief-inbox__source-text">Attached</span>
        </Button>
      ) : null}
      <span className="brief-inbox__range-actions">
        {children}
        {active ? (
          <Button
            variant="ghost"
            size="compact"
            className="brief-inbox__clear-filters"
            title="Clear filters"
            aria-label="Clear filters"
            onClick={(event) => {
              const picker = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
                '[data-testid="inbox-date-range"]',
              );
              picker?.focus();
              onClear();
            }}
          >
            <Icon name="close" size={16} />
          </Button>
        ) : null}
      </span>
    </div>
  );
}
