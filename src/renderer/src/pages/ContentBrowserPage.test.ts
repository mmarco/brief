// @vitest-environment jsdom
import { it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ContentBrowserPage, slackCoverageFacts, slackCoverageState } from './ContentBrowserPage';
import { slackRefusalWords, slackRefusedLine } from '../../../shared/web/slack';
import type { InspectionSummary, InspectionPage } from '../../../shared/web/sourceInspection';
import { brief, setBriefForTests } from '../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, container: HTMLDivElement;
let emitSourceChange: ((event: { accountId: string; sequence: number }) => void) | undefined;
let listCount = 0;
let emitPurge: ((change: { recordIds: string[]; accountIds: string[] }) => void) | undefined;
function LocationProbe(): JSX.Element {
  const location = useLocation();
  return React.createElement('output', { 'data-testid': 'location' }, location.pathname + location.search);
}
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});
const base = {
  pendingBodies: 0,
  pendingAttachments: 1,
  failedAttachments: 0,
  storedAttachments: 2,
  unavailableAttachments: 3,
  lastSuccess: null,
  lowerBound: Date.parse('2025-09-19T00:00:00Z'),
  cleanupError: null,
};
function mount(messages: InspectionSummary, page: InspectionPage = { rows: [], nextCursor: null }) {
  const connect = vi.fn(async () => ({ id: 'imessage', status: 'connected' }));
  listCount = 0;
  emitSourceChange = undefined;
  setBriefForTests({
    inspectionSummaries: async () => [messages],
    listInspectedContent: async () => {
      listCount++;
      return page;
    },
    listSourceSyncStatus: async () => [],
    connectConnector: connect,
    onSourceDataChanged: (callback: (event: { accountId: string; sequence: number }) => void) => {
      emitSourceChange = callback;
      return () => {
        emitSourceChange = undefined;
      };
    },
    onSourceEvidencePurged: (callback: typeof emitPurge) => {
      emitPurge = callback;
      return () => {
        emitPurge = undefined;
      };
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=imessage'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  return connect;
}
it('refreshes the active account after a committed change without switching source', async () => {
  mount({
    source: 'imessage',
    accountId: 'acct',
    label: 'Messages',
    count: 1,
    enabled: true,
    phase: 'complete',
    ...base,
  });
  await act(async () => {});
  const before = listCount;
  await act(async () => emitSourceChange?.({ accountId: 'another', sequence: 1 }));
  expect(listCount).toBe(before);
  await act(async () => emitSourceChange?.({ accountId: 'acct', sequence: 2 }));
  expect(listCount).toBe(before + 1);
  expect(
    container.querySelector('[aria-label="Content sources"] [role="tab"][aria-selected="true"]')?.textContent,
  ).toContain('Messages');
});

// Value: protects=the Content header of an account says a failure in plain words, never its code
// (make-source-imports-resilient 9.4, D11); fails_when=the header prints the failure code; why_new=task 9.4; seam=none
it('says the failure of a scoped Slack account in plain words in the Content header', async () => {
  const scoped = vi.fn(async () => ({
    state: 'available' as const,
    accounts: [{ key: 'T0001', label: 'Acme' }],
    members: [{ source: 'slack' as const, accountId: 'acme' }],
    sources: ['slack' as const],
    cards: [],
    summaries: [
      {
        source: 'slack' as const,
        accountId: 'acme',
        label: 'Acme',
        count: 3,
        enabled: true,
        phase: 'complete',
        lastSuccess: null,
        errorCode: 'slack-offline',
      },
    ],
    total: 3,
    page: { rows: [], nextCursor: null },
  }));
  setBriefForTests({ readAccountContent: scoped, listInspectedContent: vi.fn() });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?scopeBrand=slack&scopeAccount=T0001'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  await act(async () => {});
  const header = container.querySelector('.content-scope__coverage')!.textContent!;
  expect(header).toContain('3 stored items · Slack did not answer ·');
  expect(header).not.toContain('slack-offline');
});

it('uses an exact scoped read on first paint and never loads the global list', async () => {
  const global = vi.fn(async () => ({ rows: [], nextCursor: null }));
  const scoped = vi.fn(async () => ({
    state: 'available' as const,
    accounts: [{ key: 'key:work', label: 'Work' }],
    members: [
      { source: 'gmail' as const, accountId: 'work' },
      { source: 'google-contacts' as const, accountId: 'contacts' },
    ],
    sources: ['gmail' as const],
    cards: [{ source: 'google-contacts' as const, accountId: 'contacts' }],
    summaries: [
      {
        source: 'gmail' as const,
        accountId: 'work',
        label: 'Work',
        count: 1,
        enabled: true,
        phase: 'complete',
        lastSuccess: null,
        errorCode: null,
      },
    ],
    total: 1,
    page: {
      rows: [
        {
          id: 'gmail:work',
          source: 'gmail' as const,
          accountId: 'work',
          title: 'Only work',
          preview: '',
          timestamp: 1,
          context: 'work' as const,
        },
      ],
      nextCursor: null,
    },
  }));
  setBriefForTests({ readAccountContent: scoped, listInspectedContent: global });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?scopeBrand=google&scopeAccount=key%3Awork'] },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ContentBrowserPage),
          React.createElement(LocationProbe),
        ),
      ),
    ),
  );
  await act(async () => {});
  expect(scoped).toHaveBeenCalledWith(expect.objectContaining({ brand: 'google', key: 'key:work' }));
  expect(global).not.toHaveBeenCalled();
  expect(container.textContent).toContain('Only work');
  expect(container.textContent).toContain('1 stored items');
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[role="tablist"][aria-label="Account sources"] [role="tab"]:last-child')
      ?.click(),
  );
  expect(container.querySelector('[data-testid="location"]')?.textContent).toContain('tab=google-cards');
});
it('shows 50 items a page with Previous and Next, and the stale notice refreshes the page shown', async () => {
  const total = 120;
  let prefix = 'm';
  const cursors: Array<string | undefined> = [];
  const list = async (request: { cursor?: string; limit: number }): Promise<InspectionPage> => {
    cursors.push(request.cursor);
    const start = request.cursor ? Number(request.cursor) : 0,
      end = Math.min(total, start + request.limit);
    return {
      rows: Array.from({ length: end - start }, (_v, i) => ({
        id: `r${start + i}`,
        source: 'imessage' as const,
        accountId: 'acct',
        title: `${prefix} ${start + i}`,
        preview: '',
        timestamp: 1,
        context: 'personal' as const,
        label: null,
        direction: 'incoming' as const,
      })),
      nextCursor: end < total ? String(end) : null,
    };
  };
  mount({
    source: 'imessage',
    accountId: 'acct',
    label: 'Messages',
    count: total,
    enabled: true,
    phase: 'complete',
    ...base,
  });
  Object.assign(brief(), { listInspectedContent: list });
  await act(async () => {});
  await act(async () => {});
  const rows = () => container.querySelectorAll('[data-testid="content-list"] > li');
  const label = () => container.querySelector('[data-testid="page-label"]')?.textContent;
  const click = (id: string) =>
    act(async () => {
      container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click();
    });
  expect([rows().length, label()]).toEqual([50, 'Page 1 of 3 · 1–50 of 120 items']);
  expect(container.querySelector<HTMLButtonElement>('[data-testid="page-previous"]')!.disabled).toBe(true);
  await click('page-next');
  await act(async () => {});
  expect([rows().length, label(), rows()[0]?.getAttribute('data-row-id')]).toEqual([
    50,
    'Page 2 of 3 · 51–100 of 120 items',
    'r50',
  ]);
  await click('page-next');
  await act(async () => {});
  expect([rows().length, label()]).toEqual([20, 'Page 3 of 3 · 101–120 of 120 items']);
  expect(container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.disabled).toBe(true);
  await click('page-previous');
  await act(async () => {});
  expect(label()).toBe('Page 2 of 3 · 51–100 of 120 items');
  prefix = 'fresh';
  await act(async () => emitSourceChange?.({ accountId: 'acct', sequence: 1 }));
  expect(container.textContent).toContain('Source changed.');
  expect(container.textContent).toContain('m 50');
  const refresh = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === 'Refresh' && b.closest('[role="status"]'),
  )!;
  await act(async () => refresh.click());
  await act(async () => {});
  expect([container.textContent?.includes('fresh 50'), label(), cursors.at(-1)]).toEqual([
    true,
    'Page 2 of 3 · 51–100 of 120 items',
    '50',
  ]);
  expect(container.textContent).not.toContain('Source changed.');
});
it('shows Messages coverage from stored counts', async () => {
  mount(
    {
      source: 'imessage',
      accountId: 'acct',
      label: 'Messages on this Mac',
      count: 42,
      enabled: true,
      phase: 'complete',
      ...base,
    },
    {
      rows: [
        {
          id: 'r1',
          source: 'imessage',
          accountId: 'acct',
          title: null,
          preview: 'dinner at 7?',
          timestamp: 1,
          context: 'personal',
          label: 'Family',
          direction: 'incoming',
        },
      ],
      nextCursor: null,
    },
  );
  await act(async () => {});
  expect(container.textContent).toContain('42 stored items');
  expect(container.textContent).toContain('Import complete');
  expect(container.querySelector('[data-testid="messages-attachments"]')?.textContent).toBe(
    '2 attachments copied · 1 pending · 3 not on this Mac · 0 need attention',
  );
  expect(container.querySelector('[data-testid="reimport-messages"]')).toBeNull();
});
it('offers Import Messages before any import, and hides it while deletion is pending', async () => {
  const connect = mount({
    source: 'imessage',
    accountId: null,
    label: 'Messages',
    count: 0,
    enabled: false,
    phase: 'not-imported',
    ...base,
  });
  await act(async () => {});
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="reimport-messages"]')!.click());
  expect(connect).toHaveBeenCalledWith('imessage');
  act(() => root!.unmount());
  container.remove();
  mount({
    source: 'imessage',
    accountId: 'acct',
    label: 'Messages on this Mac',
    count: 0,
    enabled: false,
    phase: 'cleanup-pending',
    ...base,
  });
  await act(async () => {});
  expect(container.textContent).toContain('being deleted');
  expect(container.querySelector('[data-testid="reimport-messages"]')).toBeNull();
});

