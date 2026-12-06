import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { brief } from '../../lib/brief';
import { useConnectorStatusChanged } from '../../lib/useConnectorStatusChanged';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged';
import { ChatMuteClock } from '../../lib/chatMuteClock';
import { INBOX_FEED_SOURCES, type InboxSource, type InspectionSummary } from '../../../../shared/web/sourceInspection';
import type {
  AttentionConversationMembersPage,
  AttentionConversationPage,
  AttentionConversationRow,
  AttentionLevel,
} from '../../../../shared/web/attention';
import type { InboxConversationRef } from '../../../../shared/web/inboxConversations';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { AttentionSetting } from './AttentionSetting';
import { Button } from '../ui/button';
import './attention-conversations.css';

interface Account {
  source: InboxSource;
  id: string;
  label: string;
}
const PAGE_SIZE = 50;
const keyOf = (ref: InboxConversationRef): string =>
  `${ref.source}\u0000${ref.accountId}\u0000${ref.identity.kind}\u0000${ref.identity.id}`;

function catalogAccounts(
  states: Awaited<ReturnType<ReturnType<typeof brief>['listConnectorStatus']>>,
  summaries: InspectionSummary[],
): Account[] {
  return INBOX_FEED_SOURCES.flatMap((source) => {
    const state = states.find((entry) => entry.id === source);
    const fromSummaries: Account[] = summaries
      .filter((summary) => summary.source === source && summary.accountId && summary.phase !== 'cleanup-pending')
      .map((summary) => ({ source, id: summary.accountId!, label: summary.label || summary.accountId! }));
    const fromStatus = (state?.accounts ?? [])
      .filter((account) => account.id && account.state !== 'cleanup-pending' && account.state !== 'available')
      .map((account) => ({ source, id: account.id, label: account.label || account.key || account.id }));
    return [
      ...fromSummaries,
      ...fromStatus.filter((account) => !fromSummaries.some((known) => known.id === account.id)),
    ];
  });
}

function originLabel(row: AttentionConversationRow): string {
  const origin = row.attention.origin;
  if (origin === 'explicit') return 'Set in Brief';
  if (origin === 'source-mute') return 'Muted in source';
  if (origin === 'source-star') return 'Starred in source';
  if (origin === 'local-star') return 'Starred in Brief';
  return 'No conversation rule; message and Contact rules still apply';
}

