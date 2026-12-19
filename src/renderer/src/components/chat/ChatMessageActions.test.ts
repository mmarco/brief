// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../shared/web/chat';
import { ChatMessageActions } from './ChatMessageActions';
import { messageReplyHref } from '../../lib/chatMessageActions';
import { TOAST_EVENT } from '../../lib/openInSource';
import { setBriefForTests } from '../../lib/brief.js';
import { resetMessageStarsForTests } from '../../lib/useMessageStars';
import { ReaderReplyContext, type ReaderReply } from '../inbox/readerReplyContext';
import { resetMessageReactionsForTests } from '../../lib/useMessageReaction';
import type { ReactionAvailability } from '../../../../shared/web/messageReactions';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const conversation = { source: 'slack' as const, accountId: 'a', nativeConversationId: 'C1' };
const row = { id: 'record', nativeId: 'root', conversation, deleted: false } as ChatMessage;
const target = vi.fn(),
  selected = vi.fn(),
  mark = vi.fn(),
  openRecord = vi.fn(),
  chosen = vi.fn(),
  bubbled = vi.fn();
const handoff = vi.fn();
const starStates = vi.fn(async (ids: string[]) =>
    ids.map((recordId) => ({ recordId, starred: false, sync: 'provider', failure: null, providerOrigin: null })),
  ),
  setStar = vi.fn();
const reactionAction = vi.fn(),
  emojiCatalog = vi.fn(),
  recentEmoji = vi.fn(),
  addRecent = vi.fn();
