import { describe, expect, it } from 'vitest';
import { createNavigationVisitState } from './navigationVisitState';

describe('createNavigationVisitState', () => {
  it('keeps independently typed metadata slots per visit and updates atomically', () => {
    const store = createNavigationVisitState();
    store.retain(new Set(['a', 'b']));
    store.set('a', 'draft', 'Question');
    store.set('b', 'draft', 'Other');
    store.update<string>('a', 'draft', (current) => `${current}!`);
    store.set('a', 'page', 3);
    expect(store.get<string>('a', 'draft')).toBe('Question!');
    expect(store.get<number>('a', 'page')).toBe(3);
    expect(store.get<string>('b', 'draft')).toBe('Other');
    store.update<string>('a', 'draft', () => undefined);
    expect(store.get<string>('a', 'draft')).toBeUndefined();
  });

  it('disposes pruned, evicted and reset visits and refuses late writes', () => {
    const store = createNavigationVisitState();
    store.retain(new Set(['pruned', 'evicted', 'reset', 'live']));
    for (const id of ['pruned', 'evicted', 'reset', 'live']) store.set(id, 'draft', id);
    store.retain(new Set(['live']));
    for (const id of ['pruned', 'evicted', 'reset']) {
      expect(store.get(id, 'draft')).toBeUndefined();
      store.set(id, 'draft', 'late');
      store.update<string>(id, 'draft', () => 'later');
      expect(store.get(id, 'draft')).toBeUndefined();
    }
    expect(store.get('live', 'draft')).toBe('live');
  });
});
