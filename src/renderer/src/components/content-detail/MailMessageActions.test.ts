// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MailMessageActions } from './MailMessageActions';
import { resetMessageStarsForTests } from '../../lib/useMessageStars';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it('sets only the exact mail unread and settles failed saves before retry', async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(undefined);
  const settle = vi.fn();
  const choice = vi.fn(() => settle);
  vi.stubGlobal('brief', undefined);
  Object.assign(window, { brief: { setRecordRead: save } });
  await act(async () =>
    root.render(
      React.createElement(MailMessageActions, {
        timestamp: Date.now(),
        recordId: 'mail-b',
        source: 'gmail',
        onReadChoice: choice,
      }),
    ),
  );
  const click = async (name: string) =>
    act(async () =>
      [...host.querySelectorAll('button')]
        .find((b) => b.getAttribute('aria-label') === name || b.textContent === name)!
        .click(),
    );
  await click('Mark unread');
  expect(save).toHaveBeenCalledWith('mail-b', false);
  expect(choice).toHaveBeenCalledWith('mail-b');
  expect(settle).toHaveBeenCalledWith(false);
  expect(host.textContent).toContain('Could not mark this message unread');
  await click('Retry');
  expect(save).toHaveBeenCalledTimes(2);
  expect(settle).toHaveBeenLastCalledWith(true);
});
// Value: protects=the per-message toolbar Reply is a real action on Gmail and Outlook (improve-inbox-reply-composers
// task 5, the bug where it did nothing); fails_when=it stays a placeholder, ignores onReply, or its click toggles the
// row; why_new=task 5.1; seam=onReply
it('Reply calls onReply for Gmail', async () => {
  Object.assign(window, { brief: { setRecordRead: vi.fn() } });
  const onReply = vi.fn();
  // The row's toggle around the actions must not hear the click.
  const row = vi.fn();
  for (const source of ['gmail', 'outlook-mail'] as const) {
    await act(async () =>
      root.render(
        React.createElement(
          'div',
          { onClick: row },
          React.createElement(MailMessageActions, { timestamp: Date.now(), recordId: `m-${source}`, source, onReply }),
        ),
      ),
    );
    const reply = host.querySelector<HTMLButtonElement>('[aria-label="Reply"]')!;
    expect(reply.getAttribute('aria-disabled'), source).toBeNull();
    expect(reply.classList.contains('reader-placeholder'), source).toBe(false);
    expect(reply.title, source).toBe('Reply');
    await act(async () => reply.click());
  }
  expect(onReply).toHaveBeenCalledTimes(2);
  expect(row).not.toHaveBeenCalled();
});

// Value: protects=Apple Mail's toolbar Reply stays a disabled placeholder with the unavailable reason
// (email-compose "Apple Mail toolbar Reply"); the host passes no onReply while Apple Mail composition is unavailable;
// fails_when=it is enabled without onReply, shows another reason, or loses the placeholder look; why_new=task 5.1;
// seam=none
it('Apple Mail Reply stays disabled with its reason', async () => {
  const save = vi.fn();
  Object.assign(window, { brief: { setRecordRead: save } });
  await act(async () =>
    root.render(
      React.createElement(MailMessageActions, { timestamp: Date.now(), recordId: 'mail-a', source: 'apple-mail' }),
    ),
  );
  const reply = host.querySelector<HTMLButtonElement>('[aria-label="Reply"]')!;
  expect(reply.getAttribute('aria-disabled')).toBe('true');
  expect(reply.classList.contains('reader-placeholder')).toBe(true);
  expect(reply.title).toBe('Apple Mail composition is unavailable until formatting and attachment validation passes.');
  await act(async () => reply.click());
  expect(save).not.toHaveBeenCalled();
});