let root: Root, host: HTMLDivElement;
function Location(): JSX.Element {
  const location = useLocation();
  return React.createElement(
    'output',
    null,
    location.pathname + location.search + ' ' + JSON.stringify(location.state),
  );
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const fn of [target, selected, mark, openRecord, chosen, bubbled]) fn.mockReset();
  target.mockResolvedValue({ conversation, messageId: 'record', parentId: null });
  selected.mockResolvedValue([row]);
  mark.mockResolvedValue(undefined);
  handoff.mockReset().mockResolvedValue({
    state: 'opened-app',
    instruction: 'Choose this conversation and message in Messages to reply.',
  });
  resetMessageStarsForTests();
  starStates.mockClear();
  setStar.mockReset();
  resetMessageReactionsForTests();
  reactionAction.mockReset().mockResolvedValue({ ok: true });
  emojiCatalog.mockReset().mockResolvedValue([]);
  recentEmoji.mockReset().mockResolvedValue([]);
  addRecent.mockReset().mockImplementation(async (entry: unknown) => [entry]);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  setBriefForTests({
    messageReactionAction: reactionAction,
    slackEmojiCatalog: emojiCatalog,
    getRecentEmoji: recentEmoji,
    addRecentEmoji: addRecent,
    onMessageReactionsChanged: () => () => undefined,
    messageStarStates: starStates,
    setMessageStar: setStar,
    chatRecordTarget: target,
    chatSelectedMessages: selected,
    markChatRecords: mark,
    openImessageInMessages: handoff,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function mount(
  id = 'record',
  unavailable = false,
  expected: ChatMessage['conversation'] = conversation,
  reader: ReaderReply | null = null,
  canReact?: ReactionAvailability | 'unchecked',
  extra: { threadReply?: boolean; copyText?: string | null } = {},
): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          ReaderReplyContext.Provider,
          { value: reader },
          React.createElement(
            'section',
            { 'data-message-action-scope': true, tabIndex: -1, onClick: bubbled },
            React.createElement(
              'article',
              { className: 'chat-action-message' },
              React.createElement(ChatMessageActions, {
                recordId: id,
                timestamp: Date.now(),
                expected,
                unavailable,
                onReadChoice: chosen,
                onOpenRecord: openRecord,
                ...(canReact ? { canReact } : {}),
                ...extra,
              }),
            ),
          ),
        ),
        React.createElement(Location),
      ),
    ),
  );
}
it('matches the message star to every adjacent toolbar glyph', async () => {
  await mount();
  const icons = [...host.querySelectorAll<HTMLElement>('.chat-message-actions .brief-icon')];
  expect(icons.length).toBeGreaterThan(1);
  expect([...new Set(icons.map((icon) => icon.style.fontSize))]).toEqual(['16px']);
});
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
async function key(node: Element, value: string): Promise<void> {
  await act(async () => node.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })));
}
it('does no work on reveal, opens only the record menu by keyboard and restores focus on Escape', async () => {
  await mount();
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
    'Star',
    'Reply',
    'Mark unread',
    'Show more',
  ]);
  // The Star is the functional exact-message star: its state is read, nothing is written on reveal.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(starStates).toHaveBeenCalledWith(['record']);
  expect(button('Star').hasAttribute('aria-disabled')).toBe(false);
  expect(button('Star').disabled).toBe(false);
  expect(button('Star').getAttribute('aria-pressed')).toBe('false');
  expect(button('Star').title).toBe('Star · Only in Brief');
  expect(setStar).not.toHaveBeenCalled();
  await act(async () => button('Show more').focus());
  await key(button('Show more'), 'ArrowDown');
  expect(host.querySelector('.chat-message-actions')?.getAttribute('data-menu-open')).toBe('true');
  expect([...document.querySelectorAll('[role=menuitem]')].map((n) => n.textContent)).toEqual(['articleOpen record']);
  expect(target).not.toHaveBeenCalled();
  expect(selected).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
  await key(document.querySelector('[role=menu]')!, 'Escape');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(document.querySelector('[role=menu]')).toBeNull();
  expect(document.activeElement).toBe(button('Show more'));
});
it('stars only this record, Only in Brief, without read, navigation or bubbling side effects', async () => {
  await mount();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  const before = host.querySelector('output')?.textContent;
  setStar.mockResolvedValue({ recordId: 'record', starred: true, sync: 'local', failure: null, providerOrigin: null });
  await act(async () => button('Star').click());
  expect(setStar).toHaveBeenCalledWith('record', true);
  expect(button('Star').getAttribute('aria-pressed')).toBe('true');
  expect(button('Star').title).toBe('Starred · Only in Brief');
  expect(mark).not.toHaveBeenCalled();
  expect(chosen).not.toHaveBeenCalled();
  expect(bubbled).not.toHaveBeenCalled();
  expect(host.querySelector('output')?.textContent).toBe(before);
  // Star feedback stays out of the message's layout: no feedback paragraph is added.
  expect(host.querySelector('.chat-message-actions__feedback')).toBeNull();
});
it('marks only the selected record unread, idempotently, suppresses preview bubbling and reports retryable failure', async () => {
  await mount();
  mark.mockRejectedValueOnce(Error('stopped'));
  const settle = vi.fn();
  chosen.mockReturnValue(settle);
  await act(async () => button('Mark unread').click());
  expect(chosen).toHaveBeenCalledWith('record');
  expect(mark).toHaveBeenCalledWith(['record'], false);
  expect(bubbled).not.toHaveBeenCalled();
  expect(settle).toHaveBeenCalledWith(false);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not mark this message unread.');
  await act(async () => host.querySelector<HTMLButtonElement>('[role=alert] button')!.click());
  expect(mark).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Marked unread.');
  expect(settle).toHaveBeenLastCalledWith(true);
  await act(async () => button('Mark unread').click());
  expect(mark.mock.calls.every((c) => c[1] === false)).toBe(true);
});
it('opens Content from the first menu item using the existing record-position callback', async () => {
  await mount();
  await key(button('Show more'), 'ArrowDown');
  await act(async () => document.querySelector<HTMLElement>('[role=menuitem]')!.click());
  expect(openRecord).toHaveBeenCalledWith('record');
  expect(host.querySelector('output')?.textContent).toContain('/content/record');
  expect(target).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
});
it('navigates with chatReplyFocus without a reader', async () => {
  await mount();
  target.mockResolvedValue({ conversation, messageId: 'record', parentId: 'canonical' });
  await act(async () => button('Reply').click());
  expect(target).toHaveBeenCalledWith('record');
  expect(selected).toHaveBeenCalledWith(conversation, ['record']);
  expect(host.querySelector('output')?.textContent).toContain('parent=canonical');
  expect(host.querySelector('output')?.textContent).toContain('chatReplyFocus');
  expect(openRecord).toHaveBeenCalledWith('record');
});
// Value: protects=Reply in the shared reader still answers when the reader shows no reply box (conversation
// unavailable); fails_when=Reply reaches a reader with no mounted box and does nothing; why_new=final review item 10;
// seam=ReaderReplyContext with no box (available() false)
it('navigates as before when the reader shows no reply box', async () => {
  const reader = { setChatTarget: vi.fn(), setMailTarget: vi.fn(), focus: vi.fn(), available: () => false };
  await mount('record', false, conversation, reader);
  target.mockResolvedValue({ conversation, messageId: 'record', parentId: 'canonical' });
  await act(async () => button('Reply').click());
  expect(reader.setChatTarget).not.toHaveBeenCalled();
  expect(host.querySelector('output')?.textContent).toContain('parent=canonical');
  expect(host.querySelector('output')?.textContent).toContain('chatReplyFocus');
  expect(openRecord).toHaveBeenCalledWith('record');
});
it('passes a verified WhatsApp quote through shared Reply navigation without sending', async () => {
  const wa = { source: 'whatsapp' as const, accountId: 'wa', nativeConversationId: 'chat@s.whatsapp.net' };
  const quote = {
    accountId: 'wa',
    chatJid: wa.nativeConversationId,
    recordId: 'record',
    messageId: 'native',
    senderJid: 'sender@s.whatsapp.net',
    recordRevision: 2,
  };
  await mount('record', false, wa);
  target.mockResolvedValue({ conversation: wa, messageId: 'record', parentId: null, whatsappQuote: quote });
  selected.mockResolvedValue([{ ...row, conversation: wa }]);
  await act(async () => button('Reply').click());
  expect(host.querySelector('output')?.textContent).toContain('whatsappQuote');
  expect(host.querySelector('output')?.textContent).toContain('native');
  expect(mark).not.toHaveBeenCalled();
});
it('iMessage keeps Reply in Messages', async () => {
  const imessage = { source: 'imessage' as const, accountId: 'im', nativeConversationId: 'chat' };
  await mount('record', false, imessage);
  expect(button('Reply in Messages')).toBeTruthy();
  expect(handoff).not.toHaveBeenCalled();
  await act(async () => button('Reply in Messages').click());
  expect(handoff).toHaveBeenCalledWith({ kind: 'reply', recordId: 'record' });
  expect(target).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Choose this conversation and message in Messages to reply.');
  expect(host.querySelector('output')?.textContent).not.toContain('/chat/conversation');
  // The reader's reply box does not change: the native handoff stays.
  const reader = { setChatTarget: vi.fn(), setMailTarget: vi.fn(), focus: vi.fn() };
  await mount('record', false, imessage, reader);
  await act(async () => button('Reply in Messages').click());
  expect(handoff).toHaveBeenCalledTimes(2);
  expect(reader.setChatTarget).not.toHaveBeenCalled();
  expect(reader.focus).not.toHaveBeenCalled();
});
// Value: protects=Reply in the Inbox and Ask live reader stays in the reader and acts on its reply box
// (chat-conversations "Slack Reply in the Inbox reader", inbox-conversations "WhatsApp quote from Inbox");
// fails_when=Reply navigates to Chat while a reader box exists, or the box gets the immediate (not canonical) parent;
// why_new=improve-inbox-reply-composers 7.1; seam=ReaderReplyContext provider
it('uses the reader reply box when present', async () => {
  const calls: string[] = [];
  const reader = {
    setChatTarget: vi.fn((t: unknown) => calls.push(`target:${JSON.stringify(t)}`)),
    setMailTarget: vi.fn(),
    focus: vi.fn(() => calls.push('focus')),
  };
  await mount('record', false, conversation, reader);
  const before = host.querySelector('output')?.textContent;
  target.mockResolvedValue({ conversation, messageId: 'record', parentId: 'canonical' });
  selected.mockResolvedValue([{ ...row, parentId: 'immediate' }]);
  await act(async () => button('Reply').click());
  expect(calls).toEqual([`target:${JSON.stringify({ parentId: 'canonical' })}`, 'focus']);
  expect(host.querySelector('output')?.textContent).toBe(before);
  expect(openRecord).not.toHaveBeenCalled();
  // A root with no thread yet becomes the parent of its own thread.
  calls.length = 0;
  target.mockResolvedValue({ conversation, messageId: 'record', parentId: null });
  selected.mockResolvedValue([row]);
  await act(async () => button('Reply').click());
  expect(calls).toEqual([`target:${JSON.stringify({ parentId: 'root' })}`, 'focus']);
  const wa = { source: 'whatsapp' as const, accountId: 'wa', nativeConversationId: 'chat@s.whatsapp.net' };
  const quote = {
    accountId: 'wa',
    chatJid: wa.nativeConversationId,
    recordId: 'record',
    messageId: 'native',
    senderJid: 'sender@s.whatsapp.net',
    recordRevision: 2,
  };
  calls.length = 0;
  await mount('record', false, wa, reader);
  target.mockResolvedValue({ conversation: wa, messageId: 'record', parentId: 'quoted', whatsappQuote: quote });
  selected.mockResolvedValue([{ ...row, conversation: wa }]);
  await act(async () => button('Reply').click());
  expect(calls).toEqual([`target:${JSON.stringify({ parentId: null, quote })}`, 'focus']);
  expect(host.querySelector('output')?.textContent).toBe(before);
  expect(mark).not.toHaveBeenCalled();
});
it('a delayed Reply does not replace a newer reply box target', async () => {
  let release!: (value: unknown) => void;
  target.mockImplementation((id: string) =>
    id === 'old'
      ? new Promise((resolve) => {
          release = resolve;
        })
      : Promise.resolve({ conversation, messageId: id, parentId: null }),
  );
  selected.mockImplementation((_conversation: unknown, ids: string[]) =>
    Promise.resolve([{ ...row, id: ids[0], nativeId: ids[0] }]),
  );
  const reader = { setChatTarget: vi.fn(), setMailTarget: vi.fn(), focus: vi.fn() };
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          ReaderReplyContext.Provider,
          { value: reader },
          React.createElement(ChatMessageActions, { recordId: 'old', expected: conversation }),
          React.createElement(ChatMessageActions, { recordId: 'new', expected: conversation }),
        ),
      ),
    ),
  );
  const replies = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Reply"]');
  await act(async () => replies[0]!.click());
  await act(async () => replies[1]!.click());
  expect(reader.setChatTarget).toHaveBeenLastCalledWith({ parentId: 'new' });
  await act(async () => release({ conversation, messageId: 'old', parentId: null }));
  expect(reader.setChatTarget).toHaveBeenCalledTimes(1);
});
it('does not navigate a delayed Reply over a newer selected message', async () => {
  let release!: (value: unknown) => void;
  target.mockImplementation((id: string) =>
    id === 'old'
      ? new Promise((resolve) => {
          release = resolve;
        })
      : Promise.resolve({ conversation, messageId: id, parentId: null }),
  );
  selected.mockImplementation((_conversation: unknown, ids: string[]) =>
    Promise.resolve([{ ...row, id: ids[0], nativeId: ids[0] }]),
  );
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          'div',
          null,
          React.createElement(ChatMessageActions, { recordId: 'old', expected: conversation }),
          React.createElement(ChatMessageActions, { recordId: 'new', expected: conversation }),
        ),
        React.createElement(Location),
      ),
    ),
  );
  const replies = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Reply"]');
  await act(async () => replies[0]!.click());
  await act(async () => replies[1]!.click());
  expect(host.querySelector('output')?.textContent).toContain('chatReplyFocus');
  expect(host.querySelector('output')?.textContent).toContain('"chatReplyFocus":"new:');
  await act(async () => release({ conversation, messageId: 'old', parentId: null }));
  expect(host.querySelector('output')?.textContent).toContain('"chatReplyFocus":"new:');
});
it('abandons pending reply and menu state when a virtualized row is replaced', async () => {
  let resolve!: (value: unknown) => void;
  target.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await mount();
  await act(async () => button('Reply').click());
  await mount('replacement');
  await act(async () => resolve({ conversation, messageId: 'record', parentId: 'root' }));
  expect(host.querySelector('output')?.textContent).not.toContain('/chat/conversation');
  expect(openRecord).not.toHaveBeenCalled();
  await key(button('Show more'), 'ArrowDown');
  await mount('third');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(document.querySelector('[role=menu]')).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('[data-message-action-scope]'));
});
it('provides honest unavailable message controls and a record-reader menu for a tombstone', async () => {
  await mount('record', true);
  expect(button('Reply').disabled).toBe(true);
  expect(button('Mark unread').disabled).toBe(true);
  expect(button('Show more').disabled).toBe(false);
});
it('resolves roots, WhatsApp ordinary conversations and rejects removed/deleted/cross-account evidence', async () => {
  expect(await messageReplyHref('record', conversation)).toContain('parent=root');
  const imessage = { ...conversation, source: 'imessage' as const };
  target.mockResolvedValue({ conversation: imessage, messageId: 'record', parentId: 'canonical-guid' });
  selected.mockResolvedValue([{ ...row, conversation: imessage, parentId: 'immediate-guid' }]);
  expect(await messageReplyHref('record', imessage)).toContain('parent=canonical-guid');
  const whatsapp = { ...conversation, source: 'whatsapp' as const };
  target.mockResolvedValue({
    conversation: whatsapp,
    messageId: 'record',
    parentId: 'quote',
    whatsappQuote: {
      accountId: whatsapp.accountId,
      chatJid: whatsapp.nativeConversationId,
      recordId: 'record',
      messageId: 'native',
      senderJid: 'sender@s.whatsapp.net',
      recordRevision: 2,
    },
  });
  selected.mockResolvedValue([{ ...row, conversation: whatsapp }]);
  expect(await messageReplyHref('record', whatsapp)).not.toContain('parent=');
  target.mockResolvedValue(null);
  await expect(messageReplyHref('record', conversation)).rejects.toThrow('unavailable');
  target.mockResolvedValue({
    conversation: { ...conversation, accountId: 'other' },
    messageId: 'record',
    parentId: 'root',
  });
  await expect(messageReplyHref('record', conversation)).rejects.toThrow('unavailable');
  target.mockResolvedValue({ conversation, messageId: 'record', parentId: 'root' });
  selected.mockResolvedValue([{ ...row, deleted: true }]);
  await expect(messageReplyHref('record', conversation)).rejects.toThrow('unavailable');
});

