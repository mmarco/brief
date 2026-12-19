/** SearchResultsPanel: result routing, status copy and the status line. */
import { CURRENT_SOURCE_STATUS } from '../../../shared/web/sourceLifecycle';
import { describe, expect, test } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { SearchResultsPanel, SearchStatus, driveLine, resultRows } from './SearchResultsPanel.js';
import type { SearchResults } from '../../../shared/web/types.js';

// ─── Content result routing (closes TODOS.md P2) ─────────────────────────

describe('Content result rows', () => {
  test('shows distinct file matches with page links and bounded excerpts', () => {
    const results: SearchResults = {
      contacts: [],
      contentStatus: 'ok',
      files: [
        {
          id: 'file:1',
          revision: 'r1',
          page: 2,
          pageCount: 4,
          title: 'Brochure.pdf',
          source: 'slack',
          recordId: 'message:1',
          accountId: 'a',
          snippet: 'Train route',
          matchedBy: 'both',
          pages: [2, 4],
        },
      ],
    };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'train', mode: 'full' }),
      ),
    );
    expect(html).toContain('Files');
    expect(html).toContain('Brochure.pdf');
    expect(html).toContain('Page 2 of 4');
    expect(html).toContain('Page 4');
    expect(html).toContain('route');
    expect(html).toContain('/knowledge?file=file%3A1&amp;revision=r1&amp;page=2');
  });
  test('offers a known message sender profile inside a result without nesting links', () => {
    const results: SearchResults = {
      contacts: [],
      contentStatus: 'ok',
      sourceHits: [
        {
          recordId: 'slack:message',
          accountId: 'a',
          source: 'slack',
          kind: 'content',
          revision: 1,
          title: '#design',
          timestamp: 1,
          context: 'work',
          bodyStatus: 'ok',
          allDay: false,
          snippet: 'Update',
          score: 1,
          matchedBy: 'lexical',
          version: null,
          sourceStatus: CURRENT_SOURCE_STATUS,
          place: {
            sender: { self: false, name: 'Dev', contacts: [{ id: 'dev', displayName: 'Dev' }] },
            where: { kind: 'label', label: '#design' },
            people: null,
          },
        },
      ],
    };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'Update', mode: 'full' }),
      ),
    );
    expect(html).toContain('data-contact-profile-trigger="dev"');
    expect(html).not.toMatch(/<a[^>]*><a/);
  });
  test('records open their detail, carry "with <name>" when a matched Contact brought them', () => {
    const base = {
      accountId: 'account',
      title: 'Shared',
      timestamp: null,
      allDay: false,
      context: 'work' as const,
      bodyStatus: 'ok' as const,
      snippet: 'Shared',
      score: 1,
      version: null,
      sourceStatus: CURRENT_SOURCE_STATUS,
      revision: 1,
      kind: 'content' as const,
    };
    const results: SearchResults = {
      contacts: [],
      contentStatus: 'ok',
      sourceHits: [
        { ...base, recordId: 'gmail:message', source: 'gmail', matchedBy: 'lexical' },
        {
          ...base,
          recordId: 'imessage:text',
          source: 'imessage',
          matchedBy: 'person',
          version: null,
          sourceStatus: CURRENT_SOURCE_STATUS,
          via: [{ contactId: 'c1', name: 'Ana Costa' }],
        },
      ],
    };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'Shared', mode: 'full' }),
      ),
    );
    expect(html).toContain('/content/gmail%3Amessage');
    expect(html).toContain('/content/imessage%3Atext');
    expect(html.match(/data-testid="search-via"/g)).toHaveLength(1);
    expect(html.replace(/<[^>]+>/g, '')).toContain('with Ana Costa');
    expect(html).not.toContain('tab=apple-cards');
    expect(html).not.toContain('tab=google-cards');
  });
  // Value: protects=a retained Search result says Deleted at source through the shared mapping, a current one says
  // nothing; fails_when=historical evidence reads as current provider state; seam=static render.
  test('labels a result deleted at source, once, and leaves a current one unlabelled', () => {
    const hit = {
      accountId: 'account',
      title: 'Old plan',
      timestamp: null,
      allDay: false,
      context: 'personal' as const,
      bodyStatus: 'ok' as const,
      snippet: 'Old plan',
      score: 1,
      version: { recordId: 'gmail:old', versionId: 'v1', sourceRevision: 2 },
      revision: 3,
      kind: 'content' as const,
      source: 'gmail' as const,
      matchedBy: 'lexical' as const,
    };
    const results: SearchResults = {
      contacts: [],
      contentStatus: 'ok',
      sourceHits: [
        {
          ...hit,
          recordId: 'gmail:old',
          sourceStatus: {
            state: 'deleted-at-source',
            epoch: 1,
            reason: 'source-deleted',
            sourceDeletedAt: null,
            observedAt: 1,
          },
        },
        { ...hit, recordId: 'gmail:new', version: null, sourceStatus: CURRENT_SOURCE_STATUS },
      ],
    };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'plan', mode: 'full' }),
      ),
    );
    expect(html.match(/data-testid="source-status"/g)).toHaveLength(1);
    expect(html).toContain('Deleted at source');
  });
  test('a card whose Contact is not projected yet opens its card', () => {
    const base = {
      title: 'Bea Lopes',
      timestamp: null,
      allDay: false,
      context: 'work' as const,
      bodyStatus: 'ok' as const,
      snippet: 'Bea',
      score: 1,
      version: null,
      sourceStatus: CURRENT_SOURCE_STATUS,
      revision: 1,
      kind: 'card' as const,
      matchedBy: 'lexical' as const,
    };
    const results: SearchResults = {
      contacts: [],
      contentStatus: 'ok',
      sourceHits: [
        { ...base, recordId: 'apple-contacts:bea', accountId: 'local', source: 'apple-contacts' },
        { ...base, recordId: 'google-contacts:bea', accountId: 'g1', source: 'google-contacts' },
      ],
    };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'Bea', mode: 'full' }),
      ),
    );
    expect(html).toContain('tab=apple-cards');
    expect(html).toContain('tab=google-cards');
    expect(html).toContain('account=g1');
    expect(html).not.toContain('/content/apple-contacts');
  });
  test('says what a Contact matched when it was not the name', () => {
    const contact = { avatarUri: null, lastInteractionAt: null, contentCount: 3 };
    const results: SearchResults = {
      contentStatus: 'ok',
      sourceHits: [],
      contacts: [
        { ...contact, id: 'c1', displayName: 'Ana Costa', matched: { kind: 'phone', value: '+14155551234' } },
        { ...contact, id: 'c2', displayName: 'Ana Lima' },
        { ...contact, id: 'c3', displayName: 'Bob Stone', matched: { kind: 'card', value: 'Bob Stone' } },
      ],
    };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'x', mode: 'full' }),
      ),
    );
    expect(html.match(/data-testid="search-contact-match"/g)).toHaveLength(2);
    expect(html).toContain('phone +14155551234');
    expect(html).toContain('card Bob Stone');
  });
  test('says when the answer is keyword search only (basic-rag-search)', () => {
    const results: SearchResults = { contacts: [], contentStatus: 'ok', sourceHits: [], warning: 'model-disabled' };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'Shared', mode: 'full' }),
      ),
    );
    expect(html.replace(/<[^>]+>/g, '')).toContain('Keyword search only: semantic search is off in Settings.');
  });
});

