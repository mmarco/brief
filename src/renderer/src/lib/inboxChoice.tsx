/**
 * The one Inbox source choice (consolidate-inbox-filters D2): read from the profile, saved through main and
 * shared by the sidebar, InboxPage and the warm pages. A URL that names a scope wins and writes through when
 * the address's choice changes; an Inbox address with none takes the saved one (replace). Never in browser
 * storage.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import { brief } from './brief.js';
import {
  INBOX_ALL_CHOICE,
  inboxChoiceFromParams,
  inboxChoiceKey,
  inboxChoiceToParams,
  type InboxNavigationState,
  type InboxSort,
  type InboxSourceChoice,
} from '../../../shared/web/inboxConversations';
import { INBOX_FEED_SOURCES, INSPECTION_SOURCES, type InspectionSource } from '../../../shared/web/sourceInspection';
import {
  DEFAULT_INBOX_DATE_RANGE,
  inboxDateBounds,
  type InboxDateBounds,
  type InboxDateRange,
} from '../../../shared/web/inboxDateRange';

export const INBOX_CHOICE_UNAVAILABLE = 'Saved Inbox source unavailable. Showing All sources.';
export const INBOX_CHOICE_REFUSED = 'Could not save the Inbox source.';

interface InboxChoiceState {
  choice: InboxSourceChoice;
  setChoice(choice: InboxSourceChoice): void;
  /** The Inbox Filters row's disclosure (harmonize-inbox-view-controls D2). */
  filtersRowShown: boolean;
  setFiltersRowShown(shown: boolean): void;
  /** How All and Unread order their conversations (D4). */
  sort: InboxSort;
  /** Changes when the saved sort changes, including a change back to an earlier order. */
  sortRevision: number;
  setSort(sort: InboxSort): void;
  prioritized: {
    dateRange: InboxDateRange;
    setDateRange(range: InboxDateRange): void;
    dateBounds: InboxDateBounds;
    dateRangeVisit: number;
    sort: InboxSort;
  };
  dateRange: InboxDateRange;
  setDateRange(range: InboxDateRange): void;
  dateBounds: InboxDateBounds;
  dateRangeVisit: number;
  /** A visible notice: the saved choice could not be read (or was unreadable), or a save was refused. */
  error: string | null;
  /** The first saved-choice read has answered (or failed). */
  loaded: boolean;
}
/**
 * What is saved: never main's `notice`, which the strict IPC schema refuses. `filtersShown` belonged to the removed
 * sidebar disclosure (compact-inbox-density-and-controls D2). Brief sends back the value it read and never changes it.
 */
type Saved = Omit<InboxNavigationState, 'notice'>;
const DEFAULT: Saved = { choice: INBOX_ALL_CHOICE, filtersShown: true, filtersRowShown: true, sort: 'newest' };
const plain = (state: InboxNavigationState): Saved => ({
  choice: state.choice,
  filtersShown: state.filtersShown,
  filtersRowShown: state.filtersRowShown,
  sort: state.sort,
  ...(state.explicitSort ? { explicitSort: true } : {}),
});
const same = (a: Saved, b: Saved): boolean =>
  a.filtersShown === b.filtersShown &&
  a.filtersRowShown === b.filtersRowShown &&
  a.sort === b.sort &&
  a.explicitSort === b.explicitSort &&
  inboxChoiceKey(a.choice) === inboxChoiceKey(b.choice);

const Context = createContext<InboxChoiceState | null>(null);
/** The provider's latest state, updated synchronously with every local change (for the URL hook). */
const CurrentContext = createContext<MutableRefObject<Saved> | null>(null);

function useSessionDateRange(initial: InboxDateRange, dateNow: number) {
  const [{ range: dateRange, visit: dateRangeVisit }, setDateSelection] = useState<{
    range: InboxDateRange;
    visit: number;
  }>({ range: initial, visit: 0 });
  const setDateRange = useCallback((range: InboxDateRange) => {
    setDateSelection((current) => {
      const sameMonths =
        typeof range === 'object' && typeof current.range === 'object' && range.months === current.range.months;
      return current.range === range || sameMonths ? current : { range, visit: current.visit + 1 };
    });
  }, []);
  const dateBounds = useMemo(() => inboxDateBounds(dateRange, dateNow), [dateRange, dateNow]);
  return useMemo(
    () => ({ dateRange, setDateRange, dateBounds, dateRangeVisit }),
    [dateRange, setDateRange, dateBounds, dateRangeVisit],
  );
}

