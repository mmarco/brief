// @vitest-environment jsdom
/**
 * SearchPage — /search?q=…, where the URL owns the query. Driven in jsdom.
 * The shared top bar owns query entry; this page renders URL-backed results.
 */

import { CURRENT_SOURCE_STATUS } from '../../../shared/web/sourceLifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate, useNavigationType, type NavigateFunction } from 'react-router-dom';
import { SearchPage } from './SearchPage.js';
import { SearchBar } from '../components/SearchBar.js';
import { SEARCH_DEBOUNCE_MS } from '../lib/searchTyping.js';
import { SearchPickerProvider, useSearchPickerState } from '../lib/searchPickerContext.js';
import type { SearchResults } from '../../../shared/web/types.js';
import type { SearchCounts } from '../../../shared/web/searchGroups.js';
import type { InspectionSummary } from '../../../shared/web/sourceInspection.js';
import { brief, setBriefForTests } from '../lib/brief.js';

const summary = (source: InspectionSummary['source']): InspectionSummary => ({
  source,
  accountId: `${source}:a`,
  label: source,
  count: 3,
  enabled: true,
  phase: 'idle',
  lastSuccess: null,
  lowerBound: null,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const resultsFor = (query: string): SearchResults => ({
  contacts: [
    {
      id: `c-${query}`,
      displayName: `Contact for ${query}`,
      avatarUri: null,
      lastInteractionAt: null,
      contentCount: 1,
    },
  ],
  contentStatus: 'ok',
});

let container: HTMLDivElement;
let root: Root;
let calls: string[];
let answer: Map<string, (r: SearchResults) => void>;
let rejectAnswer: Map<string, (error: Error) => void>;
let sourceListeners: Array<(change: { accountId: string; sequence: number }) => void>;
let navigate: NavigateFunction | null;
let currentPath = '';
let countCalls: string[];
let countAnswer: Map<string, (c: SearchCounts) => void>;
let summaries: InspectionSummary[];

function NavigateProbe(): null {
  navigate = useNavigate();
  currentPath = useLocation().pathname;
  return null;
}

function OpenPickerProbe(): null {
  const { setOpen } = useSearchPickerState();
  React.useEffect(() => setOpen(true), [setOpen]);
  return null;
}

function mount(path: string, withBar = false, pickerOpen = false): void {
  act(() => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        pickerOpen
          ? React.createElement(
              SearchPickerProvider,
              null,
              React.createElement(OpenPickerProbe),
              withBar ? React.createElement(SearchBar) : null,
              React.createElement(SearchPage),
            )
          : React.createElement(
              React.Fragment,
              null,
              withBar ? React.createElement(SearchBar) : null,
              React.createElement(SearchPage),
            ),
        React.createElement(NavigateProbe),
      ),
    );
  });
}

