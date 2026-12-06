import { describe, expect, it } from 'vitest';
import { reduceNavigationHistory, type NavigationHistoryState, type NavigationVisit } from './navigationHistory';

const empty: NavigationHistoryState = { visits: [], index: -1 };
const visit = (id: string, screenKey = `reader:${id}`, href = `/content/${id}`): NavigationVisit => ({
  id,
  screenKey,
  href,
  label: `Record ${id}`,
});
const open = (
  state: NavigationHistoryState,
  next: NavigationVisit,
  intent: 'root' | 'drilldown' | 'update' = 'drilldown',
) => reduceNavigationHistory(state, { type: 'navigate', intent, visit: next });

describe('reduceNavigationHistory', () => {
  it('resets on root even when the destination is already current', () => {
    const withTwo = open(open(empty, visit('a'), 'root'), visit('b'));
    const reset = open(withTwo, visit('b', 'reader:b', '/content/b?selected=2'), 'root');
    expect(reset.visits).toEqual([visit('b', 'reader:b', '/content/b?selected=2')]);
    expect(reset.index).toBe(0);
    expect(withTwo.visits).toHaveLength(2);
  });

  it('stops at traversal boundaries and restores the original visit identity', () => {
    const state = open(open(empty, visit('a'), 'root'), visit('b'));
    const back = reduceNavigationHistory(state, { type: 'traverse', delta: -1 });
    expect(back.visits[back.index]!.id).toBe('a');
    expect(reduceNavigationHistory(back, { type: 'traverse', delta: -1 })).toBe(back);
    expect(
      reduceNavigationHistory(reduceNavigationHistory(back, { type: 'traverse', delta: 1 }), {
        type: 'traverse',
        delta: 1,
      }),
    ).toEqual(state);
  });

  it('updates a repeated current destination without appending or discarding forward visits', () => {
    const state = open(open(open(empty, visit('a'), 'root'), visit('b')), visit('c'));
    const back = reduceNavigationHistory(state, { type: 'traverse', delta: -1 });
    const updated = open(back, visit('replacement', 'reader:b', '/content/b?message=4'));
    expect(updated.visits.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(updated.visits[1]!.href).toBe('/content/b?message=4');
    expect(updated.index).toBe(1);
    const explicitUpdate = open(updated, visit('ignored', 'reader:b2', '/content/b?message=5'), 'update');
    expect(explicitUpdate.visits.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(explicitUpdate.visits[1]).toMatchObject({ screenKey: 'reader:b2', href: '/content/b?message=5' });
  });

  it('prunes the forward branch after a different drill-down', () => {
    const abc = open(open(open(empty, visit('a'), 'root'), visit('b')), visit('c'));
    const atB = reduceNavigationHistory(abc, { type: 'traverse', delta: -1 });
    const branched = open(atB, visit('d'));
    expect(branched.visits.map((item) => item.id)).toEqual(['a', 'b', 'd']);
    expect(branched.index).toBe(2);
  });

  it('coalesces adjacent identities on reader dismissal and retains unrelated Forward', () => {
    const ask = visit('ask', 'ask:q', '/ask/q');
    const a = visit('a', 'reader:a');
    const b = visit('b', 'reader:b');
    const atA = reduceNavigationHistory(open(open(open(empty, ask, 'root'), a), b), { type: 'traverse', delta: -1 });
    const closed = open(atA, visit('dismissed', 'ask:q', '/ask/q?thread=none'), 'update');
    expect(closed.visits.map((item) => item.screenKey)).toEqual(['ask:q', 'reader:b']);
    expect(closed.index).toBe(0);
    expect(closed.visits[0]!.href).toBe('/ask/q?thread=none');
    expect(closed.visits[1]).toEqual(b);
  });

  it('updates only held labels and canonical addresses', () => {
    const state = open(open(empty, visit('a'), 'root'), visit('b'));
    const named = reduceNavigationHistory(state, { type: 'label', visitId: 'a', label: 'Alice' });
    const canonical = reduceNavigationHistory(named, {
      type: 'canonicalize',
      visitId: 'a',
      screenKey: 'ask:saved',
      href: '/ask/saved',
    });
    expect(canonical.visits[0]).toMatchObject({ id: 'a', label: 'Alice', screenKey: 'ask:saved', href: '/ask/saved' });
    expect(canonical.visits[1]).toEqual(visit('b'));
    expect(reduceNavigationHistory(canonical, { type: 'label', visitId: 'gone', label: 'Late' })).toBe(canonical);
    expect(
      reduceNavigationHistory(canonical, { type: 'canonicalize', visitId: 'gone', screenKey: 'x', href: '/x' }),
    ).toBe(canonical);
    expect(state.visits[0]!.label).toBe('Record a');
  });

  it('retains only the newest 50 visits with a traversable oldest boundary', () => {
    let state = open(empty, visit('0'), 'root');
    for (let i = 1; i <= 50; i += 1) state = open(state, visit(String(i)));
    expect(state.visits).toHaveLength(50);
    expect(state.visits[0]!.id).toBe('1');
    for (let i = 0; i < 49; i += 1) state = reduceNavigationHistory(state, { type: 'traverse', delta: -1 });
    expect(state.index).toBe(0);
    expect(state.visits[state.index]!.id).toBe('1');
    expect(reduceNavigationHistory(state, { type: 'traverse', delta: -1 })).toBe(state);
  });
});
