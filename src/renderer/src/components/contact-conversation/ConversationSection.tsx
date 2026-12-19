import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Virtuoso, type IndexLocationWithAlign, type ListRange, type VirtuosoHandle } from 'react-virtuoso';
import type { ContactInteractionSource, ContactSourceCounts } from '../../../../shared/web/types.js';
import { layoutConversation, type ConversationEntry } from '../../lib/conversationLayout.js';
import type { ConversationPages, ConversationRow } from '../../lib/useConversationPages.js';
import { ConversationEntryView, type RowContext } from './ConversationRow.js';
import { sourceName } from './format.js';
import { ScopeTabs } from '../ui/scope-tabs.js';
import { Button } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';

/** Virtuoso counts prepended items down from here, so Load older never moves what is on screen. */
const FIRST_INDEX = 1_000_000;

export interface ConversationSectionHandle {
  /** Brings the record into view (at `offset` px below the top when given, else centered), optionally focusing it. */
  scrollToRecord(recordId: string, focus: boolean, offset?: number | undefined): boolean;
  /** How far below the top of the conversation the record's row sits now, for Back. */
  offsetOf(recordId: string): number | undefined;
  visibleRecord(): string | undefined;
}
type Anchor = { key: string; index: number } | null;
const anchorOf = (entries: readonly ConversationEntry[]): Anchor => {
  const index = entries.findIndex((e) => e.type === 'record');
  return index >= 0 ? { key: entries[index]!.key, index } : null;
};
const rowSelector = (recordId: string): string => `[data-row-id="${recordId.replace(/["\\]/g, '\\$&')}"]`;

/**
 * The source tabs and conversation, oldest at the top, opened at the newest.
 */
export const ConversationSection = forwardRef<
  ConversationSectionHandle,
  {
    pages: ConversationPages;
    counts: ContactSourceCounts | null;
    total: number;
    filter: ContactInteractionSource | null;
    onFilter(source: ContactInteractionSource | null): void;
    context: RowContext;
    clock: { now: number; timeZone: string; locale?: string | undefined };
    onRange(recordIds: string[]): void;
    initialRecord?: string | undefined;
    initialOffset?: number | undefined;
    holdPosition?: boolean;
  }
