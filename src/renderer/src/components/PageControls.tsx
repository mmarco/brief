/**
 * Previous / Next for a paged list (paged-list-views), with where the user is:
 *
 *   [ < Previous ]   Page 4 of 69 · 151–200 of 3,424   [ Next > ]
 *
 * A list known to fit on one page (page 1, no next page) shows its label
 * alone: two disabled controls say nothing (paged-lists).
 *
 * The label rules live in `pageLabel` so they are tested once for every list.
 */
import { Button } from './ui/button.js';
import { Icon } from './ui/Icon.js';
import '../styles/page-controls.css';

export interface PageLabelInput {
  /** 0-based page shown. */
  index: number;
  pageSize: number;
  /** Rows on the page shown. */
  rowCount: number;
  /** The view's stored count, or null when it has none (Apple cards). */
  total: number | null;
  hasNext: boolean;
}

/**
 * "Page N of M · a–b of T". M comes from the stored count, except that a page
 * with no next page is always the last one, and a page with a next page is
 * never the last one; a count that disagrees with the rows gives way to them.
 */
export function pageLabel({ index, pageSize, rowCount, total, hasNext }: PageLabelInput): {
  page: string;
  range: string;
} {
  const n = index + 1;
  const from = index * pageSize + 1;
  const to = index * pageSize + rowCount;
  const range = rowCount === 0 ? '' : `${from.toLocaleString()}–${to.toLocaleString()}`;
  if (total === null) return { page: `Page ${n.toLocaleString()}`, range };
  const m = hasNext ? Math.max(Math.ceil(total / pageSize), n + 1) : n;
  return {
    page: `Page ${n.toLocaleString()} of ${m.toLocaleString()}`,
    range: range && `${range} of ${Math.max(total, to).toLocaleString()}`,
  };
}

export interface PageControlsProps extends PageLabelInput {
  hasPrevious: boolean;
  loading: boolean;
  onPrevious: () => void;
  onNext: () => void;
  /** Names what the list holds for assistive technology ("Gmail messages"). */
  label: string;
  /** Appended to the range ("people", "items"). */
  noun?: string | undefined;
}

export function PageControls(props: PageControlsProps): JSX.Element | null {
  const { index, rowCount, hasPrevious, hasNext, loading, onPrevious, onNext, label, noun } = props;
  // An empty list shows its own empty state; an emptied later page still offers Previous.
  if (rowCount === 0 && !hasPrevious) return null;
  const text = pageLabel(props);
  const single = index === 0 && !hasPrevious && !hasNext;
  return (
    <nav
      className={`page-controls${single ? ' page-controls--single' : ''}`}
      aria-label={`${label} pages`}
      data-testid="page-controls"
    >
      {single ? null : (
        <Button variant="secondary" data-testid="page-previous" disabled={!hasPrevious || loading} onClick={onPrevious}>
          <Icon name="chevron_left" size={18} /> Previous
        </Button>
      )}
      <p
        className="page-controls__label"
        aria-live="polite"
        aria-atomic="true"
        data-testid="page-label"
        data-page={index + 1}
      >
        <strong>{text.page}</strong>
        {text.range ? (
          <span>
            {' '}
            · {text.range}
            {noun ? ` ${noun}` : ''}
          </span>
        ) : null}
      </p>
      {single ? null : (
        <Button variant="secondary" data-testid="page-next" disabled={!hasNext || loading} onClick={onNext}>
          Next <Icon name="chevron_right" size={18} />
        </Button>
      )}
    </nav>
  );
}
