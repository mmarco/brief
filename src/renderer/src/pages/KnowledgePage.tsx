import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  KNOWLEDGE_AVAILABILITIES,
  KNOWLEDGE_FILE_TYPES,
  KNOWLEDGE_SORTS,
  KNOWLEDGE_VIEWS,
  type KnowledgeKey,
  type KnowledgeFileKey,
  type KnowledgePdfPosition,
  type KnowledgeListRequest,
  type KnowledgePage as KnowledgeListPage,
  type KnowledgeRow,
  type KnowledgeSource,
  type KnowledgeSourceKind,
  type KnowledgeView,
} from '../../../shared/web/knowledge';
import { brief } from '../lib/brief';
import { formatListDate } from '../lib/listDate';
import {
  useNavigationNavigate,
  useNavigationSearchParams,
  useNavigationVisitState,
  useOptionalNavigationHistory,
} from '../lib/navigationHistoryContext';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';
import { attachmentIcon } from '../components/content-detail/attachmentIcon';
import { useVisibleAttachmentThumbnails } from '../lib/useVisibleAttachmentThumbnails';
import { useVisitRowAnchor } from '../lib/useVisitRowAnchor';
import { useReturnFocus } from '../lib/usePageFocus';
import { useAccountModeView } from '../lib/accountMode';
import { CONTENT_SOURCE_LABELS } from '../components/content/sourceLabels';
import { ConversationReaderFrame } from '../components/inbox/ConversationReaderFrame';
import { KnowledgeInboxReader } from '../components/inbox/KnowledgeInboxReader';
import { AttachmentSourceIcon } from '../components/knowledge/AttachmentSourceIcon';
import { KnowledgeFilePreview } from '../components/knowledge/KnowledgeFilePreview';
import { InspectedContentReader } from '../components/content-detail/InspectedContentReader';
import { useInspectedContent } from '../lib/useInspectedContent';
import { SourceLogo } from '../components/ui/SourceLogo';
import { RootLink } from '../components/NavigationLink';
import { Button, IconButton } from '../components/ui/button';
import { Icon } from '../components/ui/Icon';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu';
import { showToast } from '../lib/openInSource';
import '../styles/inbox.css';
import '../styles/knowledge.css';

type Paging = { scope: string; cursors: string[]; index: number };
const VIEW_LABELS: Record<KnowledgeView, string> = {
  all: 'All',
  notes: 'Notes',
  attachments: 'Attachments',
  files: 'Files',
};
const FILE_LABELS = {
  document: 'Documents',
  image: 'Images',
  video: 'Videos',
  audio: 'Audio',
  archive: 'Archives',
  other: 'Other',
  note: 'Notes',
} as const;
const SORT_LABELS = { recent: 'Recent', oldest: 'Oldest', name: 'Name' } as const;
const SOURCE_LABEL = (source: KnowledgeSourceKind): string =>
  source === 'added' ? 'Added to Brief' : CONTENT_SOURCE_LABELS[source];
const itemToken = (key: KnowledgeKey): string => JSON.stringify(key);

function parseItem(value: string | null): KnowledgeKey | null {
  if (!value || value.length > 2048) return null;
  try {
    const key: unknown = JSON.parse(value);
    if (!key || typeof key !== 'object') return null;
    const item = key as Record<string, unknown>;
    if (item.kind === 'added' && typeof item.id === 'string') return { kind: 'added', id: item.id };
    if ((item.kind === 'note' || item.kind === 'drive') && typeof item.recordId === 'string')
      return { kind: item.kind, recordId: item.recordId };
    if (item.kind === 'attachment' && typeof item.recordId === 'string' && typeof item.attachmentId === 'string')
      return { kind: 'attachment', recordId: item.recordId, attachmentId: item.attachmentId };
  } catch {
    /* An old or edited address has no selected item. */
  }
  return null;
}
const option = <T extends string>(value: string | null, choices: readonly T[], fallback: T): T =>
  choices.find((choice) => choice === value) ?? fallback;

