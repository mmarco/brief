// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { NavigationHistoryProvider, useNavigationHistory } from '../../lib/navigationHistoryContext';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { AskThreadPane } from './AskThreadPane';
import { setBriefForTests } from '../../lib/brief';
import { brief } from '../../lib/brief';
import type { AskThreadSelection, AskThreadTargetResult } from '../../../../shared/web/askThreadReader';
import { inboxFilterCounts } from '../../lib/useInboxFilterCounts';
import { teamsChannel, teamsMessage } from '../../../preview/data/chatExamples';
vi.mock('../inbox/InboxChatReader', () => ({
  InboxChatReader: ({ selection, onRecord, onDisplayed, onReadChoice }: any) => {
    // Partial reader test double supplies only the fields and callbacks used by this scenario.
    React.useEffect(
      () =>
        onRecord({
          id: selection.recordId,
          source: 'slack',
          accountId: 'S',
          timestamp: 1,
          title: null,
          preview: 'Live',
          context: 'work',
          unread: true,
        }),
      [selection.recordId],
    );
    return React.createElement(
      'article',
      {},
      `Live ${selection.recordId}`,
      React.createElement('button', { onClick: () => onDisplayed(selection.recordId) }, 'Display selected'),
      React.createElement('button', { onClick: () => onDisplayed('context') }, 'Display context'),
      React.createElement(
        'button',
        {
          onClick: () => {
            const done = onReadChoice(selection.recordId);
            void brief()
              .setRecordRead(selection.recordId, false)
              .then(
                () => done?.(true),
                () => done?.(false),
              );
          },
        },
        'Explicit unread',
      ),
    );
  },
}));
vi.mock('../inbox/InboxEmailThreadReader', () => ({
  InboxEmailThreadReader: ({ selection }: any) =>
    // Partial reader test double supplies only the fields and callbacks used by this scenario.
    React.createElement('article', {}, `Live email ${selection.recordId}`),
}));
vi.mock('../content-detail/InspectedContentReader', () => ({
  InspectedContentReader: ({ inspection }: any) =>
    React.createElement('article', {}, inspection.detail?.title ?? inspection.error),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root, changed: () => void;
const selection: AskThreadSelection = { chatId: 'chat', itemId: 'copy', headMessageId: 'head' };
const target = (recordId = 'selected'): AskThreadTargetResult => ({
  kind: 'thread',
  target: {
    recordId,
    conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'C' } },
    key: 'C',
    previousId: 'before',
    nextId: 'after',
    latestId: 'latest',
    messageCount: 4,
    accountLabel: 'Work',
  },
});
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  changed = () => {};
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
  inboxFilterCounts.clear();
});
const open = async (s = selection, onSelect = vi.fn(), sourceOnBranch = false) =>
  act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        {},
        React.createElement(AskThreadPane, { selection: s, onSelect, onClose: vi.fn(), sourceOnBranch }),
      ),
    ),
  );
const api = (resolve: any) =>
  // Partial reader test double supplies only the fields and callbacks used by this scenario.
  setBriefForTests({
    resolveAskThreadTarget: resolve,
    onSourceDataChanged: (cb: () => void) => {
      changed = cb;
      return () => {};
    },
  });
