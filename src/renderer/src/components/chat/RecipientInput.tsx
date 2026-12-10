import { brief } from '../../lib/brief.js';
import { useEffect, useId, useRef, useState } from 'react';
import type { ChatRecipient, ChatSource } from '../../../../shared/web/chat';
import { createSingleFlight, type SingleFlight } from '../../lib/singleFlight';
import { PartyName } from '../content-detail/DetailParts';
import { ContactProfileHover } from '../ContactProfileHover';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/button';
export function RecipientInput({
  source,
  accountId,
  recipients,
  onChange,
  disabled = false,
  placeholder = 'Name, address or handle',
}: {
  source: ChatSource;
  accountId: string;
  recipients: ChatRecipient[];
  onChange: (recipients: ChatRecipient[]) => void;
  disabled?: boolean;
  placeholder?: string | undefined;
}): JSX.Element {
  const id = useId(),
    input = useRef<HTMLInputElement>(null),
    [query, setQuery] = useState(''),
    [rows, setRows] = useState<ChatRecipient[]>([]),
    [index, setIndex] = useState(-1),
    [open, setOpen] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [composing, setComposing] = useState(false);
  const key = JSON.stringify([source, accountId, query.trim(), recipients.map((r) => r.nativeId)]),
    current = useRef(key),
    mounted = useRef(true),
    flight = useRef<SingleFlight | null>(null);
  current.current = key;
  flight.current ??= createSingleFlight<ChatRecipient[]>(
    (raw) => {
      const [s, account, q, excluded] = JSON.parse(raw) as [ChatSource, string, string, string[]];
      return brief().chatRecipients(s, account, q, excluded);
    },
    (raw, result) => {
      if (mounted.current && current.current === raw) {
        setRows(result);
        setIndex(-1);
        setError('');
        setLoading(false);
      }
    },
    (raw) => {
      if (mounted.current && current.current === raw) {
        setRows([]);
        setError('Recipient suggestions unavailable. Try again.');
        setLoading(false);
      }
    },
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flight.current?.cancel();
    };
  }, []);
  useEffect(() => {
    setRows([]);
    setIndex(-1);
    setError('');
    flight.current!.cancel();
    if (disabled || composing || !query.trim() || !accountId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => flight.current!.request(key), 150);
    return () => clearTimeout(timer);
  }, [key, disabled, composing]);
  const add = (row: ChatRecipient): void => {
    if (
      disabled ||
      row.source !== source ||
      row.accountId !== accountId ||
      recipients.some((r) => r.nativeId === row.nativeId)
    )
      return;
    onChange([...recipients, row]);
    setQuery('');
    setRows([]);
    setOpen(false);
    input.current?.focus();
  };
  return (
    <div
      className="chat-recipient-field"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <label htmlFor={`${id}-input`}>To</label>
      <div className="chat-recipient-chips">
        {recipients.map((recipient) => (
          <span className="chat-recipient-chip" key={recipient.nativeId}>
            {recipient.contactId ? (
              <ContactProfileHover
                contacts={[{ id: recipient.contactId, displayName: recipient.label }]}
                identity={recipient.nativeId}
              >
                {recipient.label}
              </ContactProfileHover>
            ) : (
              <PartyName text={recipient.label} contact={null} />
            )}
            <IconButton
              type="button"
              size="inline"
              className="chat-recipient-remove"
              disabled={disabled}
              label={`Remove ${recipient.label}`}
              onClick={() => {
                onChange(recipients.filter((r) => r.nativeId !== recipient.nativeId));
                input.current?.focus();
              }}
            >
              <Icon name="close" size={16} />
            </IconButton>
          </span>
        ))}
        <input
          id={`${id}-input`}
          ref={input}
          role="combobox"
          type="text"
          autoComplete="off"
          placeholder={placeholder}
          aria-label="Add recipients"
          aria-autocomplete="list"
          aria-expanded={open && !!query.trim()}
          aria-controls={`${id}-list`}
          aria-activedescendant={index >= 0 && rows[index] ? `${id}-option-${index}` : undefined}
          value={query}
          disabled={disabled}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onCompositionStart={() => {
            setComposing(true);
            flight.current!.cancel();
          }}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(event) => {
            if (composing || event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              setIndex(-1);
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
              if (rows.length)
                setIndex((i) => (event.key === 'ArrowDown' ? (i + 1) % rows.length : i <= 0 ? rows.length - 1 : i - 1));
            } else if (event.key === 'Enter' && open) {
              event.preventDefault();
              if (index >= 0 && rows[index]) add(rows[index]!);
            } else if (event.key === 'Backspace' && !query && recipients.length) onChange(recipients.slice(0, -1));
          }}
        />
      </div>
      {open && query.trim() && (
        <div className="chat-recipient-results">
          <ul id={`${id}-list`} role="listbox" aria-label="Known recipients">
            {rows.map((row, i) => (
              <li
                key={row.nativeId}
                id={`${id}-option-${i}`}
                role="option"
                aria-selected={index === i}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => add(row)}
              >
                <strong>{row.label}</strong>
                <span>{row.nativeId}</span>
              </li>
            ))}
          </ul>
          <p role="status">
            {loading
              ? 'Looking up known recipients…'
              : error || (rows.length ? '' : 'No known recipients match. Import this account’s conversations first.')}
          </p>
        </div>
      )}
    </div>
  );
}