/** The library keeps its own query and pages inside the current navigation visit. */
export function KnowledgePage(): JSX.Element {
  const [params, setParams] = useNavigationSearchParams();
  const location = useLocation();
  const navigate = useNavigationNavigate('drilldown');
  const navigation = useOptionalNavigationHistory();
  const [savedPaging, setPaging] = useNavigationVisitState<Paging>('knowledge:paging');
  const [savedPdfPosition, setPdfPosition] = useNavigationVisitState<{
    version: string;
    position: KnowledgePdfPosition | null;
  }>('knowledge:pdf');
  const accountMode = useAccountModeView().mode;
  const routePaging = (location.state as { knowledgePaging?: Paging } | null)?.knowledgePaging;
  const [revision, setRevision] = useState(0);
  const [sources, setSources] = useState<KnowledgeSource[]>([]);
  const [pageState, setPageState] = useState<{ key: string; revision: number; result: KnowledgeListPage } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const chosenKey = parseItem(params.get('item'));
  const chosenToken = chosenKey ? itemToken(chosenKey) : null;
  const view = option(params.get('view'), KNOWLEDGE_VIEWS, 'all');
  const sort = option(params.get('sort'), KNOWLEDGE_SORTS, 'recent');
  const fileType = option(params.get('fileType'), KNOWLEDGE_FILE_TYPES, 'other');
  const availability = option(params.get('availability'), KNOWLEDGE_AVAILABILITIES, 'local');
  const source = params.get('source') as KnowledgeSourceKind | null;
  const sourceChoice = source && sources.some((item) => item.source === source) ? source : null;
  const accountId = params.get('account') || undefined;
  const accountChoice =
    sourceChoice && accountId && sources.some((item) => item.source === sourceChoice && item.accountId === accountId)
      ? accountId
      : undefined;
  const q = params.get('q') || undefined;
  const sourceVisit = params.get('sourceMessage') === '1';
  const scope = JSON.stringify(
    [...params.entries()].filter(([key]) => key !== 'item' && key !== 'sourceMessage').sort(),
  );
  const paging =
    savedPaging?.scope === scope
      ? savedPaging
      : routePaging?.scope === scope
        ? routePaging
        : { scope, cursors: [''], index: 0 };
  const request = useMemo<KnowledgeListRequest>(
    () => ({
      view,
      sort,
      limit: 50,
      ...(sourceChoice ? { source: sourceChoice } : {}),
      ...(accountChoice ? { accountId: accountChoice } : {}),
      ...(params.get('starred') === '1' ? { starred: true } : {}),
      ...(params.has('fileType') ? { fileType } : {}),
      ...(params.get('from') ? { from: params.get('from')! } : {}),
      ...(params.get('days') === '30' ? { since: Date.now() - 30 * 86_400_000 } : {}),
      ...(params.get('days') === '7' ? { since: Date.now() - 7 * 86_400_000 } : {}),
      ...(params.has('availability') ? { availability } : {}),
      ...(q ? { q } : {}),
      ...(paging.index ? { cursor: paging.cursors[paging.index] } : {}),
    }),
    [scope, sourceChoice, accountChoice, paging.index, paging.cursors[paging.index]],
  );
  const requestKey = JSON.stringify([accountMode, request]);
  const page = pageState?.key === requestKey && pageState.revision === revision ? pageState.result : null;
  useVisitRowAnchor(listRef, navigation?.visitId ?? '', 'knowledge', !!page && !loading, requestKey);
  useReturnFocus(listRef, chosenToken);
  useEffect(() => {
    let active = true;
    void brief('background')
      .knowledgeSources()
      .then(
        (items) => {
          if (active) setSources(items);
        },
        () => {
          if (active) setSources([]);
        },
      );
    return () => {
      active = false;
    };
  }, [revision]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void brief()
      .listKnowledge(request)
      .then(
        (result) => {
          if (active) {
            setPageState({ key: requestKey, revision, result });
            setLoading(false);
          }
        },
        (failure) => {
          if (active) {
            if (paging.index > 0 && /invalid-(?:knowledge-(?:scope|cursor)|cursor)/.test(String(failure))) {
              setPaging({ scope, cursors: [''], index: 0 });
              return;
            }
            setError('Could not load Knowledge. Retry.');
            setLoading(false);
          }
        },
      );
    return () => {
      active = false;
    };
  }, [requestKey, revision]);
  useSourceDataChanged(useCallback(() => setRevision((value) => value + 1), []));
  const invalidateLocal = useCallback(() => {
    setPaging({ scope, cursors: [''], index: 0 });
    setRevision((value) => value + 1);
  }, [scope, setPaging]);
  useEffect(() => brief().onInboxLocalChanged?.(invalidateLocal), [invalidateLocal]);

  const change = (updates: Record<string, string | null>): void => {
    const next = new URLSearchParams(params);
    next.delete('item');
    next.delete('sourceMessage');
    for (const [key, value] of Object.entries(updates)) value ? next.set(key, value) : next.delete(key);
    setParams(next, { replace: true });
  };
  const open = (row: KnowledgeRow): void => {
    const token = itemToken(row.key);
    const next = new URLSearchParams(params);
    next.set('item', token);
    next.delete('sourceMessage');
    navigate(`/knowledge?${next.toString()}`, { state: { knowledgePaging: paging } });
  };
  const close = (): void => {
    if (navigation?.back?.screenKey.startsWith('knowledge')) navigation.go(-1);
    else change({ item: null });
    window.requestAnimationFrame(() => rowRefs.current.get(chosenToken ?? '')?.focus());
  };
  const openSource = (): void => {
    const next = new URLSearchParams(params);
    next.set('sourceMessage', '1');
    navigate(`/knowledge?${next.toString()}`, { state: { knowledgePaging: paging } });
  };
  const backToFile = (): void => {
    if (navigation?.back?.screenKey.startsWith('knowledge')) navigation.go(-1);
    else {
      const next = new URLSearchParams(params);
      next.delete('sourceMessage');
      setParams(next, { replace: true });
    }
  };
  const addFiles = async (): Promise<void> => {
    if (importing) return;
    setImporting(true);
    try {
      const imported = await brief().knowledgeAddFiles();
      if (imported.some((item) => item.error)) showToast({ message: 'Some files could not be added.' });
      invalidateLocal();
    } catch {
      showToast({ message: 'Could not add files.' });
    } finally {
      setImporting(false);
    }
  };
  const thumbnails = useVisibleAttachmentThumbnails(listRef, requestKey, page);
  const rows = page?.rows ?? [];
  const selected = chosenToken ? (rows.find((row) => itemToken(row.key) === chosenToken) ?? null) : null;
  const count = page?.total ?? 0;
  const hasNext = !!page?.nextCursor;
  const activeFilters = [
    params.has('starred'),
    params.has('fileType'),
    params.has('from'),
    params.has('days'),
    params.has('availability'),
  ].filter(Boolean).length;
  return (
    <main
      className={`brief-inbox knowledge-page${chosenToken ? ' brief-inbox--reading' : ''}`}
      data-testid="knowledge-page"
    >
      <div className="brief-inbox__workspace">
        <section className="brief-inbox__list-pane knowledge-list" aria-label="Knowledge items">
          <div className="knowledge-list__head">
            <h1>Knowledge</h1>
            <Button size="compact" onClick={() => void addFiles()} disabled={importing}>
              <Icon name="upload_file" size={16} />
              Add files
            </Button>
          </div>
          <div className="knowledge-toolbar">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="compact" data-testid="knowledge-view">
                  <Icon name="view_list" size={16} />
                  {VIEW_LABELS[view]}
                  <Icon name="expand_more" size={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" aria-label="Knowledge view">
                <DropdownMenuRadioGroup
                  value={view}
                  onValueChange={(value) => change({ view: value === 'all' ? null : value })}
                >
                  {KNOWLEDGE_VIEWS.map((value) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      {VIEW_LABELS[value]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="compact" data-testid="knowledge-sources">
                  Sources
                  <Icon name="expand_more" size={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" aria-label="Knowledge sources">
                <DropdownMenuRadioGroup
                  value={sourceChoice ? `${sourceChoice}:${accountChoice ?? ''}` : 'all'}
                  onValueChange={(value) => {
                    const found = sources.find((item) => `${item.source}:${item.accountId ?? ''}` === value);
                    change({ source: found?.source ?? null, account: found?.accountId ?? null });
                  }}
                >
                  <DropdownMenuRadioItem value="all">All sources</DropdownMenuRadioItem>
                  {sources.map((item) => (
                    <DropdownMenuRadioItem
                      key={`${item.source}:${item.accountId ?? ''}`}
                      value={`${item.source}:${item.accountId ?? ''}`}
                    >
                      {SOURCE_LABEL(item.source)}
                      {item.accountId && item.label !== SOURCE_LABEL(item.source) ? ` · ${item.label}` : ''}
                      {item.status ? <span className="knowledge-menu-status">{item.status}</span> : null}
                      <span className="knowledge-menu-count">{item.count}</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuItem asChild>
                  <RootLink to="/settings">Open Settings</RootLink>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="compact"
              data-testid="knowledge-filters-toggle"
              onClick={() => change({ filters: params.get('filters') === '1' ? null : '1' })}
            >
              Filters{activeFilters ? ` · ${activeFilters}` : ''}
              <Icon name={params.get('filters') === '1' ? 'expand_less' : 'expand_more'} size={16} />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="compact" data-testid="knowledge-sort">
                  {SORT_LABELS[sort]}
                  <Icon name="expand_more" size={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label="Knowledge sort">
                <DropdownMenuRadioGroup
                  value={sort}
                  onValueChange={(value) => change({ sort: value === 'recent' ? null : value })}
                >
                  {KNOWLEDGE_SORTS.map((value) => (
                    <DropdownMenuRadioItem key={value} value={value}>
                      {SORT_LABELS[value]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {params.get('filters') === '1' ? (
            <div className="knowledge-filters">
              <Button
                size="compact"
                variant={params.get('starred') === '1' ? 'secondary' : 'ghost'}
                aria-pressed={params.get('starred') === '1'}
                onClick={() => change({ starred: params.get('starred') === '1' ? null : '1' })}
              >
                <Icon name="star" size={16} />
                Starred
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="compact">
                    File type
                    <Icon name="expand_more" size={16} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent aria-label="File type">
                  <DropdownMenuRadioGroup
                    value={params.get('fileType') ?? 'all'}
                    onValueChange={(value) => change({ fileType: value === 'all' ? null : value })}
                  >
                    <DropdownMenuRadioItem value="all">All types</DropdownMenuRadioItem>
                    {KNOWLEDGE_FILE_TYPES.map((value) => (
                      <DropdownMenuRadioItem key={value} value={value}>
                        {FILE_LABELS[value]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="compact">
                    {params.get('days') === '7'
                      ? 'Last 7 days'
                      : params.get('days') === '30'
                        ? 'Last 30 days'
                        : 'Any time'}
                    <Icon name="expand_more" size={16} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent aria-label="Date">
                  <DropdownMenuRadioGroup
                    value={params.get('days') ?? 'all'}
                    onValueChange={(value) => change({ days: value === 'all' ? null : value })}
                  >
                    <DropdownMenuRadioItem value="all">Any time</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="7">Last 7 days</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="30">Last 30 days</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <label className="knowledge-filters__from">
                From
                <input
                  aria-label="From"
                  value={params.get('from') ?? ''}
                  onChange={(event) => change({ from: event.target.value })}
                />
              </label>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="compact">
                    Availability
                    <Icon name="expand_more" size={16} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent aria-label="Availability">
                  <DropdownMenuRadioGroup
                    value={params.get('availability') ?? 'all'}
                    onValueChange={(value) => change({ availability: value === 'all' ? null : value })}
                  >
                    <DropdownMenuRadioItem value="all">Any availability</DropdownMenuRadioItem>
                    {KNOWLEDGE_AVAILABILITIES.map((value) => (
                      <DropdownMenuRadioItem key={value} value={value}>
                        {value === 'local' ? 'On this device' : value === 'online' ? 'Online' : 'Unavailable'}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                size="compact"
                variant="ghost"
                onClick={() =>
                  change({
                    source: null,
                    account: null,
                    starred: null,
                    fileType: null,
                    days: null,
                    from: null,
                    availability: null,
                    q: null,
                  })
                }
              >
                Clear filters
              </Button>
            </div>
          ) : null}
          <div className="knowledge-search">
            <Icon name="search" size={18} />
            <input
              ref={searchRef}
              aria-label="Find in Knowledge"
              placeholder="Find in Knowledge…"
              value={q ?? ''}
              onChange={(event) => change({ q: event.target.value })}
            />
          </div>
          <p className="knowledge-summary">
            <span>
              {VIEW_LABELS[view]} · {sourceChoice ? SOURCE_LABEL(sourceChoice) : 'All sources'} ·{' '}
              {count.toLocaleString()} {count === 1 ? 'item' : 'items'}
            </span>
            <IconButton size="small" label="Refresh Knowledge" onClick={() => setRevision((value) => value + 1)}>
              <Icon name="refresh" size={16} />
            </IconButton>
          </p>
          <div ref={listRef} className="knowledge-rows" role="list" aria-label="Knowledge results" tabIndex={-1}>
            {loading && !page ? <p role="status">Loading Knowledge…</p> : null}
            {error ? (
              <p role="alert">
                {error}
                <Button variant="secondary" size="compact" onClick={() => setRevision((value) => value + 1)}>
                  Retry
                </Button>
              </p>
            ) : null}
            {!loading && !error && !rows.length ? (
              <p className="knowledge-empty">No items match these filters.</p>
            ) : null}
            {rows.map((row, index) => {
              const key = row.key;
              const thumbnail =
                key.kind === 'attachment' && row.availability === 'local' && row.fileType === 'image'
                  ? thumbnails.get(key.recordId)?.find((file) => file.id === key.attachmentId)?.url
                  : null;
              return (
                <div
                  className={`knowledge-row${chosenToken === itemToken(row.key) ? ' knowledge-row--selected' : ''}`}
                  role="listitem"
                  data-thumbnail-record={
                    key.kind === 'attachment' && row.availability === 'local' && row.fileType === 'image'
                      ? key.recordId
                      : undefined
                  }
                  data-row-id={itemToken(row.key)}
                  key={itemToken(row.key)}
                >
                  <span className="knowledge-row__icon" aria-hidden="true">
                    {thumbnail ? (
                      <img src={thumbnail} alt="" decoding="async" />
                    ) : (
                      <Icon name={attachmentIcon(row.fileType)} size={20} />
                    )}
                  </span>
                  <div className="knowledge-row__content">
                    <button
                      ref={(node) => {
                        if (node) rowRefs.current.set(itemToken(row.key), node);
                        else rowRefs.current.delete(itemToken(row.key));
                      }}
                      className="knowledge-row__open"
                      data-testid={`knowledge-row-${index + 1}`}
                      onClick={() => open(row)}
                      aria-current={chosenToken === itemToken(row.key) ? 'true' : undefined}
                    >
                      <span className="knowledge-row__top">
                        <strong>{row.heading ?? row.title}</strong>
                        <time>{row.timestamp ? formatListDate(row.timestamp, false, Date.now()) : ''}</time>
                      </span>
                      {row.key.kind === 'attachment' && row.heading !== row.title ? (
                        <span className="brief-visually-hidden">{row.title}</span>
                      ) : null}
                    </button>
                    <span className="knowledge-row__meta">
                      {row.source !== 'added' && row.key.kind === 'attachment' ? (
                        <AttachmentSourceIcon source={row.source} account={row.accountLabel} />
                      ) : row.source !== 'added' ? (
                        <SourceLogo source={row.source} size={14} />
                      ) : (
                        <Icon name="upload_file" size={14} />
                      )}
                      <span className="knowledge-row__context">
                        {row.key.kind === 'attachment'
                          ? [row.detail, row.from, row.title].filter(Boolean).join(' · ')
                          : [SOURCE_LABEL(row.source), row.accountLabel, row.from ?? row.detail]
                              .filter(Boolean)
                              .join(' · ')}
                      </span>
                    </span>
                  </div>
                  <IconButton
                    size="small"
                    label={row.starred ? `Remove star from ${row.title}` : `Star ${row.title}`}
                    onClick={() =>
                      void brief()
                        .setKnowledgeStar(row.key, !row.starred)
                        .then(invalidateLocal, () => showToast({ message: 'Could not save star.' }))
                    }
                  >
                    <Icon name={row.starred ? 'star' : 'star_border'} size={16} />
                  </IconButton>
                </div>
              );
            })}
          </div>
          {page && page.total > 0 ? (
            <nav className="knowledge-pager" aria-label="Knowledge pages">
              <span>
                {paging.index * 50 + 1}–{Math.min((paging.index + 1) * 50, page.total)} of {page.total} items
              </span>
              <span>
                <IconButton
                  size="small"
                  label="Previous page"
                  disabled={paging.index === 0 || loading}
                  onClick={() => setPaging({ ...paging, index: paging.index - 1 })}
                >
                  <Icon name="chevron_left" size={20} />
                </IconButton>
                <IconButton
                  size="small"
                  label="Next page"
                  disabled={!hasNext || loading}
                  onClick={() => {
                    if (page.nextCursor)
                      setPaging({
                        scope,
                        cursors: [...paging.cursors.slice(0, paging.index + 1), page.nextCursor],
                        index: paging.index + 1,
                      });
                  }}
                >
                  <Icon name="chevron_right" size={20} />
                </IconButton>
              </span>
            </nav>
          ) : null}
        </section>
        {selected ? (
          <div data-testid="knowledge-detail">
            {selected.key.kind === 'attachment' && sourceVisit ? (
              <KnowledgeInboxReader
                key={chosenToken}
                row={selected as KnowledgeRow & { key: Extract<KnowledgeKey, { kind: 'attachment' }> }}
                onClose={backToFile}
                backToFile
              />
            ) : selected.key.kind === 'attachment' || selected.key.kind === 'added' ? (
              <KnowledgeFilePreview
                key={chosenToken}
                row={selected as KnowledgeRow & { key: KnowledgeFileKey }}
                revision={revision}
                savedPosition={savedPdfPosition}
                onPosition={setPdfPosition}
                onOpenSource={openSource}
                onClose={close}
                onRemoved={() => {
                  invalidateLocal();
                  close();
                }}
              />
            ) : (
              <KnowledgeSourceReader
                key={chosenToken}
                row={selected as KnowledgeRow & { key: Extract<KnowledgeKey, { kind: 'note' | 'drive' }> }}
                onClose={close}
              />
            )}
          </div>
        ) : chosenToken ? (
          <section className="knowledge-unavailable" role="status">
            <h2>{page ? 'This item is no longer available here.' : 'Checking this item…'}</h2>
            {page ? (
              <Button variant="secondary" onClick={close}>
                Close reader
              </Button>
            ) : null}
          </section>
        ) : (
          <section className="knowledge-overview" aria-label="Knowledge overview">
            <Icon name="menu_book" size={32} />
            <h2>Your knowledge, together</h2>
            <p>Choose a note or file to read it here.</p>
          </section>
        )}
      </div>
    </main>
  );
}

function KnowledgeSourceReader({
  row,
  onClose,
}: {
  row: KnowledgeRow & { key: Extract<KnowledgeKey, { kind: 'note' | 'drive' }> };
  onClose(): void;
}): JSX.Element {
  const loader = useCallback(() => brief().inspectKnowledge(row.key), [itemToken(row.key)]);
  const inspection = useInspectedContent(row.key.recordId, 'content', undefined, loader);
  return (
    <ConversationReaderFrame
      heading={{
        recordId: row.key.recordId,
        title: row.title,
        source: row.source as Exclude<KnowledgeSourceKind, 'added'>,
        accountLabel: row.accountLabel,
        timestamp: row.timestamp,
      }}
      source={row.source as Exclude<KnowledgeSourceKind, 'added'>}
      accountLabel={row.accountLabel ?? undefined}
      timestamp={row.timestamp}
      onClose={onClose}
    >
      <div className="content-inspector">
        <InspectedContentReader embedded inspection={inspection} recordId={row.key.recordId} />
      </div>
    </ConversationReaderFrame>
  );
}
