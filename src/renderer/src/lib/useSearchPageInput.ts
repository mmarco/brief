/**
 * The shared top bar's Search-route field: the URL owns the query.
 * Typing replaces `?q=` 150 ms after it stops (no history entry per
 * keystroke), dropping any `&chat=` link, since an edited query has not been
 * asked yet, and keeping the source tab (`&in=`, add-search-source-filters). When `?q=` changes some other way (back, forward, reload, the
 * top bar's Enter), the field shows it.
 *
 *   keystroke ─▶ 150 ms of quiet ─▶ ?q= differs? ─▶ replace with searchHref(q)
 *
 * The URL catching up never eats what is being typed: a replace this field made
 * itself is skipped when it renders, and a URL that already matches the typed
 * text (a trailing space aside) leaves the field alone.
 */
import { useCallback, useEffect, useRef, useState, type CompositionEvent, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SEARCH_DEBOUNCE_MS, searchQueryOf } from './searchTyping.js';
import { moveDraftContact } from './contactMention.js';
import { searchAskOf, searchHref } from './searchAskLink.js';

export interface SearchPageInput {
  value: string;
  isComposing(): boolean;
  setValue(value: string): void;
  onChange(e: FormEvent<HTMLInputElement>): void;
  onCompositionStart(): void;
  /** Ends a composition; an inline-Contact field passes no event and reads its value through useInlineMention. */
  onCompositionEnd(e?: CompositionEvent<HTMLInputElement>): void;
  /**
   * The Contact chip's place in the field text (useInlineMention) for the next `?contactAt=`.
   * null falls back to moving the address's offset with the edit.
   */
  setContactOffset(offset: number | null): void;
}

export function useSearchPageInput(): SearchPageInput {
  const location = useLocation();
  const navigate = useNavigate();
  const urlQuery = new URLSearchParams(location.search).get('q') ?? '';
  const [value, setValue] = useState(urlQuery);
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  /** The ?q= this field last put in the URL itself, until that location renders. */
  const wroteRef = useRef<string | null>(null);
  const locationRef = useRef(location);
  locationRef.current = location;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const contactOffset = useRef<number | null>(null);

  useEffect(() => {
    if (wroteRef.current === urlQuery) {
      wroteRef.current = null;
      return;
    }
    wroteRef.current = null;
    contactOffset.current = null;
    setValue((current) => (searchQueryOf(current) === searchQueryOf(urlQuery) ? current : urlQuery));
  }, [urlQuery]);

  useEffect(() => {
    if (composing) return undefined;
    const q = searchQueryOf(value);
    const timer = window.setTimeout(() => {
      if ((new URLSearchParams(locationRef.current.search).get('q') ?? '') === q) return;
      wroteRef.current = q;
      const link = searchAskOf(locationRef.current.search);
      const previous = link.q ?? '';
      const reference = link.contactId
        ? { contactId: link.contactId, label: '', offset: link.contactAt ?? previous.length }
        : undefined;
      const offset =
        link.contactId && contactOffset.current !== null
          ? Math.max(0, contactOffset.current - (value.length - q.length))
          : moveDraftContact(previous, q, reference)?.offset;
      navigateRef.current(searchHref(q, null, link.group, link.contactId, offset), { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [value, composing]);

  const onChange = useCallback((e: FormEvent<HTMLInputElement>) => setValue(e.currentTarget.value), []);
  const onCompositionStart = useCallback(() => {
    composition.current = true;
    setComposing(true);
  }, []);
  const onCompositionEnd = useCallback((e?: CompositionEvent<HTMLInputElement>) => {
    composition.current = false;
    setComposing(false);
    if (e) setValue(e.currentTarget.value);
  }, []);
  const setContactOffset = useCallback((offset: number | null) => {
    contactOffset.current = offset;
  }, []);
  return {
    value,
    isComposing: () => composition.current,
    setValue,
    onChange,
    onCompositionStart,
    onCompositionEnd,
    setContactOffset,
  };
}
