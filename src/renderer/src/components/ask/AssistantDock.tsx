import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { kindInMode } from '../../../../shared/web/accountMode';
import { useAccountModeView } from '../../lib/accountMode';
import type { ChatSummary } from '../../../../shared/web/types';
import type { AssistantDraft, AssistantSearchRequest } from '../../lib/assistantDraft';
import { brief } from '../../lib/brief';
import { useAskSession } from '../../lib/useAskSession';
import { formatListDate } from '../../lib/listDate';
import { Icon } from '../ui/Icon';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { useInlineMention } from '../InlineMention';
import { CHATS_COPY } from '../ChatsColumn';
import { AskTurns } from './AskTurns';
import { AssistantDockResizer } from './AssistantDockResizer';
import { citationMapsByAnswer } from './citationMaps';
import { CitationPreviewProvider } from './CitationPreview';
import { ToolActivityChoicesProvider } from './AnswerPresentation';
import { dockCitationHref } from '../../lib/askCitationInbox';

type ContextItem = { id: string; accountId: string | null; title: string; source: string; unavailable?: boolean };
const sourceName = (source: string) => {
  if (['gmail', 'apple-mail', 'outlook-mail'].includes(source)) return 'Email';
  if (source.includes('calendar')) return 'Meeting';
  if (['obsidian', 'apple-notes'].includes(source)) return 'Note';
  return source;
};

function contextIcon(source: string): string {
  switch (sourceName(source)) {
    case 'Meeting':
      return 'event';
    case 'Email':
      return 'mail';
    default:
      return 'description';
  }
}
async function recentContext(accounts: ReturnType<typeof useAccountModeView>): Promise<ContextItem[]> {
  const summaries = await brief().inspectionSummaries();
  const eligible = new Set(
    accounts.kinds.filter(({ kind }) => kindInMode(kind, accounts.mode)).map(({ accountId }) => accountId),
  );
  const available = summaries.filter(
    (s) =>
      s.accountId &&
      s.count &&
      (accounts.mode === 'all' || eligible.has(s.accountId)) &&
      ['Email', 'Meeting', 'Note'].includes(sourceName(s.source)),
  );
  const pages = await Promise.all(
    available.map((s) => brief().listInspectedContent({ source: s.source, accountId: s.accountId!, limit: 1 })),
  );
  const rows = pages.flatMap((page) => page.rows).sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  return ['Email', 'Meeting', 'Note'].flatMap((type) => {
    const row = rows.find((r) => sourceName(r.source) === type);
    return row ? [{ id: row.id, accountId: row.accountId, title: row.title || row.preview, source: row.source }] : [];
  });
}

function historyTime(timestamp: number): string {
  const now = Date.now();
  const date = formatListDate(timestamp, false, now);
  return date === 'Yesterday'
    ? date + ' · ' + new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(timestamp)
    : date;
}

