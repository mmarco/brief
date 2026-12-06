import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { brief } from '../lib/brief.js';
import { contactQueryAt, type DraftContact } from '../lib/contactMention.js';
import type { ContactSummary } from '../../../shared/web/types.js';
import { IconButton } from './ui/button.js';
import { Icon } from './ui/Icon.js';

type Field = HTMLInputElement | HTMLTextAreaElement;
type Candidate = { contact: ContactSummary; detail?: string | undefined };
type Lookup = { key: string; status: 'ready' | 'failed'; rows: Candidate[] };

async function candidatesFor(query: string): Promise<Candidate[]> {
  const { items } = await brief().listContactsPage({ query, limit: 8, order: 'name' });
  return Promise.all(
    items.map(async (contact) => {
      const ambiguous = items.some((other) => other.id !== contact.id && other.displayName === contact.displayName);
      if (!ambiguous || contact.matched) return { contact, detail: contact.matched?.value };
      const details = await brief()
        .getContact(contact.id)
        .catch(() => null);
      return { contact, detail: details?.identifiers.find(({ kind }) => kind !== 'card')?.value };
    }),
  );
}

function useCandidates(
  query: string | undefined,
  attempt: number,
): { status: 'loading' | 'ready' | 'failed'; rows: Candidate[] } {
  const [lookup, setLookup] = useState<Lookup>();
  const key = JSON.stringify([query, attempt]);
  useEffect(() => {
    if (query === undefined) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void candidatesFor(query).then(
        (rows) => {
          if (live) setLookup({ key, rows, status: 'ready' });
        },
        () => {
          if (live) setLookup({ key, rows: [], status: 'failed' });
        },
      );
    }, 100);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, key]);
  return lookup && lookup.key === key ? lookup : { status: 'loading', rows: [] };
}

