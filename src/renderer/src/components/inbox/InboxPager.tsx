/**
 * The Inbox's one pager (compact-inbox-density-and-controls D10), for Standard, Starred, Drafts & Sent and each
 * Prioritized section: a muted range label ("1–25 of 23,263 conversations") and Previous page / Next page icon
 * buttons. In a section heading, the visible label gives only the current range. The accessible label keeps the page
 * number and known total. A list known to fit on one page shows its label alone, and an empty first page shows nothing
 * (paged-lists, as PageControls).
 */
import { pageLabel, type PageControlsProps } from '../PageControls';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';

export function InboxPager(props: PageControlsProps & { inHeading?: boolean }): JSX.Element | null {
  const { index, rowCount, hasPrevious, hasNext, loading, onPrevious, onNext, label, noun, inHeading } = props;
  if (rowCount === 0 && !hasPrevious) return null;
  const text = pageLabel(props);
  const nounSuffix = noun ? ` ${noun}` : '';
  const range = inHeading ? pageLabel({ ...props, total: null }).range : text.range;
  const visibleLabel = range ? `${range}${nounSuffix}` : inHeading && text.page;
  const single = index === 0 && !hasPrevious && !hasNext;
  return (
    <nav
      className={`inbox-pager${single ? ' inbox-pager--single' : ''}`}
      aria-label={`${label} pages`}
      data-testid="page-controls"
    >
      <p
        className="inbox-pager__label"
        aria-live="polite"
        aria-atomic="true"
        data-testid="page-label"
        data-page={index + 1}
      >
        <span className="brief-visually-hidden">
          {text.page}
          {range ? ' · ' : ''}
          {inHeading && text.range ? `${text.range}${nounSuffix}` : null}
        </span>
        {visibleLabel ? (
          <span className="inbox-pager__range" aria-hidden={inHeading}>
            {visibleLabel}
          </span>
        ) : null}
      </p>
      {single ? null : (
        <span className="inbox-pager__buttons">
          <IconButton
            size="compact"
            label="Previous page"
            data-testid="page-previous"
            disabled={!hasPrevious || loading}
            onClick={onPrevious}
          >
            <Icon name="chevron_left" size={20} />
          </IconButton>
          <IconButton
            size="compact"
            label="Next page"
            data-testid="page-next"
            disabled={!hasNext || loading}
            onClick={onNext}
          >
            <Icon name="chevron_right" size={20} />
          </IconButton>
        </span>
      )}
    </nav>
  );
}
