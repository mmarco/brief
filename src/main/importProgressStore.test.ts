import { describe, expect, it } from 'vitest';

import type { ImportProgress, ImportProgressReport } from '../shared/web/importProgress.js';
import { ImportProgressStore, type ImportRunStart } from './importProgressStore.js';

function clock(start = 0) {
  let at = start;
  return {
    now: () => at,
    set: (ms: number) => {
      at = ms;
    },
  };
}

const run = (over: Partial<ImportRunStart> = {}): ImportRunStart => ({
  source: 'gmail',
  accountId: 'g1',
  generation: 1,
  windowStartMs: 1_000,
  importing: true,
  ...over,
});

const reading = (count: number, extra: Partial<ImportProgress> = {}): ImportProgressReport[] => [
  { accountId: null, progress: { step: 'reading', read: { noun: 'messages', count }, ...extra } },
];

describe('ImportProgressStore', () => {
  it('ignores reports and settlement from an older operation in the same generation', () => {
    const store = new ImportProgressStore();
    store.begin({ ...run(), operationId: 'first' });
    store.report('gmail', 'g1', reading(10), 'first');
    store.settle('gmail', 'g1', 'failed', 'first');
    store.begin({ ...run(), operationId: 'second' });
    store.report('gmail', 'g1', reading(2), 'second');
    store.report('gmail', 'g1', reading(500), 'first');
    store.settle('gmail', 'g1', 'failed', 'first');
    expect(store.view('gmail', 'g1')).toMatchObject({ failed: false, read: { count: 12 } });
    store.clear('gmail', 'g1', 'first');
    expect(store.view('gmail', 'g1')).not.toBeNull();
  });
  it('ignores reports for an account with no import entry', () => {
    const store = new ImportProgressStore();
    store.begin(run({ importing: false }));
    const seen: ImportProgress[] = [];
    const stop = store.watch('gmail', 'g1', (p) => seen.push(p));
    store.report('gmail', 'g1', reading(5));
    expect(store.view('gmail', 'g1')).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.read.count).toBe(5);
    stop();
    store.report('gmail', 'g1', reading(6));
    expect(seen).toHaveLength(1);
  });

  it('keeps listing total, counts and span across a yield', () => {
    const store = new ImportProgressStore();
    store.begin(run({ source: 'google-calendar' }));
    store.report('google-calendar', 'g1', [
      {
        accountId: null,
        progress: {
          step: 'reading',
          read: { noun: 'events', count: 30 },
          listed: { noun: 'calendars', total: 5 },
          of: { done: 2, total: 5 },
          span: { oldest: 100, newest: 200 },
        },
      },
    ]);
    store.settle('google-calendar', 'g1', 'yielded');
    store.begin(run({ source: 'google-calendar' }));
    // This dispatch's own 15 events, on top of the 30 committed before the yield.
    store.report('google-calendar', 'g1', [
      { accountId: null, progress: { step: 'reading', read: { noun: 'events', count: 15 } } },
    ]);
    const view = store.view('google-calendar', 'g1');
    expect(view?.listed).toEqual({ noun: 'calendars', total: 5 });
    expect(view?.of).toEqual({ done: 2, total: 5 });
    expect(view?.span).toEqual({ oldest: 100, newest: 200 });
    expect(view?.read.count).toBe(45);
  });

  it('marks failed and keeps steps, and a later report clears failed', () => {
    const store = new ImportProgressStore();
    store.begin(run());
    store.report('gmail', 'g1', reading(300));
    store.settle('gmail', 'g1', 'failed');
    expect(store.view('gmail', 'g1')).toMatchObject({ failed: true, step: 'reading', read: { count: 300 } });
    // The next dispatch of the same import clears the failure and continues the entry (D2).
    store.begin(run());
    expect(store.view('gmail', 'g1')).toMatchObject({ failed: false, step: 'reading', read: { count: 300 } });
  });

  it('reading-done moves the step to preparing-search', () => {
    const store = new ImportProgressStore();
    store.begin(run());
    store.report('gmail', 'g1', reading(900));
    store.settle('gmail', 'g1', 'reading-done');
    expect(store.view('gmail', 'g1')).toMatchObject({
      step: 'preparing-search',
      readingDone: true,
      read: { count: 900 },
    });
    // A late report from the settled run does not reopen reading.
    store.report('gmail', 'g1', reading(901));
    expect(store.view('gmail', 'g1')?.step).toBe('preparing-search');
  });

  it('clear drops the entry and a later report for it is ignored until begin', () => {
    const store = new ImportProgressStore();
    store.begin(run());
    store.report('gmail', 'g1', reading(10));
    store.clear('gmail', 'g1');
    expect(store.view('gmail', 'g1')).toBeNull();
    store.report('gmail', 'g1', reading(11));
    expect(store.view('gmail', 'g1')).toBeNull();
    store.begin(run());
    store.report('gmail', 'g1', reading(12));
    expect(store.view('gmail', 'g1')?.read.count).toBe(12);
  });

  it('a new generation replaces the entry', () => {
    const store = new ImportProgressStore();
    store.begin(run());
    store.report('gmail', 'g1', reading(10, { span: { oldest: 1, newest: 2 } }));
    store.begin(run({ generation: 2 }));
    expect(store.view('gmail', 'g1')).toBeNull();
    store.report('gmail', 'g1', reading(3));
    const view = store.view('gmail', 'g1');
    expect(view?.read.count).toBe(3);
    expect(view && 'span' in view).toBe(false);
  });

  it('markImport makes the next begin open an entry for a complete account', () => {
    const store = new ImportProgressStore();
    store.markImport('gmail', 'g1');
    store.begin(run({ importing: false }));
    store.report('gmail', 'g1', reading(4));
    expect(store.view('gmail', 'g1')?.read.count).toBe(4);
    // The mark is spent: a routine check after the import opens nothing.
    store.clear('gmail', 'g1');
    store.begin(run({ importing: false }));
    store.report('gmail', 'g1', reading(5));
    expect(store.view('gmail', 'g1')).toBeNull();
  });

  it('quietForMs counts from the last read.count change, not the last report', () => {
    const time = clock();
    const store = new ImportProgressStore(time.now);
    store.begin(run());
    store.report('gmail', 'g1', reading(10));
    time.set(90_000);
    store.report('gmail', 'g1', reading(10));
    expect(store.view('gmail', 'g1')?.quietForMs).toBe(90_000);
    store.report('gmail', 'g1', reading(11));
    expect(store.view('gmail', 'g1')?.quietForMs).toBe(0);
  });

  it('routes a store-wide report to the account it names', () => {
    const store = new ImportProgressStore();
    store.begin(run({ source: 'apple-mail', accountId: 'm1' }));
    store.begin(run({ source: 'apple-mail', accountId: 'm2' }));
    store.report('apple-mail', null, [
      { accountId: 'm2', progress: { step: 'reading', read: { noun: 'messages', count: 7 } } },
      { accountId: 'm1', progress: { step: 'reading', read: { noun: 'messages', count: 2 } } },
    ]);
    expect(store.view('apple-mail', 'm1')?.read.count).toBe(2);
    expect(store.view('apple-mail', 'm2')?.read.count).toBe(7);
  });

  it('a view carries its window start and the source reach', () => {
    const store = new ImportProgressStore();
    store.begin(run({ windowStartMs: 5_000 }));
    store.report('gmail', 'g1', reading(1));
    expect(store.view('gmail', 'g1')).toMatchObject({ windowStartMs: 5_000, reach: 'none' });
    store.begin(run({ source: 'apple-calendar', accountId: 'w', windowStartMs: 7_000 }));
    store.report('apple-calendar', 'w', reading(1));
    expect(store.view('apple-calendar', 'w')).toMatchObject({ windowStartMs: 7_000, reach: 'oldest-first' });
    store.begin(run({ source: 'google-drive', accountId: 'd', windowStartMs: 7_000 }));
    store.report('google-drive', 'd', [
      { accountId: null, progress: { step: 'reading', read: { noun: 'files', count: 1 } } },
    ]);
    expect(store.view('google-drive', 'd')).toMatchObject({ windowStartMs: null, reach: 'none' });
  });

  it('reconcile moves a finished import to preparing-search once no dispatch is active', () => {
    const store = new ImportProgressStore();
    store.begin(run());
    store.report('gmail', 'g1', reading(406));
    // While the dispatch runs, a complete durable state changes nothing.
    store.reconcile('gmail', 'g1', false);
    expect(store.view('gmail', 'g1')?.readingDone).toBe(false);
    store.settle('gmail', 'g1', 'yielded');
    store.reconcile('gmail', 'g1', true);
    expect(store.view('gmail', 'g1')?.readingDone).toBe(false);
    store.reconcile('gmail', 'g1', false);
    expect(store.view('gmail', 'g1')).toMatchObject({ readingDone: true, step: 'preparing-search' });
  });

  it('reconcile leaves a Reimport entry alone, whose durable state reads complete throughout', () => {
    const store = new ImportProgressStore();
    store.markImport('google-contacts', 'c1');
    store.begin(run({ source: 'google-contacts', accountId: 'c1', importing: false }));
    store.report('google-contacts', 'c1', [
      { accountId: null, progress: { step: 'reading', read: { noun: 'contacts', count: 9 } } },
    ]);
    store.settle('google-contacts', 'c1', 'yielded');
    store.reconcile('google-contacts', 'c1', false);
    expect(store.view('google-contacts', 'c1')?.readingDone).toBe(false);
  });

  it('a routine dispatch after the import finished moves it to preparing-search', () => {
    const store = new ImportProgressStore();
    store.begin(run());
    store.report('gmail', 'g1', reading(406));
    store.settle('gmail', 'g1', 'yielded');
    store.begin(run({ importing: false }));
    expect(store.view('gmail', 'g1')).toMatchObject({ readingDone: true, step: 'preparing-search' });
  });

  it('counts across dispatches: each dispatch reports its own pages on top of the last', () => {
    const store = new ImportProgressStore();
    store.begin(run());
    store.report('gmail', 'g1', reading(300));
    store.settle('gmail', 'g1', 'yielded');
    store.begin(run());
    store.report('gmail', 'g1', reading(25));
    expect(store.view('gmail', 'g1')?.read.count).toBe(325);
    store.report('gmail', 'g1', reading(50));
    expect(store.view('gmail', 'g1')?.read.count).toBe(350);
  });
});
