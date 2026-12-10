import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type Ref,
} from 'react';
import { brief } from '../../lib/brief.js';
import {
  formatRecipients,
  recipientEntries,
  type EmailRecipientSuggestion,
  type RecipientEntry,
} from '../../../../shared/web/emailCompose';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/button';
import { ContactProfileHover } from '../ContactProfileHover';
import './recipientField.css';

/** The request's bounds (edit-email-recipients D5): 2-256 typed characters, up to 200 excluded addresses of 320 or fewer. */
const QUERY_MIN = 2;
const QUERY_MAX = 256;
const EXCLUDE_MAX = 200;
const ADDRESS_MAX = 320;
const DEBOUNCE_MS = 120;
const MAX_CONTACT_LOOKUPS = 50;

type Suggest = (query: string, exclude: string[]) => Promise<EmailRecipientSuggestion[]>;

const localSuggestions: Suggest = (query, exclude) => brief().emailRecipientSuggestions({ query, exclude });
const resolveKnownContact = async (address: string): Promise<EmailRecipientSuggestion | null> => {
  const rows = await brief().emailRecipientSuggestions({ query: address, exclude: [] });
  return rows.find((row) => row.contactId && row.address.toLowerCase() === address.toLowerCase()) ?? null;
};

/** Two entries are the same recipient when their addresses match without case; an invalid entry by its text. */
const keyOf = (entry: RecipientEntry): string => (entry.valid ? entry.address.toLowerCase() : entry.raw);

