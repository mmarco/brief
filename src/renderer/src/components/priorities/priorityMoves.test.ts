// Value: protects=where a dragged priority lands (add-inbox-priorities task 5.3, spec "The user moves and ranks
// priorities"): the target that `move` receives, the order the page shows while a drag is in progress, and the position
// that assistive technology hears; fails_when=a move inside a quadrant or across quadrants lands at the wrong index, a
// drop on an empty quadrant is lost, a drop at the same place is not recognised, or the announced position is wrong
import { describe, expect, it } from 'vitest';
import {
  applyMove,
  describePlace,
  dragOver,
  dropTarget,
  landing,
  startDrag,
  targetOf,
  mergeOrder,
  orderOf,
  placeOf,
  quadrantDropId,
  quadrantOfDropId,
  sameOrder,
  type QuadrantOrder,
} from './priorityMoves';
import type { Priority, PriorityQuadrant } from '../../../../shared/web/types/priorities';

const make = (id: string, quadrant: PriorityQuadrant, rank: number, text = id): Priority => ({
  id,
  quadrant,
  rank,
  text,
  textUpdatedAt: 1,
  todayMarkedAt: null,
  groupPosition: null,
});

const order = (q1: string[], q2: string[] = [], q3: string[] = [], q4: string[] = []): QuadrantOrder => ({
  1: q1,
  2: q2,
  3: q3,
  4: q4,
});

describe('orderOf', () => {
  it('lists each quadrant by rank', () => {
    expect(orderOf([make('c', 1, 2), make('a', 1, 0), make('x', 4, 0), make('b', 1, 1)])).toEqual(
      order(['a', 'b', 'c'], [], [], ['x']),
    );
  });
});

describe('drop ids', () => {
  it('names a quadrant drop target and reads it back', () => {
    expect(quadrantOfDropId(quadrantDropId(3))).toBe(3);
    expect(quadrantOfDropId('p1')).toBeNull();
    expect(quadrantOfDropId('quadrant-9')).toBeNull();
  });
});

describe('dropTarget and applyMove', () => {
  it('Rank inside a quadrant: the third priority dropped on the first goes to index 0', () => {
    const before = order(['a', 'b', 'c']);
    const target = dropTarget(before, 'c', 'a');
    expect(target).toEqual({ quadrant: 1, index: 0 });
    expect(applyMove(before, 'c', target!)).toEqual(order(['c', 'a', 'b']));
  });

  it('a move downward inside a quadrant gives the final index, as main expects', () => {
    const before = order(['a', 'b', 'c']);
    const target = dropTarget(before, 'a', 'c');
    expect(target).toEqual({ quadrant: 1, index: 2 });
    expect(applyMove(before, 'a', target!)).toEqual(order(['b', 'c', 'a']));
  });

  it('Move to another quadrant: dropped on the second line of a quadrant, it takes the second position', () => {
    const before = order([], ['h', 'g'], [], ['w', 's']);
    const target = dropTarget(before, 's', 'g');
    expect(target).toEqual({ quadrant: 2, index: 1 });
    expect(applyMove(before, 's', target!)).toEqual(order([], ['h', 's', 'g'], [], ['w']));
  });

  it('dropped on an empty quadrant, it is the first line there', () => {
    const before = order(['a', 'b']);
    expect(dropTarget(before, 'b', quadrantDropId(3))).toEqual({ quadrant: 3, index: 0 });
  });

  it('dropped on the open part of another quadrant, it goes last there', () => {
    expect(dropTarget(order(['a'], ['h', 'g']), 'a', quadrantDropId(2))).toEqual({ quadrant: 2, index: 2 });
  });

  it('dropped on the open part of its own quadrant, it goes last there', () => {
    expect(dropTarget(order(['a', 'b', 'c']), 'a', quadrantDropId(1))).toEqual({ quadrant: 1, index: 2 });
  });

  it('gives no target for an unknown priority or drop id', () => {
    expect(dropTarget(order(['a']), 'zz', 'a')).toBeNull();
    expect(dropTarget(order(['a']), 'a', 'zz')).toBeNull();
  });

  it('a drop on itself lands at its own place', () => {
    const before = order(['a', 'b', 'c']);
    expect(dropTarget(before, 'b', 'b')).toEqual(placeOf(before, 'b'));
  });
});

