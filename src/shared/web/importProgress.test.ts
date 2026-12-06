import { describe, expect, it } from 'vitest';

import { mergeImportProgress } from './importProgress';

describe('mergeImportProgress', () => {
  it('keeps earlier fields on a partial note', () => {
    const first = mergeImportProgress(undefined, {
      step: 'listing',
      read: { noun: 'events', count: 0 },
      listed: { noun: 'calendars', total: 5 },
    });
    const next = mergeImportProgress(first, { step: 'reading', of: { done: 1, total: 5 } });
    expect(next?.listed?.total).toBe(5);
    expect(next?.step).toBe('reading');
    expect(next?.of).toEqual({ done: 1, total: 5 });
  });

  it('keeps counts across a step change', () => {
    const first = mergeImportProgress(undefined, { step: 'reading', read: { noun: 'messages', count: 120 } });
    const next = mergeImportProgress(first, { step: 'preparing-search' });
    expect(next?.read).toEqual({ noun: 'messages', count: 120 });
    expect(next?.step).toBe('preparing-search');
  });

  it('widens span to the union', () => {
    const first = mergeImportProgress(undefined, {
      step: 'reading',
      read: { noun: 'events', count: 1 },
      span: { oldest: 10, newest: 20 },
    });
    const next = mergeImportProgress(first, { span: { oldest: 5, newest: 15 } });
    expect(next?.span).toEqual({ oldest: 5, newest: 20 });
  });

  it('leaves an unknown total absent', () => {
    const result = mergeImportProgress(undefined, { step: 'reading', read: { noun: 'messages', count: 3 } });
    expect(result).toBeDefined();
    expect('of' in (result ?? {})).toBe(false);
    expect('listed' in (result ?? {})).toBe(false);
  });

  it('returns undefined until step and read.noun are known', () => {
    expect(mergeImportProgress(undefined, { read: { count: 3 } })).toBeUndefined();
    expect(mergeImportProgress(undefined, { step: 'reading' })).toBeUndefined();
  });

  it('clears a slow reason', () => {
    const slow = mergeImportProgress(undefined, {
      step: 'reading',
      read: { noun: 'messages', count: 3 },
      slowReason: 'provider-pacing',
    });
    expect(slow?.slowReason).toBe('provider-pacing');
    const cleared = mergeImportProgress(slow, { clearSlow: true });
    expect(cleared).toBeDefined();
    expect('slowReason' in (cleared ?? {})).toBe(false);
  });

  it('merges catalog fields', () => {
    const first = mergeImportProgress(undefined, {
      step: 'reading',
      read: { noun: 'messages', count: 0 },
      catalog: { phase: 'catalog', channels: 4 },
    });
    const next = mergeImportProgress(first, { catalog: { phase: 'counts', unread: 9 } });
    expect(next?.catalog).toEqual({ phase: 'counts', channels: 4, unread: 9 });
  });

  it('never stores the note account', () => {
    const result = mergeImportProgress(undefined, {
      accountId: 'm2',
      step: 'reading',
      read: { noun: 'messages', count: 1 },
    });
    expect('accountId' in (result ?? {})).toBe(false);
  });
});
