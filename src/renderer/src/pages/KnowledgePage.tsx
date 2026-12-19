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
  type KnowledgeRow,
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
import { useKnowledgeResults, useKnowledgeUpdates } from '../components/knowledge/useKnowledgeLibrary';
import { KnowledgeControls, useKnowledgeLayout, KnowledgeContext } from '../components/knowledge/KnowledgeControls';
import {
  KnowledgeGroups,
  MessageDisclosure,
  MoreFiles,
  size,
  TableHead,
  TableCells,
  groupMonth,
  useKnowledgeChildren,
} from '../components/knowledge/KnowledgeLayouts';
import { Fragment } from 'react';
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
const SORT_LABELS = {
  recent: 'Recent',
  oldest: 'Oldest',
  name: 'Name',
  sender: 'Shared by',
  conversation: 'Conversation',
  source: 'Source',
  size: 'Size',
  date: 'Date',
  availability: 'Availability',
} as const;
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
  const { catalog, revision, refresh: invalidateLocal, scope: accessScope } = useKnowledgeUpdates(accountMode);
  const sources = catalog?.items ?? [];
  const { host, layout, chooseLayout, compact, showMessage, toggleMessage, toggleRef } = useKnowledgeLayout();
  const [importing, setImporting] = useState(false);
  const [fileUnavailable, setFileUnavailable] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const chosenKey = parseItem(params.get('item'));
  const fileId = params.get('file');
  const fileRevision = params.get('revision');
  const linkPage = Number(params.get('page'));
  const matchedPage = Number.isSafeInteger(linkPage) && linkPage > 0 && linkPage <= 100 ? linkPage : null;
  useEffect(() => {
    if (!fileId || !fileRevision || !matchedPage) return;
    let active = true;
    void brief()
      .resolveFileMatch(fileId, fileRevision, matchedPage)
      .then((key) => {
        if (!active) return;
        setFileUnavailable(!key);
        const next = new URLSearchParams(params);
        next.delete('file');
        next.delete('revision');
        if (key) next.set('item', itemToken(key));
        else next.delete('item');
        setParams(next, { replace: true });
      })
      .catch(() => {
        if (active) setFileUnavailable(true);
      });
    return () => {
      active = false;
    };
  }, [fileId, fileRevision, matchedPage]);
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
  const direction = params.get('direction') === 'desc' ? ('desc' as const) : ('asc' as const);
  const sourceVisit = params.get('sourceMessage') === '1';
  const filters = JSON.stringify(
    [...params.entries()].filter(([key]) => !['item', 'sourceMessage', 'preview'].includes(key)).sort(),
  );
  const scope = JSON.stringify([accessScope, filters, layout]);
  const since = useMemo(() => {
    const days = params.get('days');
    return days === '30' || days === '7' ? Date.now() - Number(days) * 86400000 : undefined;
  }, [filters]);
  const paging =
    savedPaging?.scope === scope
      ? savedPaging
      : routePaging?.scope === scope
        ? routePaging
        : { scope, cursors: [''], index: 0 };
  const request = useMemo<KnowledgeListRequest>(
    () => ({
      view,
      layout,
      ...(chosenKey ? { selectedKey: chosenKey } : {}),
      ...(params.has('direction') ? { sortDirection: direction } : {}),
      sort,
      limit: 50,
      ...(sourceChoice ? { source: sourceChoice } : {}),
      ...(accountChoice ? { accountId: accountChoice } : {}),
      ...(params.get('starred') === '1' ? { starred: true } : {}),
      ...(params.has('fileType') ? { fileType } : {}),
      ...(params.get('from') ? { from: params.get('from')! } : {}),
      ...(since ? { since } : {}),
      ...(params.has('availability') ? { availability } : {}),
      ...(q ? { q } : {}),
      ...(paging.index ? { cursor: paging.cursors[paging.index] } : {}),
    }),
    [scope, layout, chosenToken, sourceChoice, accountChoice, paging.index, paging.cursors[paging.index]],
  );
  const requestKey = JSON.stringify([accessScope, request]);
  const resultScope = JSON.stringify([accessScope, filters, sourceChoice, accountChoice]);
  const { page, loading, error } = useKnowledgeResults({
    request,
    requestKey,
    scope: resultScope,
    revision,
    ready: !source || (!!catalog && (!catalog.failed || !!sources.length)),
    index: paging.index,
    resetPaging: (cursors) => setPaging({ scope, cursors, index: cursors.length - 1 }),
  });
  useVisitRowAnchor(listRef, navigation?.visitId ?? '', 'knowledge', !!page && !loading, scope);
  useReturnFocus(listRef, chosenToken);
  const change = (updates: Record<string, string | null>): void => {
    const next = new URLSearchParams(params);
    next.delete('item');
    next.delete('preview');
    next.delete('sourceMessage');
    for (const [key, value] of Object.entries(updates)) value ? next.set(key, value) : next.delete(key);
    setParams(next, { replace: true });
  };
  const open = (row: KnowledgeRow, preview = false): void => {
    const token = itemToken(row.key);
    const next = new URLSearchParams(params);
    next.set('item', token);
    if (preview && (layout === 'table' || layout === 'gallery')) next.set('preview', '1');
    else next.delete('preview');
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
  const groups = useKnowledgeChildren(request, page, scope);
  const rows = page?.rows ?? [];
  const thumbnailKey = JSON.stringify([
    layout,
    ...rows.concat(groups.rows).map((row) => [row.key, row.availability, row.messageGroup?.thumbnailIds]),
  ]);
  const thumbnails = useVisibleAttachmentThumbnails(listRef, resultScope, thumbnailKey);
  const selected = chosenToken
    ? page?.selected && itemToken(page.selected.key) === chosenToken
      ? page.selected
      : (rows.concat(groups.rows).find((row) => itemToken(row.key) === chosenToken) ?? null)
    : null;
  const browse = (layout === 'table' || layout === 'gallery') && !params.has('preview') && !sourceVisit;
  const calendarOrder = ['recent', 'date', 'oldest'].includes(sort);
  const showMonth = browse && layout === 'gallery' && calendarOrder;
  const hasMessage = selected?.key.kind === 'attachment' && !sourceVisit;
  const withContext = hasMessage && showMessage;
  const count = page?.total ?? 0;
  const hasNext = !!page?.nextCursor;
  const activeFilters = [
    params.has('starred'),
    params.has('fileType'),
    params.has('from'),
    params.has('days'),
    params.has('availability'),
  ].filter(Boolean).length;
  const renderRow = (row: KnowledgeRow, index: number, child = false) => {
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
            onClick={(event) => open(row, !browse || event.detail === 0 || event.detail > 1)}
            aria-current={chosenToken === itemToken(row.key) ? 'true' : undefined}
          >
            {browse && layout === 'table' ? (
              <TableCells row={row} />
            ) : (
              <>
                <span className="knowledge-row__top">
                  <strong>{browse || child ? row.title : (row.heading ?? row.title)}</strong>
                  <time>{row.timestamp ? formatListDate(row.timestamp, false, Date.now()) : ''}</time>
                </span>
                {!child && row.key.kind === 'attachment' && row.heading !== row.title ? (
                  <span className="brief-visually-hidden">{row.title}</span>
                ) : null}
              </>
            )}
          </button>
          {browse && layout === 'table' ? null : (
            <span className="knowledge-row__meta">
              {row.source !== 'added' && row.key.kind === 'attachment' ? (
                <AttachmentSourceIcon source={row.source} account={row.accountLabel} />
              ) : row.source !== 'added' ? (
                <SourceLogo source={row.source} size={14} />
              ) : (
                <Icon name="upload_file" size={14} />
              )}
              <span className="knowledge-row__context">
                {browse
                  ? [
                      row.from ?? row.accountLabel,
                      row.availability === 'online'
                        ? 'Online'
                        : row.availability === 'unavailable'
                          ? 'Unavailable'
                          : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : row.key.kind === 'attachment'
                    ? [row.detail, row.from, !child && row.title].filter(Boolean).join(' · ')
                    : [SOURCE_LABEL(row.source), row.accountLabel, row.from ?? row.detail].filter(Boolean).join(' · ')}
              </span>
            </span>
          )}
          {layout === 'inbox' && key.kind === 'attachment' ? (
            <span className="knowledge-file-facts">
              {[
                row.fileType,
                row.sizeBytes == null ? null : size(row.sizeBytes),
                row.availability === 'local' ? 'On device' : row.availability === 'online' ? 'Online' : 'Unavailable',
              ]
                .filter(Boolean)
                .join(' · ')}
              {row.otherMessages ? (
                <span>
                  Also in {row.otherMessages} other {row.otherMessages === 1 ? 'message' : 'messages'}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
        <IconButton
          size="small"
          className="knowledge-row-star"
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
  };
  const renderMessage = (
    row: KnowledgeRow,
    group: NonNullable<KnowledgeRow['messageGroup']>,
    recordId: string,
    index: number,
  ) => {
    const expanded = groups.expanded.includes(group.key);
    const files = groups.children[group.key];
    const images = group.thumbnailIds.flatMap(
      (id) => thumbnails.get(recordId)?.find((file) => file.id === id)?.url ?? [],
    );
    return (
      <div role="listitem" data-row-id={group.key}>
        <MessageDisclosure row={row} expanded={expanded} toggle={() => groups.toggle(group.key)} images={images} />
        {expanded ? (
          <div className="knowledge-message-files" role="list" aria-label={group.heading}>
            {files?.rows.map((file, i) => renderRow(file, rows.length + index + 50 * i, true))}
            <MoreFiles child={files} load={(cursor) => void groups.load(group.key, cursor)} />
          </div>
        ) : null}
      </div>
    );
  };
  return (
    <main
      ref={host}
      data-layout={layout}
      data-browser={browse}
      data-context={withContext && !compact}
      className={`brief-inbox knowledge-page${chosenToken && !browse ? ' brief-inbox--reading' : ''}`}
      data-testid="knowledge-page"
    >
      <KnowledgeControls
        layout={layout}
        onChange={(next) => {
          chooseLayout(next);
          if (params.has('preview') && (next === 'table' || next === 'gallery')) {
            const updated = new URLSearchParams(params);
            updated.delete('preview');
            setParams(updated, { replace: true });
          }
        }}
        toggleRef={toggleRef}
        enabled={hasMessage}
        show={showMessage}
        toggle={toggleMessage}
      />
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
                  onValueChange={(value) => change({ sort: value === 'recent' ? null : value, direction: null })}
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
            {browse && selected ? (
              <Button size="compact" variant="ghost" onClick={() => open(selected, true)}>
                Open preview
              </Button>
            ) : null}
            <span>
              {VIEW_LABELS[view]} · {sourceChoice ? SOURCE_LABEL(sourceChoice) : 'All sources'} ·{' '}
              {count.toLocaleString()} {count === 1 ? 'item' : 'items'}
            </span>
            <IconButton size="small" label="Refresh Knowledge" onClick={() => invalidateLocal()}>
              <Icon name="refresh" size={16} />
            </IconButton>
          </p>
          <div ref={listRef} className="knowledge-rows" role="list" aria-label="Knowledge results" tabIndex={-1}>
            {loading && !page && !catalog?.failed ? <p role="status">Loading Knowledge…</p> : null}
            {error || catalog?.failed ? (
              <p role="alert">
                {error || 'Could not load sources.'}
                <Button variant="secondary" size="compact" onClick={() => invalidateLocal()}>
                  Retry
                </Button>
              </p>
            ) : null}
            {!loading && !error && !rows.length && !page?.groups?.length ? (
              <p className="knowledge-empty">No items match these filters.</p>
            ) : null}
            {browse && layout === 'table' ? (
              <TableHead
                sort={sort}
                descending={sort === 'recent' || direction === 'desc'}
                onSort={(value) => {
                  const next = new URLSearchParams(params);
                  next.set('sort', value);
                  next.set('direction', sort === value && direction === 'asc' ? 'desc' : 'asc');
                  setParams(next, { replace: true });
                }}
              />
            ) : null}
            {layout === 'conversations' && page?.groups ? (
              <KnowledgeGroups data={groups} renderRow={renderRow} />
            ) : (
              rows.map((row, index) => (
                <Fragment key={itemToken(row.key)}>
                  {showMonth && (!index || groupMonth(row) !== groupMonth(rows[index - 1]!)) ? (
                    <h2 className="knowledge-month">{groupMonth(row)}</h2>
                  ) : null}
                  {layout === 'inbox' && row.messageGroup && row.key.kind === 'attachment'
                    ? renderMessage(row, row.messageGroup, row.key.recordId, index)
                    : renderRow(row, index)}
                </Fragment>
              ))
            )}
          </div>
          {page && page.total > 0 ? (
            <nav className="knowledge-pager" aria-label="Knowledge pages">
              <span>
                {page.groups
                  ? `Page ${paging.index + 1} · ${page.groups.length} ${page.groups.length === 1 ? 'conversation' : 'conversations'} on this page`
                  : layout === 'inbox'
                    ? `Page ${paging.index + 1} · ${page.total} ${page.total === 1 ? 'item' : 'items'}`
                    : `${paging.index * 50 + 1}–${Math.min((paging.index + 1) * 50, page.total)} of ${page.total} items`}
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
        {browse && selected ? null : selected ? (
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
                messageVisible={withContext}
                savedPosition={savedPdfPosition}
                matchedPage={matchedPage ?? selected.matchedPage ?? null}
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
        ) : fileUnavailable ? (
          <section className="knowledge-unavailable" role="status">
            <h2>This file revision is no longer available here.</h2>
          </section>
        ) : browse ? null : (
          <section className="knowledge-overview" aria-label="Knowledge overview">
            <Icon name="menu_book" size={32} />
            <h2>Your knowledge, together</h2>
            <p>Choose a note or file to read it here.</p>
          </section>
        )}
        {withContext && selected?.key.kind === 'attachment' ? (
          <KnowledgeContext compact={compact} onClose={toggleMessage} toggleRef={toggleRef}>
            <KnowledgeInboxReader
              key={chosenToken}
              row={selected as KnowledgeRow & { key: Extract<KnowledgeKey, { kind: 'attachment' }> }}
              onClose={toggleMessage}
              contextPane
            />
          </KnowledgeContext>
        ) : null}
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