it.each([true, false])('retains Ask and its reader when opening the saved copy (live=%s)', async (available) => {
  api(vi.fn(async () => (available ? target() : { kind: 'unavailable', reason: 'record-unavailable' })));
  let navigation!: ReturnType<typeof useNavigationHistory>;
  const View = () => {
    navigation = useNavigationHistory();
    const location = useLocation();
    return location.search
      ? React.createElement(AskThreadPane, { selection, onSelect: vi.fn(), onClose: vi.fn() })
      : React.createElement('p', {}, location.pathname);
  };
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat'] },
        React.createElement(NavigationHistoryProvider, { children: React.createElement(View) }),
      ),
    ),
  );
  await act(async () => navigation.navigate('/ask/chat?thread=copy', { intent: 'drilldown' }));
  await act(async () => host.querySelector<HTMLAnchorElement>('a')!.click());
  expect(host.textContent).toBe('/ask/chat/sources/copy');
  expect(navigation.back?.href).toBe('/ask/chat?thread=copy');
  expect(navigation.back?.label).toBe(available ? 'Live' : 'Saved source');
  await act(async () => navigation.go(-1));
  expect(host.textContent).toContain('View saved copy');
  expect(navigation.back?.href).toBe('/ask/chat');
});
it('keeps the loaded reader mounted while its ChatView confirms the source on an advancing Ask head', async () => {
  let release!: (value: AskThreadTargetResult) => void;
  const resolve = vi
    .fn()
    .mockResolvedValueOnce(target())
    .mockImplementationOnce(
      () =>
        new Promise<AskThreadTargetResult>((done) => {
          release = done;
        }),
    );
  api(resolve);
  await open(selection, vi.fn(), true);
  const article = host.querySelector('article')!;
  expect(article).not.toBeNull();
  await open({ ...selection, headMessageId: 'follow-up-head' }, vi.fn(), true);
  expect(host.querySelector('article')).toBe(article);
  await act(async () => release(target()));
  expect(host.querySelector('article')).toBe(article);
  expect(resolve).toHaveBeenLastCalledWith({ ...selection, headMessageId: 'follow-up-head' });
});
it.each([
  ['selection-unavailable', 'The cited source is not on this Ask branch.'],
  ['source-unavailable', 'The source account is unavailable.'],
  ['record-unavailable', 'The live message is unavailable.'],
] as const)('explains %s without replacing frozen evidence', async (reason, text) => {
  api(vi.fn(async () => ({ kind: 'unavailable', reason })));
  await open();
  expect(host.textContent).toContain(text);
  expect(host.textContent).toContain('View saved copy');
});
it('opens held context with truthful navigation and an explicit frozen-copy action', async () => {
  const resolve = vi.fn(async () => target()),
    select = vi.fn();
  api(resolve);
  await open(selection, select);
  expect(host.textContent).toContain('Live selected');
  expect(host.querySelector('.inbox-target-navigation')).toBeNull();
  expect(host.textContent).not.toContain('Previous Inbox');
  expect(select).not.toHaveBeenCalled();
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/ask/chat/sources/copy');
  expect(host.querySelector('a')?.textContent).toBe('View saved copy');
});
it('fences a replaced branch selection while its target read is pending', async () => {
  let release!: (r: AskThreadTargetResult) => void;
  api(
    vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r;
          }),
      )
      .mockResolvedValue(target('replacement')),
  );
  await open();
  await open({ ...selection, headMessageId: 'other', itemId: 'other' });
  await act(async () => release(target('stale')));
  expect(host.textContent).toContain('replacement');
  expect(host.textContent).not.toContain('stale');
});
it('hides the same citation immediately when the answer head changes, including a failed reauthorization', async () => {
  let reject!: (error: Error) => void;
  api(
    vi
      .fn()
      .mockResolvedValueOnce(target())
      .mockImplementationOnce(
        () =>
          new Promise((_, no) => {
            reject = no;
          }),
      ),
  );
  await open();
  expect(host.textContent).toContain('Live selected');
  await open({ ...selection, headMessageId: 'other-head' });
  const pendingText = host.textContent;
  await act(async () => reject(new Error('unavailable')));
  expect(pendingText).not.toContain('Live selected');
  expect(host.textContent).not.toContain('Live selected');
});
it('shows the current non-message detail and retains the original saved-copy link', async () => {
  api(
    vi.fn(async () => ({
      kind: 'content',
      target: { recordId: 'note', source: 'apple-notes', accountId: 'N', accountLabel: 'Notes' },
    })),
  );
  Object.assign(brief(), {
    inspectAskThreadContent: vi.fn(async () => ({
      id: 'note',
      source: 'apple-notes',
      accountId: 'N',
      title: 'Current edited note',
      context: 'work',
      timestamp: 1,
    })),
  });
  await open();
  expect(host.textContent).toContain('Current edited note');
  expect(host.querySelector('h2')?.textContent).toBe('Current edited note');
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/ask/chat/sources/copy');
  expect(host.textContent).toContain('View saved copy');
});
it('shows a current source card using the shared card reader and keeps its Contact link', async () => {
  api(
    vi.fn(async () => ({
      kind: 'content',
      target: {
        recordId: 'profile',
        sourceStatus: {
          state: 'deleted-at-source',
          epoch: 1,
          observedAt: 200,
          reason: 'controlled-proof',
          sourceDeletedAt: 200,
        },
        source: 'slack',
        accountId: 'S',
        accountLabel: 'Work',
        card: {
          source: 'slack',
          contactId: 'contact',
          detail: {
            id: 'profile',
            displayName: 'Ada Current',
            nativeKey: 'profile:U2',
            fields: [{ label: 'Job title', value: 'Engineer' }],
          },
        },
      },
    })),
  );
  await open();
  expect(host.querySelector('.source-card-reader')?.textContent).toContain('Ada Current');
  expect(host.querySelector('.source-card-reader')?.textContent).toContain('Engineer');
  expect(host.textContent).toContain('Deleted at source');
  expect(host.querySelector('h2')?.textContent).toBe('Ada Current');
  expect(host.querySelector('a.source-card-reader__contact')?.getAttribute('href')).toBe('/contact/contact');
  expect(host.textContent).toContain('View saved copy');
});
it('discards a previous current-detail body after replacing the citation', async () => {
  let release!: (value: unknown) => void;
  api(
    vi.fn(async (s: AskThreadSelection) => ({
      kind: 'content',
      target: { recordId: s.itemId, source: 'apple-notes', accountId: 'N', accountLabel: 'Notes' },
    })),
  );
  Object.assign(brief(), {
    inspectAskThreadContent: vi.fn(async (s: { recordId: string }) =>
      s.recordId === 'copy'
        ? new Promise((done) => {
            release = done;
          })
        : {
            id: 'second',
            source: 'apple-notes',
            accountId: 'N',
            title: 'Current second',
            context: 'work',
            timestamp: 1,
          },
    ),
  });
  await open();
  await open({ ...selection, itemId: 'second' });
  await act(async () =>
    release({
      id: 'copy',
      source: 'apple-notes',
      accountId: 'N',
      title: 'Abandoned first',
      context: 'work',
      timestamp: 1,
    }),
  );
  expect(host.textContent).toContain('Current second');
  expect(host.textContent).not.toContain('Abandoned first');
});
it('retains loaded context on refresh failure', async () => {
  api(vi.fn().mockResolvedValueOnce(target()).mockRejectedValue(new Error('offline')));
  await open();
  await act(async () => changed());
  expect(host.textContent).toContain('Live selected');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Retry');
  expect(host.textContent).not.toContain('Frozen body');
});
it('shows unavailable separately from an operational failure', async () => {
  api(vi.fn(async () => ({ kind: 'unavailable', reason: 'source-unavailable' })));
  await open();
  expect(host.textContent).toContain('no longer available');
  expect(host.textContent).toContain('View saved copy');
  expect(host.querySelector('article')).toBeNull();
});
it('marks only the displayed selected message and U targets that exact record', async () => {
  const setRecordRead = vi.fn(async () => {}),
    markChatConversationRead = vi.fn();
  api(vi.fn(async () => target()));
  Object.assign(brief(), { setRecordRead, markChatConversationRead });
  await open();
  const click = async (text: string) =>
    act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click());
  expect(setRecordRead).not.toHaveBeenCalled();
  await click('Display context');
  expect(setRecordRead).not.toHaveBeenCalled();
  await click('Display selected');
  expect(setRecordRead.mock.calls).toEqual([['selected', true]]);
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true })));
  expect(setRecordRead.mock.calls).toEqual([
    ['selected', true],
    ['selected', false],
  ]);
  await click('Display selected');
  expect(setRecordRead).toHaveBeenCalledTimes(2);
  expect(markChatConversationRead).not.toHaveBeenCalled();
});
it('preserves explicit unread when a delayed display save fails and callbacks repeat', async () => {
  let reject!: (e: Error) => void;
  const setRecordRead = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, r) => {
          reject = r;
        }),
    )
    .mockResolvedValue(undefined);
  api(vi.fn(async () => target()));
  Object.assign(brief(), { setRecordRead });
  await open();
  const click = async (text: string) =>
    act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click());
  await click('Display selected');
  await click('Explicit unread');
  await act(async () => reject(new Error('late failure')));
  await click('Display selected');
  expect(setRecordRead.mock.calls).toEqual([
    ['selected', true],
    ['selected', false],
  ]);
  expect(host.textContent).not.toContain('Could not save');
  expect(host.querySelector('[data-testid="inbox-toggle-read"]')).toBeNull();
});
it('drops an abandoned selection’s failed read retry when another message opens', async () => {
  let reject!: (e: Error) => void;
  const setRecordRead = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, no) => {
          reject = no;
        }),
    )
    .mockResolvedValue(undefined);
  api(vi.fn(async (q: AskThreadSelection) => target(q.recordId ?? 'selected')));
  Object.assign(brief(), { setRecordRead });
  await open();
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Display selected')!.click(),
  );
  await open({ ...selection, recordId: 'second' });
  await act(async () => reject(new Error('busy')));
  expect(host.textContent).toContain('Live second');
  expect(host.textContent).not.toContain('Retry read choice');
  expect(setRecordRead.mock.calls).toEqual([['selected', true]]);
});
it('retains live text and rolls back a failed read choice with an explicit Retry', async () => {
  const setRecordRead = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(undefined);
  api(vi.fn(async () => target()));
  Object.assign(brief(), { setRecordRead });
  await open();
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Display selected')!.click(),
  );
  expect(host.textContent).toContain('Live selected');
  expect(host.textContent).toContain('Could not save');
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry read choice')!.click(),
  );
  expect(setRecordRead).toHaveBeenCalledTimes(2);
});
// Value: protects=Ask's read choices never move Inbox's sidebar counts optimistically, so a Mark as unread cannot
// leave a phantom pending +1 that no save settles, and a held message outside Inbox never lowers Unread (merge review
// Important 1 and Minor 1); fails_when=the toggle calls chooseUnread and drops its callback, or Ask pends counts;
// why_new=merge of #181 into consolidate-inbox-filters; seam=inboxFilterCounts.snapshot().pending
it('Ask read choices pend no Inbox count change, so Mark as unread leaves nothing pending', async () => {
  let release!: () => void;
  const setRecordRead = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          release = done;
        }),
    )
    .mockResolvedValue(undefined);
  api(vi.fn(async () => target()));
  Object.assign(brief(), { setRecordRead });
  await open();
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Display selected')!.click(),
  );
  // The read save is still in flight: Ask moved nothing in the counts (the message may be outside Inbox).
  expect(setRecordRead.mock.calls).toEqual([['selected', true]]);
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  await act(async () => release());
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', bubbles: true })));
  expect(setRecordRead.mock.calls).toEqual([
    ['selected', true],
    ['selected', false],
  ]);
  // A count read after the save carries the truth; nothing is left pending to skew it.
  await act(async () => inboxFilterCounts.accept([]));
  expect(inboxFilterCounts.snapshot().pending).toEqual([]);
  expect(host.querySelector('[data-testid="inbox-toggle-read"]')).toBeNull();
});

