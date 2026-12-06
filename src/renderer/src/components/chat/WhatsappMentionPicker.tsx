import { useEffect, useState } from 'react';
import type { ChatRecipient } from '../../../../shared/web/chat';
import { brief } from '../../lib/brief.js';

export function WhatsappMentionPicker({
  accountId,
  onChoose,
  onClose,
}: {
  accountId: string;
  onChoose: (recipient: ChatRecipient) => void;
  onClose: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ChatRecipient[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setRows([]);
    setError('');
    if (!query.trim())
      return () => {
        current = false;
      };
    const timer = setTimeout(() => {
      void brief()
        .chatRecipients('whatsapp', accountId, query.trim(), [])
        .then((next) => {
          if (current)
            setRows(
              next.filter(
                (row) =>
                  row.source === 'whatsapp' &&
                  row.accountId === accountId &&
                  /^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid)$/.test(row.nativeId),
              ),
            );
        })
        .catch(() => {
          if (current) setError('Local suggestions are unavailable.');
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [accountId, query]);
  return (
    <div className="chat-whatsapp-mentions">
      <label>
        Find a person
        <input
          autoFocus
          aria-label="Find a person to mention"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClose();
          }}
        />
      </label>
      {query.trim() && (
        <ul aria-label="Local WhatsApp mention suggestions">
          {rows.map((row) => (
            <li key={row.nativeId}>
              <button type="button" onClick={() => onChoose(row)}>
                {row.label}
              </button>
              <span>{row.nativeId}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
      <p>Choose a person from this account. Typing @name alone stays plain text.</p>
      <button type="button" onClick={onClose}>
        Close mention search
      </button>
    </div>
  );
}
