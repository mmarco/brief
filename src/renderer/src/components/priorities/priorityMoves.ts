/**
 * Where a dragged priority lands (add-inbox-priorities, spec "The user moves and ranks priorities"). The page keeps the
 * order of each quadrant as a list of ids. A drop on a line takes that line's place; a drop on the open part of a
 * quadrant (an empty quadrant, or the space below its lines) goes last there. The target is the 0-based position in the
 * target quadrant after the move, which is the `index` that main's `movePriority` expects: main takes the priority out
 * of its quadrant first, then inserts it at that index.
 */
import type { Priority, PriorityQuadrant } from '../../../../shared/web/types/priorities';

const QUADRANT_IDS: readonly PriorityQuadrant[] = [1, 2, 3, 4];

/** The ids of each quadrant's priorities, in display order. */
export type QuadrantOrder = Readonly<Record<PriorityQuadrant, readonly string[]>>;

/** A place in a quadrant: `index` is 0-based. */
export interface PriorityPlace {
  quadrant: PriorityQuadrant;
  index: number;
}

const DROP_PREFIX = 'quadrant-';

/** The drop id of a quadrant's open part. Priority ids never take this form. */
export const quadrantDropId = (quadrant: PriorityQuadrant): string => `${DROP_PREFIX}${quadrant}`;

export function quadrantOfDropId(id: string | number): PriorityQuadrant | null {
  const text = String(id);
  if (!text.startsWith(DROP_PREFIX)) return null;
  const quadrant = Number(text.slice(DROP_PREFIX.length));
  return QUADRANT_IDS.find((q) => q === quadrant) ?? null;
}

export function orderOf(priorities: readonly Priority[]): QuadrantOrder {
  const ids = (quadrant: PriorityQuadrant): string[] =>
    priorities
      .filter((p) => p.quadrant === quadrant)
      .sort((a, b) => a.rank - b.rank)
      .map((p) => p.id);
  return { 1: ids(1), 2: ids(2), 3: ids(3), 4: ids(4) };
}

export function placeOf(order: QuadrantOrder, id: string): PriorityPlace | null {
  for (const quadrant of QUADRANT_IDS) {
    const index = order[quadrant].indexOf(id);
    if (index >= 0) return { quadrant, index };
  }
  return null;
}

/** Where `activeId` lands when it is dropped on `overId` (a priority id or a quadrant drop id), or null. */
export function dropTarget(order: QuadrantOrder, activeId: string, overId: string | number): PriorityPlace | null {
  const from = placeOf(order, activeId);
  if (!from) return null;
  const openQuadrant = quadrantOfDropId(overId);
  if (openQuadrant !== null) {
    const length = order[openQuadrant].length;
    return { quadrant: openQuadrant, index: openQuadrant === from.quadrant ? length - 1 : length };
  }
  return placeOf(order, String(overId));
}

/** The order after `id` moves to `to`. */
export function applyMove(order: QuadrantOrder, id: string, to: PriorityPlace): QuadrantOrder {
  const next = { 1: [...order[1]], 2: [...order[2]], 3: [...order[3]], 4: [...order[4]] };
  const from = placeOf(order, id);
  if (from) next[from.quadrant].splice(from.index, 1);
  const target = next[to.quadrant];
  target.splice(Math.min(to.index, target.length), 0, id);
  return next;
}

/**
 * A drag in progress: the order the page shows, and the drop id that last carried the line into another quadrant. A
 * line enters another quadrant at the place of the line it is over, so while it stays over that line it keeps the
 * place it took there. Inside one quadrant the page does not reorder until the drop (the sortable list shows it).
 */
export interface DragState {
  order: QuadrantOrder;
  crossedOver: string | number | null;
}

export const startDrag = (order: QuadrantOrder): DragState => ({ order, crossedOver: null });

/** Where `activeId` lands when the drag ends over `overId`. */
export function targetOf(state: DragState, activeId: string, overId: string | number): PriorityPlace | null {
  return overId === state.crossedOver ? placeOf(state.order, activeId) : dropTarget(state.order, activeId, overId);
}

/** The drag state after the line moves over `overId`: it changes quadrant when `overId` is in another quadrant. */
export function dragOver(state: DragState, activeId: string, overId: string | number): DragState {
  if (overId === state.crossedOver || overId === activeId) return state;
  const from = placeOf(state.order, activeId);
  const to = dropTarget(state.order, activeId, overId);
  if (!from || !to) return state;
  if (from.quadrant === to.quadrant) return state.crossedOver === null ? state : { ...state, crossedOver: null };
  return { order: applyMove(state.order, activeId, to), crossedOver: overId };
}

/** The place `activeId` takes when the drag ends over `overId`, with the number of lines in that quadrant then. */
export function landing(
  state: DragState,
  activeId: string,
  overId: string | number,
): (PriorityPlace & { count: number }) | null {
  const target = targetOf(state, activeId, overId);
  if (!target) return null;
  const after = applyMove(state.order, activeId, target);
  const place = placeOf(after, activeId);
  return place && { ...place, count: after[place.quadrant].length };
}

/** The words assistive technology hears for a place, for example "Ship it, position 2 of 3 in Neither". */
export function describePlace(text: string, place: { index: number; count: number }, quadrantTitle: string): string {
  return `${text}, position ${place.index + 1} of ${place.count} in ${quadrantTitle}`;
}

/**
 * A draft order checked against the saved one: ids that are gone leave, and new ids join last in their saved
 * quadrant. A re-read during a drag never moves the line the user holds.
 */
export function mergeOrder(draft: QuadrantOrder, saved: QuadrantOrder): QuadrantOrder {
  const known = new Set(QUADRANT_IDS.flatMap((q) => saved[q]));
  const drafted = new Set(QUADRANT_IDS.flatMap((q) => draft[q]));
  const merge = (q: PriorityQuadrant): string[] => [
    ...draft[q].filter((id) => known.has(id)),
    ...saved[q].filter((id) => !drafted.has(id)),
  ];
  return { 1: merge(1), 2: merge(2), 3: merge(3), 4: merge(4) };
}

export function sameOrder(a: QuadrantOrder, b: QuadrantOrder): boolean {
  return QUADRANT_IDS.every((q) => a[q].length === b[q].length && a[q].every((id, i) => b[q][i] === id));
}
