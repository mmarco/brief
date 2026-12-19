// @vitest-environment jsdom
/**
 * The reaction controls of WhatsApp's Content detail (add-emoji-reactions-and-picker D6). The rest of the view is
 * tested in components/whatsapp/whatsapp.test.ts.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhatsappDetailView } from './WhatsappDetail';
import type { WhatsappDetail } from '../../../../shared/web/sourceInspection';
import { setBriefForTests } from '../../lib/brief.js';
import { resetMessageReactionsForTests } from '../../lib/useMessageReaction';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const REQUEST = '00000000-0000-4000-8000-0000000000cc';
const action = vi.fn(async () => ({ ok: true })),
  catalog = vi.fn(async () => []),
  refresh = vi.fn();
let emit: ((change: { recordId: string }) => void) | null = null;
let container: HTMLDivElement, root: Root;

const base: WhatsappDetail = {
  id: 'whatsapp:m1',
  source: 'whatsapp',
  accountId: 'a',
  accountLabel: '+14155552699',
  title: null,
  preview: 'hi',
  timestamp: 1,
  context: 'personal',
  bodyMd: 'See you at 8',
  bodyStatus: 'ok',
  bodyFormat: 'text',
  enabled: true,
  fields: [],
  direction: 'incoming',
  chat: { name: 'Family', kind: 'group', contact: null },
  participants: [
    { role: 'sender', self: false, name: 'Ana', address: '+14155552671', contact: null },
    { role: 'to', self: true, name: null, address: '+14155552699', contact: null },
  ],
  quoted: null,
  forwarded: false,
  editedAt: null,
  deleted: null,
  reactions: [],
  attachments: [],
  canReact: { ok: true },
};
const reaction = (emoji: string, sender: string, self = false): WhatsappDetail['reactions'][number] => ({
  emoji,
  sender,
  self,
  contact: null,
  timestamp: 2,
});

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  resetMessageReactionsForTests();
  action.mockClear();
  catalog.mockClear();
  refresh.mockClear();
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
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setBriefForTests(null);
  vi.unstubAllGlobals();
});

function mount(detail: WhatsappDetail): void {
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(WhatsappDetailView, { detail, onAttachment: vi.fn(), onReactionsChanged: refresh }),
      ),
    ),
  );
}

it.each(['source-empty', 'ok'] as const)('omits the %s empty notice for a captionless attachment', (bodyStatus) => {
  mount({
    ...base,
    bodyMd: null,
    bodyStatus,
    attachments: [
      {
        id: 'photo',
        mediaType: 'image',
        filename: 'photo.jpg',
        mimeType: 'image/jpeg',
        state: 'failed',
        size: null,
        bytes: null,
        error: 'whatsapp-phone-no-response',
      },
    ] as WhatsappDetail['attachments'],
  });
  expect(container.querySelector('[data-testid="content-body"]')).toBeNull();
  expect(container.textContent).toContain('photo.jpg');
  expect(container.textContent).toContain('Your phone did not answer');
});

it('keeps captions and the genuinely empty message notice', () => {
  mount({ ...base, bodyMd: null, bodyStatus: 'source-empty' });
  expect(container.querySelector('[data-testid="content-body-notice-source-empty"]')).not.toBeNull();
  mount({
    ...base,
    bodyMd: 'Photo caption',
    bodyStatus: 'ok',
    attachments: [
      {
        id: 'photo',
        mediaType: 'image',
        filename: 'photo.jpg',
        mimeType: 'image/jpeg',
        state: 'downloaded',
        size: null,
        bytes: null,
        error: null,
      },
    ] as WhatsappDetail['attachments'],
  });
  expect(container.textContent).toContain('Photo caption');
});
const chips = (): HTMLButtonElement[] => [
  ...container.querySelectorAll<HTMLButtonElement>('[data-testid="whatsapp-reactions"] .message-reaction-chip'),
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

describe('WhatsappDetailView reaction controls', () => {
  it('marks the own chip, marks a pending and a not-confirmed request, and Dismiss sends only dismiss', async () => {
    mount({
      ...base,
      reactions: [
        reaction('❤️', 'Ana'),
        { ...reaction('😂', 'Me', true), request: { requestId: REQUEST, state: 'unconfirmed', action: 'add' } },
      ],
    });
    const [heart, laugh] = chips();
    expect(heart!.getAttribute('aria-label')).toBe('1 reaction with ❤️');
    expect(laugh!.getAttribute('aria-label')).toBe('1 reaction with 😂, not confirmed, you reacted');
    expect(laugh!.getAttribute('data-request')).toBe('unconfirmed');
    expect(laugh!.querySelector('.message-reaction-chip__mark')).not.toBeNull();
    const open = await details(laugh!);
    await act(async () => named(open, 'Dismiss')!.click());
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith({
      requestId: REQUEST,
      recordId: 'whatsapp:m1',
      emoji: { char: '😂' },
      action: 'dismiss',
    });
    act(() => root.unmount());
    root = createRoot(container);
    mount({
      ...base,
      reactions: [{ ...reaction('👍', 'Me', true), request: { requestId: REQUEST, state: 'pending', action: 'add' } }],
    });
    expect(chips()[0]!.getAttribute('data-request')).toBe('pending');
    expect(chips()[0]!.getAttribute('aria-label')).toBe('1 reaction with 👍, pending, you reacted');
  });

  it('shows a pending removal: the user leaves a shared chip at once, and a chip of 1 stays as the pending removal', async () => {
    const removal = (state: 'pending' | 'unconfirmed') => ({
      ...reaction('👍', 'Me', true),
      request: { requestId: REQUEST, state, action: 'remove' as const },
    });
    mount({ ...base, reactions: [reaction('👍', 'Ana'), reaction('👍', 'Ben'), removal('pending')] });
    let [thumbs] = chips();
    expect(chips()).toHaveLength(1);
    expect(thumbs!.getAttribute('aria-label')).toBe('2 reactions with 👍, pending removal');
    expect(thumbs!.textContent).toContain('2');
    expect(thumbs!.hasAttribute('data-own')).toBe(false);
    expect(thumbs!.getAttribute('data-request')).toBe('pending');
    expect(thumbs!.querySelector('.message-reaction-chip__mark')).not.toBeNull();
    let open = await details(thumbs!);
    expect(open.textContent).toContain('Ana');
    expect(open.textContent).toContain('Ben');
    expect(open.textContent).not.toContain('Me');
    expect(open.textContent).toContain('Waiting for WhatsApp to confirm the removal.');
    act(() => root.unmount());
    root = createRoot(container);
    mount({ ...base, reactions: [removal('unconfirmed')] });
    [thumbs] = chips();
    expect(thumbs!.getAttribute('aria-label')).toBe('1 reaction with 👍, removal not confirmed');
    expect(thumbs!.hasAttribute('data-own')).toBe(false);
    expect(thumbs!.getAttribute('data-request')).toBe('unconfirmed');
    open = await details(thumbs!);
    // The own action waits while the removal is unresolved.
    expect(named(open, 'Add your reaction')?.getAttribute('aria-description')).toBe(
      'Another reaction on this message is in progress.',
    );
    // A failed remove changes no count and marks no chip.
    act(() => root.unmount());
    root = createRoot(container);
    mount({
      ...base,
      reactions: [
        reaction('👍', 'Ana'),
        { ...reaction('👍', 'Me', true), request: { requestId: REQUEST, state: 'failed', action: 'remove' } },
      ],
    });
    expect(chips()[0]!.getAttribute('aria-label')).toBe('2 reactions with 👍, you reacted');
  });

  it("adds the same emoji from another person's chip, removes only the user's own, and ends with Add reaction", async () => {
    mount({ ...base, reactions: [reaction('❤️', 'Ana'), reaction('👍', 'Me', true), reaction('👍', 'Ben')] });
    const [heart, thumbs] = chips();
    expect(thumbs!.getAttribute('aria-label')).toBe('2 reactions with 👍, you reacted');
    // The list holds the chips only; Add reaction follows it in the same row, outside the list.
    const list = container.querySelector('[data-testid="whatsapp-reactions"]')!;
    expect(list.querySelectorAll(':scope > li')).toHaveLength(2);
    expect(list.querySelector('[aria-label="Add reaction"]')).toBeNull();
    expect(list.nextElementSibling?.querySelector('button')?.getAttribute('aria-label')).toBe('Add reaction');
    let open = await details(heart!);
    expect(named(open, 'Remove your reaction')).toBeUndefined();
    await act(async () => named(open, 'Add your reaction')!.click());
    // One add for the new emoji: WhatsApp replaces the user's earlier reaction itself.
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ emoji: { char: '❤️' }, action: 'add' }));
    open = await details(thumbs!);
    await act(async () => named(open, 'Remove your reaction')!.click());
    expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ emoji: { char: '👍' }, action: 'remove' }));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('opens a picker with no custom emoji', async () => {
    mount({ ...base, reactions: [reaction('❤️', 'Ana')] });
    await act(async () => named(container, 'Add reaction')!.click());
    await vi.waitFor(() => expect(document.querySelector('[data-emoji-cell]')).not.toBeNull());
    expect(catalog).not.toHaveBeenCalled();
    expect(document.querySelector('[role="tab"][aria-label="Custom emoji"]')).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  it('draws no row after the source confirmed the last removal, and no control without availability', () => {
    mount({ ...base, reactions: [] });
    expect(container.querySelector('[data-testid="whatsapp-reactions"]')).toBeNull();
    expect(container.textContent).not.toContain('Reactions');
    act(() => root.unmount());
    root = createRoot(container);
    const frozen = { ...base, reactions: [reaction('👍', 'Me', true)] };
    delete frozen.canReact;
    mount(frozen);
    expect(chips()[0]!.getAttribute('aria-label')).toBe('1 reaction with 👍');
    expect(named(container, 'Add reaction')).toBeUndefined();
  });

  it('shows a failure line under the row and reads the record again for its own change only', async () => {
    mount({
      ...base,
      reactions: [reaction('❤️', 'Ana')],
      reactionRequests: [{ requestId: REQUEST, state: 'failed', reason: 'not-confirmed', emoji: '😂', action: 'add' }],
    });
    const lines = [...container.querySelectorAll('.message-reaction-note')];
    expect(lines).toHaveLength(1);
    expect(lines[0]!.textContent).toBe('😂 Brief could not confirm the reaction.Dismiss');
    act(() => emit!({ recordId: 'whatsapp:other' }));
    expect(refresh).not.toHaveBeenCalled();
    act(() => emit!({ recordId: 'whatsapp:m1' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

// Value: protects=a participant row no Contact holds previews its number, the source's name and the group
// (messaging-polish D1); fails_when=the From row stays plain text or the card offers View profile; seam=WhatsappDetailView.
it('opens the no-Contact card on a group participant with no Contact', async () => {
  mount(base);
  const trigger = container.querySelector<HTMLElement>(
    '.content-inspector__participants [data-contact-profile-trigger]',
  );
  expect(trigger?.textContent).toBe('Ana · +14155552671');
  await act(async () => trigger!.focus());
  const card = document.querySelector('[role="dialog"]');
  expect(card?.getAttribute('aria-label')).toBe('Profile for +14155552671');
  expect(card?.textContent).toContain('~ Ana');
  expect(card?.querySelector('.contact-profile-card__origin')?.textContent).toBe('WhatsApp · Family');
  expect(card?.textContent).not.toContain('View profile');
});

// Value: protects=a quoted sender no Contact holds previews its recorded number (messaging-polish D1, Task 2 review
// Important 1); fails_when=the quoted sender stays plain text, or the user's own quote opens a card; seam=WhatsappDetailView.
it('opens the no-Contact card on a quoted sender with no Contact, and none on a quote of the user', async () => {
  const quoted = { messageId: 'q1', sender: 'Ana', senderAddress: '+14155552671', senderContact: null, preview: 'Hi' };
  mount({ ...base, quoted });
  const trigger = container.querySelector<HTMLElement>('blockquote [data-contact-profile-trigger]');
  expect(trigger?.textContent).toBe('Ana');
  await act(async () => trigger!.focus());
  const card = document.querySelector('[role="dialog"]');
  expect(card?.getAttribute('aria-label')).toBe('Profile for +14155552671');
  expect(card?.textContent).toContain('~ Ana');
  mount({ ...base, quoted: { ...quoted, sender: 'Me', senderAddress: null } });
  expect(container.querySelector('blockquote [data-contact-profile-trigger]')).toBeNull();
});