export function InboxChoiceProvider({ children }: { children: ReactNode }): JSX.Element {
  const [state, setState] = useState<Saved>(DEFAULT),
    [sortRevision, setSortRevision] = useState(0),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [dateNow, setDateNow] = useState(Date.now);
  const standardDates = useSessionDateRange(DEFAULT_INBOX_DATE_RANGE, dateNow);
  const priorityDates = useSessionDateRange('14-days', dateNow);
  useEffect(() => {
    let timer: number;
    const update = (): void => {
      window.clearTimeout(timer);
      const now = Date.now();
      setDateNow(now);
      timer = window.setTimeout(update, inboxDateBounds(DEFAULT_INBOX_DATE_RANGE, now).before - now);
    };
    update();
    window.addEventListener('focus', update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', update);
    };
  }, []);
  const errorRef = useRef<string | null>(null);
  const showError = useCallback((value: string | null) => {
    errorRef.current = value;
    setError(value);
  }, []);
  const current = useRef<Saved>(DEFAULT),
    confirmed = useRef<Saved>(DEFAULT),
    confirmedTicket = useRef(0),
    loadedRef = useRef(false),
    // A choice or disclosure set before the first read answers: merged over the saved state, then saved.
    pending = useRef<Partial<Saved> | null>(null),
    reads = useRef(0),
    saves = useRef(0),
    settled = useRef(0),
    sequence = useRef(0),
    live = useRef(true);
  const apply = useCallback((next: Saved) => {
    if (next.sort !== current.current.sort) setSortRevision((revision) => revision + 1);
    current.current = next;
    setState(next);
  }, []);
  const save = useCallback(
    async (next: Saved) => {
      const ticket = ++saves.current;
      apply(next);
      try {
        const answer = plain(await brief().setInboxNavigation(next));
        if (!live.current) return;
        if (ticket > confirmedTicket.current) {
          confirmedTicket.current = ticket;
          confirmed.current = answer;
        }
        if (ticket !== saves.current) return;
        apply(answer);
        showError(null);
      } catch {
        if (!live.current || ticket !== saves.current) return;
        // The last state main confirmed, never the default.
        apply(confirmed.current);
        showError(INBOX_CHOICE_REFUSED);
      } finally {
        settled.current++;
      }
    },
    [apply, showError],
  );
  const read = useCallback(async () => {
    const ticket = ++reads.current,
      savesAtIssue = saves.current,
      idleAtIssue = settled.current === saves.current;
    let answer: InboxNavigationState | null = null;
    try {
      answer = await brief(loadedRef.current ? 'background' : 'foreground').inboxNavigation();
    } catch {
      answer = null;
    }
    if (!live.current || ticket !== reads.current) return;
    if (!loadedRef.current) {
      // The first answer settles the load. Choices made while it was pending are newer, so they win.
      loadedRef.current = true;
      setLoaded(true);
      const base = answer ? plain(answer) : DEFAULT;
      if (answer) confirmed.current = base;
      const patch = pending.current;
      pending.current = null;
      const next = patch ? { ...base, ...patch } : base;
      // A pick under an unreadable row saves even when it matches the fallback, so the row is repaired.
      if (patch && (!same(next, base) || answer?.notice)) {
        void save(next);
        return;
      }
      apply(next);
      // An unreadable saved row repeats this notice at every launch until the user picks a source.
      showError(!answer || answer.notice ? INBOX_CHOICE_UNAVAILABLE : null);
      return;
    }
    // A read that overlapped a save may predate it; the save's own answer is authoritative.
    if (!answer || !idleAtIssue || saves.current !== savesAtIssue) return;
    confirmed.current = plain(answer);
    apply(plain(answer));
    // A read answers only for the saved row: a refused save's notice stays until the next save attempt.
    showError(
      answer.notice
        ? INBOX_CHOICE_UNAVAILABLE
        : errorRef.current === INBOX_CHOICE_REFUSED
          ? INBOX_CHOICE_REFUSED
          : null,
    );
  }, [apply, save, showError]);
  const change = useCallback(
    (patch: Partial<Saved>) => {
      const next = { ...current.current, ...patch };
      if (!loadedRef.current) {
        pending.current = { ...pending.current, ...patch };
        apply(next);
        // While a notice shows, a pick saves even when unchanged: it repairs an unreadable row or retries
        // a refused save of the confirmed choice.
      } else if (!same(next, current.current) || errorRef.current !== null) void save(next);
    },
    [apply, save],
  );
  useEffect(() => {
    live.current = true;
    void read();
    const offLocal = brief().onInboxLocalChanged((change) => {
      if (change.sequence <= sequence.current) return;
      sequence.current = change.sequence;
      if (change.kind === 'inbox-navigation') void read();
    });
    // A Disconnect or deletion changes connector status; main's read then falls back to All sources.
    const offStatus = brief().onConnectorStatusChanged(() => void read());
    return () => {
      live.current = false;
      offLocal();
      offStatus();
    };
  }, [read]);
  const setChoice = useCallback((choice: InboxSourceChoice) => change({ choice }), [change]);
  const setFiltersRowShown = useCallback((filtersRowShown: boolean) => change({ filtersRowShown }), [change]);
  const setSort = useCallback((sort: InboxSort) => change({ sort, explicitSort: true }), [change]);
  const value = useMemo<InboxChoiceState>(
    () => ({
      choice: state.choice,
      setChoice,
      filtersRowShown: state.filtersRowShown,
      setFiltersRowShown,
      sort: state.sort,
      sortRevision,
      setSort,
      ...standardDates,
      prioritized: { ...priorityDates, sort: state.sort },
      error,
      loaded,
    }),
    [state, sortRevision, error, loaded, setChoice, setFiltersRowShown, setSort, standardDates, priorityDates],
  );
  return (
    <CurrentContext.Provider value={current}>
      <Context.Provider value={value}>{children}</Context.Provider>
    </CurrentContext.Provider>
  );
}

