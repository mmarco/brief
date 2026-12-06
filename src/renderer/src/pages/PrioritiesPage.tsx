/**
 * The Priorities page (add-inbox-priorities D10): Brief's home route `/` and the catch-all of `App.tsx`, the page the
 * navigation, the launch fallback and the error page's Reload open. It reads the priorities through `usePriorities`
 * and shows the 4 quadrants; opening it makes no model request and starts nothing.
 *
 * Moves (task 5.3, spec "The user moves and ranks priorities"): one drag and drop context holds the 4 sortable
 * quadrants, so a line can go to another place in its quadrant or into another quadrant, with the pointer or with the
 * keyboard (Space or Enter picks up, the arrow keys move, Space or Enter drops, Escape cancels). While a drag is in
 * progress the page shows the line at the place it would take; a re-read does not reset that. The drop calls `move`
 * once (a drop at the same place calls nothing). From the drop until the re-read after the saved move, the page keeps
 * the new order and starts no new drag. A move that does not save puts the line back, its quadrant says "Could not
 * save. Try again." and its handle takes the focus. A read-back that fails after a saved move unlocks the moves and
 * shows "Could not read your priorities." with Retry, as a first read that fails does. dnd-kit's live
 * region says each new place, for example "Ship it, position 2 of 3 in Neither".
 *
 * Today (task 5.4, specs "The user marks priorities for today" and "A new day asks to keep or reset"; Subframe mock
 * Priorities, pages 1 and 1b): each line of each quadrant has its Today mark. While a line has a mark, the header
 * offers Clear today's focus; with no mark the button is absent. While main says there is something to ask
 * (`view.dayPrompt`), the new-day band shows above the quadrants. The page only sends the user's choice and shows the
 * re-read: main decides what Keep and Reset change, and leaving the page with no choice sends nothing. When Clear
 * today's focus or the band leaves and the focus falls to the page body, the page heading takes the focus.
 *
 * Matcher status (task 5.5): one quiet line under the title says the matcher's state (`PriorityMatchingStatusLine`);
 * while matching is idle, or before the first read, the header has only the title.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  KeyboardCode,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type Announcements,
  type ClientRect,
  type CollisionDetection,
  type DragCancelEvent,
  type DragEndEvent,
  type DragOverEvent,
  type KeyboardCoordinateGetter,
  type ScreenReaderInstructions,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { Button } from '../components/ui/button';
import { PriorityDayPrompt } from '../components/priorities/PriorityDayPrompt';
import { noticeText } from '../components/priorities/PriorityLine';
import { PriorityMatchingStatusLine, showsMatchingStatus } from '../components/priorities/PriorityMatchingStatusLine';

/** The line under the title: what priorities do. */
export const PRIORITIES_DEK = 'Your priorities decide which messages Inbox shows under Needs your attention.';
import { PriorityQuadrant, QUADRANTS } from '../components/priorities/PriorityQuadrant';
import {
  applyMove,
  describePlace,
  dragOver,
  landing,
  mergeOrder,
  orderOf,
  placeOf,
  quadrantDropId,
  quadrantOfDropId,
  sameOrder,
  startDrag,
  targetOf,
  type DragState,
  type QuadrantOrder,
} from '../components/priorities/priorityMoves';
import { usePriorities } from '../components/priorities/usePriorities';
import { usePriorityMatchingStatus } from '../components/priorities/usePriorityMatchingStatus';
import type { Priority, PriorityQuadrant as QuadrantId } from '../../../shared/web/types/priorities';
import '../styles/priorities.css';

const titleOf = (quadrant: QuadrantId): string => QUADRANTS.find((q) => q.id === quadrant)!.title;

const INSTRUCTIONS: ScreenReaderInstructions = {
  draggable:
    'To move a priority, press Space or Enter. Use the arrow keys to move it up, down or to another quadrant. ' +
    'Press Space or Enter to drop it, or Escape to cancel.',
};

/**
 * A line over another line wins over the open part of a quadrant, so a line in a list takes that line's place and the
 * open part catches a drop on an empty quadrant or below the lines. The pointer decides when there is one; the
 * keyboard sensor has no pointer, so the moved line's box decides.
 */