describe('dragOver, targetOf and landing', () => {
  it('gives the place and the count of the quadrant after the move', () => {
    expect(landing(startDrag(order([], ['h', 'g'], [], ['s'])), 's', 'g')).toEqual({ quadrant: 2, index: 1, count: 3 });
    expect(landing(startDrag(order(['a', 'b', 'c'])), 'c', 'a')).toEqual({ quadrant: 1, index: 0, count: 3 });
    expect(landing(startDrag(order(['a'])), 'a', quadrantDropId(4))).toEqual({ quadrant: 4, index: 0, count: 1 });
  });

  it('does not reorder inside one quadrant before the drop', () => {
    const state = startDrag(order(['a', 'b', 'c']));
    expect(dragOver(state, 'c', 'a')).toBe(state);
  });

  it('carries the line into another quadrant and keeps its place there while it stays over the same line', () => {
    const state = dragOver(startDrag(order([], ['h', 'g'], [], ['w', 's'])), 's', 'g');
    expect(state.order).toEqual(order([], ['h', 's', 'g'], [], ['w']));
    expect(targetOf(state, 's', 'g')).toEqual({ quadrant: 2, index: 1 });
    expect(landing(state, 's', 'g')).toEqual({ quadrant: 2, index: 1, count: 3 });
    expect(dragOver(state, 's', 'g')).toBe(state);
    // Over itself after the page draws it in its new place: same target.
    expect(targetOf(state, 's', 's')).toEqual({ quadrant: 2, index: 1 });
  });

  it('sorts inside the new quadrant once the line is over another line there', () => {
    const crossed = dragOver(startDrag(order([], ['h', 'g'], [], ['s'])), 's', 'g');
    const next = dragOver(crossed, 's', 'h');
    expect(next.crossedOver).toBeNull();
    expect(targetOf(next, 's', 'h')).toEqual({ quadrant: 2, index: 0 });
  });

  it('enters an empty quadrant and can go on to the next one', () => {
    const intoEmpty = dragOver(startDrag(order(['a', 'b'], ['h'], [], ['w'])), 'a', quadrantDropId(3));
    expect(intoEmpty.order).toEqual(order(['b'], ['h'], ['a'], ['w']));
    expect(landing(intoEmpty, 'a', quadrantDropId(3))).toEqual({ quadrant: 3, index: 0, count: 1 });
    const intoNeither = dragOver(intoEmpty, 'a', 'w');
    expect(intoNeither.order).toEqual(order(['b'], ['h'], [], ['a', 'w']));
  });
});

describe('describePlace', () => {
  it('names the text, the position and the quadrant', () => {
    expect(describePlace('Define pricing increments', { index: 1, count: 3 }, 'Important and not urgent')).toBe(
      'Define pricing increments, position 2 of 3 in Important and not urgent',
    );
  });
});

describe('mergeOrder and sameOrder', () => {
  it('keeps the draft order, drops ids that are gone, and adds new ids last in their saved quadrant', () => {
    const draft = order(['c', 'a', 'b'], ['gone']);
    const saved = order(['a', 'b', 'c'], ['new']);
    expect(mergeOrder(draft, saved)).toEqual(order(['c', 'a', 'b'], ['new']));
  });

  it('compares two orders', () => {
    expect(sameOrder(order(['a', 'b']), order(['a', 'b']))).toBe(true);
    expect(sameOrder(order(['a', 'b']), order(['b', 'a']))).toBe(false);
    expect(sameOrder(order(['a']), order([], ['a']))).toBe(false);
  });
});
