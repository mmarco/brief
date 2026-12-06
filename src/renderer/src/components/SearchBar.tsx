/**
 * SearchBar — the persistent top-bar search input on every route. On /search,
 * SearchPageBar keeps the URL-backed query here and shows results in the page.
 *
 * SEARCH AS YOU TYPE (docs/designs/search-ask-chats.md §4.2):
 *
 *   keystroke ─▶ 150 ms of quiet (lib/searchTyping.ts) ─▶ fewer than 2 code points?
 *     ├─ yes ─▶ close the dropdown, send nothing
 *     └─ no  ─▶ single flight ─▶ brief:search ─▶ dropdown
 *
 *   single flight (lib/useSearchFlight.ts, lib/singleFlight.ts, D30): one
 *   request outstanding. A reply for a query the input has moved past is
 *   dropped and only the newest query is sent. The rows on screen stay until
 *   the newest reply lands.
 *
 * KEYS (search-ask-together, revising D16 and D18):
 *   - Up and Down move a highlight through the rows (the People chips, their
 *     "+N" chip, then Content); Enter opens the highlighted row, and "+N"
 *     opens /search like Enter with nothing highlighted.
 *   - Enter with no row highlighted opens /search for the typed text. It never
 *     asks: Ask needs ⌘↵ here, or the Search page's toggle.
 *   - ⌘↵ (Ctrl+Enter off the Mac) sends the typed text to Ask as a new chat's
 *     first question and opens that chat (lib/searchAskLink.ts).
 *   - The dropdown's footer offers the same actions; there is no Expand button.
 *   - Nothing happens during an IME composition; the committed text does.
 *
 *   - Cmd+K (Ctrl+K on non-mac) focuses the input from anywhere in the app.
 *   - Esc, click-outside and a result click close the dropdown; the next change
 *     to the query reopens it. A route change also forgets the rows, so the
 *     dropdown never reopens on rows from before (a Disconnect in between).
 *   - Google Drive's online matches join the Content rows
 *     (lib/useOnlineDriveMatches.ts); a line says they come from Google.
 *   - A status line above the rows says "Updating search index…" while
 *     records are indexed, or "Search is unavailable" when the newest search failed.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CompositionEvent,
  type KeyboardEvent,
} from 'react';
import { rendererPlatform } from '../lib/platform';
import { platformShortcutLabel } from '../../../shared/web/platformPresentation';
import { isSearchShortcut } from '../lib/navigationShortcuts';
import { Link, useLocation } from 'react-router-dom';
import { useNavigationNavigate } from '../lib/navigationHistoryContext.js';
import {
  SearchResultsPanel,
  SearchStatus,
  driveLine,
  resultRows,
  rowHref,
  type PanelDrive,
  type ResultRow,
} from './SearchResultsPanel.js';
import type { SearchResults } from '../../../shared/web/types.js';
import { SEARCH_DEBOUNCE_MS, isSearchable, searchQueryOf } from '../lib/searchTyping.js';
import { askInSidebar, searchHref } from '../lib/searchAskLink.js';
import { openAssistantSearch } from '../lib/assistantDraft.js';
import { ASK_SETTINGS_HREF, askErrorText, isAskRefusalText } from '../lib/askRefusals.js';
import { useSearchFlight } from '../lib/useSearchFlight.js';
import { useOnlineDriveMatches } from '../lib/useOnlineDriveMatches.js';
import { contentHref } from '../lib/openContent.js';
import { Icon } from './ui/Icon.js';
import { Button } from './ui/button.js';
import { useInlineMention } from './InlineMention.js';
import type { DraftContact } from '../lib/contactMention.js';
import { SearchPageBar } from './SearchPageBar.js';

const optionId = (index: number): string => `search-option-${index}`;
/** The field's placeholder; its invisible copy places the ⌘K hint right after it. */
const PLACEHOLDER = 'Search or ask anything...';

export function SearchBar(): JSX.Element {
  const onSearchPage = useLocation().pathname === '/search';
  const focusResults = useRef(false);
  const resultsInput = useRef<HTMLInputElement>(null);
  const requestResultsFocus = useCallback(() => {
    focusResults.current = true;
  }, []);

  useLayoutEffect(() => {
    if (onSearchPage && focusResults.current) {
      focusResults.current = false;
      resultsInput.current?.focus();
    }
  }, [onSearchPage]);

  return onSearchPage ? (
    <SearchPageBar inputRef={resultsInput} />
  ) : (
    <GlobalSearchBar onOpenResults={requestResultsFocus} />
  );
}