const collisionDetection: CollisionDetection = (args) => {
  const underPointer = pointerWithin(args);
  const hits = underPointer.length > 0 ? underPointer : rectIntersection(args);
  const lines = hits.filter((hit) => quadrantOfDropId(hit.id) === null);
  return lines.length > 0 ? lines : hits;
};

/**
 * The sortable keyboard coordinates, with 2 limits on the places they choose from:
 * - Never the open part of the quadrant that holds the line. It starts at its top rule, above the first line, so for
 *   Up from the first line it was the nearest place, and one press did not move the line. The line reaches every place
 *   in its own quadrant over the other lines.
 * - Up and Down stay in the line's column; Left and Right stay in its row. dnd-kit compares only the top (or the left)
 *   edge, so Up from a top-row quadrant could go into the other top-row quadrant, and Down from a short quadrant into
 *   its longer neighbour. A place belongs to the column or row of its quadrant's section, so Right from a low line
 *   still reaches an empty quadrant whose open part ends higher. With nothing left in that direction, nothing moves.
 * `quadrantOf` names the quadrant that holds a line now; `sectionOf` gives a quadrant's box on the page.
 */
function keyboardCoordinates(
  quadrantOf: (id: UniqueIdentifier) => QuadrantId | null,
  sectionOf: (quadrant: QuadrantId) => ClientRect | null,
): KeyboardCoordinateGetter {
  return (event, args) => {
    const { active, collisionRect, droppableRects } = args.context;
    if (!active || !collisionRect) return sortableKeyboardCoordinates(event, args);
    const own = quadrantOf(active.id);
    const upOrDown = event.code === KeyboardCode.Up || event.code === KeyboardCode.Down;
    const leftOrRight = event.code === KeyboardCode.Left || event.code === KeyboardCode.Right;
    const rects = new Map<UniqueIdentifier, ClientRect>();
    for (const [id, rect] of droppableRects) {
      if (own !== null && id === quadrantDropId(own)) continue;
      const quadrant = quadrantOfDropId(id) ?? quadrantOf(id);
      const area = (quadrant !== null && sectionOf(quadrant)) || rect;
      if (upOrDown && !(area.left < collisionRect.right && area.right > collisionRect.left)) continue;
      if (leftOrRight && !(area.top < collisionRect.bottom && area.bottom > collisionRect.top)) continue;
      rects.set(id, rect);
    }
    return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableRects: rects } });
  };
}

