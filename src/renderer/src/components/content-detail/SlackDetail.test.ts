// @vitest-environment jsdom
/**
 * Slack's detail view (add-slack-source, content-inspection spec): the
 * conversation, the sender through the shared party rendering, the edited
 * mark, reactions with counts, files with their actions (and `fetch` when the
 * message opens), the thread in order with the opened message marked, and
 * Open in Slack through the external-link rule.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SlackDetailView } from './SlackDetail';
import { SourceDetailView, transfersInFlight } from './SourceDetailView';
import type { SlackDetail } from '../../../../shared/web/sourceInspection';
import { setBriefForTests } from '../../lib/brief.js';
import { resetMessageReactionsForTests } from '../../lib/useMessageReaction';
import { AttachmentAutoFetchContext } from './attachmentAutoFetch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement | undefined;
let root: Root | undefined;
const viewedFile = vi.fn(async () => undefined);
afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});
function render(node: React.ReactElement): void {
  viewedFile.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  // The local media viewer has nothing to show here.
  setBriefForTests({
    contentMedia: async () => null,
    releaseContentMedia: async () => undefined,
    attachmentAction: viewedFile,
  });
  act(() => {
    root!.render(React.createElement(MemoryRouter, null, node));
  });
}
const q = <T extends Element = HTMLElement>(id: string): T | null =>
  container!.querySelector<T>(`[data-testid="${id}"]`);

const base: SlackDetail = {
  id: 'r2',
  source: 'slack',
  accountId: 'acc',
  accountLabel: 'Acme',
  title: null,
  preview: 'Shipping today',
  timestamp: Date.UTC(2026, 8, 30, 15),
  context: 'work',
  bodyMd: 'Shipping **today**',
  bodyStatus: 'ok',
  bodyFormat: 'text',
  enabled: true,
  fields: [{ label: 'Conversation ID', value: 'C1' }],
  direction: 'incoming',
  conversation: { name: '#eng', kind: 'channel', contact: null },
  participants: [
    {
      role: 'sender',
      self: false,
      name: 'Ana Lopez',
      address: 'U1',
      bot: false,
      contact: { id: 'c-ana', name: 'Ana Lopez', verified: true },
    },
    { role: 'to', self: true, name: null, address: 'U9', bot: false, contact: null },
  ],
  editedAt: Date.UTC(2026, 8, 30, 16),
  system: false,
  mentionsSelf: true,
  reactions: [
    { emoji: 'thumbsup', count: 3, self: true, by: [] },
    { emoji: '🎉', count: 1, self: false, by: ['Ben'] },
    { emoji: 'eyes', count: 4, self: true, by: ['Ben', 'You'] },
  ],
  attachments: [
    {
      id: 'a'.repeat(64),
      name: 'plan.pdf',
      mimeType: 'application/pdf',
      mode: 'hosted',
      size: 10,
      bytes: null,
      state: 'on-demand',
      error: null,
      link: null,
    },
    {
      id: 'b'.repeat(64),
      name: 'notes.txt',
      mimeType: 'text/plain',
      mode: 'hosted',
      size: 4,
      bytes: 4,
      state: 'downloaded',
      error: null,
      link: null,
    },
    {
      id: 'c'.repeat(64),
      name: 'link',
      mimeType: '',
      mode: 'external',
      size: null,
      bytes: null,
      state: 'unavailable',
      error: 'slack-file-not-downloadable',
      link: 'https://docs.google.com/document/d/abc/edit',
    },
  ],
  thread: {
    parentImported: true,
    missingReplies: 2,
    earlier: 0,
    later: 0,
    items: [
      {
        id: 'r1',
        sender: 'Ben',
        self: false,
        contact: null,
        preview: 'Release plan?',
        timestamp: Date.UTC(2026, 8, 30, 14),
        current: false,
        parent: true,
      },
      {
        id: 'r2',
        sender: 'Ana Lopez',
        self: false,
        contact: { id: 'c-ana', name: 'Ana Lopez', verified: true },
        preview: 'Shipping today',
        timestamp: Date.UTC(2026, 8, 30, 15),
        current: true,
        parent: false,
      },
      {
        id: 'r3',
        sender: 'Me',
        self: true,
        contact: null,
        preview: 'Great',
        timestamp: Date.UTC(2026, 8, 30, 16),
        current: false,
        parent: false,
      },
    ],
  },
  deepLinkUri: 'https://acme.slack.com/archives/C1/p1727708400000100',
};

describe('SlackDetailView', () => {
  it('shows the channel, the sender by their verified Contact, the user as Me, the edited mark and reactions with counts', () => {
    render(
      React.createElement(SlackDetailView, {
        detail: base,
        onAttachment: vi.fn(),
        onOpenExternal: vi.fn(),
        onOpenRecord: vi.fn(),
      }),
    );
    expect(q('slack-conversation')!.textContent).toBe('#eng · Channel');
    const sender = container!.querySelector<HTMLAnchorElement>(
      '.content-inspector__participants a.content-inspector__person',
    );
    expect(sender?.textContent).toBe('Ana Lopez');
    expect(sender?.getAttribute('href')).toBe('/contact/c-ana');
    expect(container!.querySelector('span[title="U9"]')?.textContent).toBe('Me');
    expect(container!.querySelector('.content-detail__header')!.textContent).toMatch(
      /Slack · Acme · Work · Received · Mentions you · Edited/,
    );
    expect(container!.querySelector('.markdown-viewer strong, strong')?.textContent).toBe('today');
    expect([...q('slack-reactions')!.querySelectorAll('button')].map((chip) => chip.textContent)).toEqual([
      '👍 3',
      '🎉 1',
      '👀 4',
    ]);
  });

  // add-slack-custom-emoji-images D6: a saved custom emoji shows as an image in the body and on its reaction chip.
  it('shows a saved custom emoji as an image in the body and on the reaction chip, and other codes as typed', () => {
    const image = '0123456789abcdef0123456789abcdef';
    render(
      React.createElement(SlackDetailView, {
        detail: {
          ...base,
          bodyMd: 'Nice :chef-kiss: :unknown-one:',
          emoji: { 'chef-kiss': { image, animated: false } },
          reactions: [
            { emoji: 'chef-kiss', count: 2, self: true, by: [] },
            { emoji: 'tada', count: 1, self: false, by: [] },
            { emoji: 'unknown-one', count: 1, self: false, by: [] },
          ],
        },
        onAttachment: vi.fn(),
        onOpenExternal: vi.fn(),
        onOpenRecord: vi.fn(),
      }),
    );
    const body = q('content-body-md')!;
    expect(body.querySelector('img.markdown-emoji')?.getAttribute('src')).toBe(`brief-emoji://e/${image}`);
    expect(body.textContent).toBe('Nice  :unknown-one:');
    const chips = [...q('slack-reactions')!.querySelectorAll('li')];
    expect(chips[0]?.querySelector('img.reaction-emoji')?.getAttribute('alt')).toBe(':chef-kiss:');
    expect(chips[0]?.textContent?.trim()).toBe('2');
    expect(chips[1]?.textContent).toBe('🎉 1');
    expect(chips[2]?.textContent).toBe(':unknown-one: 1');
    expect(q('slack-reactions')!.querySelectorAll('img')).toHaveLength(1);
  });

  it('waits for explicit Download and offers only the actions each state allows', () => {
    const onAttachment = vi.fn();
    render(
      React.createElement(SlackDetailView, {
        detail: base,
        onAttachment,
        onOpenExternal: vi.fn(),
        onOpenRecord: vi.fn(),
      }),
    );
    expect(onAttachment).not.toHaveBeenCalled();
    expect(viewedFile.mock.calls).toEqual([['b'.repeat(64), 'view']]);
    act(() =>
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SlackDetailView, {
            detail: { ...base },
            onAttachment,
            onOpenExternal: vi.fn(),
            onOpenRecord: vi.fn(),
          }),
        ),
      ),
    );
    expect(onAttachment).not.toHaveBeenCalled();
    const files = q('slack-files')!;
    expect(files.textContent).toContain('Download');
    act(() => [...files.querySelectorAll('button')].find((b) => b.textContent === 'Download')!.click());
    expect(onAttachment).toHaveBeenLastCalledWith('a'.repeat(64), 'fetch');
    expect(files.textContent).toContain('Slack has no file to download');
    expect(files.textContent).not.toContain('Retry download');
    act(() => [...files.querySelectorAll('button')].find((b) => b.textContent === 'Reveal in Finder')!.click());
    expect(onAttachment).toHaveBeenLastCalledWith('b'.repeat(64), 'reveal');
    expect(transfersInFlight({ ...base, attachments: [{ ...base.attachments[0]!, state: 'downloading' }] })).toBe(true);
    expect(transfersInFlight(base)).toBe(false);
  });

  it('keeps Knowledge message files idle until the selected file is activated', () => {
    const onAttachment = vi.fn();
    render(
      React.createElement(
        AttachmentAutoFetchContext.Provider,
        { value: false },
        React.createElement(SlackDetailView, {
          detail: base,
          onAttachment,
          onOpenExternal: vi.fn(),
          onOpenRecord: vi.fn(),
        }),
      ),
    );
    expect(onAttachment).not.toHaveBeenCalled();
    expect(q('slack-files')?.textContent).not.toContain('Queued to download now that you opened this message.');
  });

  it('a disconnected workspace sends no fetch and cannot retry', () => {
    const onAttachment = vi.fn();
    const failed = { ...base.attachments[1]!, state: 'failed' as const, error: 'slack-offline', bytes: null };
    render(
      React.createElement(SlackDetailView, {
        detail: { ...base, enabled: false, attachments: [failed] },
        onAttachment,
        onOpenExternal: vi.fn(),
        onOpenRecord: vi.fn(),
      }),
    );
    expect(onAttachment).not.toHaveBeenCalled();
    const retry = [...q('slack-files')!.querySelectorAll('button')].find(
      (b) => b.textContent === 'Sign in again to retry',
    )!;
    expect(retry.disabled).toBe(true);
  });

  it('shows the thread in order with the opened reply marked, opens another message, and notes replies outside the window', () => {
    const onOpenRecord = vi.fn();
    render(
      React.createElement(SlackDetailView, {
        detail: base,
        onAttachment: vi.fn(),
        onOpenExternal: vi.fn(),
        onOpenRecord,
      }),
    );
    const items = [...q('slack-thread')!.querySelectorAll('li')];
    expect(items.map((li) => li.getAttribute('data-testid'))).toEqual([
      'slack-thread-r1',
      'slack-thread-r2',
      'slack-thread-r3',
    ]);
    expect(items[1]!.getAttribute('aria-current')).toBe('true');
    expect(items[0]!.textContent).toContain('Started the thread');
    expect(q('slack-thread-missing')!.textContent).toBe(
      '2 replies are not in Brief: outside the import window, or not imported yet.',
    );
    expect(q('slack-thread-parent-missing')).toBeNull();
    act(() => items[0]!.querySelector('button')!.click());
    expect(onOpenRecord).toHaveBeenCalledWith('r1');
    act(() =>
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SlackDetailView, {
            detail: { ...base, thread: { ...base.thread!, parentImported: false, missingReplies: 0 } },
            onAttachment: vi.fn(),
            onOpenExternal: vi.fn(),
            onOpenRecord,
          }),
        ),
      ),
    );
    expect(q('slack-thread-parent-missing')!.textContent).toContain('outside the import window');
  });

  // Value: protects=source-storage "Linked document": its own https link opens through openExternal, nothing downloads, and a non-https link is never offered; fails_when=the link is not shown, is fetched, or a non-https link reaches openExternal; why_new=review finding on add-slack-source; seam=onOpenExternal
  it('opens a linked document through openExternal, sends it no fetch, and offers no non-https link', () => {
    const onOpenExternal = vi.fn(),
      onAttachment = vi.fn();
    render(React.createElement(SlackDetailView, { detail: base, onAttachment, onOpenExternal, onOpenRecord: vi.fn() }));
    act(() => q<HTMLButtonElement>(`slack-file-link-${'c'.repeat(64)}`)!.click());
    expect(onOpenExternal).toHaveBeenCalledWith('https://docs.google.com/document/d/abc/edit');
    expect(onAttachment.mock.calls.some(([id]) => id === 'c'.repeat(64))).toBe(false);
    const plain = { ...base.attachments[2]!, link: 'http://example.com/doc' };
    act(() =>
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SlackDetailView, {
            detail: { ...base, attachments: [plain] },
            onAttachment,
            onOpenExternal,
            onOpenRecord: vi.fn(),
          }),
        ),
      ),
    );
    expect(q(`slack-file-link-${'c'.repeat(64)}`)).toBeNull();
  });

  it('notes thread replies before and after the window shown', () => {
    render(
      React.createElement(SlackDetailView, {
        detail: { ...base, thread: { ...base.thread!, earlier: 180, later: 1 } },
        onAttachment: vi.fn(),
        onOpenExternal: vi.fn(),
        onOpenRecord: vi.fn(),
      }),
    );
    expect(q('slack-thread-earlier')!.textContent).toBe('180 earlier replies not shown here.');
    expect(q('slack-thread-later')!.textContent).toBe('1 later reply not shown here.');
  });

  it('opens the stored https link in Slack through openExternal, and offers nothing for any other link', () => {
    const onOpenExternal = vi.fn();
    render(React.createElement(SourceDetailView, { detail: base, onAttachment: vi.fn(), onOpenExternal }));
    act(() =>
      [...container!.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Open in Slack'))!.click(),
    );
    expect(onOpenExternal).toHaveBeenCalledWith(base.deepLinkUri);
    act(() =>
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SourceDetailView, {
            detail: { ...base, deepLinkUri: 'slack://channel?id=C1' },
            onAttachment: vi.fn(),
            onOpenExternal,
          }),
        ),
      ),
    );
    expect([...container!.querySelectorAll('button')].some((b) => b.textContent === 'Open in Slack')).toBe(false);
  });

  it('names a DM by its other person and a group DM as such', () => {
    render(
      React.createElement(SlackDetailView, {
        detail: {
          ...base,
          thread: null,
          conversation: { name: 'Ana Lopez', kind: 'im', contact: { id: 'c-ana', name: 'Ana Lopez', verified: true } },
        },
        onAttachment: vi.fn(),
        onOpenExternal: vi.fn(),
        onOpenRecord: vi.fn(),
      }),
    );
    expect(q('slack-conversation')!.textContent).toBe('Ana Lopez · Direct message');
    expect(q('slack-conversation')!.querySelector('a')?.getAttribute('href')).toBe('/contact/c-ana');
    expect(q('slack-thread')).toBeNull();
    act(() =>
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SlackDetailView, {
            detail: { ...base, conversation: { name: 'ana, ben, me', kind: 'mpim', contact: null } },
            onAttachment: vi.fn(),
            onOpenExternal: vi.fn(),
            onOpenRecord: vi.fn(),
          }),
        ),
      ),
    );
    expect(q('slack-conversation')!.textContent).toBe('ana, ben, me · Group DM');
  });
});

// add-emoji-reactions-and-picker D6: the standalone Content detail of a live Slack message has the same reaction
// controls as Chat; a copy without availability (a frozen Ask copy) has none.
describe('SlackDetailView reaction controls', () => {
  const REQUEST = '00000000-0000-4000-8000-0000000000bb';
  const action = vi.fn(async () => ({ ok: true })),
    catalog = vi.fn(async () => []),
    refresh = vi.fn();
  let emit: ((change: { recordId: string }) => void) | null = null;
  beforeEach(() =>
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    ),
  );
  afterEach(() => vi.unstubAllGlobals());
  function mount(detail: SlackDetail): void {
    resetMessageReactionsForTests();
    action.mockClear();
    catalog.mockClear();
    refresh.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    setBriefForTests({
      contentMedia: async () => null,
      releaseContentMedia: async () => undefined,
      messageReactionAction: action,
      slackEmojiCatalog: catalog,
      getRecentEmoji: async () => [],
      addRecentEmoji: async () => [],
      onMessageReactionsChanged: (listener: (change: { recordId: string }) => void) => {
        emit = listener;
        return () => (emit = null);
      },
    });
    act(() => {
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SlackDetailView, {
            detail,
            onAttachment: vi.fn(),
            onOpenExternal: vi.fn(),
            onOpenRecord: vi.fn(),
            onReactionsChanged: refresh,
          }),
        ),
      );
    });
  }
  const live = (patch: Partial<SlackDetail>): SlackDetail => ({
    ...base,
    attachments: [],
    thread: null,
    canReact: { ok: true },
    ...patch,
  });
  const chips = (): HTMLButtonElement[] => [
    ...(q('slack-reactions')?.querySelectorAll<HTMLButtonElement>('.message-reaction-chip') ?? []),
  ];
  const named = (scope: ParentNode, text: string): HTMLButtonElement | undefined =>
    [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === text || b.getAttribute('aria-label') === text,
    );
  async function details(chip: HTMLButtonElement): Promise<HTMLElement> {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(async () => chip.click());
    return document.querySelector<HTMLElement>('.message-reaction-details')!;
  }

  it('marks the own chip, ends the row with Add reaction and offers add or remove of the own reaction only', async () => {
    mount(
      live({
        reactions: [
          { emoji: '+1', count: 3, self: true, by: ['You', 'Ana Lopez'] },
          { emoji: 'tada', count: 1, self: false, by: ['Ben'] },
          {
            emoji: 'eyes',
            count: 1,
            self: true,
            by: ['You'],
            request: { requestId: REQUEST, state: 'pending', action: 'add' },
          },
        ],
      }),
    );
    const [own, theirs, pending] = chips();
    expect(own!.getAttribute('aria-label')).toBe('3 reactions with :+1:, you reacted');
    expect(own!.hasAttribute('data-own')).toBe(true);
    expect(theirs!.getAttribute('aria-label')).toBe('1 reaction with :tada:');
    expect(pending!.getAttribute('data-request')).toBe('pending');
    // The list holds the chips only; Add reaction follows it in the same row, outside the list.
    expect(q('slack-reactions')!.querySelectorAll(':scope > li')).toHaveLength(3);
    expect(q('slack-reactions')!.querySelector('[aria-label="Add reaction"]')).toBeNull();
    expect(q('slack-reactions')!.nextElementSibling?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Add reaction',
    );
    let open = await details(theirs!);
    expect(named(open, 'Remove your reaction')).toBeUndefined();
    expect(named(open, 'Add your reaction')).toBeDefined();
    open = await details(own!);
    expect(named(open, 'Add your reaction')).toBeUndefined();
    await act(async () => named(open, 'Remove your reaction')!.click());
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: 'r2', emoji: { slackName: '+1' }, action: 'remove' }),
    );
    // A pending chip's own action waits, with its reason.
    open = await details(pending!);
    expect(named(open, 'Remove your reaction')?.getAttribute('aria-description')).toBe(
      'Another reaction on this message is in progress.',
    );
  });

  it('names a pending removal: no own mark, no "you reacted", the pending mark and its tooltip text', async () => {
    const removal = (state: 'pending' | 'unconfirmed') => ({ requestId: REQUEST, state, action: 'remove' as const });
    mount(
      live({
        reactions: [
          // Main already took the user off a chip that other people use (count 3 to 2, not self).
          { emoji: '+1', count: 2, self: false, by: ['Ana Lopez', 'Ben'], request: removal('pending') },
          { emoji: 'tada', count: 1, self: true, by: ['You'], request: removal('pending') },
          { emoji: 'eyes', count: 1, self: true, by: ['You'], request: removal('unconfirmed') },
        ],
      }),
    );
    const [shared, last, unsure] = chips();
    expect(shared!.getAttribute('aria-label')).toBe('2 reactions with :+1:, pending removal');
    expect(last!.getAttribute('aria-label')).toBe('1 reaction with :tada:, pending removal');
    expect(unsure!.getAttribute('aria-label')).toBe('1 reaction with :eyes:, removal not confirmed');
    for (const chip of [shared, last, unsure]) {
      expect(chip!.hasAttribute('data-own')).toBe(false);
      expect(chip!.querySelector('.message-reaction-chip__mark')).not.toBeNull();
    }
    expect(last!.getAttribute('data-request')).toBe('pending');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(async () => last!.focus());
    await vi.waitFor(() => expect(document.querySelector('.message-reaction-tooltip')).not.toBeNull());
    expect(document.querySelector('.message-reaction-tooltip')!.textContent).toContain('Pending removal');
    await act(async () => last!.blur());
    await act(async () => unsure!.focus());
    await vi.waitFor(() =>
      expect(document.querySelector('.message-reaction-tooltip')?.textContent).toContain('Removal not confirmed'),
    );
  });

  it("opens a picker with the record's own account custom list", async () => {
    mount(live({ reactions: [{ emoji: 'tada', count: 1, self: false, by: [] }] }));
    expect(catalog).not.toHaveBeenCalled();
    await act(async () => named(container!, 'Add reaction')!.click());
    await vi.waitFor(() => expect(document.querySelector('[data-emoji-cell]')).not.toBeNull());
    expect(catalog).toHaveBeenCalledWith({ accountId: 'acc' });
    expect(action).not.toHaveBeenCalled();
  });

  it('shows a failure line with Dismiss even when no chip is left, and draws no control on a frozen copy', async () => {
    mount(
      live({
        reactions: [],
        reactionRequests: [
          { requestId: REQUEST, state: 'failed', reason: 'unknown-emoji', emoji: 'party-blob', action: 'add' },
        ],
      }),
    );
    expect(q('slack-reactions')).toBeNull();
    const line = container!.querySelector('.message-reaction-note')!;
    expect(line.textContent).toContain(':party-blob:');
    expect(line.textContent).toContain('This emoji cannot be used here.');
    await act(async () => named(line, 'Dismiss')!.click());
    expect(action).toHaveBeenCalledWith({
      requestId: REQUEST,
      recordId: 'r2',
      emoji: { slackName: 'party-blob' },
      action: 'dismiss',
    });
    act(() => root!.unmount());
    root = undefined;
    const frozen = live({ reactions: [{ emoji: 'tada', count: 1, self: true, by: ['You'] }] });
    delete frozen.canReact;
    mount(frozen);
    expect(chips()).toHaveLength(1);
    expect(named(container!, 'Add reaction')).toBeUndefined();
    expect(chips()[0]!.getAttribute('aria-label')).toBe('1 reaction with :tada:');
    expect(emit).toBeNull();
  });

  it('reads the record again on a change of its own reactions only', () => {
    mount(live({ reactions: [] }));
    act(() => emit!({ recordId: 'r-other' }));
    expect(refresh).not.toHaveBeenCalled();
    act(() => emit!({ recordId: 'r2' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