// ─── Two-line rows (search-ask-together) ─────────────────────────────────

describe('two-line rows', () => {
  const NOW = new Date(2026, 8, 30, 15, 0).getTime();
  const base = {
    accountId: 'a',
    timestamp: new Date(2026, 8, 27, 21, 14).getTime(),
    allDay: false,
    context: 'personal' as const,
    bodyStatus: 'ok' as const,
    score: 1,
    version: null,
    sourceStatus: CURRENT_SOURCE_STATUS,
    revision: 1,
    kind: 'content' as const,
    matchedBy: 'lexical' as const,
  };
  const render = (results: SearchResults, extra: Record<string, unknown> = {}): string =>
    renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results, query: 'offsite budget', mode: 'full', now: NOW, ...extra }),
      ),
    );

  test('a group message leads with its sender, names the group and its size, and marks the typed words', () => {
    const html = render({
      contacts: [],
      contentStatus: 'ok',
      sourceHits: [
        {
          ...base,
          recordId: 'imessage:1',
          source: 'imessage',
          title: null,
          snippet: 'can we lock the offsite budget before Friday?',
          place: {
            sender: { self: false, name: 'Dev Patel' },
            where: { kind: 'group', name: 'Lisbon Offsite Crew', firstNames: ['Dev'], members: 6 },
            people: null,
          },
        },
      ],
    });
    expect(html).toContain('<span class="search-row__lead">Dev Patel</span>');
    expect(html).toContain('<mark>offsite</mark>');
    expect(html).toContain('<mark>budget</mark>');
    expect(html).toContain('>Messages</span>');
    expect(html).toContain('Lisbon Offsite Crew');
    expect(html).toContain('6 people');
    expect(html).toContain('Sep 27');
    expect(html).not.toContain('(no title)');
  });

  test('a DM the user sent reads You and DM with the other person; mail shows its mailbox and people', () => {
    const html = render({
      contacts: [],
      contentStatus: 'ok',
      sourceHits: [
        {
          ...base,
          recordId: 'whatsapp:1',
          source: 'whatsapp',
          title: null,
          snippet: 'sent the budget',
          place: { sender: { self: true, name: '' }, where: { kind: 'dm', with: 'Ana Ruiz' }, people: null },
        },
        {
          ...base,
          recordId: 'gmail:1',
          source: 'gmail',
          title: 'Re: budget v3',
          snippet: 'Attached is v3',
          place: {
            sender: null,
            where: { kind: 'label', label: 'person-7@example.invalid' },
            people: { names: ['Ana Ruiz', 'Dev Patel', 'Priya Shah', 'Sam Lee'], total: 4 },
          },
        },
      ],
    });
    expect(html).toContain('<span class="search-row__lead">You</span>');
    expect(html).toContain('DM with Ana Ruiz');
    expect(html).toContain('person-7@example.invalid');
    expect(html).toContain('Ana Ruiz, Dev Patel, Priya Shah +1');
  });

  test('a row without a place still shows its source and date', () => {
    const html = render({
      contacts: [],
      contentStatus: 'ok',
      sourceHits: [
        { ...base, recordId: 'apple-notes:1', source: 'apple-notes', title: 'Plan', snippet: 'x', place: null },
      ],
    });
    expect(html).toContain('>Notes</span>');
    expect(html).not.toContain('search-row__chevron');
  });

  test('the People heading counts Contacts without parentheses', () => {
    const html = render({
      contentStatus: 'ok',
      sourceHits: [],
      contacts: [{ id: 'c', displayName: 'Ana', avatarUri: null, lastInteractionAt: null, contentCount: 1 }],
    });
    expect(html).toContain('People <span class="search-group__count">1</span>');
  });
});