async function go(path: string): Promise<void> {
  await act(async () => {
    navigate!(path, { replace: true });
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  calls = [];
  answer = new Map();
  rejectAnswer = new Map();
  sourceListeners = [];
  navigate = null;
  currentPath = '';
  countCalls = [];
  countAnswer = new Map();
  summaries = [summary('gmail'), summary('imessage'), summary('google-drive')];
  setBriefForTests({
    inspectionSummaries: async () => summaries,
    searchCounts: (query: string) => {
      countCalls.push(query);
      return new Promise<SearchCounts>((resolve) => countAnswer.set(query, resolve));
    },
    onlineDriveSearch: async () => ({ status: 'not-connected', hits: [] }),
    cancelOnlineDriveSearch: async () => undefined,
    cancelDriveHit: async () => undefined,
    search: (query: string, opts?: { mode?: string; group?: string }) => {
      const key = opts?.group ? `${opts.group}:${query}` : opts?.mode ? `${opts.mode}:${query}` : query;
      calls.push(key);
      return new Promise<SearchResults>((resolve, reject) => {
        answer.set(key, resolve);
        rejectAnswer.set(key, reject);
      });
    },
    onSourceDataChanged: (cb: (change: { accountId: string; sequence: number }) => void) => {
      sourceListeners.push(cb);
      return () => {
        sourceListeners = sourceListeners.filter((listener) => listener !== cb);
      };
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('SearchPage', () => {
  it('holds the online Drive query while Contact suggestions are open', async () => {
    vi.useFakeTimers();
    const online = vi.fn(async () => ({ status: 'ok' as const, hits: [] }));
    setBriefForTests({ ...brief(), onlineDriveSearch: online });
    mount('/search?q=anna', false, true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(online).not.toHaveBeenCalled();
  });

  it('sends only the latest Drive query when typing changes before the pause', async () => {
    vi.useFakeTimers();
    const online = vi.fn(async () => ({ status: 'ok' as const, hits: [] }));
    setBriefForTests({ ...brief(), onlineDriveSearch: online });
    mount('/search?q=first');
    await go('/search?q=second');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(online).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(online).toHaveBeenCalledTimes(1);
    expect(online).toHaveBeenCalledWith('second');
  });
  it('resolves an online-only Drive match to a local Content record before navigation', async () => {
    const resolve = vi.fn(async () => 'google-drive:stored/doc-1');
    setBriefForTests({
      ...brief(),
      onlineDriveSearch: async () => ({
        status: 'ok',
        hits: [
          {
            accountId: 'account',
            fileId: 'doc-1',
            recordId: null,
            title: 'Online memo',
            mimeType: 'application/vnd.google-apps.document',
            ownerNames: [],
            modifiedAt: null,
            webViewLink: 'https://docs.google.com/document/d/doc-1/edit',
          },
        ],
      }),
      resolveDriveHit: resolve,
      openExternal: vi.fn(),
    });
    mount('/search?q=memo');
    await act(async () => answer.get('memo')!(resultsFor('memo')));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(container.textContent).toContain('Online memo');
    const button = container.querySelector<HTMLButtonElement>('[data-testid="search-online-drive"]')!;
    await act(async () => {
      button.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(resolve).toHaveBeenCalledWith('account', 'doc-1', expect.any(String));
    expect(currentPath).toBe('/content/google-drive%3Astored%2Fdoc-1');
    expect(brief().openExternal).not.toHaveBeenCalled();
  });
  it('keeps the browser action available while metadata resolution waits', async () => {
    let finish!: (id: string | null) => void;
    const open = vi.fn(async () => undefined);
    setBriefForTests({
      ...brief(),
      onlineDriveSearch: async () => ({
        status: 'ok',
        hits: [
          {
            accountId: 'account',
            fileId: 'doc-1',
            recordId: null,
            title: 'Online memo',
            mimeType: 'application/vnd.google-apps.document',
            ownerNames: [],
            modifiedAt: null,
            webViewLink: 'https://drive.google.com/open?id=doc-1',
          },
        ],
      }),
      resolveDriveHit: () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
      openExternal: open,
    });
    mount('/search?q=memo');
    await act(async () => answer.get('memo')!(resultsFor('memo')));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="search-online-drive"]')!.click();
    });
    await act(async () => {
      [...container.querySelectorAll('button')].find((x) => x.textContent === 'Open in Google Drive')!.click();
    });
    expect(open).toHaveBeenCalledWith('https://drive.google.com/open?id=doc-1');
    await act(async () => finish(null));
  });
  it('drops an older online reply after the query changes', async () => {
    const pending = new Map<
      string,
      (value: {
        status: 'ok';
        hits: Array<{
          accountId: string;
          fileId: string;
          recordId: null;
          title: string;
          mimeType: string;
          ownerNames: string[];
          modifiedAt: null;
          webViewLink: string;
        }>;
      }) => void
    >();
    setBriefForTests({
      ...brief(),
      onlineDriveSearch: (q: string) => new Promise((resolve) => pending.set(q, resolve)),
    });
    mount('/search?q=first');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    await go('/search?q=second');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    const result = (title: string) => ({
      status: 'ok' as const,
      hits: [
        {
          accountId: 'a',
          fileId: title,
          recordId: null,
          title,
          mimeType: 'application/pdf',
          ownerNames: [],
          modifiedAt: null,
          webViewLink: 'https://drive.google.com/open?id=' + title,
        },
      ],
    });
    // One local search at a time (D30): the first reply lets the second go out.
    await act(async () => answer.get('first')!(resultsFor('first')));
    await act(async () => answer.get('second')!(resultsFor('second')));
    await act(async () => pending.get('second')!(result('Fresh online')));
    await act(async () => pending.get('first')!(result('Stale online')));
    expect(container.textContent).toContain('Fresh online');
    expect(container.textContent).not.toContain('Stale online');
  });
  it('keeps local matches visible when Google online search fails', async () => {
    setBriefForTests({
      ...brief(),
      onlineDriveSearch: async () => {
        throw new Error('offline');
      },
    });
    mount('/search?q=anna');
    await act(async () => answer.get('anna')!(resultsFor('anna')));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(container.textContent).toContain('Contact for anna');
    expect(container.textContent).toContain('Google Drive search is unavailable');
  });
  it('does not repeat an online Drive file already shown by local Search', async () => {
    setBriefForTests({
      ...brief(),
      onlineDriveSearch: async () => ({
        status: 'ok',
        hits: [
          {
            accountId: 'a',
            fileId: 'f',
            recordId: 'drive-record',
            title: 'Local and online',
            mimeType: 'application/pdf',
            ownerNames: [],
            modifiedAt: null,
            webViewLink: 'https://drive.google.com/open?id=f',
          },
        ],
      }),
    });
    mount('/search?q=plan');
    await act(async () =>
      answer.get('plan')!({
        ...resultsFor('plan'),
        sourceHits: [
          {
            recordId: 'drive-record',
            accountId: 'a',
            source: 'google-drive',
            kind: 'content',
            revision: 1,
            title: 'Local and online',
            timestamp: null,
            context: 'ambiguous',
            bodyStatus: 'not-downloaded',
            allDay: false,
            snippet: 'Local and online',
            score: 1,
            matchedBy: 'lexical',
            version: null,
            sourceStatus: CURRENT_SOURCE_STATUS,
          },
        ],
      }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(container.querySelectorAll('[data-testid="search-online-drive"]')).toHaveLength(0);
    expect(container.querySelector('[data-testid="search-also-in-file"]')).not.toBeNull();
  });
  // Value: protects=online Drive matches stay visible when the local search fails; fails_when=the page renders only a failure line; why_new=other Drive tests answer the local search; seam=none
  it('still shows online Drive matches when the local search failed', async () => {
    setBriefForTests({
      ...brief(),
      onlineDriveSearch: async () => ({
        status: 'ok',
        hits: [
          {
            accountId: 'a',
            fileId: 'f',
            recordId: null,
            title: 'Board deck',
            mimeType: 'application/pdf',
            ownerNames: [],
            modifiedAt: null,
            webViewLink: 'https://drive.google.com/open?id=f',
          },
        ],
      }),
    });
    mount('/search?q=board');
    await act(async () => rejectAnswer.get('board')!(new Error('worker down')));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    // Said once, beside the Drive rows, not also in the status line.
    expect(container.textContent!.split('Search is unavailable')).toHaveLength(2);
    expect(container.querySelector('[data-testid="search-local-unavailable"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="search-online-drive"]')?.textContent).toContain('Board deck');
  });
  it('requeries after a source commit and drops the older same-query reply', async () => {
    mount('/search?q=anna');
    act(() => sourceListeners.forEach((listener) => listener({ accountId: 'a', sequence: 1 })));
    await act(async () => answer.get('anna')!(resultsFor('stale')));
    expect(calls).toEqual(['anna', 'anna']);
    expect(container.textContent).not.toContain('Contact for stale');
    await act(async () => answer.get('anna')!(resultsFor('fresh')));
    expect(container.textContent).toContain('Contact for fresh');
  });
  it('searches ?q= on load, with leading spaces dropped and a trailing one kept', async () => {
    mount('/search?q=%20%20anna%20');
    expect(calls).toEqual(['anna ']);
    expect(container.textContent).toContain('Searching…');
    await act(async () => answer.get('anna ')!(resultsFor('anna')));
    expect(container.textContent).toContain('Contact for anna');
  });

  it.each(['/search', '/search?q=', '/search?q=%20%20', '/search?q=a', '/search?q=%F0%9F%91%8D'])(
    '%s asks for 2 characters and searches nothing',
    (path) => {
      mount(path);
      expect(calls).toEqual([]);
      expect(container.textContent).toContain('Type at least 2 characters to search');
    },
  );

  it('sends one search at a time: only the newest ?q= goes next, and a reply for a query left behind is dropped (D30)', async () => {
    mount('/search?q=first');
    await go('/search?q=second');
    await go('/search?q=third');
    expect(calls).toEqual(['first']);

    await act(async () => answer.get('first')!(resultsFor('first')));
    expect(calls).toEqual(['first', 'third']);
    expect(container.textContent).toContain('Searching…');

    await act(async () => answer.get('third')!(resultsFor('third')));
    expect(container.textContent).toContain('Contact for third');
    expect(container.textContent).not.toContain('Contact for first');
  });

  it('keeps the rows on screen until the newest reply lands', async () => {
    mount('/search?q=anna');
    await act(async () => answer.get('anna')!(resultsFor('anna')));

    await go('/search?q=bob');
    expect(calls).toEqual(['anna', 'bob']);
    expect(container.textContent).toContain('Contact for anna');
    expect(container.textContent).not.toContain('Searching…');

    await act(async () => answer.get('bob')!(resultsFor('bob')));
    expect(container.textContent).toContain('Contact for bob');
  });

  it('the same ?q= again does not search again', async () => {
    mount('/search?q=anna');
    await act(async () => answer.get('anna')!(resultsFor('anna')));
    await go('/search?q=anna');
    expect(calls).toEqual(['anna']);
    expect(container.textContent).toContain('Contact for anna');
  });

  it('going below 2 characters drops a reply still on its way', async () => {
    mount('/search?q=anna');
    await go('/search?q=a');
    expect(container.textContent).toContain('Type at least 2 characters to search');

    await act(async () => answer.get('anna')!(resultsFor('anna')));
    expect(container.textContent).toContain('Type at least 2 characters to search');
    expect(container.textContent).not.toContain('Contact for anna');

    await go('/search?q=anna');
    expect(calls).toEqual(['anna', 'anna']);
    expect(container.textContent).toContain('Searching…');
  });

  it('says the index is updating while the engine indexes, even with results', async () => {
    mount('/search?q=anna');
    await act(async () => answer.get('anna')!({ ...resultsFor('anna'), contentStatus: 'indexing' }));
    expect(container.textContent).toContain('Updating search index…');
    expect(container.textContent).toContain('Contact for anna');
  });

  it('has no mode picker, filters or coverage, and says when results are keyword only', async () => {
    mount('/search?q=anna');
    expect(container.querySelector('select[aria-label="Search mode"]')).toBeNull();
    expect(calls).toEqual(['anna']);
    await act(async () => answer.get('anna')!({ ...resultsFor('anna'), warning: 'embedding-failed' }));
    expect(container.textContent).toContain('Contact for anna');
    expect(container.textContent).toContain('Keyword search only: the local embedding model did not answer.');
    expect(container.textContent).not.toContain('coverage');
    expect(container.querySelector('[data-testid="query-filters"]')).toBeNull();
  });
});

describe('SearchPage source tabs (add-search-source-filters)', () => {
  let where = '';
  let navType = '';
  function WhereProbe(): null {
    const loc = useLocation();
    navigate = useNavigate();
    where = loc.pathname + loc.search;
    navType = useNavigationType();
    return null;
  }
  const mountAt = async (path: string): Promise<void> => {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: [path] },
          React.createElement(SearchPage),
          React.createElement(WhereProbe),
        ),
      );
    });
  };
  const tab = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="search-tab-${id}"]`);
  const counts = (mail: number, messages: number, drive = 0, indexing = false): SearchCounts => ({
    counts: { mail, messages, calendar: 0, notes: 0, drive },
    capped: { mail: false, messages: false, calendar: false, notes: false, drive: false },
    indexing,
  });
  const hit = (id: string) => ({
    recordId: `gmail:${id}`,
    accountId: 'a',
    source: 'gmail' as const,
    kind: 'content' as const,
    revision: 1,
    title: id,
    timestamp: null,
    context: 'work' as const,
    bodyStatus: 'ok' as const,
    allDay: false,
    snippet: id,
    score: 1,
    matchedBy: 'lexical' as const,
    version: null,
    sourceStatus: CURRENT_SOURCE_STATUS,
  });

  it('shows tabs for the sources Brief holds; choosing one searches again scoped, pushes &in= and hides People', async () => {
    await mountAt('/search?q=budget');
    expect([...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      'All',
      'Mail',
      'Messages',
      'Drive',
    ]);
    await act(async () => answer.get('budget')!(resultsFor('budget')));
    expect(container.textContent).toContain('Contact for budget');
    await act(async () => tab('messages')!.click());
    expect(where).toBe('/search?q=budget&in=messages');
    expect(navType).toBe('PUSH');
    expect(calls).toEqual(['budget', 'messages:budget']);
    await act(async () => answer.get('messages:budget')!(resultsFor('messages')));
    expect(container.textContent).not.toContain('People');
    expect(tab('messages')!.getAttribute('aria-selected')).toBe('true');
    // Back returns to All and its unscoped search.
    await act(async () => {
      navigate!(-1);
    });
    expect(where).toBe('/search?q=budget');
    expect(tab('all')!.getAttribute('aria-selected')).toBe('true');
    expect(calls.at(-1)).toBe('budget');
  });

  // Value: protects=the previous tab's rows are dimmed and busy until the chosen tab's reply lands; fails_when=updating ignores resultsGroup or never clears; why_new=the tab test above checks only the final rows; seam=none
  it('dims and marks busy the previous rows until the chosen tab answers', async () => {
    await mountAt('/search?q=budget');
    await act(async () => answer.get('budget')!(resultsFor('budget')));
    const region = () => container.querySelector('#search-results')!;
    expect(region().getAttribute('aria-busy')).toBe('false');
    await act(async () => tab('mail')!.click());
    expect(region().getAttribute('aria-busy')).toBe('true');
    expect(region().className).toContain('search-page__results--updating');
    await act(async () => answer.get('mail:budget')!(resultsFor('mail')));
    expect(region().getAttribute('aria-busy')).toBe('false');
    // A failed newest search is not left busy forever.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await act(async () => tab('messages')!.click());
    await act(async () => rejectAnswer.get('messages:budget')!(new Error('worker down')));
    expect(region().getAttribute('aria-busy')).toBe('false');
    warn.mockRestore();
  });

  it('makes no Drive request under Mail, and does under Drive', async () => {
    const online = vi.fn(async () => ({ status: 'ok' as const, hits: [] }));
    Object.assign(brief(), { onlineDriveSearch: online });
    await mountAt('/search?q=plan&in=mail');
    expect(calls).toEqual(['mail:plan']);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(online).not.toHaveBeenCalled();
    await act(async () => tab('drive')!.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(online).toHaveBeenCalledWith('plan');
  });

  // Value: protects=a scoped address whose sources are gone never sends its query to Google; fails_when=the All fallback enables the online Drive leg; why_new=privacy rule for the remote query exception; seam=none
  it('never sends the query to Google when a scoped tab falls back to All', async () => {
    const online = vi.fn(async () => ({ status: 'ok' as const, hits: [] }));
    Object.assign(brief(), { onlineDriveSearch: online });
    summaries = [summary('gmail'), summary('google-drive')];
    await mountAt('/search?q=private&in=notes');
    expect(tab('all')!.getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(online).not.toHaveBeenCalled();
  });

  it('reads a tab whose sources are gone as All', async () => {
    summaries = [summary('gmail')];
    await mountAt('/search?q=plan&in=messages');
    expect(tab('messages')).toBeNull();
    expect(tab('all')!.getAttribute('aria-selected')).toBe('true');
    // The address decided until the summaries landed; that reply is dropped and All goes next.
    await act(async () => answer.get('messages:plan')?.(resultsFor('stale')));
    expect(calls.at(-1)).toBe('plan');
    expect(container.textContent).not.toContain('Contact for stale');
  });

  it('asks counts only after the results land, once per query across tabs, without a keyword summary', async () => {
    await mountAt('/search?q=budget');
    expect(countCalls).toEqual([]);
    await act(async () =>
      answer.get('budget')!({ ...resultsFor('budget'), sourceHits: [hit('a'), hit('b'), hit('c')] }),
    );
    expect(countCalls).toEqual(['budget']);
    await act(async () => countAnswer.get('budget')!(counts(9, 61)));
    expect(tab('mail')!.textContent).toContain('9');
    expect(tab('messages')!.textContent).toContain('61');
    expect(container.querySelector('[data-testid="search-cap"]')).toBeNull();
    expect(container.querySelector('[data-testid="search-tabs-note"]')?.classList).toContain('brief-visually-hidden');
    await act(async () => tab('mail')!.click());
    expect(calls).toContain('mail:budget');
    await act(async () => answer.get('mail:budget')!(resultsFor('mail')));
    expect(countCalls).toEqual(['budget']);
    expect(container.querySelector('[data-testid="search-cap"]')).toBeNull();
  });

  // Value: protects=the Drive tab count adds Google's online-only matches once Google answered this query; fails_when=driveExtra ignores online hits or counts files already shown locally; why_new=other count cases have no Drive matches; seam=none
  it('adds online-only Drive matches to the Drive count, not ones already shown locally', async () => {
    const hit = (fileId: string, recordId: string | null) => ({
      accountId: 'a',
      fileId,
      recordId,
      title: fileId,
      mimeType: 'application/pdf',
      ownerNames: [],
      modifiedAt: null,
      webViewLink: `https://drive.google.com/open?id=${fileId}`,
    });
    Object.assign(brief(), {
      onlineDriveSearch: async () => ({
        status: 'ok',
        hits: [hit('online-1', null), hit('online-2', null), hit('local', 'google-drive:local')],
      }),
    });
    await mountAt('/search?q=plan&in=drive');
    await act(async () =>
      answer.get('drive:plan')!({
        ...resultsFor('plan'),
        sourceHits: [
          {
            recordId: 'google-drive:local',
            accountId: 'a',
            source: 'google-drive',
            kind: 'content',
            revision: 1,
            title: 'local',
            timestamp: null,
            context: 'ambiguous',
            bodyStatus: 'not-downloaded',
            allDay: false,
            snippet: 'local',
            score: 1,
            matchedBy: 'lexical',
            version: null,
            sourceStatus: CURRENT_SOURCE_STATUS,
          },
        ],
      }),
    );
    await act(async () => countAnswer.get('plan')!(counts(0, 0, 1)));
    expect(tab('drive')!.textContent).toContain('1');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(container.querySelector('[data-testid="search-tab-count-drive"]')!.textContent).toBe('3 keyword matches');
  });

  // Value: protects=a failed count shows no numbers and leaves the results, and a source change asks again; fails_when=a rejected searchCounts throws, blanks the rows, or counts never refresh; why_new=other count cases only resolve; seam=none
  it('shows no counts when counting fails, keeps the results, and asks again after a source change', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    Object.assign(brief(), {
      searchCounts: (query: string) => {
        countCalls.push(query);
        return Promise.reject(new Error('worker down'));
      },
    });
    await mountAt('/search?q=budget');
    await act(async () => answer.get('budget')!(resultsFor('budget')));
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('.search-tabs__count')).toBeNull();
    expect(container.textContent).toContain('Contact for budget');
    act(() => sourceListeners.forEach((listener) => listener({ accountId: 'a', sequence: 1 })));
    // Counts follow the refreshed results, never ahead of them.
    expect(countCalls).toEqual(['budget']);
    await act(async () => answer.get('budget')!(resultsFor('fresh')));
    expect(countCalls).toEqual(['budget', 'budget']);
    warn.mockRestore();
  });

  // Value: protects=counts taken while indexing are asked again when new results land; fails_when=a tab change never refreshes an "at least" count; why_new=the once-per-query rule would otherwise freeze lower bounds; seam=none
  it('asks again for counts taken while indexing when new results land', async () => {
    await mountAt('/search?q=budget');
    await act(async () => answer.get('budget')!(resultsFor('budget')));
    await act(async () => countAnswer.get('budget')!(counts(0, 0, 0, true)));
    expect(tab('mail')!.textContent).toContain('at least');
    await act(async () => tab('mail')!.click());
    await act(async () => answer.get('mail:budget')!(resultsFor('mail')));
    expect(countCalls).toEqual(['budget', 'budget']);
    await act(async () => countAnswer.get('budget')!(counts(3, 1)));
    expect(tab('mail')!.textContent).not.toContain('at least');
    expect(tab('mail')!.textContent).toContain('3');
  });

  it('drops a late count for an older query', async () => {
    await mountAt('/search?q=first');
    await act(async () => answer.get('first')!(resultsFor('first')));
    await go('/search?q=second');
    await act(async () => answer.get('second')!(resultsFor('second')));
    await act(async () => countAnswer.get('first')!(counts(1, 1)));
    expect(container.querySelector('.search-tabs__count')).toBeNull();
    await act(async () => countAnswer.get('second')!(counts(4, 5, 0, true)));
    expect(tab('mail')!.textContent).toContain('at least');
    expect(tab('mail')!.textContent).toContain('4');
  });
});

