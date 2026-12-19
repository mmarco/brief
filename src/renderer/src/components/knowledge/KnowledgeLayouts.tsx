import { useEffect, useState, useRef, type ReactNode } from 'react';
import type {
  KnowledgeListRequest,
  KnowledgePage,
  KnowledgeRow,
  KnowledgeSort,
  KnowledgeGroup,
} from '../../../../shared/web/knowledge';
import { brief } from '../../lib/brief';
import { useNavigationVisitState } from '../../lib/navigationHistoryContext';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { SourceLogo } from '../ui/SourceLogo';
import { AttachmentSourceIcon } from './AttachmentSourceIcon';
import { formatListDate } from '../../lib/listDate';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';

export function groupMonth(row: KnowledgeRow) {
  return row.timestamp == null
    ? 'Unknown date'
    : new Date(row.timestamp).toLocaleDateString(undefined, { year: 'numeric', month: 'long' });
}
const columns = [
  ['name', 'Name'],
  ['sender', 'Shared by'],
  ['conversation', 'Conversation'],
  ['source', 'Source'],
  ['size', 'Size'],
  ['date', 'Date'],
  ['availability', 'Availability'],
] as const;
export function TableHead({
  sort,
  descending,
  onSort,
}: {
  sort: KnowledgeSort;
  descending: boolean;
  onSort: (sort: KnowledgeSort) => void;
}) {
  return (
    <div className="knowledge-columns">
      {columns.map(([id, label]) => {
        const current = sort === id || (id === 'date' && (sort === 'recent' || sort === 'oldest'));
        return (
          <Button
            variant="ghost"
            size="compact"
            className="knowledge-column"
            key={id}
            onClick={() => onSort(id)}
            aria-label={'Sort by ' + label}
            title={label}
          >
            {label}
            <Icon size={14} name={current ? (descending ? 'arrow_downward' : 'arrow_upward') : 'unfold_more'} />
          </Button>
        );
      })}
    </div>
  );
}
export function size(bytes: number | null) {
  if (bytes == null) return '—';
  if (bytes < 1000) return bytes + ' B';
  return bytes < 1000000 ? Math.ceil(bytes / 1000) + ' KB' : Number((bytes / 1000000).toFixed(1)) + ' MB';
}
export function TableCells({ row }: { row: KnowledgeRow }) {
  const source = row.source === 'added' ? 'Added to Brief' : CONTENT_SOURCE_LABELS[row.source];
  return (
    <>
      <strong title={row.title}>{row.title}</strong>
      <span>{row.from ?? '—'}</span>
      <span>{row.detail ?? row.heading ?? '—'}</span>
      <span title={[source, row.accountLabel].filter(Boolean).join(' · ')}>
        {row.source !== 'added' ? <SourceLogo source={row.source} size={16} /> : <Icon name="upload_file" size={16} />}
        <span className="brief-visually-hidden">{source}</span>
      </span>
      <span>{size(row.sizeBytes)}</span>
      <time>{row.timestamp ? formatListDate(row.timestamp, false, Date.now()) : '—'}</time>
      <span>
        {row.availability === 'local' ? 'On device' : row.availability === 'online' ? 'Online' : 'Unavailable'}
      </span>
    </>
  );
}
type ChildPage = { rows: KnowledgeRow[]; nextCursor: string | null; busy?: boolean; failed?: boolean };
type Children = Record<string, ChildPage>;
async function readGroup(
  request: KnowledgeListRequest,
  key: string,
  cursor: string | null,
  prior: ChildPage,
  current: () => boolean,
) {
  const rows = cursor ? [...prior.rows] : [];
  let nextCursor = cursor;
  // A refresh must not fold a group back to its first page.
  do {
    const childRequest: KnowledgeListRequest = { ...request, groupKey: key };
    delete childRequest.selectedKey;
    if (nextCursor) childRequest.cursor = nextCursor;
    else delete childRequest.cursor;
    const result = await brief().listKnowledge(childRequest);
    if (!current()) return;
    rows.push(...result.rows);
    nextCursor = result.nextCursor;
  } while (!cursor && nextCursor && rows.length < prior.rows.length);

  return { rows, nextCursor };
}
export function useKnowledgeChildren(request: KnowledgeListRequest, page: KnowledgePage | null, scope: string) {
  const [saved, save] = useNavigationVisitState<{ scope: string; expanded: string[] }>('knowledge:expanded');
  const [local, setLocal] = useState<typeof saved>();
  const [state, setState] = useState<{ scope: string; data: Children }>({ scope, data: {} });
  const children = state.scope === scope ? state.data : {};
  const choice = local?.scope === scope ? local : saved?.scope === scope ? saved : null;
  const groups = page?.groups ?? [];
  const inbox = request.layout === 'inbox';
  const messages = inbox ? (page?.rows.filter((row) => row.messageGroup) ?? []) : [];
  const selected = request.selectedKey;
  const selectedGroup =
    selected?.kind === 'attachment'
      ? messages.find((row) => row.key.kind === 'attachment' && row.key.recordId === selected.recordId)?.messageGroup
          ?.key
      : undefined;
  // Reveal a restored selection once. Closing its reader must leave the file in the list.
  useEffect(() => {
    if (!selectedGroup) return;
    setLocal((old) => {
      const prior = old?.scope === scope ? old.expanded : (choice?.expanded ?? []);
      return { scope, expanded: prior.includes(selectedGroup) ? prior : [...prior, selectedGroup] };
    });
  }, [scope, selectedGroup]);
  const expanded = choice?.expanded ?? groups.slice(0, 1).map((g) => g.key);
  const generation = useRef(0);
  const keys = (inbox ? messages.map((r) => r.messageGroup!.key) : groups.map((g) => g.key)).filter((key) =>
    expanded.includes(key),
  );
  const load = async (key: string, cursor: string | null = null) => {
    const ticket = generation.current;
    const update = (next: ChildPage) =>
      setState((old) => ({ scope, data: { ...(old.scope === scope ? old.data : {}), [key]: next } }));
    const prior = children[key] ?? { rows: [], nextCursor: null };
    update({ ...prior, busy: true, failed: false });
    try {
      const result = await readGroup(request, key, cursor, prior, () => ticket === generation.current);
      if (result && ticket === generation.current) update(result);
    } catch {
      if (ticket === generation.current) update({ ...prior, failed: true });
    }
  };
  useEffect(() => {
    for (const key of keys) void load(key);
    return () => {
      generation.current++;
    };
  }, [page, scope, JSON.stringify(keys)]);
  const toggle = (key: string) => {
    const value = { scope, expanded: expanded.includes(key) ? expanded.filter((k) => k !== key) : [...expanded, key] };
    setLocal(value);
    save(value);
  };
  return { groups, children, expanded, toggle, load, rows: keys.flatMap((k) => children[k]?.rows ?? []) };
}
export function MessageDisclosure({
  row,
  expanded,
  toggle,
  images,
}: {
  row: KnowledgeRow;
  expanded: boolean;
  toggle: () => void;
  images: string[];
}) {
  const group = row.messageGroup;
  if (!group || row.key.kind !== 'attachment' || row.source === 'added') return null;
  return (
    <div
      className="knowledge-row knowledge-message"
      data-thumbnail-record={group.thumbnailIds.length ? row.key.recordId : undefined}
    >
      <span className="knowledge-row__icon" aria-hidden="true">
        {images.length ? (
          images.map((url) => <img key={url} src={url} decoding="async" alt="" />)
        ) : (
          <Icon name="attach_file" size={20} />
        )}
      </span>
      <div className="knowledge-row__content">
        <button
          type="button"
          className="knowledge-row__open knowledge-message-toggle"
          aria-expanded={expanded}
          aria-label={group.heading + ', ' + group.count + ' files'}
          onClick={toggle}
        >
          <span className="knowledge-row__top">
            <strong>{group.heading}</strong>
            <time>{row.timestamp ? formatListDate(row.timestamp, false, Date.now()) : ''}</time>
          </span>
          <span className="knowledge-row__meta">
            <b>{group.count} files</b>
            <span className="knowledge-row__context">
              {[row.detail, row.from === group.heading ? null : row.from].filter(Boolean).join(' · ')}
            </span>
          </span>
          <span className="knowledge-message-chevron">
            <Icon name={expanded ? 'expand_more' : 'chevron_right'} size={18} />
          </span>
        </button>
      </div>
      <AttachmentSourceIcon source={row.source} account={row.accountLabel} />
    </div>
  );
}