it('exposes a functional Star; reveal only reads the star', async () => {
  const save = vi.fn(),
    star = vi.fn(async () => ({
      recordId: 'mail-a',
      starred: true,
      sync: 'local',
      failure: null,
      providerOrigin: null,
    })),
    states = vi.fn(async (ids: string[]) =>
      ids.map((recordId) => ({
        recordId,
        starred: true,
        sync: 'provider',
        failure: null,
        providerOrigin: 'apple-mail',
      })),
    );
  resetMessageStarsForTests();
  Object.assign(window, { brief: { setRecordRead: save, messageStarStates: states, setMessageStar: star } });
  await act(async () =>
    root.render(
      React.createElement(MailMessageActions, { timestamp: Date.now(), recordId: 'mail-a', source: 'apple-mail' }),
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(states).toHaveBeenCalledWith(['mail-a']);
  expect(star).not.toHaveBeenCalled();
  // Apple Mail's flag is the Star itself, named as Apple Mail's (unify-inbox-stars D6): no second mark beside it.
  expect(host.querySelector('[role="img"]')).toBeNull();
  const starButton = host.querySelector<HTMLButtonElement>('[aria-label="Star"]')!;
  expect(starButton.getAttribute('aria-disabled')).toBeNull();
  expect([starButton.getAttribute('aria-pressed'), starButton.title]).toEqual([
    'true',
    'Starred · Flagged in Apple Mail',
  ]);
  await act(async () => starButton.click());
  expect(star).toHaveBeenCalledWith('mail-a', false);
  expect(save).not.toHaveBeenCalled();
});
it('offers the More menu of placeholders for Gmail and Apple Mail, and none for Outlook', async () => {
  Object.assign(window, { brief: { setRecordRead: vi.fn() } });
  for (const [source, shown] of [
    ['gmail', true],
    ['apple-mail', true],
    ['outlook-mail', false],
  ] as const) {
    await act(async () =>
      root.render(React.createElement(MailMessageActions, { timestamp: Date.now(), recordId: `m-${source}`, source })),
    );
    expect(host.querySelector('[aria-label="Show more"]') !== null, source).toBe(shown);
  }
});
it('a Gmail permission gap links to shared Google Settings without asking or retrying', async () => {
  const notSynced = {
    recordId: 'mail-g',
    accountKey: 'owner+stars@example.com',
    starred: true,
    sync: 'not-synced',
    failure: 'consent',
    providerOrigin: 'gmail',
  } as const;
  const states = vi.fn(async () => [notSynced]),
    allowStarSync = vi.fn(async () => ({ allowed: true })),
    retryMessageStar = vi.fn(async () => ({ ...notSynced, sync: 'saving', failure: null }));
  resetMessageStarsForTests();
  Object.assign(window, { brief: { messageStarStates: states, allowStarSync, retryMessageStar } });
  await act(async () =>
    root.render(
      React.createElement(MailMessageActions, { timestamp: Date.now(), recordId: 'mail-g', source: 'gmail' }),
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  const review = host.querySelector<HTMLAnchorElement>('a[aria-label="Review Google permissions"]');
  expect(review?.getAttribute('href')).toBe('#/settings/google?account=owner%2Bstars%40example.com');
  expect(retryMessageStar).not.toHaveBeenCalled();
  expect(allowStarSync).not.toHaveBeenCalled();
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Retry star sync"]')!.click());
  expect(retryMessageStar).toHaveBeenCalledOnce();
  expect(retryMessageStar).toHaveBeenCalledWith('mail-g');
});
it("an Outlook star's Allow star sync opens the consent dialog for Outlook, and a grant sends the star once", async () => {
  const notSynced = {
    recordId: 'mail-o',
    starred: true,
    sync: 'not-synced',
    failure: 'consent',
    providerOrigin: 'outlook-mail',
  } as const;
  const states = vi.fn(async () => [notSynced]),
    allowStarSync = vi.fn(async () => ({ allowed: true })),
    retryMessageStar = vi.fn(async () => ({ ...notSynced, sync: 'saving', failure: null }));
  resetMessageStarsForTests();
  Object.assign(window, { brief: { messageStarStates: states, allowStarSync, retryMessageStar } });
  await act(async () =>
    root.render(
      React.createElement(MailMessageActions, { timestamp: Date.now(), recordId: 'mail-o', source: 'outlook-mail' }),
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Allow star sync in Outlook"]')!.click(),
  );
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain('Stars you set in Brief appear in Outlook');
  expect(retryMessageStar).not.toHaveBeenCalled();
  await act(async () =>
    [...dialog!.querySelectorAll('button')].find((b) => b.textContent === 'Allow star sync')!.click(),
  );
  expect(allowStarSync).toHaveBeenCalledWith({ recordId: 'mail-o' });
  expect(retryMessageStar).toHaveBeenCalledTimes(1);
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

// Value: protects=in a mail reader S stars the selected message only, once, and leaves fields alone; a message that
// is not the header's has no shortcut (unify-inbox-reader-headers D3; inbox-filters "A conversation star is one
// Brief choice"); fails_when=S does nothing in a mail reader, toggles two messages, or fires while the user types;
// why_new=the conversation star owned S and the mail reader no longer shows it.
it('with shortcut, S toggles this message star once; without it, S does nothing', async () => {
  const star = vi.fn(async (recordId: string, starred: boolean) => ({
      recordId,
      starred,
      sync: 'local',
      failure: null,
      providerOrigin: null,
    })),
    states = vi.fn(async (ids: string[]) =>
      ids.map((recordId) => ({ recordId, starred: false, sync: 'local', failure: null, providerOrigin: null })),
    );
  resetMessageStarsForTests();
  Object.assign(window, { brief: { setRecordRead: vi.fn(), messageStarStates: states, setMessageStar: star } });
  const press = (target: EventTarget, init: KeyboardEventInit = {}) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true, ...init }));
    });
  await act(async () =>
    root.render(
      React.createElement(
        'div',
        null,
        React.createElement(MailMessageActions, {
          timestamp: Date.now(),
          recordId: 'selected',
          source: 'gmail',
          shortcut: true,
        }),
        React.createElement(MailMessageActions, { timestamp: Date.now(), recordId: 'other', source: 'gmail' }),
        React.createElement('input', { id: 'field' }),
      ),
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  const [selected, other] = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Star"]')];
  expect(selected!.getAttribute('aria-keyshortcuts')).toBe('S');
  expect(other!.getAttribute('aria-keyshortcuts')).toBeNull();
  await press(host.querySelector('#field')!);
  await press(document.body, { metaKey: true });
  expect(star).not.toHaveBeenCalled();
  await press(document.body);
  expect(star.mock.calls).toEqual([['selected', true]]);
});

it.each(['gmail', 'apple-mail', 'outlook-mail'] as const)(
  'previews only the second %s message and cancels to its own menu',
  async (source) => {
    const preview = vi.fn(async () => null);
    const remove = vi.fn();
    Object.assign(window, { brief: { sourceRecordDeletePreview: preview, sourceRecordDelete: remove } });
    await act(async () =>
      root.render(
        ['a', 'b'].map((recordId) =>
          React.createElement(MailMessageActions, {
            key: recordId,
            recordId,
            source,
            localDelete: { title: recordId },
          }),
        ),
      ),
    );
    const more = host.querySelectorAll<HTMLButtonElement>('[aria-label="Show more"]')[1]!;
    await act(async () => {
      more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const actions = document.querySelectorAll<HTMLElement>('[role=menuitem]');
    expect(actions[actions.length - 1]?.textContent).toContain('Delete from Brief');
    await act(async () => actions[actions.length - 1]!.click());
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith({ recordId: 'b' });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(remove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(more);
  },
);

it('releases the unread control if availability changes during a save', async () => {
  let finish!: () => void;
  const save = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  Object.assign(window, { brief: { setRecordRead: save } });
  const render = (unavailable: boolean) =>
    act(() =>
      root.render(
        React.createElement(MailMessageActions, {
          timestamp: Date.now(),
          recordId: 'mail-b',
          source: 'gmail',
          unavailable,
        }),
      ),
    );
  const button = () => host.querySelector<HTMLButtonElement>('[aria-label="Mark unread"]')!;
  render(false);
  act(() => button().click());
  render(true);
  render(false);
  expect(button().disabled).toBe(true);
  await act(async () => finish());
  expect(button().disabled).toBe(false);
});