function ContextPicker({ items, add }: { items: ContextItem[]; add: (item: ContextItem) => void }) {
  const accounts = useAccountModeView();
  const [epoch, invalidate] = useState(0);
  useEffect(() => brief().onSourceEvidencePurged(() => invalidate((n) => n + 1)), []);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ContextItem[]>([]);
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    setResults([]);
    setStatus('Searching…');
    const timer = window.setTimeout(
      async () => {
        try {
          const term = query.trim();
          const rows: ContextItem[] = term
            ? ((await brief().search(term, { perGroupLimit: 20 })).sourceHits ?? []).map((hit) => ({
                id: hit.recordId,
                accountId: hit.accountId,
                title: hit.title ?? hit.snippet,
                source: hit.source,
              }))
            : await recentContext(accounts);
          if (active) {
            setResults(rows);
            setStatus(rows.length ? '' : 'No matching records');
          }
        } catch {
          if (active) setStatus('Could not load records. Try another search.');
        }
      },
      query ? 160 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, query, accounts, epoch]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Add context" disabled={items.length >= 20}>
          <Icon name="add" size={18} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={9}
        alignOffset={4}
        align="start"
        aria-label="Choose context"
        className="assistant-context-menu"
      >
        <label className="assistant-context-search">
          <Icon name="search" size={16} />
          <input
            aria-label="Search Brief for context"
            placeholder="Search Brief for context…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {status && <small role="status">{status}</small>}
        {results.map((row) => (
          <button
            key={row.id}
            type="button"
            disabled={items.some((i) => i.id === row.id)}
            onClick={() => {
              add(row);
              setOpen(false);
              setQuery('');
            }}
          >
            <Icon name={contextIcon(row.source)} size={16} />
            <span>{row.title}</span>
            <small>{sourceName(row.source)}</small>
            <Icon name="add" size={18} />
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function AssistantDock({
  open,
  onClose,
  draftRequest,
  searchRequest,
  screenSource,
}: {
  open: boolean;
  onClose: () => void;
  draftRequest: AssistantDraft | null;
  searchRequest: AssistantSearchRequest | null;
  screenSource: string | null;
}) {
  const { pathname } = useLocation();
  const [history, setHistory] = useState(false);
  const [query, setQuery] = useState('');
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [pageCount, setPageCount] = useState(1);
  const [more, setMore] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const promotedSlots = useRef(new Map<string, string>());
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  const [chatId, setChatId] = useState<string>();
  const [blank, setBlank] = useState(0);
  const nextBlank = useRef(0);
  const [privateDrafts, setPrivateDrafts] = useState<Record<number, string>>({});
  const rememberDraft = () => {
    if (!chatId && session.question.trim()) setPrivateDrafts((current) => ({ ...current, [blank]: session.question }));
  };
  const chooseInitial = useRef(true);
  const historySearch = useRef<HTMLInputElement>(null);
  const question = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const [attached, setAttached] = useState<Record<string, ContextItem[]>>({});
  useEffect(
    () =>
      brief().onSourceEvidencePurged(({ recordIds, accountIds }) => {
        setAttached((current) =>
          Object.fromEntries(
            Object.entries(current).map(([id, rows]) => [
              id,
              rows.map((row) =>
                recordIds.includes(row.id) || (row.accountId && accountIds.includes(row.accountId))
                  ? { ...row, title: 'Unavailable ' + sourceName(row.source).toLowerCase(), unavailable: true }
                  : row,
              ),
            ]),
          ),
        );
      }),
    [],
  );
  const key = chatId ?? 'new-' + blank;
  const items = attached[key] ?? [];
  const session = useAskSession({
    chatId,
    suspended: !open && (pathname === '/ask' || pathname.startsWith('/ask/')),
    windowScoped: true,
    slot: 'assistant-dock:' + (promotedSlots.current.get(key) ?? key),
    contextRecordIds: items.filter((i) => !i.unavailable).map((i) => i.id),
    onCreated: (id) => {
      promotedSlots.current.set(id, key);
      setAttached((current) => ({ ...current, [id]: current[key] ?? [] }));
      setChatId(id);
      setPrivateDrafts((current) => {
        const next = { ...current };
        delete next[blank];
        return next;
      });
    },
  });
  const composing = useRef(false);
  const searchDraft = useRef<Extract<AssistantSearchRequest, { chatId: null }> | null>(null);
  useEffect(() => {
    if (!searchRequest) return;
    chooseInitial.current = false;
    rememberDraft();
    following.current = true;
    setHistory(false);
    if (searchRequest.chatId === null) {
      searchDraft.current = searchRequest;
      setBlank(++nextBlank.current);
      setChatId(undefined);
    } else {
      setChatId(searchRequest.chatId);
    }
    question.current?.focus();
  }, [searchRequest]);
  useEffect(() => {
    const draft = searchDraft.current;
    if (!draft || chatId || blank !== nextBlank.current) return;
    searchDraft.current = null;
    session.setQuestion(draft.question, draft.contact);
  }, [blank, chatId, session.setQuestion]);
  // The Contact chip sits in the question where @ was typed, not in the context row (inline-contact-mention-pill).
  const mention = useInlineMention({
    field: question,
    value: session.question,
    contact: session.draftContact,
    isComposing: () => composing.current,
    onChange: (next, selected) => session.setQuestion(next, selected),
  });
  const mentions = mention.picker;
  const pending = useRef<{ draft: AssistantDraft; slot: number } | null>(null);
  useEffect(() => {
    if (!draftRequest) return;
    chooseInitial.current = false;
    rememberDraft();
    const slot = ++nextBlank.current;
    pending.current = { draft: draftRequest, slot };
    setHistory(false);
    setChatId(undefined);
    setBlank(slot);
  }, [draftRequest]);
  useEffect(() => {
    if (!pending.current || chatId || pending.current.slot !== blank) return;
    const request = pending.current.draft;
    pending.current = null;
    setAttached((previous) => ({
      ...previous,
      [key]: [{ id: request.id, accountId: request.accountId, title: request.title, source: request.source }],
    }));
    session.setQuestion(request.question);
  }, [blank, chatId, key, session.setQuestion]);
  const citations = useMemo(
    // A dock citation opens the cited record beside the dock, never the Assistant page (dockCitationHref).
    () =>
      citationMapsByAnswer(
        session.chat?.messages ?? [],
        session.chat?.items ?? [],
        dockCitationHref,
        session.chat?.files,
      ),
    [session.chat],
  );
  useEffect(() => brief().onChatsChanged(() => refresh((n) => n + 1)), []);
  useEffect(() => {
    if (!open) return;
    let active = true;
    async function load() {
      setLoading(true);
      let cursor: string | null = null;
      const saved: ChatSummary[] = [];
      const term = history ? query.trim().toLowerCase() : '';
      const maxRows = history ? pageCount * 50 : 50;
      try {
        do {
          const page = await brief().listChats({ cursor });
          if (!active) return;
          saved.push(...page.rows.filter((c) => !term || (c.openingQuestion ?? c.title).toLowerCase().includes(term)));
          cursor = page.nextCursor;
        } while (cursor && saved.length < maxRows);
        setChats(saved.slice(0, maxRows));
        setMore(saved.length > maxRows || cursor !== null);
        setLoadError(false);
        if (chooseInitial.current) {
          chooseInitial.current = false;
          setChatId(saved[0]?.id);
        }
      } catch {
        if (active) setLoadError(true);
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => void load(), history && query ? 120 : 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, history, revision, query, pageCount]);
  useEffect(() => {
    if (open) (history ? historySearch.current : question.current)?.focus();
  }, [history, open, blank]);
  const lastMessage = session.chat?.messages.at(-1);
  const following = useRef(true);
  useEffect(() => {
    const node = transcript.current;
    if (node && open && !history && following.current) node.scrollTop = node.scrollHeight;
  }, [lastMessage?.id, lastMessage?.content, open, history]);
  const suggestions =
    screenSource !== null && sourceName(screenSource) === 'Meeting'
      ? ['What decisions came out of this meeting?', 'Which follow-ups are mine?']
      : pathname.startsWith('/inbox')
        ? ['Which threads are waiting on me?', 'What needs a reply today?']
        : [];
  return (
    <aside
      id="assistant-dock"
      className="assistant-dock"
      aria-label="Assistant"
      hidden={!open}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <AssistantDockResizer />
      <div className="assistant-dock-tools">
        <button type="button" onClick={() => setHistory(!history)}>
          <Icon name={history ? 'arrow_back' : 'history'} size={16} />
          {history ? 'Back' : 'History'}
        </button>
        <button
          type="button"
          onClick={() => {
            chooseInitial.current = false;
            setChatId(undefined);
            rememberDraft();
            setBlank(++nextBlank.current);
            setHistory(false);
          }}
        >
          <Icon name="edit_square" size={16} />
          New chat
        </button>
      </div>
      <div className="assistant-history" hidden={!history}>
        <label className="assistant-history-search">
          <Icon name="search" size={16} />
          <input
            ref={historySearch}
            aria-label="Search chats"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPageCount(1);
            }}
            placeholder="Search chats…"
          />
        </label>
        {loadError ? (
          <button onClick={() => refresh((n) => n + 1)}>Could not load chats. Retry</button>
        ) : loading ? (
          <small>Loading chats…</small>
        ) : null}
        {Object.entries(privateDrafts)
          .filter(([, title]) => title.toLowerCase().includes(query.trim().toLowerCase()))
          .map(([slot, title]) => (
            <button
              type="button"
              key={'draft-' + slot}
              onClick={() => {
                rememberDraft();
                chooseInitial.current = false;
                setChatId(undefined);
                setBlank(Number(slot));
                setHistory(false);
              }}
            >
              <strong>{title}</strong>
              <small>Draft</small>
            </button>
          ))}
        {chats.map((c) => (
          <div className="assistant-history-row" key={c.id}>
            <button
              type="button"
              onClick={() => {
                chooseInitial.current = false;
                rememberDraft();
                setChatId(c.id);
                setHistory(false);
                following.current = true;
              }}
            >
              <strong>{c.openingQuestion ?? c.title}</strong>
              <time>{historyTime(c.lastActiveAt)}</time>
            </button>
            <button
              type="button"
              className="assistant-history-delete"
              aria-label={'Delete ' + (c.openingQuestion ?? c.title)}
              onClick={() => {
                if (!window.confirm(CHATS_COPY.confirmDelete)) return;
                void brief()
                  .deleteChat(c.id)
                  .then(() => {
                    if (chatId === c.id) {
                      setChatId(undefined);
                      setBlank(++nextBlank.current);
                    }
                    setDeleteError('');
                    refresh((n) => n + 1);
                  })
                  .catch(() => setDeleteError(CHATS_COPY.deleteFailed));
              }}
            >
              <Icon name="delete" size={14} />
            </button>
          </div>
        ))}
        {more && (
          <button type="button" disabled={loading} onClick={() => setPageCount((n) => n + 1)}>
            More chats
          </button>
        )}
        {deleteError && <p role="alert">{deleteError}</p>}
        {!loading &&
          !loadError &&
          !Object.values(privateDrafts).some((title) => title.toLowerCase().includes(query.trim().toLowerCase())) &&
          !chats.some((c) => (c.openingQuestion ?? c.title).toLowerCase().includes(query.trim().toLowerCase())) && (
            <small>{query ? 'No matching chats' : 'No saved questions yet.'}</small>
          )}
      </div>
      <div className="assistant-dialog" hidden={history}>
        {/* The Assistant page's citation owners (D1): one hover card for the dock, and Tool activity choices that
            outlive a moving head. `brief-ask` is the shared Ask style scope; the dock keeps its own layout rules. */}
        <ToolActivityChoicesProvider>
          <CitationPreviewProvider maps={citations} readingRef={transcript}>
            <div
              ref={transcript}
              className="assistant-transcript brief-ask"
              onScroll={(e) => {
                const n = e.currentTarget;
                following.current = n.scrollHeight - n.scrollTop - n.clientHeight < 36;
              }}
            >
              <AskTurns session={session} citationMaps={citations} variant="dock" />
            </div>
          </CitationPreviewProvider>
        </ToolActivityChoicesProvider>
        <div className="assistant-question">
          {!chatId &&
            suggestions.map((s) => (
              <button
                type="button"
                key={s}
                className="assistant-suggestion"
                onClick={() => {
                  session.setQuestion(s);
                  question.current?.focus();
                }}
              >
                {s}
                <Icon name="north_east" size={16} />
              </button>
            ))}
          {items.some((i) => i.unavailable) && <p role="status">Remove unavailable context to send this question.</p>}
          {session.error && <p role="alert">{session.error}</p>}
          {items.map((item) => (
            <span className="assistant-chip" key={item.id}>
              <Icon name={contextIcon(item.source)} size={16} />
              {item.title}
              <button
                type="button"
                aria-label={'Remove ' + item.title}
                onClick={() => setAttached((prev) => ({ ...prev, [key]: items.filter((i) => i.id !== item.id) }))}
              >
                <Icon name="close" size={14} />
              </button>
            </span>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!items.some((i) => i.unavailable)) session.send();
            }}
          >
            <ContextPicker
              items={items}
              add={(item) =>
                setAttached((prev) => ({
                  ...prev,
                  [key]: [...(prev[key] ?? []).filter((i) => i.id !== item.id), item],
                }))
              }
            />
            <textarea
              ref={question}
              aria-label="Question for Assistant"
              placeholder={chatId ? 'Ask a follow-up…' : 'Ask a question…'}
              rows={1}
              value={mention.display}
              aria-autocomplete="list"
              aria-controls={mentions.open ? mentions.listId : undefined}
              aria-activedescendant={mentions.activeId}
              onChange={mention.onChange}
              onSelect={mention.onSelect}
              onCopy={mention.onCopy}
              onCut={mention.onCut}
              onBlur={mentions.close}
              onCompositionStart={() => {
                composing.current = true;
                mentions.close();
              }}
              onCompositionEnd={(e) => {
                composing.current = false;
                mention.sync(e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (composing.current || e.nativeEvent.isComposing || mention.onKeyDown(e) || mentions.onKeyDown(e))
                  return;
                if (e.key === 'Enter' && !e.shiftKey && !items.some((i) => i.unavailable)) {
                  e.preventDefault();
                  session.send();
                }
              }}
            />
            {mention.overlay}
            {mentions.panel}
            {session.answering ? (
              <button type="button" aria-label="Stop answer" onClick={() => session.stop(lastMessage!.id)}>
                <Icon name="stop" size={16} />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="Send question"
                disabled={
                  items.some((i) => i.unavailable) ||
                  session.busy ||
                  !!(chatId && !session.chat) ||
                  !session.question.trim()
                }
              >
                <Icon name="arrow_upward" size={17} />
              </button>
            )}
          </form>
        </div>
      </div>
    </aside>
  );
}