// Value: protects=a thread open beside Ask leaves at once when its record is deleted from Brief in another window, and
// a purged citation offers no live thread or saved-copy fallback; fails_when=the live reader stays mounted or "View
// saved copy" survives; seam=bridge fake with captured purge listener.
it('drops a thread whose record is deleted from Brief elsewhere and offers no fallback for the purged citation', async () => {
  let purge!: (change: { recordIds: string[]; accountIds: string[] }) => void;
  const resolve = vi
    .fn()
    .mockResolvedValueOnce(target())
    .mockResolvedValue({ kind: 'unavailable', reason: 'record-purged' } satisfies AskThreadTargetResult);
  setBriefForTests({
    resolveAskThreadTarget: resolve,
    onSourceDataChanged: () => () => {},
    onSourceEvidencePurged: (cb: typeof purge) => {
      purge = cb;
      return () => {};
    },
  });
  await open();
  expect(host.textContent).toContain('Live selected');
  await act(async () => purge({ recordIds: ['selected'], accountIds: [] }));
  expect(host.textContent).not.toContain('Live selected');
  expect(host.querySelector('[data-testid="ask-thread-purged"]')?.textContent).toContain('Deleted from Brief');
  expect(host.textContent).not.toContain('View saved copy');
  expect(host.textContent).not.toContain('Retry');
});
// complete-uat-ws10-navigation-recovery D5: a thread pane Brief opened by itself (launch restoration, a crash
// reload) is the document's entry and marks nothing until the user acts.
it('entry pane does not mark the cited message, and reopening the citation marks only it', async () => {
  const setRecordRead = vi.fn(async () => {});
  api(vi.fn(async () => target()));
  Object.assign(brief(), { setRecordRead, markChatConversationRead: vi.fn() });
  let navigation!: ReturnType<typeof useNavigationHistory>;
  const View = () => {
    navigation = useNavigationHistory();
    const location = useLocation();
    return location.search.includes('thread')
      ? React.createElement(AskThreadPane, { selection, onSelect: vi.fn(), onClose: vi.fn() })
      : React.createElement('p', {}, location.pathname);
  };
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat?thread=copy'] },
        React.createElement(NavigationHistoryProvider, { children: React.createElement(View) }),
      ),
    ),
  );
  const display = async () =>
    act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Display selected')!.click());
  await display();
  expect(setRecordRead).not.toHaveBeenCalled();
  await act(async () => navigation.navigate('/ask/chat', { intent: 'drilldown' }));
  await act(async () => navigation.navigate('/ask/chat?thread=copy', { intent: 'drilldown' }));
  await display();
  expect(setRecordRead.mock.calls).toEqual([['selected', true]]);
});

