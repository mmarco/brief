/**
 * Identities (add-contact-management, contact-management spec "The Identities
 * page lists every identity and its holders"): every address, number and
 * handle Brief holds, with every Contact that holds it, 50 a page by cursor.
 * Change… picks its holders (one or more) and a label. While Brief is still
 * grouping Contacts, the page says the list is incomplete.
 */
import { brief } from '../lib/brief.js';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { DrilldownLink as Link, RootLink } from '../components/NavigationLink.js';
import { useOptionalNavigationHistory } from '../lib/navigationHistoryContext.js';
import type { IdentityFilter, IdentityListRow } from '../../../shared/web/contactManagement.js';
import { IDENTITY_FILTERS, SHARE_LABEL_MAX } from '../../../shared/web/contactManagement.js';
import type { ContactSummary } from '../../../shared/web/types.js';
import { ScopeTabs } from '../components/ui/scope-tabs.js';
import { Button } from '../components/ui/button.js';
import { Icon } from '../components/ui/Icon.js';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover.js';
import { PageControls } from '../components/PageControls.js';
import { LIST_PAGE_SIZE, useCursorPages } from '../lib/useCursorPages.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { searchContactsByName } from '../lib/searchContacts.js';
import { CONTENT_SOURCE_LABELS } from '../components/content/sourceLabels.js';
import { CHANGE_HOLDERS_CHANGED, contactRefusalCode, contactRefusalSentence } from '../lib/contactRefusals.js';
import '../styles/contact.css';
import '../styles/contact-management.css';

const TAB_LABEL: Record<IdentityFilter, string> = {
  all: 'All',
  shared: 'Shared',
  attached: 'Attached by you',
  unnamed: 'No name',
};
const KIND_LABEL = { email: 'Email', phone: 'Phone', handle: 'Handle' } as const;
type Meta = { counts: Record<IdentityFilter, number>; updating: boolean };

/** The line under an identity: its kind, and its label or how it came to its holder. */
export function identityLine(row: IdentityListRow): string {
  const origin =
    row.origin === 'shared'
      ? row.label
        ? `“${row.label}”`
        : 'shared'
      : row.origin === 'attached'
        ? 'attached by you'
        : row.origin === 'card'
          ? 'on a card'
          : 'matched by Brief';
  return `${KIND_LABEL[row.kind]} · ${origin}`;
}