// ─── Online Drive matches join Content (google-drive-files) ──────────────

describe('online Drive matches', () => {
  const NOW = new Date(2026, 8, 30).getTime();
  const local = {
    accountId: 'a',
    timestamp: 1,
    allDay: false,
    context: 'ambiguous' as const,
    bodyStatus: 'ok' as const,
    score: 1,
    version: null,
    sourceStatus: CURRENT_SOURCE_STATUS,
    revision: 1,
    kind: 'content' as const,
    matchedBy: 'lexical' as const,
    snippet: 'Spreadsheet',
    place: null,
  };
  const online = (fileId: string, recordId: string | null = null) => ({
    accountId: 'a',
    fileId,
    recordId,
    title: `File ${fileId}`,
    mimeType: 'x',
    webViewLink: 'https://drive.google.com/x',
    ownerNames: ['Priya Shah'],
    modifiedAt: new Date(2026, 8, 18).getTime(),
  });
  const drive = (
    status: 'ok' | 'partial' | 'unavailable' | 'not-connected' | null,
    hits = [online('f9'), online('f1', 'google-drive:1')],
  ) => ({
    result: status === null ? null : { status, hits },
    resultQuery: status === null ? null : 'budget',
    status,
    pending: false,
    opening: null,
    onOpen: () => undefined,
  });
  const render = (mode: 'dropdown' | 'full', d: ReturnType<typeof drive>): string =>
    renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, {
          results: {
            contacts: [],
            contentStatus: 'ok',
            sourceHits: [
              { ...local, recordId: 'gmail:1', source: 'gmail', title: 'Mail' },
              { ...local, recordId: 'google-drive:1', source: 'google-drive', title: 'Budget' },
            ],
          },
          query: 'budget',
          mode,
          drive: d,
          now: NOW,
        }),
      ),
    );

  test('appends online-only matches as Content rows, marks a local file matched both ways, and never adds a section', () => {
    const html = render('full', drive('ok'));
    expect(html).not.toContain('Online Google Drive matches');
    expect(html.match(/data-testid="search-online-drive"/g)).toHaveLength(1);
    expect(html).toContain('Matched inside the file · no preview');
    expect(html).toContain('data-testid="search-also-in-file"');
    expect(html.indexOf('Budget')).toBeLessThan(html.indexOf('File f9'));
    expect(html).toContain('Content <span class="search-group__count">3</span>');
  });

  test.each([
    ['ok', 'Drive matches come from Google'],
    ['partial', 'Drive matches come from Google · some files may be missing'],
    ['unavailable', 'Drive matches come from Google · Google Drive search is unavailable right now'],
  ] as const)('says where Drive matches come from, with %s coverage', (status, line) => {
    for (const mode of ['dropdown', 'full'] as const) expect(render(mode, drive(status))).toContain(line);
  });

  test('shows no loading, no-match or Drive line when Drive is not connected or has not answered', () => {
    for (const status of ['not-connected', null] as const) {
      const html = render('full', drive(status, []));
      expect(html).not.toContain('Drive matches come from Google');
      expect(html).not.toContain('Checking Google Drive');
      expect(html).not.toContain('No online Drive matches');
    }
  });

  // Value: protects=no query goes to Google unannounced, even before the first reply says whether Drive is connected; fails_when=the disclosure waits for a reply; why_new=other cases pass a known status; seam=none
  test('announces a Drive query while it is on its way, and never once Google says Drive is not connected', () => {
    expect(driveLine(null, true)).toBe('Drive matches come from Google');
    expect(driveLine(null, false)).toBeNull();
    expect(driveLine('not-connected', true)).toBeNull();
  });

  test('ignores online matches for another query', () => {
    expect(render('full', { ...drive('ok'), resultQuery: 'older' })).not.toContain('search-online-drive');
  });
});

