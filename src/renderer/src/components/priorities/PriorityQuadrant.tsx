/**
 * One quadrant of the Priorities page (add-inbox-priorities, spec "Priorities is a page in the left navigation" and
 * "The user writes priorities as free text"): its title and subtitle, its priorities in rank order, and a last line
 * where the user writes a new priority. Enter adds the text at the end and keeps the focus in the new line. A refusal
 * (main refuses a text over 200 characters; the field sets no limit) or a failed save ("Could not save. Try again.")
 * shows under the new line and keeps the typed text. With `onSetToday` (task 5.4) each line ends with its Today mark
 * and the header with the "Today" column head over the marks. After a saved Remove, once the re-read takes the line
 * away, the focus goes to the next line's text, else the previous line's, else the new line; a focus the user moved
 * elsewhere stays.
 *
 * Moves (task 5.3, spec "The user moves and ranks priorities"): the lines are one sortable list of the page's drag and
 * drop context, and the open part of the quadrant (the lines and the new line) is a drop target, so a line can go into
 * an empty quadrant. Each line starts a drag only from its handle, never from its text.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { PriorityLine, noticeFor, noticeText, type PriorityLineProps, type PriorityNotice } from './PriorityLine';
import { quadrantDropId } from './priorityMoves';
import type { PrioritiesData } from './usePriorities';
import type { Priority, PriorityQuadrant as QuadrantId } from '../../../../shared/web/types/priorities';

/**
 * The quadrants in page order, with the spec's title and subtitle. The two not important quadrants are the quiet row:
 * the mock sets them on Paper below the Surface row.
 */
export const QUADRANTS: ReadonlyArray<{ id: QuadrantId; title: string; subtitle: string; quiet: boolean }> = [
  { id: 1, title: 'Urgent and important', subtitle: 'Do these.', quiet: false },
  { id: 2, title: 'Important and not urgent', subtitle: 'Build toward these.', quiet: false },
  { id: 3, title: 'Urgent and not important', subtitle: 'Keep off my desk.', quiet: true },
  { id: 4, title: 'Neither', subtitle: 'Someday.', quiet: true },
];

export interface PriorityQuadrantProps {
  quadrant: QuadrantId;
  /** This quadrant's priorities, in any order: the quadrant sorts them by rank. */
  priorities: readonly Priority[];
  onAdd: PrioritiesData['add'];
  onEditText: PrioritiesData['editText'];
  onRemove: PrioritiesData['remove'];
  /** True from a drop until its move is read back or fails: no new drag starts. */
  movesDisabled?: boolean | undefined;
  /** True after a move out of this quadrant did not save: the line is back here and the quadrant says so. */
  moveFailed?: boolean | undefined;
  /** Sets or clears a line's Today mark. With it each line has its mark and the header its Today column head. */
  onSetToday?: PrioritiesData['setToday'] | undefined;
}

