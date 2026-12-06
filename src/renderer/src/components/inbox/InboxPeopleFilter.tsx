/**
 * The People filter in the Inbox Filters row (harmonize-inbox-view-controls D5; compact-inbox-density-and-controls D5,
 * D6; inbox-filters "The People filter narrows the list to one Contact or to Favorites"), on All and Unread only. Its
 * trigger names the choice (a Contact's name, or Favorites) with the active filter treatment. Its popup holds, in this
 * order: the pinned "Attention settings…" link to the Attention rules screen over a rule (inbox-attention "The People
 * filter popup opens Attention settings"), then a scroll region with the name search at its sticky top, Everyone,
 * Favorites with the Favorites count, a rule and the Contacts. The search reads Contacts by name as the Attention rules
 * People view does (`listContactsPage`, the same 200 ms pause after typing); before any text it lists the first
 * Contacts.
 */
import { useEffect, useId, useState } from 'react';
import type { ContactSummary } from '../../../../shared/web/types';
import { brief } from '../../lib/brief.js';
// A drill-down, so Back from Attention rules returns to this Inbox view, page and selected item.
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';

/** How many Contacts the popup lists for the typed text, or before any text. */
const PEOPLE_RESULTS = 10;

/** One People choice: no narrowing, the Favorites, or one Contact. */
export type InboxPeoplePick =
  { kind: 'everyone' } | { kind: 'favorites' } | { kind: 'contact'; id: string; name: string };

export interface InboxPeopleChoice {
  /** The chosen Contact, from the address (`contact=<id>`). */
  contactId?: string;
  /** Whether Favorites is chosen (`people=favorites`); never together with `contactId`. */
  favorites: boolean;
  /** The chosen Contact's name, once read; null while unknown. */
  name: string | null;
  /** How many Favorites there are; null while the count is pending or unavailable (no number shows). */
  favoritesCount: number | null;
  onChoose(pick: InboxPeoplePick): void;
  /** Called each time the popup opens, so the owner can read the Favorites count again. */
  onOpen?: () => void;
  /** Why People is unavailable (with Starred): the trigger stays in place, opens nothing and names the reason. */
  unavailableReason?: string | undefined;
}

export function InboxPeopleFilter({
  contactId,
  favorites,
  name,
  favoritesCount,
  onChoose,
  onOpen,
  unavailableReason,
}: InboxPeopleChoice): JSX.Element {
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean): void => {
    if (next && !open) onOpen?.();
    setOpenState(next);
  };
  const label = contactId ? (name ?? 'Contact') : favorites ? 'Favorites' : 'People';
  const active = !!contactId || favorites;
  // An unavailable trigger is a plain button: the owned unavailable state does not block a Radix trigger.
  if (unavailableReason)
    return (
      <Button
        variant="ghost"
        size="compact"
        className="brief-inbox__source-trigger brief-inbox__filter"
        aria-label="People"
        data-testid="inbox-people"
        title={unavailableReason}
        unavailableReason={unavailableReason}
      >
        <Icon name="person" size={16} />
        <span className="brief-inbox__source-text">People</span>
        <Icon name="expand_more" size={16} />
      </Button>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="compact"
          className={`brief-inbox__source-trigger brief-inbox__filter${active ? ' brief-inbox__filter--active' : ''}`}
          aria-label={active ? `People: ${label}` : 'People'}
          data-testid="inbox-people"
        >
          <Icon name="person" size={16} />
          <span className="brief-inbox__source-text">{label}</span>
          <Icon name="expand_more" size={16} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} aria-label="People" className="inbox-people">
        {open ? (
          <>
            {/* An action, not a filter: it opens the Attention rules screen and changes no People choice. */}
            <div className="inbox-people__head">
              <Link to="/contacts?view=attention" className="inbox-people__settings" onClick={() => setOpen(false)}>
                <Icon name="tune" size={16} />
                Attention settings…
              </Link>
            </div>
            <div role="separator" className="inbox-people__rule" />
            <PeopleChoices
              {...(contactId ? { contactId } : {})}
              favorites={favorites}
              favoritesCount={favoritesCount}
              onChoose={(pick) => {
                setOpen(false);
                onChoose(pick);
              }}
            />
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function PeopleChoices({
  contactId,
  favorites,
  favoritesCount,
  onChoose,
}: {
  contactId?: string;
  favorites: boolean;
  favoritesCount: number | null;
  onChoose(pick: InboxPeoplePick): void;
}): JSX.Element {
  const id = useId();
  const [query, setQuery] = useState(''),
    [delayed, setDelayed] = useState(''),
    [result, setResult] = useState<{ query: string; items: ContactSummary[] } | null>(null),
    [error, setError] = useState(false);
  // The Attention rules People search waits 200 ms after typing before it reads.
  useEffect(() => {
    const timer = window.setTimeout(() => setDelayed(query), 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    let live = true;
    void brief()
      .listContactsPage({ limit: PEOPLE_RESULTS, filter: 'all', query: delayed })
      .then(
        (page) => {
          if (!live) return;
          setResult({ query: delayed, items: page.items });
          setError(false);
        },
        () => live && setError(true),
      );
    return () => {
      live = false;
    };
  }, [delayed]);
  const searching = delayed !== query || result?.query !== delayed;
  const count = favoritesCount === null ? null : favoritesCount.toLocaleString();
  return (
    <div className="inbox-people__scroll" data-testid="inbox-people-scroll">
      <div className="inbox-people__search-wrap">
        <input
          id={`${id}-search`}
          className="inbox-people__search"
          type="search"
          aria-label="Search people"
          placeholder="Search people…"
          value={query}
          maxLength={256}
          autoFocus
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <PeopleOption name="Everyone" chosen={!contactId && !favorites} onClick={() => onChoose({ kind: 'everyone' })} />
      <PeopleOption name="Favorites" chosen={favorites} count={count} onClick={() => onChoose({ kind: 'favorites' })} />
      <div role="separator" className="inbox-people__rule" />
      {error ? (
        <p role="alert" className="inbox-people__hint">
          Contacts are unavailable.
        </p>
      ) : searching && !result ? (
        <p role="status" className="inbox-people__hint">
          Searching Contacts…
        </p>
      ) : result && !result.items.length && !searching ? (
        <p className="inbox-people__hint">No Contacts match.</p>
      ) : null}
      {result?.items.length ? (
        <ul className="inbox-people__list" aria-label="Contacts">
          {result.items.map((person) => (
            <li key={person.id}>
              <PeopleOption
                name={person.displayName}
                chosen={person.id === contactId}
                onClick={() => onChoose({ kind: 'contact', id: person.id, name: person.displayName })}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** One choice: its name, the Favorites count when known, and a check while it is the current choice. */
function PeopleOption({
  name,
  chosen,
  count = null,
  onClick,
}: {
  name: string;
  chosen: boolean;
  count?: string | null;
  onClick(): void;
}): JSX.Element {
  return (
    <Button
      variant="ghost"
      size="compact"
      className="inbox-people__option"
      data-testid="inbox-people-option"
      aria-pressed={chosen}
      aria-label={count === null ? name : `${name}, ${count}`}
      onClick={onClick}
    >
      <span className="inbox-people__name">{name}</span>
      {count !== null ? (
        <span className="inbox-people__count" aria-hidden="true">
          {count}
        </span>
      ) : null}
    </Button>
  );
}