// unify-teams-shared-surfaces task 4.5: the cited message is drawn with the shared message view, without a Teams action.
it('opens the exact Teams reply from read-only evidence without Teams write controls', async () => {
  const conversationRef = { source: 'teams' as const, accountId: 'teams-account', nativeConversationId: 'c' };
  const reply = teamsMessage({
    id: 'reply-record',
    nativeId: 'r',
    parentId: 'p',
    bodyMd: 'Thursday',
    conversation: { ...teamsChannel, ...conversationRef },
  });
  const result: AskThreadTargetResult = {
    kind: 'teams',
    target: {
      name: 'Launch',
      account: 'work',
      conversation: 'c',
      parent: 'p',
      message: 'r',
      revision: 1,
      messages: [{ id: 'r', author: 'Mina', body: 'Thursday', reactions: [], files: [], replies: 0, sentAt: 1 }],
      conversationRef,
      history: [reply],
      recordId: 'reply-record',
    },
  };
  api(vi.fn(async () => result));
  Object.assign(brief(), { teamsAction: vi.fn() });
  await open(selection, vi.fn());
  expect(host.querySelector('a[href*="source=teams"]')?.getAttribute('href')).toBe(
    '/chat/conversation/teams-account/c?source=teams&message=reply-record&parent=p',
  );
  const cited = host.querySelector('[aria-current=true]');
  expect(cited?.textContent).toContain('Thursday');
  expect(cited?.querySelector('[data-chat-record="reply-record"]')).not.toBeNull();
  const labels = [...(cited?.querySelectorAll('button') ?? [])].map((b) => b.getAttribute('aria-label') ?? '');
  // The shared Star stays: it keeps a Brief star of the record, never a Teams write (unify-teams-shared-surfaces 5.10).
  expect(labels.some((label) => /edit|delete|react/i.test(label))).toBe(false);
  expect(brief().teamsAction).not.toHaveBeenCalled();
});
