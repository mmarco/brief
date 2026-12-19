// @vitest-environment jsdom
/**
 * The shared Thread pane returns focus to the control that opened it (inbox-conversations: Close or Escape returns to
 * the surviving trigger). A host can close the pane after an asynchronous step, for example the Inbox composer saves
 * its draft before it leaves the thread, so focus must follow the actual close.
 */
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief.js';

vi.mock('../../lib/chatState', () => ({ useChatState: () => ({ revision: 0 }) }));
// The thread history renders each send it is given with its state, as ChatHistoryList does under a pending reply.
vi.mock('./ChatHistoryList', async () => {
  const { createElement } = await import('react');
  return {
    ChatHistoryList: (props: {
      inThread?: boolean;
      sends?: Array<{ partId: string }>;
      renderSendState?: (send: { partId: string }) => unknown;
    }) =>
      createElement(
        'div',
        { 'data-testid': 'thread-history', 'data-in-thread': String(!!props.inThread) },
        (props.sends ?? []).map((send) =>
          createElement('div', { key: send.partId, 'data-send': send.partId }, props.renderSendState?.(send) as never),
        ),
      ),
  };
});
import { PaneMediaPreview } from '../content-detail/PaneMediaPreview';
import { MessageMediaStrip } from '../content-detail/MessageMediaStrip';
vi.mock('../content-detail/PaneGallery', () => ({ PaneGallery: () => null }));
import { SlackThreadPane } from './SlackThreadPane';

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setBriefForTests({ chatDiscussionState: vi.fn(async () => ({ followed: false })) } as never);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

const conversation = { source: 'slack' as const, accountId: 'S', nativeConversationId: 'C' };
let finishClose: (() => void) | null = null;
// Removes the pane for a reason other than its own close, as a host that remounts its reader does.
let removePane: (() => void) | null = null;

function Host({ returnFocusTo }: { returnFocusTo?: () => HTMLElement | null }): JSX.Element {
  const [open, setOpen] = useState(false);
  removePane = () => setOpen(false);
  return React.createElement(
    'div',
    null,
    React.createElement('button', { id: 'trigger', onClick: () => setOpen(true) }, '3 replies'),
    React.createElement('button', { id: 'summary' }, '3 replies'),
    React.createElement('button', { id: 'elsewhere' }, 'Another row'),
    open &&
      React.createElement(SlackThreadPane, {
        conversation,
        parentId: 'root',
        conversationLabel: 'general',
        inboxBack: true,
        history: React.createElement('p', null, 'replies'),
        composer: null,
        returnFocusTo,
        onClose: () => {
          // The host closes later, as the Inbox reader does after its composer leaves the thread.
          finishClose = () => setOpen(false);
        },
      }),
  );
}