describe('SearchPage — failures', () => {
  it('a failed search is logged, never thrown, and the next ?q= still searches', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      setBriefForTests({
        ...brief(),
        search: (query: string) => {
          calls.push(query);
          return query === 'anna'
            ? Promise.reject(new Error('DB not open'))
            : new Promise<SearchResults>((resolve) => answer.set(query, resolve));
        },
      });
      mount('/search?q=anna');
      await act(async () => undefined);
      expect(warn).toHaveBeenCalledWith('[SearchPage] IPC failed:', expect.any(Error));
      expect(container.textContent).toContain('Search is unavailable');
      expect(container.textContent).not.toContain('Searching…');

      await go('/search?q=bob');
      expect(calls).toEqual(['anna', 'bob']);
      await act(async () => answer.get('bob')!(resultsFor('bob')));
      expect(container.textContent).toContain('Contact for bob');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('SearchPage layout', () => {
  it('drops a pending result after the shared field clears the query', async () => {
    mount('/search?q=anna&in=mail', true);
    const field = container.querySelector<HTMLInputElement>('.search-bar__input')!;
    expect(calls).toEqual(['mail:anna']);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'new query');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 60));
    });
    expect(field.value).toBe('');
    expect(container.textContent).toContain('Type at least 2 characters');
    await act(async () => answer.get('mail:anna')!(resultsFor('anna')));
    expect(container.textContent).not.toContain('Contact for anna');
    expect(calls).toEqual(['mail:anna']);
  });

  it('leaves query entry in the top bar and keeps Favorite available before source tabs load', () => {
    Object.assign(brief(), {
      inspectionSummaries: () => new Promise<InspectionSummary[]>(() => undefined),
      chatFavoriteState: async () => false,
    });
    mount('/search?q=a');
    expect(container.querySelector('[data-testid="search-page-input"]')).toBeNull();
    expect(container.querySelector('[data-testid="toggle-ask"]')).toBeNull();
    expect(container.querySelector('[data-testid="search-cap"]')).toBeNull();
    expect(container.querySelector('.search-page__tabs-row .chat-favorite-button--compact')).not.toBeNull();
  });

  it('places Favorite beside the source tabs', async () => {
    Object.assign(brief(), { chatFavoriteState: async () => false });
    mount('/search?q=budget');
    await act(async () => Promise.resolve());
    const row = container.querySelector('.search-page__tabs-row')!;
    expect(row.querySelector('[data-testid="search-tabs"]')).not.toBeNull();
    expect(row.querySelector('.chat-favorite-button--compact')).not.toBeNull();
  });
});
// Value: protects=a Search result deleted from Brief in any window leaves the results at once and Search is asked
// again; fails_when=the purged hit stays until the next unrelated refresh; seam=bridge fake with captured purge listener.
describe('SearchPage purge invalidation', () => {
  it('drops a purged result at once and searches again', async () => {
    let purge!: (change: { recordIds: string[]; accountIds: string[] }) => void;
    setBriefForTests({
      ...brief(),
      onSourceEvidencePurged: (cb: typeof purge) => {
        purge = cb;
        return () => undefined;
      },
    });
    mount('/search?q=plan');
    await act(async () => {});
    const hit = (recordId: string, title: string) => ({
      recordId,
      accountId: 'gmail:a',
      source: 'gmail' as const,
      title,
      timestamp: null,
      allDay: false,
      context: 'work' as const,
      bodyStatus: 'ok' as const,
      snippet: title,
      score: 1,
      version: null,
      sourceStatus: { state: 'current' as const, epoch: 0, reason: null, sourceDeletedAt: null, observedAt: null },
      revision: 1,
      kind: 'content' as const,
      matchedBy: 'lexical' as const,
    });
    const first = calls.at(-1)!;
    await act(async () =>
      answer.get(first)!({
        contacts: [],
        contentStatus: 'ok',
        sourceHits: [hit('gmail:gone', 'Purged plan'), hit('gmail:kept', 'Kept plan')],
      }),
    );
    expect(container.textContent).toContain('Purged plan');
    const before = calls.length;
    await act(async () => purge({ recordIds: ['gmail:gone'], accountIds: [] }));
    expect(container.textContent).not.toContain('Purged plan');
    expect(container.textContent).toContain('Kept plan');
    expect(calls.length).toBeGreaterThan(before);
  });
});

