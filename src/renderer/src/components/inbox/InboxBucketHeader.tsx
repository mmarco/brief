/**
 * A Prioritized section's header (harmonize-inbox-view-controls D8; compact-inbox-density-and-controls D10): one
 * disclosure button inside the section's heading, on a compact 36 px band, with the chevron and the section's name at
 * the start and a pager or count at the end. The full summary ("147 waiting for you · 309 messages") stays in the button's
 * accessible name. Needs your attention starts open and Muted by rule closed; both expand and collapse by pointer and
 * keyboard, and the button reports its state. The chevron points down while the section is open and at the label while
 * it is closed.
 */
import type { ReactNode } from 'react';
import { Icon } from '../ui/Icon';

export function InboxBucketHeader({
  title,
  count,
  pager,
  summary,
  open,
  onToggle,
}: {
  title: string;
  /** The one count drawn at the band's end: "2 conversations", or "…" while it is read. */
  count: ReactNode;
  pager?: ReactNode;
  /** The section's full summary, for assistive technology only. */
  summary: ReactNode;
  open: boolean;
  onToggle(): void;
}): JSX.Element {
  return (
    <div className="brief-inbox__bucket-head">
      <h2 className="brief-inbox__bucket-heading">
        <button className="brief-inbox__bucket-toggle" type="button" aria-expanded={open} onClick={onToggle}>
          <Icon name={open ? 'expand_more' : 'chevron_right'} size={18} className="brief-inbox__bucket-chevron" />
          <span className="brief-inbox__bucket-title">{title}</span>{' '}
          <span className="brief-inbox__bucket-summary brief-visually-hidden">{summary}</span>
          {pager ? null : (
            <span className="brief-inbox__bucket-count" aria-hidden="true">
              {count}
            </span>
          )}
        </button>
      </h2>
      {pager}
    </div>
  );
}