it('returns focus to the opening control only when the host has closed the pane', async () => {
  await act(async () => root.render(React.createElement(Host)));
  const trigger = host.querySelector<HTMLButtonElement>('#trigger')!;
  trigger.focus();
  await act(async () => trigger.click());
  const back = host.querySelector<HTMLButtonElement>('[aria-label="Back to general"]')!;
  expect(document.activeElement).toBe(back);
  await act(async () => back.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  // The pane is still open: focus stays in it.
  expect(host.querySelector('.chat-thread-pane')).not.toBeNull();
  expect(document.activeElement).toBe(back);
  await act(async () => finishClose!());
  expect(host.querySelector('.chat-thread-pane')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('keeps focus in the pane when the host does not close it', async () => {
  await act(async () => root.render(React.createElement(Host)));
  const trigger = host.querySelector<HTMLButtonElement>('#trigger')!;
  trigger.focus();
  await act(async () => trigger.click());
  const back = host.querySelector<HTMLButtonElement>('[aria-label="Back to general"]')!;
  await act(async () => back.click());
  expect(host.querySelector('.chat-thread-pane')).not.toBeNull();
  expect(document.activeElement).toBe(back);
});

// A Thread that Back restores did not see its opener take focus: the host names the control instead.
it('returns focus to the control the host names', async () => {
  await act(async () =>
    root.render(React.createElement(Host, { returnFocusTo: () => host.querySelector<HTMLElement>('#summary') })),
  );
  const trigger = host.querySelector<HTMLButtonElement>('#trigger')!;
  trigger.focus();
  await act(async () => trigger.click());
  const back = host.querySelector<HTMLButtonElement>('[aria-label="Back to general"]')!;
  await act(async () => back.click());
  await act(async () => finishClose!());
  expect(document.activeElement).toBe(host.querySelector('#summary'));
});

// A close that the host did not carry out (a failed draft save) must not move focus at a later removal.
it('a dropped close does not take focus when the pane goes later', async () => {
  await act(async () => root.render(React.createElement(Host)));
  const trigger = host.querySelector<HTMLButtonElement>('#trigger')!;
  trigger.focus();
  await act(async () => trigger.click());
  const back = host.querySelector<HTMLButtonElement>('[aria-label="Back to general"]')!;
  await act(async () => back.click());
  // The user goes on in the pane, then the pane goes for another reason.
  await act(async () => back.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
  await act(async () => removePane!());
  expect(document.activeElement).not.toBe(trigger);
  // The user moves on to another control, then the pane goes for another reason.
  await act(async () => trigger.click());
  const again = host.querySelector<HTMLButtonElement>('[aria-label="Back to general"]')!;
  await act(async () => again.click());
  const elsewhere = host.querySelector<HTMLButtonElement>('#elsewhere')!;
  elsewhere.focus();
  await act(async () => removePane!());
  expect(document.activeElement).toBe(elsewhere);
});

// Final review I2: an uncertain thread reply keeps Check and Send again under the reply in the thread pane.
it("shows the delivery state and recovery of the thread's own sends under the replies", async () => {
  const attempt = (id: string, parentId: string | null) => ({
    id,
    accountId: 'S',
    generation: 1,
    teamId: 'T',
    selfId: 'U',
    draftId: parentId ? '00000000-0000-4000-8000-0000000000d1' : '00000000-0000-4000-8000-0000000000d2',
    draftRevision: 1,
    predecessorId: null,
    nativeConversationId: 'C',
    parentId,
    body: 'Thread reply',
    composition: null,
    payload: '{}',
    payloadDigest: 'd',
    clientMessageId: 'c',
    state: 'uncertain',
    error: null,
    retryAfter: null,
    receipt: null,
    published: false,
    createdAt: 10,
    updatedAt: 10,
  });
  const threadDraft = {
    id: '00000000-0000-4000-8000-0000000000d1',
    source: 'slack',
    accountId: 'S',
    nativeConversationId: 'C',
    parentId: 'root',
    recipients: [],
    body: 'Thread reply',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    files: [],
  };
  const chatDraftForConversation = vi.fn(async (_ref: unknown, parent: string | null) =>
    parent === 'root' ? threadDraft : null,
  );
  setBriefForTests({
    chatDiscussionState: vi.fn(async () => ({ followed: false })),
    slackSendAttempts: vi.fn(async () => ({
      items: [attempt('reply', 'root'), attempt('main', null)],
      nextCursor: null,
    })),
    dismissedChatSends: vi.fn(async () => []),
    chatDraft: vi.fn(async (id: string) => (id === threadDraft.id ? threadDraft : null)),
    chatDraftForConversation,
    onSlackSendChanged: () => () => {},
    onWhatsappSendChanged: () => () => {},
    onImessageSendChanged: () => () => {},
  } as never);
  await act(async () =>
    root.render(
      React.createElement(SlackThreadPane, { conversation, parentId: 'root', composer: null, onClose: () => {} }),
    ),
  );
  for (let i = 0; i < 6; i++) await act(async () => Promise.resolve());
  const history = host.querySelector('[data-testid="thread-history"]')!;
  expect(history.getAttribute('data-in-thread')).toBe('true');
  expect([...history.querySelectorAll('[data-send]')].map((node) => node.getAttribute('data-send'))).toEqual(['reply']);
  expect(history.textContent).toContain('Not confirmed by Slack');
  // The reply still blocks its thread draft: Check and Send again stay, and Dismiss is not offered (I1).
  expect([...history.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Check', 'Send again…']);
  expect(chatDraftForConversation).toHaveBeenCalledWith(conversation, 'root');
});

it('covers only a separate Slack thread and consumes Escape before the thread', async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(PaneMediaPreview, {
        readerKey: 'conversation',
        children: React.createElement(SlackThreadPane, {
          conversation,
          parentId: 'root',
          history: React.createElement(MessageMediaStrip, {
            accountId: 'S',
            recordId: 'r',
            files: [{ id: 'f', filename: 'photo.png', state: 'downloaded', mimeType: 'image/png' }],
            onPreview: vi.fn(),
          }),
          composer: null,
          onClose: close,
        }),
      }),
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Preview photo.png"]')!.click());
  expect(host.querySelector('aside [data-testid="pane-media-preview"]')).toBeTruthy();
  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  expect(close).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="pane-media-preview"]')).toBeNull();
});