function mountCalendar(summary: InspectionSummary) {
  const connect = vi.fn(async () => ({ id: 'google-calendar', status: 'connected' }));
  setBriefForTests({
    inspectionSummaries: async () => [summary],
    listInspectedContent: async () => ({ rows: [], nextCursor: null }),
    listSourceSyncStatus: async () => [],
    connectConnector: connect,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=google-calendar'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  return connect;
}
const calendarBase = {
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
  lastSuccess: null,
  cleanupError: null,
};
it('shows Google Calendar coverage: window, cancelled count and the calendars with their state', async () => {
  mountCalendar({
    source: 'google-calendar',
    accountId: 'acct',
    label: 'me@example.com',
    count: 12,
    enabled: true,
    phase: 'complete',
    ...calendarBase,
    lowerBound: Date.parse('2024-09-19T00:00:00Z'),
    upperBound: Date.parse('2027-09-19T00:00:00Z'),
    cancelledCount: 2,
    calendars: [
      { id: 'p', name: 'Work', state: 'listed' },
      { id: 't', name: 'Team', state: 'unlisted' },
      { id: 'b', name: 'Broken', state: 'unavailable' },
    ],
  });
  await act(async () => {});
  expect(container.textContent).toContain('12 stored items');
  expect(container.textContent).toContain('Import complete');
  expect(container.querySelector('[data-testid="calendar-window"]')!.textContent).toContain(
    'Cancelled meetings stay here',
  );
  expect(container.querySelector('[data-testid="calendar-cancelled-count"]')!.textContent).toBe(
    '2 cancelled occurrences kept',
  );
  expect(container.querySelector('[data-testid="calendar-list"]')!.textContent).toContain(
    'Team · no longer listed, kept and not refreshed',
  );
  expect(container.querySelector('[data-testid="calendar-list"]')!.textContent).toContain(
    'Broken · unavailable at Google, kept',
  );
  expect(container.querySelector('[data-testid="reconnect-google-calendar"]')).toBeNull();
});
it('directs Google Drive account management to Settings', async () => {
  const connect = vi.fn();
  setBriefForTests({
    inspectionSummaries: async () => [
      {
        source: 'google-drive',
        accountId: 'acct',
        label: 'me@example.com',
        count: 0,
        enabled: false,
        phase: 'retained',
        ...calendarBase,
      },
    ],
    listInspectedContent: async () => ({ rows: [], nextCursor: null }),
    listSourceSyncStatus: async () => [],
    connectConnector: connect,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=google-drive'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  await act(async () => {});
  expect(container.querySelector<HTMLAnchorElement>('.content-browser__coverage a')?.getAttribute('href')).toBe(
    '/settings',
  );
  // Refresh sits on the coverage line; nothing offers to connect or import Drive here.
  expect([...container.querySelectorAll('.content-browser__coverage button')].map((b) => b.textContent)).toEqual([
    'Refresh',
  ]);
  expect(connect).not.toHaveBeenCalled();
});

// Value: protects=Content tabs only sources with an account or a state to act on, and names the rest once (polish-manuscript-red-screens); fails_when=never-connected sources come back as 0 tabs or a deep link loses its tab; why_new=no test read the tab set; seam=none
it('tabs only sources with an account, names the others once, and keeps a deep-linked source', async () => {
  const none = (source: string) => ({
    source,
    accountId: null,
    label: source,
    count: 0,
    enabled: false,
    phase: 'not-imported',
    lastSuccess: null,
    lowerBound: null,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
  });
  setBriefForTests({
    inspectionSummaries: async () => [
      { ...none('gmail'), accountId: 'G', label: 'me@example.com', count: 6, enabled: true, phase: 'complete' },
      none('apple-mail'),
      none('slack'),
    ],
    listInspectedContent: async () => ({ rows: [], nextCursor: null }),
    listSourceSyncStatus: async () => [],
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=slack'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  await act(async () => {});
  const tabs = [...container.querySelectorAll('.content-browser__sources [role="tab"]')].map((tab) =>
    tab.getAttribute('data-testid'),
  );
  expect(tabs).toContain('content-source-gmail');
  expect(tabs).toContain('content-source-slack');
  expect(tabs).not.toContain('content-source-apple-mail');
  expect(container.querySelector('[data-testid="content-not-connected"]')?.textContent).toContain('Apple Mail');
  expect(
    container.querySelector<HTMLAnchorElement>('[data-testid="content-not-connected"] a')?.getAttribute('href'),
  ).toBe('/settings');
});

it('Slack coverage never calls a partly imported, paused or signed-out workspace complete', () => {
  const now = Date.parse('2026-10-03T12:00:00Z');
  const summary = (
    phase: string,
    slack: NonNullable<InspectionSummary['slack']>,
    enabled = true,
  ): InspectionSummary => ({
    source: 'slack',
    accountId: 'a',
    label: 'Acme',
    count: 12,
    enabled,
    phase,
    ...base,
    slack,
  });
  const s = { selected: 5, importing: 0, pausedUntil: null, sessionLost: false, windowDays: 365 };
  expect(slackCoverageState(summary('complete', s), now)).toBe(
    'Every chosen conversation has been read back to the window.',
  );
  expect(slackCoverageState(summary('importing', { ...s, importing: 2 }), now)).toMatch(
    /^Import in progress: 2 of 5 conversations/,
  );
  expect(slackCoverageState(summary('paused', { ...s, importing: 2, pausedUntil: now + 15 * 60_000 }), now)).toMatch(
    /^Import paused by Slack until .*it is not complete\.$/,
  );
  expect(slackCoverageState(summary('complete', { ...s, sessionLost: true }), now)).toMatch(
    /Sign in again in Settings/,
  );
  expect(slackCoverageState(summary('importing', { ...s, selected: 0 }), now)).toMatch(/No conversations chosen yet/);
  expect(slackCoverageState(summary('complete', s, false), now)).toBe('Disconnected. Imported messages are kept.');
});

// Value: protects=Content says which chosen Slack conversations Slack refuses, in plain words with Slack's own code, how many more, and that Brief keeps trying; a workspace with one set aside never reads as wholly read; fails_when=the line is missing, drops the code, miscounts, or the complete state claims every chosen conversation was read; why_new=P1 TODO "one refused conversation blocks every later check"; seam=none
it("Slack coverage names the conversations Slack refuses, in plain words with Slack's code", () => {
  const now = Date.parse('2026-10-03T12:00:00Z');
  expect(slackRefusedLine(undefined)).toBeNull();
  expect(slackRefusedLine({ count: 0, examples: [] })).toBeNull();
  expect(slackRefusedLine({ count: 1, examples: [{ label: '#design', code: 'restricted_action' }] })).toBe(
    'Slack refuses 1 chosen conversation (#design: a workspace setting does not allow it (restricted_action)). Brief tries again later, waiting longer each time; the other conversations keep importing.',
  );
  const line = slackRefusedLine({
    count: 5,
    examples: [
      { label: '#eng', code: 'team_access_not_granted' },
      { label: 'Anna', code: 'ekm_access_denied' },
      { label: '#x', code: 'weird_new_code' },
    ],
  });
  expect(line).toMatch(
    /^Slack refuses 5 chosen conversations \(#eng: .*\(team_access_not_granted\); Anna: .*\(ekm_access_denied\); #x: Slack answered “weird_new_code”; and 2 more\)\./,
  );
  expect(slackRefusalWords('restricted_action')).toContain('restricted_action');
  // A failure of Brief's own read of the conversation (make-source-imports-resilient 9.2) is in plain words, with no code.
  expect(slackRefusalWords('slack-conversation-unavailable')).toBe('Slack did not answer for it');
  expect(slackRefusalWords('slack-conversation-unreadable')).toBe('Slack gave the same page of it again');
  const s = {
    selected: 5,
    importing: 0,
    pausedUntil: null,
    sessionLost: false,
    windowDays: 365,
    refused: { count: 1, examples: [{ label: '#design', code: 'restricted_action' }] },
  };
  const summary: InspectionSummary = {
    source: 'slack',
    accountId: 'a',
    label: 'Acme',
    count: 12,
    enabled: true,
    phase: 'complete',
    ...base,
    slack: s,
  };
  expect(slackCoverageState(summary, now)).toBe(
    'Every chosen conversation Slack lets Brief read has been read back to the window.',
  );
});

// Value: protects=Slack coverage counts read as English for one ("1 conversation chosen", "1 file downloaded"), like the picker's facts; fails_when=a count is printed with a fixed plural noun or verb; why_new=the coverage said "1 conversations chosen"; seam=none
it('Slack coverage counts are singular for one and plural otherwise', () => {
  const summary = (selected: number, count: number, files: number): InspectionSummary => ({
    source: 'slack',
    accountId: 'a',
    label: 'Acme',
    count,
    enabled: true,
    phase: 'complete',
    ...base,
    storedAttachments: files,
    pendingAttachments: files,
    onDemandAttachments: files,
    unavailableAttachments: files,
    failedAttachments: files,
    slack: { selected, importing: 0, pausedUntil: null, sessionLost: false, windowDays: 365 },
  });
  const one = slackCoverageFacts(summary(1, 1, 1));
  expect(one.chosen).toMatch(/^1 conversation chosen · 1 message imported · /);
  expect(one.files).toBe(
    '1 file downloaded · 1 pending · 1 available to download · 1 unavailable from Slack · 1 needs attention',
  );
  const many = slackCoverageFacts(summary(3, 12, 2));
  expect(many.chosen).toMatch(/^3 conversations chosen · 12 messages imported · /);
  expect(many.files).toBe(
    '2 files downloaded · 2 pending · 2 available to download · 2 unavailable from Slack · 2 need attention',
  );
  expect(
    slackCoverageState(
      {
        ...summary(3, 12, 0),
        phase: 'importing',
        slack: { selected: 3, importing: 1, pausedUntil: null, sessionLost: false, windowDays: 365 },
      },
      0,
    ),
  ).toMatch(/^Import in progress: 1 of 3 conversations is still being read/);
});

function mountOutlook(summary: InspectionSummary) {
  setBriefForTests({
    inspectionSummaries: async () => [summary],
    listInspectedContent: async () => ({ rows: [], nextCursor: null }),
    listSourceSyncStatus: async () => [],
    connectConnector: vi.fn(),
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=outlook-mail'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
}
const outlookSummary = (heldFolders: { count: number; names: string[] }): InspectionSummary => ({
  source: 'outlook-mail',
  accountId: 'acct',
  label: 'me@outlook.example',
  count: 12,
  enabled: true,
  phase: 'complete',
  ...base,
  pendingBodies: 1,
  failedAttachments: 4,
  lastSuccess: Date.parse('2026-10-01T12:00:00Z'),
  heldFolders,
});
// Value: protects=Outlook coverage reports messages, held folders, the window, the last check and file states separately (content-inspection spec, add-microsoft-outlook-mail 10.3); fails_when=the Outlook case renders nothing, or held folders, window or file states are missing; why_new=Outlook coverage rendered null; seam=none
it('shows Outlook Mail coverage: messages, held folders, window, last check and attachment states', async () => {
  const names = Array.from({ length: 20 }, (_, i) => `Folder ${i + 1}`);
  mountOutlook(outlookSummary({ count: 23, names }));
  await act(async () => {});
  expect(container.textContent).toContain('12 stored items');
  expect(container.textContent).toContain('Import complete');
  expect(container.textContent).toContain('Import window starts');
  expect(container.textContent).toContain('Last completed import');
  expect(container.querySelector('[data-testid="outlook-folders"]')?.textContent).toBe(
    `23 folders held: ${names.join(', ')} and 3 more`,
  );
  expect(container.querySelector('[data-testid="outlook-attachments"]')?.textContent).toBe(
    '1 body incomplete · 2 attachments downloaded · 1 pending · 4 need attention',
  );
  // Importing happens on the Microsoft page in Settings; nothing here starts a sign-in.
  expect([...container.querySelectorAll('.content-browser__coverage button')].map((b) => b.textContent)).toEqual([
    'Refresh',
    'Copy details',
  ]);
});
// Value: protects=a disconnected Outlook account's coverage links to the Microsoft page, where its accounts are managed,
// not General; fails_when=the link goes to /settings; why_new=final review 2 M3; seam=none
it('a disconnected Outlook account links to the Microsoft page in Settings', async () => {
  mountOutlook({ ...outlookSummary({ count: 1, names: ['Inbox'] }), enabled: false });
  await act(async () => {});
  const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Settings');
  expect(link?.getAttribute('href')).toBe('/settings/microsoft');
});
it('Outlook Mail coverage says when no folder is held yet, and names one held folder in the singular', async () => {
  mountOutlook(outlookSummary({ count: 0, names: [] }));
  await act(async () => {});
  expect(container.querySelector('[data-testid="outlook-folders"]')?.textContent).toBe('No folders held yet');
  act(() => root?.unmount());
  container.remove();
  mountOutlook(outlookSummary({ count: 1, names: ['Inbox'] }));
  await act(async () => {});
  expect(container.querySelector('[data-testid="outlook-folders"]')?.textContent).toBe('1 folder held: Inbox');
});

// Value: protects=Content distinguishes retained Deleted at source rows and counts, and hides a record the moment Delete
// from Brief is accepted in any window; fails_when=retained rows read current or a purged row stays listed until the
// next read; seam=bridge fake with captured purge listener.
it('labels rows and counts deleted at source, and hides a purged row at once', async () => {
  const row = (id: string, deleted: boolean) => ({
    id,
    source: 'imessage' as const,
    accountId: 'acct',
    title: `Title ${id}`,
    preview: '',
    timestamp: 1,
    context: 'personal' as const,
    label: null,
    direction: 'incoming' as const,
    ...(deleted
      ? {
          sourceStatus: {
            state: 'deleted-at-source' as const,
            epoch: 1,
            reason: 'source-deleted',
            sourceDeletedAt: null,
            observedAt: 1,
          },
        }
      : {}),
  });
  mount(
    {
      source: 'imessage',
      accountId: 'acct',
      label: 'Messages',
      count: 1,
      deletedAtSourceCount: 1,
      enabled: true,
      phase: 'complete',
      ...base,
    },
    { rows: [row('kept', false), row('old', true)], nextCursor: null },
  );
  await act(async () => {});
  expect(container.textContent).toContain('1 deleted at source, kept in Brief');
  const items = [...container.querySelectorAll('[data-testid="content-list"] li')];
  expect(items[1]?.textContent).toContain('Deleted at source');
  expect(items[0]?.textContent).not.toContain('Deleted at source');
  await act(async () => emitPurge?.({ recordIds: ['old'], accountIds: [] }));
  expect(container.textContent).not.toContain('Title old');
  expect(container.textContent).toContain('Title kept');
});