/** An odd number of quotes means the typed text is inside a quoted name, where a comma or semicolon is literal. */
const inQuote = (text: string): boolean => (text.match(/"/g)?.length ?? 0) % 2 === 1;

/**
 * One To, Cc or Bcc field as chips (edit-email-recipients D1). `value` and `onChange` keep the draft's comma-separated
 * text, so autosave, conflict checks and Send are unchanged. Typed text becomes a chip on Enter, comma, semicolon, Tab
 * or leaving the input; a pasted list becomes one chip per entry. An invalid entry stays as a marked chip. Two or more
 * typed characters list local suggestions, leaving out the addresses in this field and in `exclude` (the other fields).
 *
 * Cmd/Ctrl+Enter is left to the composer, whose Send first commits pending text through `commitRef`; a highlighted
 * suggestion wins over the typed text there too. A committed invalid entry is announced in a polite status line.
 *
 * Renders the label and the field as siblings, so the composer's row grid places them.
 */
export function RecipientField({
  id,
  label,
  name,
  value,
  onChange,
  readOnly = false,
  loading = false,
  placeholder,
  exclude = [],
  suggest = localSuggestions,
  autoFocus = false,
  names,
  onPickName,
  inputRef,
  commitRef,
  onPendingChange,
  resolveContact = resolveKnownContact,
}: {
  id: string;
  label: string;
  /** The input's form name (to, cc, bcc). */
  name?: string;
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  /** The field's addresses are still being read: it shows a loading state and accepts no edits. */
  loading?: boolean;
  placeholder?: string | undefined;
  /** The other fields' text or addresses, left out of the suggestions. */
  exclude?: readonly string[];
  suggest?: Suggest;
  autoFocus?: boolean;
  /** Lowercase address → display name known in this composer, for chips whose entry has no name. */
  names?: ReadonlyMap<string, string>;
  /** Called when a suggestion with a name is chosen. */
  onPickName?: (address: string, name: string) => void;
  inputRef?: Ref<HTMLInputElement> | undefined;
  /** Set to a function that turns the input's pending text into chips (the composer's Send calls it first). */
  commitRef?: MutableRefObject<(() => void) | null>;
  /** The input's text that is not a chip yet, on every change. */
  onPendingChange?: (text: string) => void;
  /** Exact local identity lookup for acquired and restored chips. */
  resolveContact?: (address: string) => Promise<EmailRecipientSuggestion | null>;
}): JSX.Element {
  const locked = readOnly || loading;
  const [draft, setDraft] = useState('');
  const [rows, setRows] = useState<EmailRecipientSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [composing, setComposing] = useState(false);
  // The polite status line: the invalid entries the last commit added, for a screen reader.
  const [notice, setNotice] = useState('');
  const [selectedContacts, setSelectedContacts] = useState<ReadonlyMap<string, { id: string; displayName: string }>>(
    () => new Map(),
  );
  const selectedContactsRef = useRef(selectedContacts);
  selectedContactsRef.current = selectedContacts;
  const attemptedContacts = useRef(new Set<string>());
  // Read by blur and keys in the same turn as the composition events, so a stale render cannot keep text uncommitted.
  const composingRef = useRef(false);
  const input = useRef<HTMLInputElement | null>(null);
  const pendingRef = useRef(onPendingChange);
  pendingRef.current = onPendingChange;
  const sequence = useRef(0);
  const suggestRef = useRef(suggest);
  suggestRef.current = suggest;

  const entries = useMemo(() => recipientEntries(value), [value]);
  useEffect(() => {
    let active = true;
    const valid = entries.filter((entry) => entry.valid).slice(0, MAX_CONTACT_LOOKUPS);
    for (const entry of valid) {
      const address = entry.address.toLowerCase();
      if (selectedContactsRef.current.has(address) || attemptedContacts.current.has(address)) continue;
      attemptedContacts.current.add(address);
      void Promise.resolve()
        .then(() => resolveContact(entry.address))
        .then(
          (row) => {
            if (!active || !row?.contactId || row.address.toLowerCase() !== address) return;
            setSelectedContacts((now) =>
              new Map(now).set(address, {
                id: row.contactId!,
                displayName: row.name ?? row.address,
              }),
            );
          },
          () => undefined,
        );
    }
    return () => {
      active = false;
    };
  }, [entries, resolveContact]);
  const used = useMemo(() => {
    const addresses = new Set<string>();
    for (const entry of [...entries, ...exclude.flatMap((text) => recipientEntries(text))]) {
      const address = entry.address.trim().toLowerCase();
      if (entry.valid && address.length <= ADDRESS_MAX) addresses.add(address);
    }
    return [...addresses];
  }, [entries, exclude]);
  const usedKey = used.join('\n');
  const shown = rows.filter((row) => !used.includes(row.address.toLowerCase()));
  const expanded = open && shown.length > 0;

  // Debounced read; an answer for an older query, or a failed read, never replaces the current list.
  useEffect(() => {
    const query = draft.trim();
    const ticket = ++sequence.current;
    setActive(-1);
    if (locked || composing || query.length < QUERY_MIN || query.length > QUERY_MAX) {
      setRows([]);
      return;
    }
    const timer = setTimeout(() => {
      // Through a promise, so a read that throws at once also leaves the field working.
      Promise.resolve(query)
        .then((text) => suggestRef.current(text, used.slice(0, EXCLUDE_MAX)))
        .then(
          (answer) => {
            if (sequence.current !== ticket) return;
            setRows(answer);
            // A late answer does not open the list under a field the user has left.
            if (document.activeElement === input.current) setOpen(true);
          },
          () => {
            if (sequence.current === ticket) setRows([]);
          },
        );
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // `used` is read through its key, so a new exclude array with the same addresses does not restart the read.
  }, [draft, composing, locked, usedKey]);
  useEffect(() => pendingRef.current?.(draft), [draft]);
  useEffect(
    () => () => {
      sequence.current += 1;
    },
    [],
  );

  // The highlighted suggestion stays in view, in the list and in a scrolling composer frame.
  useEffect(() => {
    if (expanded && active >= 0)
      document.getElementById(`${id}-suggestion-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded, active, id]);

  const add = (incoming: RecipientEntry[]): RecipientEntry[] => {
    const seen = new Set(entries.map(keyOf));
    const added = incoming.filter((entry) => {
      const key = keyOf(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (added.length) onChange(formatRecipients([...entries, ...added]));
    return added;
  };
  const commit = (text: string): void => {
    setDraft('');
    setRows([]);
    setOpen(false);
    const invalid = add(recipientEntries(text)).filter((entry) => !entry.valid);
    setNotice(invalid.length ? `Not an email address: ${invalid.map((entry) => entry.raw).join(', ')}` : '');
  };
  const choose = (row: EmailRecipientSuggestion, focus = true): void => {
    setDraft('');
    setRows([]);
    setOpen(false);
    setNotice('');
    add([{ raw: row.address, address: row.address, name: row.name, valid: true }]);
    if (row.contactId)
      setSelectedContacts((now) =>
        new Map(now).set(row.address.toLowerCase(), {
          id: row.contactId!,
          displayName: row.name ?? row.address,
        }),
      );
    if (row.name) onPickName?.(row.address, row.name);
    if (focus) input.current?.focus();
  };
  const remove = (index: number): void => {
    const removed = entries[index];
    if (removed?.valid)
      setSelectedContacts((now) => {
        const next = new Map(now);
        next.delete(removed.address.toLowerCase());
        attemptedContacts.current.delete(removed.address.toLowerCase());
        return next;
      });
    onChange(formatRecipients(entries.filter((_, at) => at !== index)));
    input.current?.focus();
  };
  // The highlighted suggestion, which Enter, Tab and the composer's commit choose over the typed text.
  const option = expanded && active >= 0 ? shown[active] : undefined;
  if (commitRef)
    commitRef.current = () => {
      if (locked || composingRef.current) return;
      // A typed partial address can be valid (ben@y.ex), so Send must not take it over the highlighted suggestion.
      if (option) choose(option, false);
      else if (draft.trim()) commit(draft);
    };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (locked || composingRef.current || event.nativeEvent.isComposing) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (!shown.length) return;
        event.preventDefault();
        setOpen(true);
        setActive((now) =>
          event.key === 'ArrowDown' ? (now + 1) % shown.length : now <= 0 ? shown.length - 1 : now - 1,
        );
        return;
      case 'Escape':
        if (!expanded) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        setActive(-1);
        return;
      case 'Enter':
        // Cmd/Ctrl+Enter is the composer's Send; it commits this text first.
        if (event.metaKey || event.ctrlKey) return;
        if (option) {
          event.preventDefault();
          choose(option);
        } else if (draft.trim()) {
          event.preventDefault();
          commit(draft);
        }
        return;
      case 'Tab':
        // Focus moves on; the text or the highlighted suggestion is kept.
        if (option) choose(option);
        else if (draft.trim()) commit(draft);
        return;
      case ',':
      case ';':
        if (inQuote(draft)) return;
        event.preventDefault();
        if (draft.trim()) commit(draft);
        return;
      case 'Backspace':
        if (draft === '' && entries.length) {
          event.preventDefault();
          remove(entries.length - 1);
        }
        return;
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>): void => {
    if (locked) return;
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!/[,;\n\r]/.test(pasted)) return;
    event.preventDefault();
    const target = event.currentTarget;
    const start = target.selectionStart ?? draft.length;
    const end = target.selectionEnd ?? draft.length;
    commit(draft.slice(0, start) + pasted + draft.slice(end));
  };

  const listId = `${id}-suggestions`;
  const optionId = (index: number): string => `${id}-suggestion-${index}`;
  return (
    <>
      <label className="mail-composer__label" htmlFor={id}>
        {label}
      </label>
      <div className="recipient-field" aria-busy={loading || undefined}>
        {entries.map((entry, index) => {
          const known = entry.valid ? (entry.name ?? names?.get(entry.address.toLowerCase()) ?? null) : null;
          const shownAs = entry.valid ? (known ?? entry.address) : entry.raw;
          const reasonId = `${id}-invalid-${index}`;
          return (
            <span
              key={`${keyOf(entry)}-${index}`}
              className={`recipient-field__chip${entry.valid ? '' : ' recipient-field__chip--invalid'}`}
              title={entry.valid ? entry.address : 'Not an email address'}
            >
              {entry.valid && selectedContacts.has(entry.address.toLowerCase()) ? (
                <ContactProfileHover
                  contacts={[selectedContacts.get(entry.address.toLowerCase())!]}
                  identity={entry.address}
                  className="recipient-field__chip-label"
                >
                  {shownAs}
                </ContactProfileHover>
              ) : (
                <span className="recipient-field__chip-label">{shownAs}</span>
              )}
              {entry.valid ? null : (
                <span id={reasonId} className="brief-visually-hidden">
                  Not an email address
                </span>
              )}
              <IconButton
                type="button"
                size="inline"
                className="recipient-field__remove"
                label={known ? `Remove ${known} (${entry.address})` : `Remove ${shownAs}`}
                aria-describedby={entry.valid ? undefined : reasonId}
                disabled={locked}
                onClick={() => remove(index)}
              >
                <Icon name="close" size={16} />
              </IconButton>
            </span>
          );
        })}
        <input
          id={id}
          name={name}
          ref={(node) => {
            input.current = node;
            if (typeof inputRef === 'function') inputRef(node);
            else if (inputRef) (inputRef as { current: HTMLInputElement | null }).current = node;
          }}
          className="recipient-field__input"
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          readOnly={locked}
          placeholder={loading ? 'Loading recipients…' : placeholder}
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onCompositionStart={() => {
            composingRef.current = true;
            setComposing(true);
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            setComposing(false);
          }}
          onBlur={() => {
            setOpen(false);
            // A composition still open at blur keeps its half word; the flag resets, as its end may never come.
            const composed = composingRef.current;
            composingRef.current = false;
            setComposing(false);
            if (!locked && !composed && draft.trim()) commit(draft);
          }}
        />
        {expanded ? (
          <ul
            id={listId}
            className="recipient-field__list"
            role="listbox"
            aria-label={`${label} suggestions`}
            // A press anywhere in the list (an option, its padding, the scrollbar) keeps focus in the input.
            onMouseDown={(event) => event.preventDefault()}
          >
            {shown.map((row, index) => (
              <li
                key={row.address}
                id={optionId(index)}
                className="recipient-field__option"
                role="option"
                aria-selected={index === active}
                onClick={() => choose(row)}
              >
                {row.name ? (
                  <>
                    <span className="recipient-field__option-name">{row.name}</span>
                    <span className="recipient-field__option-address"> · {row.address}</span>
                  </>
                ) : (
                  <span className="recipient-field__option-name">{row.address}</span>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        <span className="brief-visually-hidden" role="status" aria-live="polite">
          {notice}
        </span>
      </div>
    </>
  );
}