export function PriorityQuadrant({
  quadrant,
  priorities,
  onAdd,
  onEditText,
  onRemove,
  movesDisabled = false,
  moveFailed = false,
  onSetToday,
}: PriorityQuadrantProps): JSX.Element {
  const { title, subtitle, quiet } = QUADRANTS.find((q) => q.id === quadrant)!;
  const titleId = useId();
  const messageId = useId();
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<PriorityNotice | null>(null);
  const adding = useRef(false);
  /** The Today mark of the ready line of an empty quadrant: the new priority gets it when it is saved. */
  const [newToday, setNewToday] = useState(false);
  const ordered = useMemo(() => [...priorities].sort((a, b) => a.rank - b.rank), [priorities]);
  const ids = useMemo(() => ordered.map((priority) => priority.id), [ordered]);
  const empty = ordered.length === 0;
  const { setNodeRef: setDropRef } = useDroppable({ id: quadrantDropId(quadrant) });
  const section = useRef<HTMLElement>(null);
  const newLine = useRef<HTMLTextAreaElement>(null);
  const shownIds = useRef(ids);
  shownIds.current = ids;
  /** A saved Remove whose line the re-read has not taken away yet, with the lines around it then. */
  const removed = useRef<{ id: string; next: string | null; previous: string | null } | null>(null);

  /** Once the removed line is gone, moves the focus that fell to the page body with it. */
  const focusAfterRemove = (): void => {
    const pending = removed.current;
    if (!pending || shownIds.current.includes(pending.id)) return;
    removed.current = null;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) return;
    const lineText = (id: string | null): HTMLTextAreaElement | null =>
      id !== null && shownIds.current.includes(id)
        ? ([...(section.current?.querySelectorAll<HTMLElement>('[data-move-handle]') ?? [])]
            .find((handle) => handle.dataset.moveHandle === id)
            ?.closest('li')
            ?.querySelector('textarea') ?? null)
        : null;
    (lineText(pending.next) ?? lineText(pending.previous) ?? newLine.current)?.focus();
  };
  useEffect(focusAfterRemove, [ids]);

  const remove: PrioritiesData['remove'] = async (id) => {
    const at = shownIds.current.indexOf(id);
    const around = { next: shownIds.current[at + 1] ?? null, previous: at > 0 ? shownIds.current[at - 1]! : null };
    const result = await onRemove(id);
    if (result?.ok) {
      removed.current = { id, ...around };
      focusAfterRemove();
    }
    return result;
  };

  const add = async (): Promise<void> => {
    const text = draft.trim();
    if (text === '' || adding.current) return;
    adding.current = true;
    setNotice(null);
    const result = await onAdd(quadrant, text);
    adding.current = false;
    setNotice(noticeFor(result));
    if (result?.ok) {
      setDraft('');
      if (newToday && onSetToday) void onSetToday(result.priority.id, true);
      setNewToday(false);
    }
  };

  return (
    <section
      ref={section}
      className={`brief-priorities__quadrant${quiet ? ' brief-priorities__quadrant--quiet' : ''}`}
      data-empty={empty ? 'true' : undefined}
      data-quadrant={quadrant}
      aria-labelledby={titleId}
    >
      <header className="brief-priorities__quadrant-head">
        <div className="brief-priorities__quadrant-names">
          <h2 id={titleId} className="brief-priorities__quadrant-title">
            {title}
          </h2>
          <p className="brief-priorities__quadrant-subtitle">{subtitle}</p>
        </div>
        {/* Each mark carries its own name ("Today: <text>"), so the column head is for the eye only. */}
        {onSetToday && (
          <span className="brief-priorities__today-head" aria-hidden="true">
            Today
          </span>
        )}
      </header>
      {moveFailed && (
        <p role="alert" className="brief-ui-field__error">
          {noticeText({ kind: 'failed' })}
        </p>
      )}
      <div ref={setDropRef} className="brief-priorities__lines">
        <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={movesDisabled}>
          {ordered.length > 0 && (
            <ul className="brief-priorities__list">
              {ordered.map((priority) => (
                <SortablePriorityLine
                  key={priority.id}
                  priority={priority}
                  quadrantTitle={title}
                  onEditText={onEditText}
                  onRemove={remove}
                  onSetToday={onSetToday}
                />
              ))}
            </ul>
          )}
        </SortableContext>
        <div className="brief-priorities__line brief-priorities__line--new">
          {/* An empty quadrant shows its new line as a whole line, with the handle and the Today mark, so the line
              reads as a field to type in. The handle is for the eye only: there is nothing to move yet. */}
          <span className="brief-priorities__handle-space" aria-hidden="true">
            {empty && <Icon name="drag_indicator" size={18} />}
          </span>
          <div className="brief-priorities__line-body">
            <textarea
              ref={newLine}
              className="brief-priorities__text"
              rows={1}
              value={draft}
              placeholder="Write what matters…"
              aria-label={`New priority in ${title}`}
              aria-describedby={notice ? messageId : undefined}
              onChange={(event) => {
                setDraft(event.target.value);
                setNotice(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void add();
                }
              }}
            />
            {notice && (
              <p id={messageId} role="alert" className="brief-ui-field__error">
                {noticeText(notice)}
              </p>
            )}
          </div>
          {empty && onSetToday && (
            <label className="brief-priorities__today">
              <input
                type="checkbox"
                checked={newToday}
                aria-label={`Today: new priority in ${title}`}
                onChange={(event) => setNewToday(event.target.checked)}
              />
            </label>
          )}
        </div>
      </div>
    </section>
  );
}

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** The lines around a moving line slide in 150ms, and not at all under reduced motion (DESIGN.md). */
const SLIDE = { duration: 150, easing: 'ease' };

/** A line of the sortable list: the handle starts a drag with the pointer or the keyboard (Space or Enter). */
function SortablePriorityLine(
  props: Omit<PriorityLineProps, 'leading' | 'lineRef' | 'style' | 'dragging'>,
): JSX.Element {
  const { priority } = props;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: priority.id,
    transition: reducedMotion() ? null : SLIDE,
  });
  return (
    <PriorityLine
      {...props}
      lineRef={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      dragging={isDragging}
      leading={
        <IconButton
          ref={setActivatorNodeRef}
          size="compact"
          label={`Move ${priority.text}`}
          className="brief-priorities__handle"
          data-move-handle={priority.id}
          {...attributes}
          {...listeners}
        >
          <Icon name="drag_indicator" size={18} />
        </IconButton>
      }
    />
  );
}
