// @vitest-environment jsdom
/** The Search page's source tabs (add-search-source-filters): which show, their counts and their keys. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SearchSourceTabs, useSearchSourceGroups, visibleGroups } from './SearchSourceTabs.js';
import type { InspectionSummary } from '../../../shared/web/sourceInspection.js';
import type { SearchCounts, SearchGroupId } from '../../../shared/web/searchGroups.js';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const summary = (source: InspectionSummary['source'], enabled: boolean, count: number): InspectionSummary => ({
  source,
  accountId: `${source}:a`,
  label: source,
  count,
  enabled,
  phase: 'idle',
  lastSuccess: null,
  lowerBound: null,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
});
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

describe('visibleGroups', () => {
  it('shows a tab when one of its sources is enabled or keeps records, and always All', () => {
    expect(visibleGroups([])).toEqual(['all']);
    expect(
      visibleGroups([summary('gmail', true, 0), summary('imessage', false, 4), summary('google-drive', false, 0)]),
    ).toEqual(['all', 'mail', 'messages']);
    expect(visibleGroups([summary('obsidian', true, 0), summary('apple-calendar', true, 3)])).toEqual([
      'all',
      'calendar',
      'notes',
    ]);
  });

  it('shows Mail for an Outlook-only profile, enabled or disconnected with records kept', () => {
    expect(visibleGroups([summary('outlook-mail', true, 0)])).toEqual(['all', 'mail']);
    expect(visibleGroups([summary('outlook-mail', false, 3)])).toEqual(['all', 'mail']);
    expect(visibleGroups([summary('outlook-mail', false, 0)])).toEqual(['all']);
  });
});

describe('SearchSourceTabs', () => {
  const counts = (indexing: boolean, cappedMail = false): SearchCounts => ({
    counts: { mail: 9, messages: 11, calendar: 0, notes: 2, drive: 1 },
    capped: { mail: cappedMail, messages: false, calendar: false, notes: false, drive: false },
    indexing,
  });
  const render = (props: Partial<Parameters<typeof SearchSourceTabs>[0]> = {}) =>
    act(() =>
      root.render(
        React.createElement(SearchSourceTabs, {
          groups: ['all', 'mail', 'messages', 'drive'],
          selected: 'all',
          counts: counts(false),
          driveExtra: 0,
          onSelect: () => undefined,
          ...props,
        }),
      ),
    );

  it('lists only the visible tabs, with counts on every tab but All, labelled as keyword matches', () => {
    render({ driveExtra: 2 });
    expect(tabs().map((t) => t.dataset.testid)).toEqual([
      'search-tab-all',
      'search-tab-mail',
      'search-tab-messages',
      'search-tab-drive',
    ]);
    expect(container.querySelector('[data-testid="search-tab-count-all"]')).toBeNull();
    expect(container.querySelector('[data-testid="search-tab-count-mail"]')!.textContent).toBe('9 keyword matches');
    expect(container.querySelector('[data-testid="search-tab-count-drive"]')!.textContent).toBe('3 keyword matches');
    const note = container.querySelector('[data-testid="search-tabs-note"]')!;
    expect(note.textContent).toBe('Source counts show keyword matches');
    expect(note.classList).toContain('brief-visually-hidden');
    expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true');
  });

  it('says "at least" while the index updates, and shows no counts before they land', () => {
    render({ counts: counts(true) });
    expect(container.querySelector('[data-testid="search-tab-count-messages"]')!.textContent).toBe(
      '≥ at least 11 keyword matches',
    );
    expect(container.querySelector('[data-testid="search-tabs-note"]')!.textContent).toContain('may increase');
    render({ counts: null });
    expect(container.querySelector('.search-tabs__count')).toBeNull();
  });

  // Value: protects=a tab stopped at the cap reads "N+" and says "or more"; fails_when=capped is ignored in the label; why_new=the cap is new; seam=none
  it('reads "N+" for a tab whose count stopped at the cap', () => {
    render({ counts: counts(false, true) });
    expect(container.querySelector('[data-testid="search-tab-count-mail"]')!.textContent).toBe(
      '9+ or more keyword matches',
    );
    expect(container.querySelector('[data-testid="search-tab-count-messages"]')!.textContent).toBe(
      '11 keyword matches',
    );
  });

  it('moves and chooses with Left, Right, Home and End, wrapping, and focuses the chosen tab', () => {
    const chosen: SearchGroupId[] = [];
    render({ selected: 'mail', onSelect: (g) => chosen.push(g) });
    const list = container.querySelector('[role="tablist"]')!;
    const key = (k: string) =>
      act(() => {
        list.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      });
    key('ArrowRight');
    key('ArrowLeft');
    key('End');
    key('Home');
    expect(chosen).toEqual(['messages', 'all', 'drive', 'all']);
    expect(document.activeElement).toBe(tabs()[0]);
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0, -1, -1]);
    act(() => tabs()[2]!.click());
    expect(chosen.at(-1)).toBe('messages');
  });
});

describe('useSearchSourceGroups', () => {
  it('reads the summaries and again after a source change', async () => {
    let listener: (() => void) | null = null;
    const inspectionSummaries = vi
      .fn()
      .mockResolvedValueOnce([summary('gmail', true, 1)])
      .mockResolvedValueOnce([summary('gmail', true, 1), summary('whatsapp', true, 0)]);
    setBriefForTests({
      inspectionSummaries,
      onSourceDataChanged: (cb: () => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
    });
    let groups: SearchGroupId[] | null = null;
    function Probe(): null {
      groups = useSearchSourceGroups();
      return null;
    }
    await act(async () => root.render(React.createElement(Probe)));
    expect(groups).toEqual(['all', 'mail']);
    await act(async () => listener!());
    expect(groups).toEqual(['all', 'mail', 'messages']);
  });

  // Value: protects=a failed summaries read shows every tab rather than hiding a source; fails_when=the catch leaves groups null or empty; why_new=the case above only covers successful reads; seam=none
  it('shows every tab when the summaries cannot be read', async () => {
    setBriefForTests({
      inspectionSummaries: vi.fn().mockRejectedValue(new Error('reader down')),
      onSourceDataChanged: () => () => undefined,
    });
    let groups: SearchGroupId[] | null = null;
    function Probe(): null {
      groups = useSearchSourceGroups();
      return null;
    }
    await act(async () => root.render(React.createElement(Probe)));
    expect(groups).toEqual(['all', 'mail', 'messages', 'calendar', 'notes', 'drive']);
  });

  // Value: protects=a burst of source changes costs one read in flight plus one pending; fails_when=every change starts its own summaries read; why_new=reads were per event; seam=none
  it('coalesces a burst of source changes into one read in flight and one pending', async () => {
    let listener: (() => void) | null = null;
    const pending: Array<(s: InspectionSummary[]) => void> = [];
    const inspectionSummaries = vi.fn(() => new Promise<InspectionSummary[]>((resolve) => pending.push(resolve)));
    setBriefForTests({
      inspectionSummaries,
      onSourceDataChanged: (cb: () => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
    });
    let groups: SearchGroupId[] | null = null;
    function Probe(): null {
      groups = useSearchSourceGroups();
      return null;
    }
    await act(async () => root.render(React.createElement(Probe)));
    for (let i = 0; i < 5; i++) act(() => listener!());
    expect(inspectionSummaries).toHaveBeenCalledTimes(1);
    await act(async () => pending[0]!([summary('gmail', true, 1)]));
    expect(inspectionSummaries).toHaveBeenCalledTimes(2);
    await act(async () => pending[1]!([summary('gmail', true, 1), summary('obsidian', true, 2)]));
    expect(groups).toEqual(['all', 'mail', 'notes']);
    expect(inspectionSummaries).toHaveBeenCalledTimes(2);
  });
});