it('exposes named tooltips on keyboard focus without resolving targets or mutating reads', async () => {
  await mount();
  await act(async () => button('Reply').focus());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(document.querySelector('[role=tooltip]')?.textContent).toBe('Reply');
  expect(target).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
});

// add-emoji-reactions-and-picker D6: React sits between Star and Reply for Slack and WhatsApp only.
const OK = { ok: true } as const;
const labels = (): (string | null)[] =>
  [...host.querySelectorAll('.chat-message-actions > button')].map((b) => b.getAttribute('aria-label'));
const pickerCells = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('[data-emoji-cell]')];
async function openReact(): Promise<void> {
  await act(async () => button('React').click());
  await vi.waitFor(() => expect(pickerCells().length).toBeGreaterThan(0));
}
async function search(text: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
it('shows React between Star and Reply for Slack and WhatsApp, and none for iMessage', async () => {
  await mount('record', false, conversation, null, OK);
  expect(labels()).toEqual(['Star', 'React', 'Reply', 'Mark unread', 'Show more']);
  await mount('record-2', false, { ...conversation, source: 'whatsapp' }, null, OK);
  expect(labels()).toEqual(['Star', 'React', 'Reply', 'Mark unread', 'Show more']);
  await mount('record-3', false, { ...conversation, source: 'imessage' }, null, OK);
  expect(labels()).toEqual(['Star', 'Reply in Messages', 'Mark unread', 'Show more']);
  // A host that passes no availability (a frozen copy) draws no React.
  await mount('record-4', false, conversation);
  expect(labels()).not.toContain('React');
});
it('makes React unavailable with its reason when the record cannot take a reaction', async () => {
  await mount('record', false, conversation, null, { ok: false, reason: 'archived' });
  const react = button('React');
  expect(react.getAttribute('aria-disabled')).toBe('true');
  expect(react.getAttribute('aria-description')).toBe('This conversation is archived.');
  await act(async () => react.click());
  expect(document.querySelector('.emoji-picker')).toBeNull();
  await mount('deleted', true, conversation, null, OK);
  expect(button('React').getAttribute('aria-disabled')).toBe('true');
});
it('requests nothing when the toolbar shows or the picker opens, and one request with a new ID for a pick', async () => {
  await mount('record', false, conversation, null, OK);
  await act(async () => button('React').focus());
  await openReact();
  expect(host.querySelector('.chat-message-actions')?.getAttribute('data-menu-open')).toBe('true');
  expect(reactionAction).not.toHaveBeenCalled();
  // The Slack picker reads its own account's custom emoji, and the recent list, only when it opens.
  expect(emojiCatalog).toHaveBeenCalledWith({ accountId: 'a' });
  await search('thumbs up');
  const thumbs = pickerCells().find((cell) => cell.getAttribute('aria-label') === 'thumbs up')!;
  await act(async () => thumbs.click());
  expect(reactionAction).toHaveBeenCalledTimes(1);
  const [args] = reactionAction.mock.calls[0] as [Record<string, unknown>];
  expect(args).toEqual({
    requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    recordId: 'record',
    emoji: { char: '👍' },
    action: 'add',
  });
  expect(addRecent).toHaveBeenCalledWith({ char: '👍' });
  // Focus goes back to React after the pick.
  await vi.waitFor(() => expect(document.activeElement).toBe(button('React')));
  await openReact();
  await search('thumbs up');
  await act(async () =>
    pickerCells()
      .find((cell) => cell.getAttribute('aria-label') === 'thumbs up')!
      .click(),
  );
  expect(reactionAction).toHaveBeenCalledTimes(2);
  expect((reactionAction.mock.calls[1] as [{ requestId: string }])[0].requestId).not.toBe(args.requestId);
});
it('offers WhatsApp no custom emoji and shows a refusal as a failure line with Dismiss', async () => {
  reactionAction.mockResolvedValueOnce({ ok: false, reason: 'request-pending' });
  await mount('record', false, { ...conversation, source: 'whatsapp' }, null, 'unchecked');
  await openReact();
  expect(emojiCatalog).not.toHaveBeenCalled();
  expect(document.querySelector('[role="tab"][aria-label="Custom emoji"]')).toBeNull();
  await act(async () => pickerCells()[0]!.click());
  const line = host.querySelector('.message-reaction-note');
  expect(line?.textContent).toContain('😀');
  expect(line?.textContent).toContain('Another reaction on this message is in progress.');
  const dismiss = [...line!.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss')!;
  await act(async () => dismiss.click());
  expect(host.querySelector('.message-reaction-note')).toBeNull();
  expect(reactionAction).toHaveBeenCalledTimes(1);
});

it('shows no Reply on a reply that its Thread already targets, and keeps the other controls in order', async () => {
  await mount('record', false, conversation, null, { ok: true } as ReactionAvailability, { threadReply: true });
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
    'Star',
    'React',
    'Mark unread',
    'Show more',
  ]);
});
it('copies the held message text as it is from Show more, and reports it', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const text = 'See <@U1> at *nine*\n• bring `keys`';
  await mount('record', false, conversation, null, undefined, { copyText: text });
  const before = host.querySelector('output')?.textContent;
  await key(button('Show more'), 'ArrowDown');
  const items = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')];
  expect(items.map((n) => n.textContent)).toEqual(['articleOpen record', 'content_copyCopy message']);
  const toasts: string[] = [];
  const onToast = (event: Event): void => void toasts.push((event as CustomEvent<{ message: string }>).detail.message);
  window.addEventListener(TOAST_EVENT, onToast);
  await act(async () => items[1]!.click());
  window.removeEventListener(TOAST_EVENT, onToast);
  expect(writeText).toHaveBeenCalledWith(text);
  // The confirmation is a toast: it adds no line to the message.
  expect(toasts).toEqual(['Message copied.']);
  expect(host.querySelector('.chat-message-actions__feedback')).toBeNull();
  // Copy reads nothing, marks nothing and stays on the screen.
  expect(target).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
  expect(openRecord).not.toHaveBeenCalled();
  expect(host.querySelector('output')?.textContent).toBe(before);
});
it('offers no Copy message for a message without held text', async () => {
  for (const copyText of [undefined, null, '']) {
    await mount('record', false, conversation, null, undefined, copyText === undefined ? {} : { copyText });
    await key(button('Show more'), 'ArrowDown');
    expect([...document.querySelectorAll('[role=menuitem]')].map((n) => n.textContent)).toEqual(['articleOpen record']);
    await key(document.querySelector('[role=menu]')!, 'Escape');
  }
});
it('says that the copy failed when the clipboard refuses the text', async () => {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(Error('denied')) } });
  await mount('record', false, conversation, null, undefined, { copyText: 'hello' });
  await key(button('Show more'), 'ArrowDown');
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')][1]!.click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not copy this message.');
});