export function PrioritiesPage(): JSX.Element {
  const { view, error, retry, add, editText, remove, move, setToday, clearToday, answerDayPrompt } = usePriorities();
  const matchingStatus = usePriorityMatchingStatus();
  /** True after Clear today's focus did not save, until the next try. */
  const [clearFailed, setClearFailed] = useState(false);
  const saved = useMemo(() => (view ? orderOf(view.priorities) : null), [view]);
  const byId = useMemo(() => new Map(view?.priorities.map((p) => [p.id, p])), [view]);
  /** The drag in progress, or the order of a drop until its move is read back; null shows the saved order. */
  const [drag, setDrag] = useState<DragState | null>(null);
  /**
   * True from a drop until its move is read back (or fails): no new drag starts, so the next move starts from the saved
   * order, and the page shows the dropped order meanwhile.
   */
  const [moveLocked, setMoveLocked] = useState(false);
  const [failedIn, setFailedIn] = useState<QuadrantId | null>(null);
  /** A move saved: the next re-read shows it, so the page drops its own order and unlocks moves then. */
  const awaitingRead = useRef(false);
  /** True when the read-back after a saved move failed, until a read lands. */
  const [readBackFailed, setReadBackFailed] = useState(false);
  const shownView = useRef(view);
  /**
   * The priority whose handle takes the focus after the next render: after a keyboard drop or cancel, and after a
   * failed move put its line back. It takes the focus only from the page body (see the effect below).
   */
  const refocus = useRef<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  /** False until the held line is first over another place: dnd-kit reports it over itself right after pick up. */
  const hasMoved = useRef(false);

  const order: QuadrantOrder | null = saved && (drag ? mergeOrder(drag.order, saved) : saved);
  // The handlers and the announcements read the latest state; a handler also writes it before React renders again.
  const latest = useRef({ drag: drag && order ? { ...drag, order } : null, saved, byId });
  latest.current = { drag: drag && order ? { ...drag, order } : null, saved, byId };

  // The read-back after a saved move ends the lock; a failed one (the hook's error) ends it too, and says so.
  useEffect(() => {
    const landed = shownView.current !== view;
    shownView.current = view;
    if (landed) setReadBackFailed(false);
    if (!awaitingRead.current || !(landed || error !== null)) return;
    awaitingRead.current = false;
    setDrag(null);
    setMoveLocked(false);
    if (!landed) setReadBackFailed(true);
  }, [view, error]);

  // A line that changes quadrant remounts, and the focus falls to the page body: after a keyboard drop or cancel, and
  // after a failed move, its handle takes the focus back from there. This runs right after the render, never later, and
  // a focus the user put elsewhere stays. dnd-kit's own focus restore is off (`restoreFocus: false`): it focused the
  // handle in the next animation frame without this check, so a late frame took the focus the user had moved.
  useEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) return;
    const handles = grid.current?.querySelectorAll<HTMLElement>('[data-move-handle]') ?? [];
    [...handles].find((handle) => handle.dataset.moveHandle === id)?.focus();
  });

  const coordinateGetter = useMemo(
    () =>
      keyboardCoordinates(
        (id) => {
          const state = latest.current.drag;
          return (state && placeOf(state.order, String(id))?.quadrant) ?? null;
        },
        (quadrant) =>
          grid.current?.querySelector(`section[data-quadrant="${quadrant}"]`)?.getBoundingClientRect() ?? null,
      ),
    [],
  );
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  );

  const announcements = useMemo((): Announcements => {
    const textOf = (id: UniqueIdentifier): string => latest.current.byId.get(String(id))?.text ?? '';
    const said = (id: UniqueIdentifier, place: { quadrant: QuadrantId; index: number; count: number } | null) =>
      place ? describePlace(textOf(id), place, titleOf(place.quadrant)) : textOf(id);
    const savedPlace = (id: UniqueIdentifier) => {
      const { saved: order } = latest.current;
      const place = order && placeOf(order, String(id));
      return order && place ? { ...place, count: order[place.quadrant].length } : null;
    };
    const over = (id: UniqueIdentifier, overId: UniqueIdentifier) => {
      const { drag: state } = latest.current;
      return state ? landing(state, String(id), overId) : null;
    };
    const pickedUp = (id: UniqueIdentifier): string => `Picked up ${said(id, savedPlace(id))}`;
    return {
      onDragStart: ({ active }) => pickedUp(active.id),
      onDragOver: ({ active, over: target }) => {
        if (!target) return `${textOf(active.id)} is not over a quadrant`;
        return hasMoved.current ? said(active.id, over(active.id, target.id)) : pickedUp(active.id);
      },
      onDragEnd: ({ active, over: target }) =>
        `Dropped ${said(active.id, (target && over(active.id, target.id)) ?? savedPlace(active.id))}`,
      onDragCancel: ({ active }) => `Move cancelled. ${said(active.id, savedPlace(active.id))}`,
    };
  }, []);

  const write = (next: DragState | null): void => {
    latest.current = { ...latest.current, drag: next };
    setDrag(next);
  };

  const onDragStart = (): void => {
    hasMoved.current = false;
    setFailedIn(null);
    if (order) write(startDrag(order));
  };

  const onDragOver = ({ active, over }: DragOverEvent): void => {
    const state = latest.current.drag;
    if (!over || !state) return;
    if (over.id !== active.id) hasMoved.current = true;
    const next = dragOver(state, String(active.id), over.id);
    if (next !== state) write(next);
  };

  /** After a keyboard drag ends, the handle gets the focus back if it fell to the page body. */
  const restoreKeyboardFocus = ({ active, activatorEvent }: DragEndEvent | DragCancelEvent): void => {
    if (activatorEvent instanceof KeyboardEvent) refocus.current = String(active.id);
  };

  const onDragEnd = (event: DragEndEvent): void => {
    restoreKeyboardFocus(event);
    const { active, over } = event;
    const { drag: state, saved: before } = latest.current;
    const id = String(active.id);
    const to = state && over ? targetOf(state, id, over.id) : null;
    const from = before && placeOf(before, id);
    if (!state || !to || !from || (to.quadrant === from.quadrant && to.index === from.index)) {
      write(null);
      return;
    }
    // The line now holds the place of the drop id, so the drop's announcement reads that place.
    write({ order: applyMove(state.order, id, to), crossedOver: over!.id });
    setMoveLocked(true);
    void move(id, to).then((result) => {
      const { drag: shown, saved: now } = latest.current;
      // A read-back that landed before the reply already shows the move: there is nothing more to wait for.
      if (result?.ok && !(shown && now && sameOrder(shown.order, now))) {
        awaitingRead.current = true;
        return;
      }
      if (!result?.ok) {
        refocus.current = id;
        setFailedIn(from.quadrant);
      }
      write(null);
      setMoveLocked(false);
    });
  };

  const linesOf = (quadrant: QuadrantId): Priority[] =>
    (order?.[quadrant] ?? []).flatMap((id, rank) => {
      const priority = byId.get(id);
      return priority ? [{ ...priority, quadrant, rank }] : [];
    });

  const anyMarked = view?.priorities.some((priority) => priority.todayMarkedAt !== null) ?? false;
  const askDay = view?.dayPrompt ?? false;
  const heading = useRef<HTMLHeadingElement>(null);
  const shownBefore = useRef({ anyMarked, askDay });
  // Clear today's focus leaves with the last mark (and comes back with no old sentence); the band leaves after an
  // answer. A focus that fell to the page body with the control goes to the page heading; a focus the user put
  // elsewhere stays.
  useEffect(() => {
    if (!anyMarked) setClearFailed(false);
    const before = shownBefore.current;
    shownBefore.current = { anyMarked, askDay };
    if (!(before.anyMarked && !anyMarked) && !(before.askDay && !askDay)) return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) heading.current?.focus();
  }, [anyMarked, askDay]);
  /** True while a clear waits for its answer: a double click sends one clear. */
  const clearing = useRef(false);
  const clearFocus = async (): Promise<void> => {
    if (clearing.current) return;
    clearing.current = true;
    setClearFailed(false);
    const result = await clearToday();
    clearing.current = false;
    setClearFailed(!result?.ok);
  };

  // No raw error text: the hook's error can be a long technical string.
  const readFailure = (
    <p role="alert" className="brief-ui-field__error" data-testid="priorities-read-error">
      Could not read your priorities.{' '}
      <Button size="compact" variant="secondary" onClick={retry}>
        Retry
      </Button>
    </p>
  );

  return (
    <main className="page brief-priorities" data-testid="priorities-page">
      <header className="page__header brief-priorities__header">
        <div className="brief-priorities__heading">
          <h1 ref={heading} className="page__title" tabIndex={-1}>
            Priorities
          </h1>
          {/* One line under the title: what priorities do, or the matcher's state while it has one to show. */}
          {!showsMatchingStatus(matchingStatus) && (
            <p className="brief-priorities__status" data-testid="priorities-dek">
              {PRIORITIES_DEK}
            </p>
          )}
          <PriorityMatchingStatusLine status={matchingStatus} />
        </div>
        {anyMarked && (
          <div className="brief-priorities__header-actions">
            {clearFailed && (
              <p role="alert" className="brief-ui-field__error">
                {noticeText({ kind: 'failed' })}
              </p>
            )}
            <Button size="compact" variant="secondary" onClick={() => void clearFocus()}>
              Clear today&apos;s focus
            </Button>
          </div>
        )}
      </header>
      {askDay && view && <PriorityDayPrompt onAnswer={answerDayPrompt} view={view} />}
      {view && readBackFailed && readFailure}
      {view ? (
        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
          accessibility={{ announcements, screenReaderInstructions: INSTRUCTIONS, restoreFocus: false }}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={(event) => {
            restoreKeyboardFocus(event);
            write(null);
          }}
        >
          <div ref={grid} className="brief-priorities__grid">
            {QUADRANTS.map(({ id }) => (
              <PriorityQuadrant
                key={id}
                quadrant={id}
                priorities={linesOf(id)}
                onAdd={add}
                onEditText={editText}
                onRemove={remove}
                movesDisabled={moveLocked}
                moveFailed={failedIn === id}
                onSetToday={setToday}
              />
            ))}
          </div>
        </DndContext>
      ) : (
        error && readFailure
      )}
    </main>
  );
}
