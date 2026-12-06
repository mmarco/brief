import { Button } from '../ui/button';
import { useEffect, useRef, useState } from 'react';
import type { SourceConversation } from '../../../../shared/web/chat';
import { brief } from '../../lib/brief.js';

export function WhatsappGroupSelector({
  accountId,
  busy,
  onChoose,
}: {
  accountId: string;
  busy: boolean;
  onChoose: (groupJid: string) => void;
}): JSX.Element {
  const [rows, setRows] = useState<SourceConversation[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const load = async (after: string | null, current: number): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const page = await brief().chatConversations({
        scope: { sources: ['whatsapp'], accountIds: [accountId] },
        kinds: ['group'],
        order: 'alphabetical',
        limit: 50,
        ...(after ? { cursor: after } : {}),
      });
      if (generation.current !== current) return;
      const valid = page.items.filter(
        (row) =>
          row.source === 'whatsapp' &&
          row.accountId === accountId &&
          row.kind === 'group' &&
          !row.unavailable &&
          row.enabled &&
          /^\d+@g\.us$/.test(row.nativeConversationId),
      );
      setRows((previous) =>
        after
          ? [
              ...previous,
              ...valid.filter(
                (row) => !previous.some((held) => held.nativeConversationId === row.nativeConversationId),
              ),
            ]
          : valid,
      );
      setCursor(page.nextCursor);
    } catch {
      if (generation.current === current) setError('Local group list is unavailable. Check the account and retry.');
    } finally {
      if (generation.current === current) setLoading(false);
    }
  };
  useEffect(() => {
    const current = ++generation.current;
    setRows([]);
    setSelected('');
    void load(null, current);
    return () => {
      generation.current++;
    };
  }, [accountId]);
  return (
    <div className="chat-whatsapp-group-select">
      <label>
        Existing group
        <select
          aria-label="Existing WhatsApp group"
          value={selected}
          disabled={busy || loading || !rows.length}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">Choose a held group</option>
          {rows.map((row) => (
            <option key={row.nativeConversationId} value={row.nativeConversationId}>
              {row.label && row.label !== row.nativeConversationId
                ? `${row.label} · ${row.nativeConversationId}`
                : row.nativeConversationId}
            </option>
          ))}
        </select>
      </label>
      <Button
        type="button"
        disabled={busy || loading || !rows.some((row) => row.nativeConversationId === selected)}
        onClick={() => onChoose(selected)}
      >
        Use selected group
      </Button>
      {cursor && (
        <Button type="button" disabled={busy || loading} onClick={() => void load(cursor, generation.current)}>
          More groups
        </Button>
      )}
      {!loading && !rows.length && !error && (
        <p>No held groups are available for this account. Check delivery or keep the uncertain result.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