export function useInboxChoice(): InboxChoiceState {
  const value = useContext(Context);
  if (!value) throw new Error('useInboxChoice outside InboxChoiceProvider');
  return value;
}

/** The Inbox choice for a page that can also be shown with no provider (a standalone page); null then. */
export function useOptionalInboxChoice(): InboxChoiceState | null {
  return useContext(Context);
}

/**
 * The Content source an Inbox address names: a source Brief inspects that cannot be an Inbox choice (Apple Notes, a
 * calendar). InboxPage opens that source, or the address's record, in Content; the choice hook neither saves it nor
 * rewrites the address to the saved choice on the way. An unknown source is not one: it falls back to the saved choice.
 */
export function inboxAddressContentSource(params: URLSearchParams): InspectionSource | null {
  const source = params.get('source');
  return source !== null &&
    (INSPECTION_SOURCES as readonly string[]).includes(source) &&
    !(INBOX_FEED_SOURCES as readonly string[]).includes(source)
    ? (source as InspectionSource)
    : null;
}

/** Replaces the address's choice parameters (`only`, `source`, `account`), keeping every other one. */
function withChoice(prev: URLSearchParams, choice: InboxSourceChoice): URLSearchParams {
  const next = new URLSearchParams(prev);
  for (const key of ['only', 'source', 'account']) next.delete(key);
  for (const [key, val] of Object.entries(inboxChoiceToParams(choice))) next.set(key, val);
  return next;
}

/**
 * InboxPage's choice. When the address's choice changes (opening a link, Back), it wins and
 * becomes the saved choice. Otherwise the provider's choice wins and the address follows it (replace): an
 * Inbox address with no choice takes the saved one, and a fallback (a deleted account) or a refused save is
 * never written back from a stale address.
 */
export function useInboxUrlChoice(): InboxSourceChoice {
  return useInboxUrlChoiceState().choice;
}

/**
 * `useInboxUrlChoice` plus whether the choice is known: an address that names a choice is known at once, an
 * Inbox address with none once the saved read answers. A list or warm page waits for `loaded`, so it never
 * reads All sources on the way to the saved choice. (A separate hook, so the choice object stays exactly an
 * `InboxSourceChoice`: the strict IPC schemas refuse an extra field.)
 */
export function useInboxUrlChoiceState(): { choice: InboxSourceChoice; loaded: boolean } {
  const [params, setParams] = useSearchParams();
  const { choice, setChoice, loaded } = useInboxChoice();
  const current = useContext(CurrentContext);
  if (!current) throw new Error('useInboxUrlChoice outside InboxChoiceProvider');
  const fromUrl = inboxChoiceFromParams(params),
    urlKey = fromUrl ? inboxChoiceKey(fromUrl) : null,
    choiceKey = inboxChoiceKey(choice),
    // An address InboxPage sends to Content: following the saved choice here would write over its redirect.
    leaving = inboxAddressContentSource(params) !== null;
  const applied = useRef<string | null | undefined>(undefined),
    // The key this hook last wrote into the address: arriving there is the hook following the provider, not a pick.
    rewrote = useRef<string | null>(null);
  useEffect(() => {
    if (leaving) return;
    const fresh = urlKey !== applied.current;
    applied.current = urlKey;
    if (fresh) {
      const own = urlKey !== null && urlKey === rewrote.current;
      rewrote.current = null;
      if (fromUrl && !own) {
        setChoice(fromUrl);
        return;
      }
    }
    // The provider's latest choice, not this render's: a choice set a moment ago has not rendered yet.
    const latest = current.current.choice;
    if (!loaded || inboxChoiceKey(fromUrl ?? INBOX_ALL_CHOICE) === inboxChoiceKey(latest)) return;
    rewrote.current = latest.kind === 'all' ? null : inboxChoiceKey(latest);
    setParams((prev) => withChoice(prev, latest), { replace: true });
    // Keyed on the two choices' keys: their objects are rebuilt every render.
  }, [urlKey, choiceKey, loaded, leaving]);
  return { choice: fromUrl && urlKey !== applied.current ? fromUrl : choice, loaded: loaded || fromUrl !== null };
}

/** The visible notice for an unavailable saved choice or a refused save. */
export function InboxChoiceNotice(): JSX.Element | null {
  const { error } = useInboxChoice();
  return error ? (
    <p role="status" className="chat-rail-note" data-testid="inbox-choice-notice">
      {error}
    </p>
  ) : null;
}