function groupTitle(group: KnowledgeGroup) {
  return [group.label, group.accountLabel].filter(Boolean).join(' · ');
}
export function MoreFiles({ child, load }: { child: ChildPage | undefined; load: (cursor: string | null) => void }) {
  if (child?.busy) return <span role="status">Loading files…</span>;
  if (!child?.failed && !child?.nextCursor) return null;
  return (
    <Button size="compact" variant="ghost" onClick={() => load(child.nextCursor)}>
      {child.failed ? 'Retry' : 'More files'}
    </Button>
  );
}
export function KnowledgeGroups({
  data,
  renderRow,
}: {
  data: ReturnType<typeof useKnowledgeChildren>;
  renderRow: (row: KnowledgeRow, index: number) => ReactNode;
}) {
  let offset = 0;
  return (
    <>
      {data.groups.map((group) => {
        const show = data.expanded.includes(group.key);
        const child = data.children[group.key];
        const start = offset;
        if (show) offset += child?.rows.length ?? 0;
        return (
          <div key={group.key} className="knowledge-group">
            <Button
              variant="ghost"
              size="compact"
              className="knowledge-group-title"
              aria-expanded={show}
              title={groupTitle(group)}
              onClick={() => data.toggle(group.key)}
            >
              <Icon name={show ? 'expand_more' : 'chevron_right'} size={16} />
              {group.source && group.source !== 'added' ? (
                <SourceLogo size={16} source={group.source} />
              ) : (
                <Icon name="folder" size={16} />
              )}
              <strong>{group.label}</strong>
              <span>{group.accountLabel}</span>
              <span>{group.count}</span>
            </Button>
            {show ? (
              <>
                {child?.rows.map((r, i) => renderRow(r, start + i))}
                <MoreFiles child={child} load={(cursor) => void data.load(group.key, cursor)} />
              </>
            ) : null}
          </div>
        );
      })}
    </>
  );
}
