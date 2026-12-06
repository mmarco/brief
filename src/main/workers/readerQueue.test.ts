/** The reader's scheduling rules (refactoring-roadmap-2026-10 D5): coalescing key, priority with aging, deadlines. */
import { describe, expect, it } from 'vitest';
import { COUNT_AGING_MS, effectivePriority, pickNext, readKey, stableJson, type QueuedRead } from './readerQueue';

describe('readKey', () => {
  it('is one key for the same read with the same arguments, whatever the order of their keys', () => {
    expect(readKey('inboxAccountCounts', [{ unread: true, source: 'gmail' }])).toBe(
      readKey('inboxAccountCounts', [{ source: 'gmail', unread: true }]),
    );
    expect(stableJson([{ b: { d: 1, c: [2, { f: 3, e: 4 }] }, a: null }])).toBe(
      '[{"a":null,"b":{"c":[2,{"e":4,"f":3}],"d":1}}]',
    );
  });

  it('tells apart other reads, other arguments and absent from present options', () => {
    const keys = new Set([
      readKey('inboxAccountCounts', []),
      readKey('inboxAccountCounts', [{ unread: true }]),
      readKey('inboxAccountCounts', [{ unread: false }]),
      readKey('inspectionSummaries', []),
      readKey('getContact', ['c1']),
      readKey('getContact', ['c2']),
    ]);
    expect(keys.size).toBe(6);
    // An undefined option is the absent option: neither crosses to the worker differently.
    expect(readKey('listInboxFeed', [{ limit: 50, cursor: undefined }])).toBe(
      readKey('listInboxFeed', [{ limit: 50 }]),
    );
  });
});

describe('pickNext', () => {
  const read = (priority: QueuedRead['priority'], askedAt: number, seq: number): QueuedRead => ({
    priority,
    askedAt,
    seq,
  });

  it('is -1 for an empty queue', () => {
    expect(pickNext([], 0)).toBe(-1);
  });

  it('sends a page before a count asked earlier', () => {
    const queue = [read('count', 1_000, 1), read('count', 1_010, 2), read('page', 1_020, 3)];
    expect(pickNext(queue, 1_100)).toBe(2);
  });

  it('keeps arrival order within a class', () => {
    expect(pickNext([read('page', 0, 2), read('page', 0, 1)], 10)).toBe(1);
    expect(pickNext([read('count', 5, 4), read('count', 5, 3)], 10)).toBe(1);
  });

  it('promotes a count that has waited 2 s, ahead of pages asked after it', () => {
    const count = read('count', 0, 1);
    const page = read('page', 1_500, 2);
    expect(effectivePriority(count, COUNT_AGING_MS - 1)).toBe('count');
    expect(effectivePriority(count, COUNT_AGING_MS)).toBe('page');
    expect(pickNext([count, page], COUNT_AGING_MS - 1)).toBe(1);
    expect(pickNext([count, page], COUNT_AGING_MS)).toBe(0);
  });

  it('a promoted count still waits for pages asked before it', () => {
    const page = read('page', 0, 1);
    const count = read('count', 10, 2);
    expect(pickNext([count, page], 10 + COUNT_AGING_MS)).toBe(1);
  });
});