function Members({ row }: { row: AttentionConversationRow }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<AttentionConversationMembersPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const requestEpoch = useRef(0);
  useEffect(() => {
    if (!open) return;
    const epoch = ++requestEpoch.current;
    let active = true;
    setLoading(true);
    void brief()
      .listAttentionConversationMembers({ conversation: row.conversation, limit: PAGE_SIZE })
      .then(
        (next) => {
          if (!active || requestEpoch.current !== epoch) return;
          setPage(next);
          setError('');
        },
        (cause: unknown) => {
          if (active && requestEpoch.current === epoch)
            setError(cause instanceof Error ? cause.message : 'Members are unavailable.');
        },
      )
      .finally(() => {
        if (active && requestEpoch.current === epoch) setLoading(false);
      });
    return () => {
      active = false;
      ++requestEpoch.current;
    };
  }, [open, revision, row.conversation]);
  const more = async (): Promise<void> => {
    if (!page?.nextCursor || loading) return;
    const epoch = requestEpoch.current;
    setLoading(true);
    setError('');
    try {
      const next = await brief().listAttentionConversationMembers({
        conversation: row.conversation,
        limit: PAGE_SIZE,
        cursor: page.nextCursor,
      });
      if (requestEpoch.current === epoch)
        setPage(next.generation === page.generation ? { ...next, rows: [...page.rows, ...next.rows] } : next);
    } catch (cause) {
      if (requestEpoch.current === epoch) setError(cause instanceof Error ? cause.message : 'Members are unavailable.');
    } finally {
      if (requestEpoch.current === epoch) setLoading(false);
    }
  };
  return (
    <div className="brief-attention-conversations__members">
      <Button variant="ghost" size="compact" onClick={() => setOpen((value) => !value)}>
        {open ? 'Hide members' : 'View members'}
      </Button>
      {open ? (
        <div className="brief-attention-conversations__roster">
          <p className="brief-attention__description">
            {page?.complete ? 'Source roster' : 'Known participants; full roster unavailable'}
            {row.memberCount !== null ? ` · ${row.memberCount.toLocaleString()} reported` : ''}
          </p>
          {loading && !page ? <p role="status">Loading members…</p> : null}
          {error ? (
            <p role="alert">
              Could not load members: {error}{' '}
              <Button variant="ghost" size="compact" onClick={() => setRevision((value) => value + 1)}>
                Retry
              </Button>
            </p>
          ) : null}
          {page?.rows.length ? (
            <ul>
              {page.rows.map((member) => (
                <li key={member.id}>{member.label}</li>
              ))}
            </ul>
          ) : page && !error ? (
            <p>No members acquired.</p>
          ) : null}
          {page?.nextCursor ? (
            <Button variant="ghost" size="compact" disabled={loading} onClick={() => void more()}>
              Show more members
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ConversationRow({ row, reload }: { row: AttentionConversationRow; reload: () => void }): JSX.Element {
  const save = async (level: AttentionLevel | null): Promise<void> => {
    await brief().setConversationAttention({ conversation: row.conversation, level });
    reload();
  };
  return (
    <li className="brief-attention__row brief-attention-conversations__row">
      <div className="brief-attention__row-head">
        <div>
          <h3>{row.label}</h3>
          <p className="brief-attention__description">
            {CONTENT_SOURCE_LABELS[row.conversation.source]} ·{' '}
            {row.origin === 'catalog' ? 'Source catalog' : 'Held messages'}
            {row.messageCount ? ` · ${row.messageCount.toLocaleString()} held messages` : ' · No held messages'}
          </p>
          {row.incomplete ? <p className="brief-attention__description">Source facts incomplete</p> : null}
          <Members row={row} />
        </div>
        <AttentionSetting
          label={`${row.label} needs your attention`}
          value={row.attention.level ?? 'priorities'}
          provenance={originLabel(row)}
          explicit={row.attention.origin === 'explicit'}
          onSave={save}
          onReset={() => save(null)}
        />
      </div>
    </li>
  );
}

/** One source and account at a time; every catalog and roster request stays bounded at 50. */
export function AttentionConversationRules(): JSX.Element {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [accountError, setAccountError] = useState('');
  const [accountRevision, setAccountRevision] = useState(0);
  const [selected, setSelected] = useState('');
  const [page, setPage] = useState<AttentionConversationPage | null>(null);
  const [pageError, setPageError] = useState('');
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const requestEpoch = useRef(0);
  const readLane = useRef<'foreground' | 'background'>('foreground');
  const reload = useCallback((lane: 'foreground' | 'background' = 'foreground') => {
    readLane.current = lane;
    setRevision((value) => value + 1);
  }, []);
  useConnectorStatusChanged(useCallback(() => setAccountRevision((value) => value + 1), []));
  useEffect(() => {
    let active = true;
    const lane = accounts ? 'background' : 'foreground';
    void Promise.all([brief(lane).listConnectorStatus(), brief(lane).inspectionSummaries()]).then(
      ([states, summaries]) => {
        if (!active) return;
        setAccounts(catalogAccounts(states, summaries));
        setAccountError('');
      },
      (cause: unknown) => {
        if (active) setAccountError(cause instanceof Error ? cause.message : 'Accounts are unavailable.');
      },
    );
    return () => {
      active = false;
    };
  }, [accountRevision]);
  const choice = useMemo(() => {
    if (!accounts?.length) return null;
    return accounts.find((account) => `${account.source}\u0000${account.id}` === selected) ?? accounts[0]!;
  }, [accounts, selected]);
  const nextChangeAt =
    page?.rows.reduce<number | null>((earliest, row) => {
      const at = row.attention.nextChangeAt;
      return at !== null && (earliest === null || at < earliest) ? at : earliest;
    }, null) ?? null;
  useEffect(() => {
    if (!choice) return;
    const clock = new ChatMuteClock(
      (now) => (nextChangeAt !== null && nextChangeAt > now ? nextChangeAt : null),
      () => reload('background'),
    );
    clock.schedule();
    const resume = (): void => {
      if (!document.hidden) clock.resume();
    };
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      clock.stop();
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [choice?.source, choice?.id, nextChangeAt, reload]);
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (change.accountId === choice?.id) reload('background');
      },
      [choice?.id, reload],
    ),
  );
  useEffect(
    () =>
      brief().onInboxLocalChanged?.((change) => {
        if (change.kind === 'attention-conversation' && choice && change.accountIds.includes(choice.id))
          reload('background');
      }),
    [choice?.id, reload],
  );
  const sources = useMemo(
    () => INBOX_FEED_SOURCES.filter((source) => accounts?.some((account) => account.source === source)),
    [accounts],
  );
  const scopedAccounts = accounts?.filter((account) => account.source === choice?.source) ?? [];
  useEffect(() => {
    if (!choice) {
      ++requestEpoch.current;
      setPage(null);
      return;
    }
    const epoch = ++requestEpoch.current;
    let active = true;
    setPage(null);
    setLoading(true);
    setPageError('');
    void brief(readLane.current === 'background' && page ? 'background' : 'foreground')
      .listAttentionConversations({ source: choice.source, accountId: choice.id, limit: PAGE_SIZE })
      .then(
        (next) => {
          if (active && requestEpoch.current === epoch) setPage(next);
        },
        (cause: unknown) => {
          if (active && requestEpoch.current === epoch)
            setPageError(cause instanceof Error ? cause.message : 'Conversations are unavailable.');
        },
      )
      .finally(() => {
        if (active && requestEpoch.current === epoch) setLoading(false);
      });
    return () => {
      active = false;
      ++requestEpoch.current;
    };
  }, [choice?.source, choice?.id, revision]);
  const more = async (): Promise<void> => {
    if (!choice || !page?.nextCursor || loading) return;
    const epoch = requestEpoch.current;
    setLoading(true);
    setPageError('');
    try {
      const next = await brief().listAttentionConversations({
        source: choice.source,
        accountId: choice.id,
        limit: PAGE_SIZE,
        cursor: page.nextCursor,
      });
      if (requestEpoch.current === epoch)
        setPage(next.generation === page.generation ? { ...next, rows: [...page.rows, ...next.rows] } : next);
    } catch (cause) {
      if (requestEpoch.current === epoch)
        setPageError(cause instanceof Error ? cause.message : 'Conversations are unavailable.');
    } finally {
      if (requestEpoch.current === epoch) setLoading(false);
    }
  };
  return (
    <section className="brief-attention-conversations" aria-label="Conversation attention rules">
      <p className="brief-cm-hint">
        Choose a source and account to set rules for its conversations. Source stars and mutes are read only.
      </p>
      {accountError ? (
        <p role="alert">
          Could not load accounts: {accountError}{' '}
          <Button variant="ghost" size="compact" onClick={() => setAccountRevision((value) => value + 1)}>
            Retry
          </Button>
        </p>
      ) : null}
      {!accounts && !accountError ? <p role="status">Loading accounts…</p> : null}
      {accounts && !accounts.length ? <p className="brief-attention__empty">No Inbox accounts are available.</p> : null}
      {choice ? (
        <>
          <div className="brief-attention-conversations__pickers">
            <label>
              Source
              <select
                aria-label="Source"
                value={choice.source}
                onChange={(event) => {
                  const next = accounts?.find((account) => account.source === event.target.value);
                  if (next) {
                    readLane.current = 'foreground';
                    setSelected(`${next.source}\u0000${next.id}`);
                  }
                }}
              >
                {sources.map((source) => (
                  <option key={source} value={source}>
                    {CONTENT_SOURCE_LABELS[source]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Account
              <select
                aria-label="Account"
                value={choice.id}
                onChange={(event) => {
                  readLane.current = 'foreground';
                  setSelected(`${choice.source}\u0000${event.target.value}`);
                }}
              >
                {scopedAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {pageError ? (
            <p role="alert">
              Could not load conversations: {pageError}{' '}
              <Button variant="ghost" size="compact" onClick={() => reload()}>
                Retry
              </Button>
            </p>
          ) : null}
          {loading && !page ? <p role="status">Loading conversations…</p> : null}
          {page?.incomplete ? <p className="brief-attention__description">Some source facts are incomplete.</p> : null}
          {page && !page.rows.length && !pageError ? (
            <p className="brief-attention__empty">No conversations are available for this account.</p>
          ) : null}
          {page?.rows.length ? (
            <ul className="brief-attention-conversations__list">
              {page.rows.map((row) => (
                <ConversationRow key={keyOf(row.conversation)} row={row} reload={reload} />
              ))}
            </ul>
          ) : null}
          {page?.nextCursor ? (
            <Button variant="ghost" size="compact" disabled={loading} onClick={() => void more()}>
              Show more conversations
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