function GlobalSearchBar({ onOpenResults }: { onOpenResults(): void }): JSX.Element {
  const [query, setQuery] = useState('');
  const [contact, setContact] = useState<DraftContact>();
  const [composing, setComposing] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const { results, resultsQuery, resultsContactId, failed, request, cancel, clear } = useSearchFlight('[search]');

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const asking = useRef(false);
  const navigateRoot = useNavigationNavigate('root');
  const navigateDrilldown = useNavigationNavigate('drilldown');
  const location = useLocation();
  const timerRef = useRef<number | null>(null);

  // The chip stays where @ was typed; the hook keeps its offset as text before it changes.
  const mention = useInlineMention({
    field: inputRef,
    value: query,
    contact,
    isComposing: () => composing,
    onChange: (value, selected) => {
      setQuery(value);
      setContact(selected ?? undefined);
      setAskError(null);
    },
  });
  const picker = mention.picker;
  const typed = searchQueryOf(query);
  const driveEnabled = !contact && !picker.open;
  const onlineDrive = useOnlineDriveMatches(typed, driveEnabled && dropdownOpen && isSearchable(typed));
  const drive: PanelDrive = {
    result: driveEnabled ? onlineDrive.result : null,
    resultQuery: driveEnabled ? onlineDrive.resultQuery : null,
    status: driveEnabled ? onlineDrive.status : null,
    pending: driveEnabled && onlineDrive.pending,
    opening: onlineDrive.opening,
    onOpen: (hit) => {
      void onlineDrive.open(hit, (recordId) => {
        setDropdownOpen(false);
        navigateDrilldown(contentHref(recordId));
      });
    },
  };
  // A failed local search still shows Drive's matches (the two legs are independent).
  const shown: SearchResults | null =
    (resultsContactId === contact?.contactId ? results : null) ??
    (failed ? { contacts: [], contentStatus: 'unavailable', sourceHits: [] } : null);
  const shownQuery = results ? resultsQuery : typed;
  const rows: ResultRow[] = shown ? resultRows(shown, shownQuery, drive, { mode: 'dropdown' }) : [];

  // Cmd+K / Ctrl+K — focus the input from anywhere in the app. No
  // globalShortcut: this is a renderer-level keydown so it only fires
  // when the app window has focus. No macOS Accessibility prompt.
  useEffect(() => {
    function onKeyDown(e: globalThis.KeyboardEvent): void {
      if (isSearchShortcut(e, rendererPlatform())) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Click-outside dismisses dropdown. One document-level pointerdown
  // listener; closes unless the event target is inside the SearchBar
  // container (input + dropdown live in the same container so a click
  // on a result row is "inside" — we close that path explicitly via
  // onResultClick instead).
  useEffect(() => {
    if (!dropdownOpen) return;
    function onPointerDown(e: PointerEvent): void {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [dropdownOpen]);

  // A route change (a result click, the sidebar, Enter) closes the dropdown,
  // forgets its rows and a reply still on its way, and cancels a keystroke still
  // waiting out its debounce, so the dropdown never reopens over the page just
  // opened, or on rows the index no longer holds. Declared before the typing
  // effect, so on mount it cannot clear that effect's first timer.
  useEffect(() => {
    setDropdownOpen(false);
    clear();
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, [location.pathname, clear]);

  // New rows start with nothing highlighted. Online Drive rows are appended
  // after the local ones, so a highlight survives their arrival.
  useEffect(() => {
    setHighlight(null);
  }, [results, resultsQuery]);

  useEffect(() => {
    if (composing) return undefined;
    const q = searchQueryOf(query);
    const timer = window.setTimeout(() => {
      timerRef.current = null;
      if (!isSearchable(q) && !contact) {
        clear();
        setDropdownOpen(false);
        return;
      }
      setDropdownOpen(true);
      request(q, 'all', contact?.contactId);
    }, SEARCH_DEBOUNCE_MS);
    timerRef.current = timer;
    return () => window.clearTimeout(timer);
  }, [query, composing, request, clear, contact]);

  const onCompositionStart = useCallback(() => {
    setComposing(true);
  }, []);

  const onCompositionEnd = useCallback(
    (e: CompositionEvent<HTMLInputElement>) => {
      setComposing(false);
      mention.sync(e.currentTarget);
    },
    [mention],
  );

  const openAll = useCallback(() => {
    const q = searchQueryOf(query);
    if (!isSearchable(q) && !contact) return;
    setDropdownOpen(false);
    cancel();
    onOpenResults();
    navigateRoot(
      searchHref(
        q,
        null,
        undefined,
        contact?.contactId,
        contact ? Math.max(0, contact.offset - (query.length - q.length)) : undefined,
      ),
    );
  }, [query, contact, navigateRoot, cancel, onOpenResults]);

  const ask = useCallback(() => {
    if (asking.current) return;
    asking.current = true;
    setAskError(null);
    askInSidebar(query, contact)
      .then((request) => {
        openAssistantSearch(request);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        setDropdownOpen(false);
        cancel();
      })
      .catch((cause: unknown) => setAskError(askErrorText(cause)))
      .finally(() => {
        asking.current = false;
      });
  }, [query, contact, cancel]);

  const activate = useCallback(
    (row: ResultRow) => {
      if (row.kind === 'more') {
        openAll();
        return;
      }
      const href = rowHref(row);
      if (href) {
        setDropdownOpen(false);
        navigateDrilldown(href);
        return;
      }
      if (row.kind === 'online') drive.onOpen(row.hit);
    },
    [navigateDrilldown, drive, openAll],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (mention.onKeyDown(e)) return;
      if (!composing && picker.onKeyDown(e)) return;
      if (e.key === 'Escape') {
        setDropdownOpen(false);
        inputRef.current?.blur();
        return;
      }
      if (composing || e.nativeEvent.isComposing) return;
      if (e.key === 'ArrowDown' && dropdownOpen && rows.length) {
        e.preventDefault();
        setHighlight((h) => (h === null ? 0 : Math.min(h + 1, rows.length - 1)));
      } else if (e.key === 'ArrowUp' && dropdownOpen && rows.length) {
        e.preventDefault();
        setHighlight((h) => (h === null || h === 0 ? null : h - 1));
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        ask();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const row = highlight === null || !dropdownOpen ? undefined : rows[highlight];
        if (row) activate(row);
        else openAll();
      }
    },
    [composing, mention, picker, dropdownOpen, rows, highlight, activate, openAll, ask],
  );

  const onResultClick = useCallback(() => {
    setDropdownOpen(false);
  }, []);

  const open = dropdownOpen && !picker.open;
  return (
    <div role="search" className="search-bar" ref={containerRef}>
      <label className="search-bar__control">
        <Icon name="search" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          className="search-bar__input"
          placeholder={PLACEHOLDER}
          value={mention.display}
          onChange={mention.onChange}
          onSelect={mention.onSelect}
          onCopy={mention.onCopy}
          onCut={mention.onCut}
          onKeyDown={onKeyDown}
          onBlur={picker.close}
          onCompositionStart={() => {
            onCompositionStart();
            picker.close();
          }}
          onCompositionEnd={onCompositionEnd}
          aria-label="Search"
          aria-expanded={open || picker.open}
          aria-controls={picker.open ? picker.listId : 'search-dropdown'}
          aria-autocomplete="list"
          aria-activedescendant={
            picker.open ? picker.activeId : open && highlight !== null ? optionId(highlight) : undefined
          }
        />
        {/* Show the shortcut at the trailing edge while the input is empty. */}
        <span className="search-bar__ghost" aria-hidden="true">
          <kbd className="search-bar__shortcut">{platformShortcutLabel(rendererPlatform(), 'search')}</kbd>
        </span>
        {mention.overlay}
      </label>
      {picker.panel}
      {open ? (
        <div className="search-bar__dropdown" id="search-dropdown">
          <SearchStatus failed={failed && results !== null} contentStatus={results?.contentStatus ?? null} />
          {shown !== null ? (
            <SearchResultsPanel
              results={shown}
              query={shownQuery}
              mode="dropdown"
              onResultClick={onResultClick}
              drive={drive}
              highlight={highlight}
              optionId={optionId}
              onMore={openAll}
            />
          ) : (
            <>
              <div className="search-empty">Searching…</div>
              {driveLine(drive.status, drive.pending) ? (
                <p className="search-panel__drive-line" data-testid="search-drive-line">
                  {driveLine(drive.status, drive.pending)}
                </p>
              ) : null}
            </>
          )}
          <div className="search-bar__footer" data-testid="search-footer">
            <Button type="button" variant="ghost" size="default" className="search-bar__action" onClick={openAll}>
              <kbd aria-hidden="true">↵</kbd>All results
            </Button>
            <Button type="button" variant="ghost" size="default" className="search-bar__action" onClick={ask}>
              <kbd aria-hidden="true">{platformShortcutLabel(rendererPlatform(), 'ask')}</kbd>Ask Brief
            </Button>
            <span className="search-bar__hint" aria-hidden="true">
              <kbd>↑↓</kbd>Open a result
            </span>
            {askError ? (
              <span role="alert" className="search-bar__error" data-testid="search-bar-ask-error">
                {askError}
                {isAskRefusalText(askError) ? (
                  <>
                    {' '}
                    <Link to={ASK_SETTINGS_HREF}>Settings</Link>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
