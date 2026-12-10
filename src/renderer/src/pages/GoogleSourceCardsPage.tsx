import { brief } from '../lib/brief.js';
import { useLocation } from 'react-router-dom';
import { useNavigationSearchParams } from '../lib/navigationHistoryContext.js';
/** Source-owned Google cards, kept apart from canonical Contacts. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  GoogleCardAccount,
  GoogleSourceCardDetail,
  GoogleSourceCardSummary,
} from '../../../shared/web/googleSourceCards.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { LIST_PAGE_SIZE, createPositionStore, useCursorPages, useSavedPosition } from '../lib/useCursorPages.js';
import { usePageFocus, useReturnFocus } from '../lib/usePageFocus.js';
import { PageControls } from '../components/PageControls.js';
import { Button } from '../components/ui/button.js';
import { formatRecordDate } from '../lib/listDate.js';
import { sourceFailureText } from '../../../shared/web/sourceFailureCopy.js';
import { GoogleCardDetail } from '../components/source-cards/ImportedCardDetail';
import { SourcePurgedView } from '../components/SourceRecordDelete.js';
import { purgeReaches, usePurgedRecords } from '../lib/sourceEvidencePurge.js';

// The cards page per history entry and account, so Back from a Contact returns to it.
const savedCards = createPositionStore();

export function GoogleSourceCardsPage({ scopeAccountId }: { scopeAccountId?: string } = {}): JSX.Element {
  const [params, setParams] = useNavigationSearchParams();
  const location = useLocation();
  const requested = params.get('record');
  const requestedAccount = scopeAccountId ?? params.get('account');
  const [accounts, setAccounts] = useState<GoogleCardAccount[]>([]);
  const accountsLoaded = useRef(false);
  const pendingAccounts = useRef<{ queued: boolean } | null>(null);
  const [accountId, setAccountId] = useState('');
  const [selected, setSelected] = useState<GoogleSourceCardDetail | null>(null);
  const selectedRef = useRef<GoogleSourceCardDetail | null>(null);
  const successfulDetail = useRef<string | null>(null);
  const pendingDetail = useRef<{ key: string; queued: boolean } | null>(null);
  const [contactAssociation, setContactAssociation] = useState<{
    cardId: string;
    accountId: string;
    contactId: string;
  } | null>(null);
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
          if (id) setContactAssociation({ cardId: selected.id, accountId: selected.accountId, contactId: id });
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
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  const selectionFence = useRef(0);
  const accountsFence = useRef(0);
  const refreshAccounts = useCallback(
    async (lane: 'foreground' | 'background' = 'foreground') => {
      const generation = ++accountsFence.current;
      const flight = { queued: false };
      pendingAccounts.current = flight;
      try {
        const result = await brief(lane).googleCardAccounts();
        if (generation !== accountsFence.current) return;
        accountsLoaded.current = true;
        setAccounts(scopeAccountId ? result.filter((row) => row.accountId === scopeAccountId) : result);
        setAccountId((current) =>
          result.some((a) => a.accountId === requestedAccount)
            ? requestedAccount!
            : !scopeAccountId && result.some((a) => a.accountId === current)
              ? current
              : scopeAccountId
                ? ''
                : (result[0]?.accountId ?? ''),
        );
        setError('');
      } catch (e) {
        if (generation === accountsFence.current) setError(String(e));
      } finally {
        if (pendingAccounts.current !== flight) return;
        pendingAccounts.current = null;
        if (flight.queued && generation === accountsFence.current)
          void refreshAccounts(accountsLoaded.current ? 'background' : 'foreground');
      }
    },
    [requestedAccount, scopeAccountId],
  );
  useEffect(() => {
    void refreshAccounts();
    return () => {
      accountsFence.current++;
    };
  }, [refreshAccounts]);
  const read = useCallback(
    (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') =>
      brief(lane).listGoogleSourceCards(accountId, cursor, LIST_PAGE_SIZE),
    [accountId],
  );
  const slot = `${location.key}|${scopeAccountId ?? ''}|${accountId}`;
  const pages = useCursorPages<GoogleSourceCardSummary>({
    key: accountId,
    read,
    enabled: accountId !== '',
    restore: savedCards.get(slot),
  });
  const { remember } = useSavedPosition(savedCards, slot, pages, accountId !== '');
  const listRef = useRef<HTMLUListElement>(null);
  usePageFocus(listRef, pages.turns, pages.restoredFocusId, pages.rows.length);
  useReturnFocus(listRef, requested);
  // A new account clears the card shown from the old one.
  useEffect(() => {
    selectionFence.current++;
    selectedRef.current = null;
    successfulDetail.current = null;
    pendingDetail.current = null;
    setSelected(null);
    return () => {
      selectionFence.current++;
    };
  }, [accountId]);
  useEffect(() => {
    if (requestedAccount) setAccountId(requestedAccount);
  }, [requestedAccount]);
  const reloadSelected = useCallback(
    (lane: 'foreground' | 'background' = 'foreground') => {
      const generation = ++selectionFence.current;
      if (lane === 'foreground') {
        selectedRef.current = null;
        successfulDetail.current = null;
        setSelected(null);
      }
      setDetailError('');
      if (!requested || !requestedAccount || accountId !== requestedAccount) return;
      const key = `${requestedAccount}\u0000${requested}`;
      const flight = { key, queued: false };
      pendingDetail.current = flight;
      void brief(lane)
        .getGoogleSourceCard(requestedAccount, requested)
        .then((card) => {
          if (generation !== selectionFence.current) return;
          selectedRef.current = card;
          successfulDetail.current = card ? key : null;
          setSelected(card);
          if (!card) setDetailError('Card unavailable');
        })
        .catch(() => {
          if (generation === selectionFence.current) setDetailError('Card unavailable');
        })
        .finally(() => {
          if (pendingDetail.current !== flight) return;
          pendingDetail.current = null;
          if (flight.queued && generation === selectionFence.current)
            reloadSelected(successfulDetail.current === key ? 'background' : 'foreground');
        });
    },
    [requested, requestedAccount, accountId],
  );
  useEffect(() => {
    reloadSelected();
  }, [reloadSelected]);
  const changed = pages.changed;
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (change.accountId !== accountId) return;
        if (change.removal) {
          accountsFence.current++;
          pendingAccounts.current = null;
          accountsLoaded.current = false;
          setAccounts((held) => held.filter((item) => item.accountId !== change.accountId));
          selectionFence.current++;
          pendingDetail.current = null;
          selectedRef.current = null;
          successfulDetail.current = null;
          setSelected(null);
          setAccountId('');
          setDetailError('Card unavailable');
          void refreshAccounts();
          return;
        }
        if (pendingAccounts.current) pendingAccounts.current.queued = true;
        else void refreshAccounts(accountsLoaded.current ? 'background' : 'foreground');
        changed();
        const detailKey = `${requestedAccount}\u0000${requested}`;
        if (pendingDetail.current?.key === detailKey) pendingDetail.current.queued = true;
        else reloadSelected(successfulDetail.current === detailKey ? 'background' : 'foreground');
      },
      [accountId, refreshAccounts, changed, reloadSelected, requestedAccount, requested],
    ),
  );
  // Delete from Brief accepted in any window: the card leaves at once (a read on its way is dropped) and the purged
  // view takes its place; its row leaves the list while the page re-reads.
  const [purgedCard, setPurgedCard] = useState<string | null>(null);
  const isPurged = usePurgedRecords((change) => {
    if (!requested || !purgeReaches(change, requested, requestedAccount)) return;
    selectionFence.current++;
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
    next.set('account', accountId);
    next.set('record', id);
    setParams(next);
  };
  const account = accounts.find((a) => a.accountId === accountId);
  return (
    <main className="page">
      <header className="page__header">
        <h2 className="content-section__title">Google Contacts cards</h2>
        <p className="muted">
          Saved Google contact cards appear in Search and link to Contact interactions. Other Contacts and directory
          profiles are excluded.
        </p>
        <Button
          variant="secondary"
          onClick={() => {
            void refreshAccounts();
            pages.refresh();
            reloadSelected();
          }}
        >
          Refresh
        </Button>
      </header>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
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
      {!scopeAccountId && accounts.length > 1 ? (
        <label>
          Google account{' '}
          <select
            value={accountId}
            onChange={(e) => {
              const next = new URLSearchParams(params);
              next.set('account', e.target.value);
              next.delete('record');
              setParams(next);
            }}
          >
            {accounts.map((a) => (
              <option key={a.accountId} value={a.accountId}>
                {a.accountLabel}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {account ? (
        <section aria-label="Google Contacts coverage">
          <p>
            {account.accountLabel} · {account.count.toLocaleString()} stored cards ·{' '}
            {account.enabled ? 'Connected' : 'Disconnected, kept locally'}
          </p>
          <p>
            Import:{' '}
            {account.importStatus === 'active'
              ? 'In progress'
              : account.importStatus === 'completed'
                ? 'Completed'
                : account.importStatus === 'abandoned'
                  ? 'Interrupted'
                  : 'Not started'}
          </p>
          <p>
            {account.lastSuccessAt
              ? `Last completed import: ${formatRecordDate(account.lastSuccessAt, false)}`
              : 'No completed import yet.'}
          </p>
          {account.removalCoverage === 'unverified' ? (
            <p>
              Removal coverage is unverified. A sync token expired or the full import has not completed; cards missing
              from Google are retained until explicitly deleted in Brief.
            </p>
          ) : null}
          {account.lastError ? (
            <p role="status">{sourceFailureText(account.lastError, 'google-contacts', { run: true })}</p>
          ) : null}
        </section>
      ) : (
        <p className="muted">No Google Contacts account yet. Connect in Settings to import saved contacts.</p>
      )}
      {account && pages.loaded && !pages.error && pages.rows.length === 0 ? (
        <p className="muted">
          {pages.index > 0 ? 'The cards on this page are no longer stored.' : 'No cards stored for this account.'}
        </p>
      ) : null}
      <ul
        ref={listRef}
        tabIndex={-1}
        aria-label="Google cards"
        className="source-cards__list"
        data-testid="google-cards-list"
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
      {account ? (
        <PageControls
          index={pages.index}
          pageSize={LIST_PAGE_SIZE}
          rowCount={pages.rows.length}
          total={account.count}
          hasPrevious={pages.hasPrevious}
          hasNext={pages.hasNext}
          loading={pages.loading}
          onPrevious={pages.previous}
          onNext={pages.next}
          label="Google cards"
          noun={account.count === 1 ? 'card' : 'cards'}
        />
      ) : null}
      {accountId && (!pages.loaded || pages.loading) ? <p role="status">Loading cards…</p> : null}
      {requestedPurged ? <SourcePurgedView recordId={requested} level={2} /> : null}
      {selected && selected.accountId === accountId && !requestedPurged ? (
        <GoogleCardDetail
          selected={selected}
          contactId={
            selected.id === requested &&
            selected.accountId === requestedAccount &&
            contactAssociation?.cardId === selected.id &&
            contactAssociation.accountId === selected.accountId
              ? contactAssociation.contactId
              : null
          }
          accountLabel={account?.accountLabel ?? null}
        />
      ) : null}
    </main>
  );
}