>(function ConversationSection(
  {
    pages,
    counts,
    total,
    filter,
    onFilter,
    context,
    clock,
    onRange,
    initialRecord,
    initialOffset,
    holdPosition = false,
  },
  ref,
) {
  const virtuoso = useRef<VirtuosoHandle>(null);
  const section = useRef<HTMLElement>(null);
  const focusFrame = useRef(0);
  const focusTicket = useRef(0);
  useEffect(
    () => () => {
      ++focusTicket.current;
      cancelAnimationFrame(focusFrame.current);
    },
    [filter],
  );
  const entries = useMemo(() => layoutConversation(pages.rows, clock), [pages.rows, clock]);
  // Older records join above the oldest record shown: count down by as many
  // entries as came in before it (a day separator can stay first, so records
  // anchor). Worked out while rendering, so Virtuoso never sees the longer
  // data with the old index for a frame.
  const [shift, setShift] = useState(() => ({ entries, firstIndex: FIRST_INDEX, anchor: anchorOf(entries) }));
  let firstIndex = shift.firstIndex;
  if (shift.entries !== entries) {
    const previous = shift.anchor;
    const now = previous ? entries.findIndex((e) => e.key === previous.key) : -1;
    firstIndex = !previous
      ? FIRST_INDEX
      : now > previous.index
        ? shift.firstIndex - (now - previous.index)
        : shift.firstIndex;
    setShift({ entries, firstIndex, anchor: anchorOf(entries) });
  }
  const [atBottom, setAtBottom] = useState(true);
  const [provenanceAnchor, setProvenanceAnchor] = useState<{ filter: typeof filter; recordId: string }>();
  const restoredProvenance =
    initialRecord ?? (provenanceAnchor?.filter === filter ? provenanceAnchor.recordId : undefined);
  // Pinned to the newest while rows settle (thumbnails, Markdown grow after the
  // first layout). Only the user's own scrolling unpins; reaching the bottom
  // pins again. Opening on a restored record (Back) starts unpinned.
  const pinned = useRef(!initialRecord);
  const userScrolled = useRef(false);
  const bottomChanged = (bottom: boolean) => {
    setAtBottom(bottom);
    if (holdPosition) pinned.current = false;
    else if (bottom && userScrolled.current) pinned.current = true;
    else if (userScrolled.current) pinned.current = false;
  };
  const scrolledByUser = () => {
    userScrolled.current = true;
  };
  const [newCount, setNewCount] = useState(0);

  useEffect(() => {
    if (pages.added && !atBottom) setNewCount((n) => n + pages.added);
  }, [pages.added, pages.rows, atBottom]);
  useEffect(() => {
    if (atBottom) setNewCount(0);
  }, [atBottom]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToRecord(recordId, focus, offset) {
        const index = entries.findIndex((e) => e.type === 'record' && e.row.recordId === recordId);
        if (index < 0) return false;
        pinned.current = false;
        userScrolled.current = false;
        if (focus) setProvenanceAnchor({ filter, recordId });
        const position =
          offset === undefined
            ? { index, align: 'center' as const }
            : { index, align: 'start' as const, offset: -offset };
        virtuoso.current?.scrollToIndex(position);
        // The list renders the row a few frames after scrolling to it, and may
        // replace its node while the scroll settles: keep focus on the row until
        // it has held for a few frames, unless the user moved focus elsewhere.
        const selector = rowSelector(recordId);
        let held = 0;
        const ticket = ++focusTicket.current;
        cancelAnimationFrame(focusFrame.current);
        const attempt = (left: number) =>
          (focusFrame.current = requestAnimationFrame(() => {
            // A scroll of the user's own ends the restore: never pull the list back to the restored record.
            if (focusTicket.current !== ticket || userScrolled.current) return;
            const row = document.querySelector<HTMLElement>(selector);
            const target =
              row?.querySelector<HTMLElement>('.contact-conversation__footer a') ??
              row?.querySelector<HTMLElement>('a') ??
              row;
            const active = document.activeElement;
            const traversing = active instanceof HTMLElement && !!active.closest('.navigation-history__button');
            if (active && active !== document.body && active !== target && !traversing) return;
            if (target && active === target) held++;
            else {
              held = 0;
              if (target) target.focus({ preventScroll: true });
              else if (left % 6 === 0) virtuoso.current?.scrollToIndex(position);
            }
            if (held < 5 && left > 0) attempt(left - 1);
          }));
        if (focus) attempt(90);
        return true;
      },
      offsetOf(recordId) {
        const row = document.querySelector(rowSelector(recordId));
        const scroller = row?.closest('[data-testid="contact-history"]');
        return row && scroller
          ? Math.round(row.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
          : undefined;
      },
      visibleRecord() {
        const scroller = section.current?.querySelector('[data-testid="contact-history"]');
        if (!scroller) return undefined;
        const bounds = scroller.getBoundingClientRect();
        return Array.from(scroller.querySelectorAll<HTMLElement>('[data-row-id]')).find((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          return bottom > bounds.top && top < bounds.bottom;
        })?.dataset.rowId;
      },
    }),
    [entries, filter],
  );
  // With no list on screen, no row is in view: its thumbnails are released.
  const listShown = pages.loaded && !pages.error && pages.rows.length > 0;
  useEffect(() => {
    if (!listShown) onRange([]);
  }, [listShown, onRange]);

  const range = (visible: ListRange) => {
    const shown = entries
      .slice(Math.max(0, visible.startIndex - firstIndex), visible.endIndex - firstIndex + 1)
      .flatMap((e) =>
        e.type === 'record' &&
        !(e.row as ConversationRow).gone &&
        !e.row.chatMessage && // ChatMessageView leases its own visible thumbnails.
        e.row.attachments.attachments.some(
          (a) => (a.kind === 'image' || a.kind === 'sticker') && a.availability === 'available',
        )
          ? [e.row.recordId]
          : [],
      );
    onRange(shown);
  };
  const sources = (Object.keys(counts ?? {}) as ContactInteractionSource[]).sort(
    (a, b) => (counts![b] ?? 0) - (counts![a] ?? 0),
  );
  const initial = initialRecord
    ? entries.findIndex((e) => e.type === 'record' && e.row.recordId === initialRecord)
    : -1;
  // Virtuoso reads its start location only when it first measures rows. Back clears `initialRecord` right after the
  // list mounts, before that measure, and the list would then open on the newest row. Keep the location the list
  // mounted with until the list mounts again.
  const startLocation = useRef<IndexLocationWithAlign | null>(null);
  if (!listShown) startLocation.current = null;
  else
    startLocation.current ??=
      initial < 0
        ? { index: 'LAST', align: 'end' }
        : initialOffset === undefined
          ? { index: initial, align: 'center' }
          : { index: initial, align: 'start', offset: -initialOffset };
  const Header = () => (
    <div className="contact-conversation__start">
      {pages.olderError ? (
        <p role="alert" className="brief-contact__notice">
          Could not load older records: {pages.olderError}{' '}
          <Button variant="ghost" size="compact" type="button" onClick={pages.retry}>
            Retry
          </Button>
        </p>
      ) : null}
      {pages.hasOlder ? (
        <Button
          type="button"
          variant="ghost"
          size="compact"
          className="contact-conversation__older"
          aria-label={pages.loadingOlder ? 'Loading older…' : 'Load older'}
          onClick={pages.loadOlder}
          disabled={pages.loadingOlder}
        >
          <Icon name="expand_less" size={16} />
          {pages.loadingOlder ? 'Loading older…' : 'Load older'}
        </Button>
      ) : pages.rows.length ? (
        <p className="contact-conversation__beginning">Start of the history</p>
      ) : null}
      {pages.rows.length ? (
        <p className="contact-conversation__count brief-visually-hidden">
          Showing the newest {pages.rows.filter((r) => !r.gone).length.toLocaleString()}
          {counts ? ` of ${(filter ? (counts[filter] ?? 0) : total).toLocaleString()}` : ''}
        </p>
      ) : null}
    </div>
  );

  return (
    <section
      ref={section}
      className="contact-conversation"
      data-testid="contact-content"
      aria-label="Conversation history"
    >
      <header className="contact-conversation__header">
        {sources.length ? (
          <ScopeTabs
            label="Show sources"
            className="contact-conversation__filters"
            selected={filter ?? 'all'}
            idPrefix="contact-source-tab"
            controls="contact-history-panel"
            onSelect={(id) => onFilter(id === 'all' ? null : (id as (typeof sources)[number]))}
            tabs={[
              { id: 'all', label: 'All', count: total.toLocaleString() },
              ...sources.map((source) => ({
                id: source as string,
                label: sourceName(source),
                count: (counts![source] ?? 0).toLocaleString(),
              })),
            ]}
          />
        ) : null}
      </header>
      {!pages.loaded ? (
        <p role="status" className="contact-conversation__empty">
          Loading history…
        </p>
      ) : pages.error ? (
        <p role="alert" className="brief-contact__notice">
          Could not load history: {pages.error}{' '}
          <Button variant="ghost" size="compact" type="button" onClick={pages.retry}>
            Retry
          </Button>
        </p>
      ) : !listShown ? (
        <p className="contact-conversation__empty">No records with this person yet.</p>
      ) : (
        <div
          className="contact-conversation__scroller"
          tabIndex={-1}
          data-message-action-scope
          data-testid="contact-history"
          id="contact-history-panel"
          role="tabpanel"
          aria-labelledby={sources.length ? `contact-source-tab-${filter ?? 'all'}` : undefined}
          aria-label={sources.length ? undefined : 'Conversation history'}
          onWheel={scrolledByUser}
          onTouchMove={scrolledByUser}
          onKeyDown={scrolledByUser}
          onPointerDown={scrolledByUser}
        >
          <Virtuoso<ConversationEntry>
            ref={virtuoso}
            style={{ height: '100%', overflowX: 'hidden' }}
            aria-label="Source history, oldest first"
            data={entries}
            firstItemIndex={firstIndex}
            initialTopMostItemIndex={startLocation.current ?? { index: 'LAST', align: 'end' }}
            computeItemKey={(_index, entry) => entry.key}
            followOutput={(bottom) => (bottom && pinned.current && !holdPosition ? 'auto' : false)}
            atBottomStateChange={bottomChanged}
            // Rows grow after the first layout (thumbnails, Markdown): stay on the newest while pinned there.
            totalListHeightChanged={() => {
              if (pinned.current && !holdPosition) virtuoso.current?.scrollToIndex({ index: 'LAST', align: 'end' });
            }}
            rangeChanged={range}
            increaseViewportBy={{ top: 400, bottom: 200 }}
            components={{ Header }}
            itemContent={(_index, entry) => (
              <ConversationEntryView
                entry={
                  entry.type === 'record' && entry.row.recordId === restoredProvenance
                    ? { ...entry, provenanceStart: true }
                    : entry
                }
                context={context}
              />
            )}
          />
          {newCount > 0 && !atBottom ? (
            <Button
              type="button"
              variant="default"
              className="contact-conversation__new"
              onClick={() => {
                pinned.current = true;
                virtuoso.current?.scrollToIndex({ index: 'LAST', align: 'end' });
              }}
            >
              New messages
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
});