function MentionList({
  id,
  active,
  lookup,
  setActive,
  select,
  anchorX,
}: {
  id: string;
  active: number;
  lookup: ReturnType<typeof useCandidates>;
  setActive(index: number): void;
  select(contact: ContactSummary): void;
  anchorX: number | undefined;
}): JSX.Element {
  const { rows, status } = lookup;
  const panel = useRef<HTMLDivElement>(null);
  // Line the panel's left edge up with the typed `@`, kept inside its container (D6).
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const container =
      window.getComputedStyle(el).position === 'static' ? el.parentElement : (el.offsetParent as HTMLElement | null);
    if (anchorX === undefined || !container) {
      el.style.removeProperty('--mention-anchor');
      return;
    }
    const base = container.getBoundingClientRect().left + container.clientLeft;
    const max = Math.max(0, container.clientWidth - el.offsetWidth);
    el.style.setProperty('--mention-anchor', `${Math.min(Math.max(0, anchorX - base), max)}px`);
  });
  const message =
    status === 'failed'
      ? 'Contact lookup is unavailable'
      : status === 'loading'
        ? 'Looking up Contacts…'
        : rows.length
          ? null
          : 'No matching Contacts';
  return (
    <div className="contact-mention-picker" ref={panel}>
      <div className="contact-mention-picker__title">Contacts</div>
      {message ? (
        <div role="status" className="contact-mention-picker__status">
          {message}
        </div>
      ) : null}
      <div id={id} role="listbox" aria-label="Contacts">
        {rows.map(({ contact, detail }, index) => (
          <div
            key={contact.id}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === active}
            className="contact-mention-picker__option"
            onPointerMove={() => setActive(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => select(contact)}
          >
            <span>{contact.displayName}</span>
            {detail ? <small>{detail}</small> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export type ContactMentionPicker = ReturnType<typeof useContactMentionPicker>;

/**
 * The `@` Contact picker for a native field. `onPick` receives the field text with the typed
 * `@query` removed and the Contact at that place; the field's owner puts the caret back
 * (useInlineMention). `anchorX` is the viewport x of the typed `@`: the panel's left edge.
 */
export function useContactMentionPicker(
  field: RefObject<Field | null>,
  onPick: (text: string, contact: DraftContact) => void,
  options: { anchorX?: number | undefined } = {},
) {
  const id = useId();
  const [range, setRange] = useState<ReturnType<typeof contactQueryAt>>(null);
  const [active, setActive] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const lookup = useCandidates(range?.query, attempt);
  const close = () => {
    setRange(null);
    if (range) setAttempt((value) => value + 1);
  };

  const inspect = (input: Field, composing = false) => {
    const caret = input.selectionStart ?? input.value.length;
    const next = composing ? null : contactQueryAt(input.value, caret);
    if (next?.query !== range?.query) setActive(0);
    setRange(next);
  };
  const select = (contact: ContactSummary) => {
    const input = field.current;
    if (!input || !range) return;
    const current = contactQueryAt(input.value, input.selectionStart ?? input.value.length);
    if (current?.start !== range.start || current.end !== range.end || current.query !== range.query) return;
    onPick(input.value.slice(0, range.start) + input.value.slice(range.end), {
      contactId: contact.id,
      label: contact.displayName,
      offset: range.start,
    });
    close();
    input.focus();
  };
  const onKeyDown = (event: KeyboardEvent<Field>): boolean => {
    if (!range || event.nativeEvent.isComposing) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return true;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setActive(Math.min(Math.max(0, active + direction), Math.max(0, lookup.rows.length - 1)));
      return true;
    }
    if (event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.shiftKey) return false;
    event.preventDefault();
    const picked = lookup.rows[active];
    if (picked) select(picked.contact);
    else close();
    return true;
  };

  return {
    open: range !== null,
    inspect,
    close,
    onKeyDown,
    listId: id,
    activeId: range && lookup.rows[active] ? `${id}-${active}` : undefined,
    panel: range ? (
      <MentionList
        id={id}
        lookup={lookup}
        active={active}
        setActive={setActive}
        select={select}
        anchorX={options.anchorX}
      />
    ) : null,
  };
}

/**
 * The selected Contact. `block` sits in running text (a saved Ask question); `inline` is the
 * 22px chip drawn over a Search or Ask field's mention token, with its 16px remove control
 * inside the 34px top bar (inline-contact-mention-pill D5).
 */
export function ContactMentionChip({
  label,
  remove,
  variant = 'block',
  selected = false,
  fullLabel,
}: {
  label: string;
  remove?: () => void;
  variant?: 'block' | 'inline';
  selected?: boolean;
  /** The whole name for the remove control when the chip shows a shortened one. */
  fullLabel?: string;
}): JSX.Element {
  const inline = variant === 'inline';
  return (
    <span
      className={`contact-mention-chip${inline ? ' contact-mention-chip--inline' : ''}`}
      data-testid="contact-mention"
      data-selected={selected ? 'true' : undefined}
    >
      {/* Inline, the field's own text already reads the name: only the remove control is announced. */}
      <span aria-hidden={inline ? 'true' : undefined}>{label}</span>
      {remove ? (
        inline ? (
          <button
            type="button"
            className="contact-mention-chip__remove"
            aria-label={`Remove ${fullLabel ?? label}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              remove();
            }}
          >
            <Icon name="close" size={12} />
          </button>
        ) : (
          <IconButton type="button" variant="ghost" size="inline" label={`Remove ${label}`} onClick={remove}>
            <Icon name="close" size={14} />
          </IconButton>
        )
      ) : null}
    </span>
  );
}

export function useContactScopeLabel(contactId: string | undefined): string | null | undefined {
  const [resolved, setResolved] = useState<{ id: string; label: string | null }>();
  useEffect(() => {
    if (!contactId) return;
    let live = true;
    void Promise.resolve()
      .then(() => brief().getContact(contactId))
      .then((detail) => {
        if (live) setResolved({ id: contactId, label: detail?.displayName ?? null });
      })
      .catch(() => {
        if (live) setResolved({ id: contactId, label: null });
      });
    return () => {
      live = false;
    };
  }, [contactId]);
  return resolved?.id === contactId ? resolved?.label : undefined;
}