// unify-teams-shared-surfaces: a Teams message is a record of the shared index, listed once. Its row opens the exact
// message in its conversation, the thread for a reply (microsoft-teams "Inspect a search result or citation").
it('lists a saved Teams reply once and opens it in its thread', async () => {
  Object.assign(brief(), { readTeamsView: async () => ({ hasMessages: true }) });
  summaries = [summary('gmail')];
  mount('/search?q=memo');
  await act(async () =>
    answer.get('memo')!({
      ...resultsFor('memo'),
      sourceHits: [
        {
          recordId: 'teams-record',
          accountId: 'teams-account',
          source: 'teams',
          kind: 'content',
          revision: 1,
          title: null,
          timestamp: 1000,
          context: 'work',
          bodyStatus: 'ok',
          allDay: false,
          snippet: 'Review memo',
          score: 1,
          matchedBy: 'lexical',
          version: null,
          sourceStatus: CURRENT_SOURCE_STATUS,
          place: { sender: null, where: { kind: 'label', label: 'Design' }, people: null },
          chatTarget: { nativeConversationId: 'design', parentId: 'post' },
        },
      ],
    }),
  );
  expect([...container.querySelectorAll('[role=tab]')].some((el) => el.textContent?.startsWith('Messages'))).toBe(true);
  expect(container.textContent).not.toContain('Unknown source');
  const links = container.querySelectorAll('a[data-source="teams"]');
  expect(links).toHaveLength(1);
  expect(links[0]?.textContent).toContain('Review memo');
  expect(links[0]?.getAttribute('href')).toBe(
    '/chat/conversation/teams-account/design?source=teams&message=teams-record&parent=post',
  );
});