// ─── Content status copy (Increment 14) ──────────────────────────────────

describe('Content group status', () => {
  const results = (over: Partial<SearchResults>): SearchResults => ({
    contacts: [],
    contentStatus: 'ok',
    ...over,
  });
  const render = (r: SearchResults): string =>
    renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results: r, query: 'q3', mode: 'full' }),
      ),
    );

  test.each([
    ['ok', 'No matching content'],
    ['indexing', 'No matches yet: the search index is still updating'],
    ['unavailable', 'Search is unavailable'],
  ] as const)('an empty group with status %s reads "%s"', (status, copy) => {
    const html = render(results({ contentStatus: status }));
    expect(html).toContain(copy);
    expect(html).toContain(`data-content-status="${status}"`);
  });

  test('contacts still render while content is unavailable', () => {
    const html = render(
      results({
        contentStatus: 'unavailable',
        contacts: [
          { id: 'anna', displayName: 'Anna Lopez', avatarUri: null, lastInteractionAt: null, contentCount: 2 },
        ],
      }),
    );
    expect(html).toContain('Anna Lopez');
    expect(html).toContain('Search is unavailable');
    expect(html).not.toContain('No matching contacts');
  });

  test('no People group at all when no Contact matched (basic-search "People in Search")', () => {
    const html = render(results({ contacts: [] }));
    expect(html).not.toContain('No matching contacts');
    expect(html).not.toMatch(/>People</);
    expect(html).toContain('Content');
  });

  test('a keyword-only answer from a switched-off model links to Settings', () => {
    const html = render(results({ warning: 'model-disabled' }));
    expect(html.replace(/<[^>]+>/g, '')).toContain('Keyword search only: semantic search is off in Settings.');
    expect(html).toContain('href="/settings/search-and-assistant?tab=search"');
  });

  test('the panel itself carries no status line: SearchStatus renders above it', () => {
    expect(render(results({}))).not.toContain('search-status');
  });
});

// ─── The status line above the results (ship review 2026-09-15) ──────────

describe('SearchStatus', () => {
  const status = (props: Parameters<typeof SearchStatus>[0]): string =>
    renderToStaticMarkup(React.createElement(SearchStatus, props));

  test('is a polite live region that stays mounted, empty when there is nothing to say', () => {
    const html = status({ failed: false, contentStatus: 'ok' });
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html.endsWith('></div>')).toBe(true);
  });

  test('says the index is updating whenever the engine is still indexing, even with results (basic-rag-search)', () => {
    expect(status({ failed: false, contentStatus: 'indexing' })).toContain('Updating search index…');
    expect(status({ failed: false, contentStatus: 'ok' })).not.toContain('Updating');
  });

  test('a failed search says so, ahead of the index hint', () => {
    const html = status({ failed: true, contentStatus: 'indexing' });
    expect(html).toContain('Search is unavailable');
    expect(html).not.toContain('Updating');
  });
});

// ─── No AI answer in search (docs/designs/search-ask-chats.md D19) ────────

