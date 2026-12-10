// @vitest-environment jsdom
/**
 * What Content says about Apple Calendar. Three states must stay
 * distinguishable, because all three look like "no meetings" if the copy is
 * careless: legacy rows awaiting a reimport, a walk still running, and an
 * account whose data is being deleted.
 */
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ContentBrowserPage } from './ContentBrowserPage';
import type { InspectionItem, InspectionSummary } from '../../../shared/web/sourceInspection';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

const summary = (over: Partial<InspectionSummary> = {}): InspectionSummary => ({
  source: 'apple-calendar',
  accountId: 'acc-1',
  label: 'iCloud',
  count: 3,
  enabled: true,
  phase: 'complete',
  lastSuccess: Date.UTC(2026, 5, 1),
  lowerBound: Date.UTC(2024, 5, 1),
  upperBound: Date.UTC(2027, 5, 1),
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
  cancelledCount: 1,
  removedCount: 2,
  calendars: [
    { id: 'cal-1', name: 'Work', state: 'listed' },
    { id: 'cal-2', name: 'Holidays', state: 'unlisted' },
  ],
  ...over,
});
async function render(summaries: InspectionSummary[], rows: InspectionItem[] = []): Promise<void> {
  setBriefForTests({
    inspectionSummaries: async () => summaries,
    listSourceSyncStatus: async () => [],
    listInspectedContent: vi.fn(async () => ({ rows, nextCursor: null })),
    connectConnector: vi.fn(async () => ({ id: 'apple-calendar', status: 'connected' as const })),
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=apple-calendar'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
}
const testid = (id: string): HTMLElement | null => container.querySelector(`[data-testid="${id}"]`);

it('shows the window, the calendars and what is kept rather than deleted', async () => {
  await render([summary()]);
  expect(testid('apple-calendar-window')?.textContent).toMatch(/Import window:/);
  expect(testid('apple-calendar-window')?.textContent).toMatch(/stay here, labelled/);
  expect(testid('apple-calendar-kept')?.textContent).toMatch(
    /1 canceled occurrences kept · 2 no longer on the calendar/,
  );
  expect(testid('apple-calendar-list')?.textContent).toMatch(/Work/);
  expect(testid('apple-calendar-list')?.textContent).toMatch(/Holidays · no longer in iCloud, kept/);
  // No attachment actions: Apple Calendar stores no files.
  expect(container.textContent).not.toMatch(/attachments/i);
});

it('offers Reimport Calendar for a profile that only has legacy rows', async () => {
  await render([
    summary({
      accountId: null,
      enabled: false,
      phase: 'legacy',
      count: 12,
      cancelledCount: 0,
      removedCount: 0,
      calendars: [],
    }),
  ]);
  expect(testid('apple-calendar-legacy')?.textContent).toMatch(/imported by an earlier version/i);
  expect(testid('reimport-apple-calendar')?.textContent).toBe('Reimport Calendar');
  // It never claims the import is complete, and the window line is absent:
  // there is no source account to have a window.
  expect(container.textContent).not.toMatch(/Import complete/);
  expect(testid('apple-calendar-window')).toBeNull();
});

it('says an import is unfinished, and that a deletion is hiding rows', async () => {
  await render([summary({ phase: 'importing', upperBound: null })]);
  expect(container.textContent).toMatch(/Import in progress or interrupted/);
  expect(testid('apple-calendar-window')?.textContent).toMatch(/not yet complete/);
  act(() => root!.unmount());
  container.remove();

  await render([summary({ phase: 'cleanup-pending', enabled: false, count: 0 })]);
  expect(container.textContent).toMatch(/being deleted; they are hidden/);
});

// Value: protects=the last import's failure reads in plain words; fails_when=Content prints a code or a class name
// ("Last import: BrowserNeedsUpdateError"); why_new=make-source-imports-resilient 13.3; seam=ContentBrowserPage
it('says the failure of the last import in the words of the catalog, never its code', async () => {
  for (const [code, text] of [
    ['needs-update', 'The Apple Account stopped: its web page changed, and Brief needs an update.'],
    ['icloud-unavailable', 'Importing Apple Calendar stopped: iCloud did not answer.'],
    ['BrowserNeedsUpdateError', 'Importing Apple Calendar stopped: something went wrong.'],
  ] as const) {
    await render([summary({ cleanupError: code })]);
    const line = testid('apple-calendar-error')?.textContent ?? '';
    expect(line).toContain(text);
    expect(line).not.toContain(code);
    act(() => root!.unmount());
    root = undefined;
    container.remove();
  }
});
