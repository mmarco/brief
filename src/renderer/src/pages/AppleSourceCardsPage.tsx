import { brief } from '../lib/brief.js';
import { useLocation } from 'react-router-dom';
import { useNavigationSearchParams } from '../lib/navigationHistoryContext.js';
/** Apple source cards are shown separately from legacy canonical Contacts. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppleSourceCardDetail, AppleSourceCardSummary } from '../../../shared/web/appleSourceCards.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { LIST_PAGE_SIZE, createPositionStore, useCursorPages, useSavedPosition } from '../lib/useCursorPages.js';
import { usePageFocus, useReturnFocus } from '../lib/usePageFocus.js';
import { PageControls } from '../components/PageControls.js';
import { Button } from '../components/ui/button.js';
import { AppleCardDetail } from '../components/source-cards/ImportedCardDetail';
import { SourcePurgedView } from '../components/SourceRecordDelete.js';
import { purgeReaches, usePurgedRecords } from '../lib/sourceEvidencePurge.js';

// The cards page per history entry, so Back from a Contact returns to it.
const savedCards = createPositionStore();

export function AppleSourceCardsPage({ scopeAccountId }: { scopeAccountId?: string } = {}): JSX.Element {
  const [params, setParams] = useNavigationSearchParams();
  const location = useLocation();
  const requested = params.get('record');
  const selectionGeneration = useRef(0);
  const [selected, setSelected] = useState<AppleSourceCardDetail | null>(null);
  const selectedRef = useRef<AppleSourceCardDetail | null>(null);
  const successfulDetail = useRef<string | null>(null);
  const pendingDetail = useRef<{ id: string; queued: boolean } | null>(null);
  const [contactAssociation, setContactAssociation] = useState<{ cardId: string; contactId: string } | null>(null);
  useEffect(() => {
    setContactAssociation(null);
    if (!selected) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = (lane: 'foreground' | 'background' = 'foreground'): void => {
      void brief(lane)
        .getContactForSourceCard(selected.id)
        .then((id) => {
          if (!live) return;
          if (id) setContactAssociation({ cardId: selected.id, contactId: id });
          else timer = setTimeout(() => check('background'), 1_000);
        })
        .catch(() => {
          if (live) timer = setTimeout(() => check('background'), 2_000);
        });
    };
    check();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [selected]);
  const [detailError, setDetailError] = useState('');
  const reloadSelected = useCallback(
    (lane: 'foreground' | 'background' = 'foreground'): void => {
      const current = ++selectionGeneration.current;
      if (lane === 'foreground') {
        selectedRef.current = null;
        successfulDetail.current = null;
        setSelected(null);
      }
      setDetailError('');
      if (!requested) return;
      const flight = { id: requested, queued: false };
      pendingDetail.current = flight;
      void (
        scopeAccountId
          ? brief(lane).getAppleSourceCard(requested, scopeAccountId)
          : brief(lane).getAppleSourceCard(requested)
      )
        .then((card) => {
          if (current !== selectionGeneration.current) return;
          selectedRef.current = card;
          successfulDetail.current = card ? requested : null;
          setSelected(card);
          if (!card) setDetailError('Card unavailable');
        })
        .catch(() => {
          if (current === selectionGeneration.current) setDetailError('Card unavailable');
        })
        .finally(() => {
          if (pendingDetail.current !== flight) return;
          pendingDetail.current = null;
          if (flight.queued && current === selectionGeneration.current)
            reloadSelected(successfulDetail.current === requested ? 'background' : 'foreground');
        });
    },
    [requested, scopeAccountId],
  );
  useEffect(() => {
    reloadSelected();
    return () => {
      selectionGeneration.current++;
    };
  }, [reloadSelected]);
  // Apple cards have no stored count: the label reads "Page N".
  const read = useCallback(
    (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') =>
      scopeAccountId
        ? brief(lane).listAppleSourceCards(cursor, LIST_PAGE_SIZE, scopeAccountId)
        : brief(lane).listAppleSourceCards(cursor, LIST_PAGE_SIZE),
    [scopeAccountId],
  );
  const slot = `${location.key}|apple-cards|${scopeAccountId ?? ''}`;
  const pages = useCursorPages<AppleSourceCardSummary>({
    key: `apple-cards|${scopeAccountId ?? ''}`,
    read,
    restore: savedCards.get(slot),
  });
  const { remember } = useSavedPosition(savedCards, slot, pages);
  const listRef = useRef<HTMLUListElement>(null);
  usePageFocus(listRef, pages.turns, pages.restoredFocusId, pages.rows.length);
  useReturnFocus(listRef, requested);
  const changed = pages.changed;
  useSourceDataChanged(
    useCallback(
      (change) => {
        changed();
        if (change.removal && !selectedRef.current && pendingDetail.current?.id === requested) {
          pendingDetail.current = null;
          reloadSelected();
          return;
        }
        if (change.removal && selectedRef.current?.accountId === change.accountId) {
          selectionGeneration.current++;
          pendingDetail.current = null;
          selectedRef.current = null;
          successfulDetail.current = null;
          setSelected(null);
          setDetailError('Card unavailable');
          return;
        }
        if (pendingDetail.current?.id === requested) {
          pendingDetail.current.queued = true;
          return;
        }
        reloadSelected(successfulDetail.current === requested ? 'background' : 'foreground');
      },
      [changed, reloadSelected, requested],
    ),
  );
  // Delete from Brief accepted in any window: the card leaves at once (a read on its way is dropped) and the purged
  // view takes its place; its row leaves the list while the page re-reads.
  const [purgedCard, setPurgedCard] = useState<string | null>(null);
  const isPurged = usePurgedRecords((change) => {
    if (!requested || !purgeReaches(change, requested, selectedRef.current?.accountId ?? null)) return;
    selectionGeneration.current++;
    pendingDetail.current = null;
    selectedRef.current = null;
    successfulDetail.current = null;
    setSelected(null);
    setDetailError('');
    setPurgedCard(requested);
  });
  const requestedPurged = !!requested && purgedCard === requested;
  const show = (id: string): void => {
    remember(id);
    const next = new URLSearchParams(params);
    next.set('record', id);
    setParams(next);
  };
  return (
    <main className="page">
      <header className="page__header">
        <h2 className="content-section__title">Apple Contacts cards</h2>
        <p className="muted">
          Cards imported from this Mac’s Contacts store. Search and Contact interactions use these cards.
        </p>
        <Button
          variant="secondary"
          onClick={() => {
            pages.refresh();
            reloadSelected();
          }}
        >
          Refresh
        </Button>
      </header>
      {pages.error ? (
        <p role="alert" className="error">
          {pages.error}{' '}
          <Button variant="ghost" size="compact" onClick={pages.retry}>
            Retry
          </Button>
        </p>
      ) : null}
      {pages.stale ? (
        <p role="status">
          Cards changed.{' '}
          <Button variant="ghost" size="compact" onClick={() => pages.refresh()}>
            Refresh
          </Button>{' '}
          to update this page.
        </p>
      ) : null}
      {detailError && !requestedPurged ? (
        <p role="alert" className="error">
          {detailError}
        </p>
      ) : null}
      {pages.loaded && !pages.error && pages.rows.length === 0 ? (
        <p className="muted">
          {pages.index > 0
            ? 'The cards on this page are no longer stored.'
            : 'No Apple cards imported. Connect or reimport Contacts in Settings.'}
        </p>
      ) : null}
      <ul
        ref={listRef}
        tabIndex={-1}
        aria-label="Apple cards"
        className="source-cards__list"
        data-testid="apple-cards-list"
      >
        {pages.rows
          .filter((card) => !isPurged(card.id, card.accountId))
          .map((card) => (
            <li key={card.id} data-row-id={card.id}>
              <button type="button" className="contact-list__link" onClick={() => show(card.id)}>
                {card.displayName || 'Unnamed card'}
              </button>
            </li>
          ))}
      </ul>
      <PageControls
        index={pages.index}
        pageSize={LIST_PAGE_SIZE}
        rowCount={pages.rows.length}
        total={null}
        hasPrevious={pages.hasPrevious}
        hasNext={pages.hasNext}
        loading={pages.loading}
        onPrevious={pages.previous}
        onNext={pages.next}
        label="Apple cards"
        noun="cards"
      />
      {!pages.loaded || pages.loading ? <p role="status">Loading cards…</p> : null}
      {requestedPurged ? <SourcePurgedView recordId={requested} level={2} /> : null}
      {selected && !requestedPurged ? (
        <AppleCardDetail
          selected={selected}
          contactId={
            selected.id === requested && contactAssociation?.cardId === selected.id
              ? contactAssociation.contactId
              : null
          }
        />
      ) : null}
    </main>
  );
}