export function IdentitiesPage(): JSX.Element {
  const id = useId();
  const navigationHistory = useOptionalNavigationHistory();
  const [filter, setFilter] = useState<IdentityFilter>('all');
  const read = useCallback(
    (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') =>
      brief(lane)
        .listIdentitiesPage({ filter, limit: LIST_PAGE_SIZE, ...(cursor ? { cursor } : {}), counts: true })
        .then((page) => ({
          items: page.items,
          nextCursor: page.nextCursor,
          ...(page.counts ? { meta: { counts: page.counts, updating: page.updating } } : {}),
        })),
    [filter],
  );
  const pages = useCursorPages<IdentityListRow, Meta>({ key: filter, read });
  // A Contact decision, attach, detach, share or import can move identities between holders. Page 1 re-reads in
  // place and a later page turns stale (CursorPages.changed()), so the rows stay mounted: an open Change… keeps
  // the user's choice and the holders it showed, and a save main refuses as holders-changed says so in place.
  useSourceDataChanged(useCallback(() => pages.changed(), [pages.changed]));
  const counts = pages.meta?.counts;
  // A failed read (a quiet re-read included) shows its error with Retry and no rows, never the last good page.
  const rows = pages.loaded && !pages.error ? pages.rows : null;

  return (
    <main className="page brief-groups" data-testid="identities-page">
      {!navigationHistory?.back && (
        <RootLink to="/contacts" className="contact-header__back">
          <Icon name="arrow_back" size={17} /> People
        </RootLink>
      )}
      <header className="brief-people__header" style={{ marginTop: 'var(--brief-space-5)' }}>
        <div>
          <h1 className="page__title" id={`${id}-title`}>
            Identities
          </h1>
          <p className="brief-people__subhead">
            Every address, number and handle in your records, and who it belongs to. An identity can belong to several
            people.
          </p>
        </div>
      </header>
      <ScopeTabs<IdentityFilter>
        label="Narrow identities"
        selected={filter}
        onSelect={(next) => setFilter(next)}
        testId="identities-tabs"
        tabs={IDENTITY_FILTERS.map((tab) => ({
          id: tab,
          label: TAB_LABEL[tab],
          ...(counts ? { count: counts[tab].toLocaleString() } : {}),
        }))}
      />
      {pages.meta?.updating ? (
        <p role="status" className="brief-people__notice" data-testid="identities-updating">
          Updating Contacts… this list may be incomplete until it finishes.
        </p>
      ) : null}
      {pages.stale ? (
        <p role="status" className="brief-people__notice" data-testid="identities-stale">
          Identities changed.{' '}
          <Button variant="ghost" size="compact" type="button" onClick={() => pages.refresh()}>
            Refresh
          </Button>{' '}
          to update this page.
        </p>
      ) : null}
      {pages.error ? (
        <p role="alert" className="brief-people__notice">
          Identities are unavailable: {pages.error}{' '}
          <Button variant="ghost" size="compact" type="button" onClick={pages.retry}>
            Retry
          </Button>
        </p>
      ) : null}
      {rows === null ? (
        pages.error ? null : (
          <p role="status" className="brief-people__empty">
            Loading identities…
          </p>
        )
      ) : rows.length === 0 ? (
        <p className="brief-people__empty">No identities in this view.</p>
      ) : (
        <>
          <div className="brief-identities__table-wrap">
            <table className="brief-identities__table" aria-labelledby={`${id}-title`}>
              <thead>
                <tr>
                  <th scope="col">Identity</th>
                  <th scope="col">Seen in</th>
                  <th scope="col" style={{ textAlign: 'right' }}>
                    Items
                  </th>
                  <th scope="col">Belongs to</th>
                  <th scope="col">
                    <span className="brief-visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.kind}:${row.value}`} data-testid={`identity-row-${row.value}`}>
                    <td>
                      <strong>{row.value}</strong>
                      <div className="brief-cm-meta">{identityLine(row)}</div>
                    </td>
                    <td className="brief-cm-meta">
                      {row.sources
                        .map((s) => CONTENT_SOURCE_LABELS[s as keyof typeof CONTENT_SOURCE_LABELS] ?? s)
                        .join(', ') || '—'}
                    </td>
                    <td className="brief-identities__count">{row.records.toLocaleString()}</td>
                    <td>
                      <span className="brief-group-pills">
                        {row.holders.map((h) => (
                          <Link key={h.id} className="brief-group-pill" to={'/contact/' + encodeURIComponent(h.id)}>
                            {h.nameKnown ? h.name : 'No name'}
                          </Link>
                        ))}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <ChangeHolders row={row} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PageControls
            index={pages.index}
            pageSize={LIST_PAGE_SIZE}
            rowCount={rows.length}
            total={counts?.[filter] ?? rows.length}
            hasPrevious={pages.hasPrevious}
            hasNext={pages.hasNext}
            loading={pages.loading}
            onPrevious={pages.previous}
            onNext={pages.next}
            label="Identities"
            noun="identities"
          />
        </>
      )}
    </main>
  );
}

/** Change…: who an identity belongs to (one or more Contacts) and its label when shared. */
function ChangeHolders({ row }: { row: IdentityListRow }): JSX.Element {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [holders, setHolders] = useState(row.holders.map((h) => ({ id: h.id, name: h.name })));
  // The holders Change… showed; main refuses the save when they changed meanwhile (holders-changed).
  const [shown, setShown] = useState(row.holders.map((h) => h.id));
  const [label, setLabel] = useState(row.label ?? '');
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<ContactSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const latestRow = useRef(row);
  latestRow.current = row;
  // Change… starts from the row as it is when it opens (or when it is another identity's); a quiet re-read of
  // the list while it is open leaves the user's choice and the holders it showed alone.
  useEffect(() => {
    if (open) {
      const opened = latestRow.current;
      setHolders(opened.holders.map((h) => ({ id: h.id, name: h.name })));
      setShown(opened.holders.map((h) => h.id));
      setLabel(opened.label ?? '');
      setError(null);
    }
  }, [open, row.kind, row.value]);
  useEffect(() => {
    abort.current?.abort();
    if (query.trim().length < 2) {
      setMatches([]);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    const timer = setTimeout(() => {
      void searchContactsByName(query, controller.signal).then(
        (found) => {
          if (!controller.signal.aborted) setMatches(found);
        },
        () => setMatches([]),
      );
    }, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query]);
  const save = (): void => {
    setError(null);
    brief()
      .setIdentityHolders(
        { kind: row.kind, value: row.value },
        holders.map((h) => h.id),
        holders.length > 1 ? label : null,
        shown,
      )
      .then(
        () => setOpen(false),
        (err: unknown) => {
          const stale = contactRefusalCode(err) === 'holders-changed';
          setError(
            stale
              ? CHANGE_HOLDERS_CHANGED
              : (contactRefusalSentence(err) ?? (err instanceof Error ? err.message : String(err))),
          );
          // The holders changed since Change… opened: nothing was saved; show who holds it now for a new choice.
          if (stale)
            void brief()
              .previewIdentity(row.kind, row.value)
              .then(
                (now) => {
                  setHolders(now.holders.map((h) => ({ id: h.id, name: h.name })));
                  setShown(now.holders.map((h) => h.id));
                },
                () => undefined,
              );
        },
      );
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="compact" data-testid={`identity-change-${row.value}`}>
          Change…
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="brief-cm-fieldset" style={{ width: 360 }}>
        <p className="brief-cm-legend" style={{ margin: 0 }}>
          Who is {row.value}?
        </p>
        <p className="brief-cm-hint">Pick everyone who uses it. Its records show on each of their pages.</p>
        <div className="brief-cm-field">
          <label htmlFor={`${id}-label`}>
            Label <span className="brief-cm-meta">· optional, when shared</span>
          </label>
          <input
            id={`${id}-label`}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={SHARE_LABEL_MAX}
            disabled={holders.length < 2}
            data-testid="identity-label"
          />
        </div>
        <div className="brief-cm-checks" style={{ gridTemplateColumns: '1fr' }}>
          {holders.map((h) => (
            <label key={h.id} className="brief-cm-check">
              <input type="checkbox" checked onChange={() => setHolders(holders.filter((x) => x.id !== h.id))} />
              <span>{h.name}</span>
            </label>
          ))}
        </div>
        <div className="brief-cm-field">
          <label htmlFor={`${id}-who`}>Add a person</label>
          <input
            id={`${id}-who`}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search People"
            data-testid="identity-add-person"
          />
          {matches
            .filter((m) => !holders.some((h) => h.id === m.id))
            .slice(0, 5)
            .map((m) => (
              <label key={m.id} className="brief-cm-check">
                <input
                  type="checkbox"
                  checked={false}
                  onChange={() => {
                    setHolders([...holders, { id: m.id, name: m.displayName }]);
                    setQuery('');
                  }}
                />
                <span>{m.displayName}</span>
              </label>
            ))}
        </div>
        {error ? (
          <p className="brief-cm-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="brief-contact__detail-actions" style={{ justifyContent: 'flex-end' }}>
          <Button variant="secondary" size="compact" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="compact" disabled={!holders.length} onClick={save} data-testid="identity-save">
            Save
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