describe('AI Mode', () => {
  test.each(['dropdown', 'full'] as const)('the %s panel has no AI Mode card', (mode) => {
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, {
          results: { contacts: [], contentStatus: 'ok' },
          query: 'anna',
          mode,
        }),
      ),
    );
    expect(html).not.toContain('ai-mode');
    expect(html).not.toContain('AI Mode');
    expect(html).not.toContain('data-content-mode');
  });
});

// ─── People cards and chips (add-search-source-filters) ─────────────────

describe('People in Search', () => {
  const NOW = new Date(2026, 8, 30, 15, 0).getTime();
  const person = (n: number, extra: object = {}) => ({
    id: `c${n}`,
    displayName: `Ana ${n}`,
    avatarUri: null,
    lastInteractionAt: new Date(2026, 2, 4, 9).getTime(),
    contentCount: 12,
    ...extra,
  });
  const results = (count: number): SearchResults => ({
    contentStatus: 'ok',
    sourceHits: [],
    contacts: Array.from({ length: count }, (_, i) =>
      person(i + 1, i === 0 ? { matched: { kind: 'email', value: 'ana@work.com' } } : {}),
    ),
  });
  const render = (r: SearchResults, mode: 'full' | 'dropdown', extra: object = {}) =>
    renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SearchResultsPanel, { results: r, query: 'ana', mode, now: NOW, ...extra }),
      ),
    );

  test('the page shows every matched Contact as a card with what matched, else items and last interaction', () => {
    const html = render(results(4), 'full');
    expect(html).toContain('data-testid="search-people-cards"');
    expect(html.match(/search-person--card/g)).toHaveLength(4);
    expect(html).toContain('email ana@work.com');
    expect(html).toContain('12 items · last Mar 4');
    expect(html).not.toContain('search-people-more');
  });

  test('the dropdown shows three chips and "+N"', () => {
    const html = render(results(4), 'dropdown');
    expect(html.match(/search-person--chip/g)).toHaveLength(4);
    expect(html).toContain('>+1</button>');
  });

  test('no People group under a tab other than All', () => {
    const html = render(results(2), 'full', { showPeople: false });
    expect(html).not.toContain('People');
    expect(html).not.toContain('search-person');
  });

  test('keyboard order: People, then "+N" (dropdown only), then Content', () => {
    const r: SearchResults = {
      ...results(5),
      sourceHits: [
        {
          recordId: 'gmail:x',
          accountId: 'a',
          source: 'gmail',
          kind: 'content',
          revision: 1,
          title: 'X',
          timestamp: null,
          context: 'work',
          bodyStatus: 'ok',
          allDay: false,
          snippet: 'x',
          score: 1,
          matchedBy: 'lexical',
          version: null,
          sourceStatus: CURRENT_SOURCE_STATUS,
        },
      ],
    };
    expect(resultRows(r, 'ana', null, { mode: 'dropdown' }).map((row) => row.kind)).toEqual([
      'contact',
      'contact',
      'contact',
      'more',
      'local',
    ]);
    expect(resultRows(r, 'ana', null, { mode: 'full' }).map((row) => row.kind)).toEqual([
      'contact',
      'contact',
      'contact',
      'contact',
      'contact',
      'local',
    ]);
    expect(resultRows(r, 'ana', null, { mode: 'full', showPeople: false }).map((row) => row.kind)).toEqual(['local']);
    expect(resultRows(r, 'ana', null, { mode: 'dropdown' })[3]).toEqual({ kind: 'more', count: 2 });
  });

  test('a Slack profile card is never a Content row (listed through its Contact or not at all); a Slack message is', () => {
    const base = {
      accountId: 'a',
      source: 'slack' as const,
      revision: 1,
      title: 'Ana',
      timestamp: null,
      context: 'work' as const,
      bodyStatus: 'ok' as const,
      allDay: false,
      snippet: 'x',
      score: 1,
      version: null,
      sourceStatus: CURRENT_SOURCE_STATUS,
      matchedBy: 'lexical' as const,
    };
    const r: SearchResults = {
      ...results(0),
      sourceHits: [
        { ...base, recordId: 'slack:card', kind: 'card' },
        { ...base, recordId: 'slack:msg', kind: 'content' },
      ],
    };
    expect(
      resultRows(r, 'ana', null, { mode: 'full' }).flatMap((row) => (row.kind === 'local' ? [row.hit.recordId] : [])),
    ).toEqual(['slack:msg']);
  });
});
