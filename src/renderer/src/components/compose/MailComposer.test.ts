// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComposeSession, ComposeStatus } from '../../../../shared/web/emailCompose';
import { setBriefForTests } from '../../lib/brief';
import { claimComposer, openComposers } from '../../lib/composeRegistry';
import { answerSession, clearComposeSessionsForTests, openAnswer } from '../../lib/composeSessions';
import { MailComposer } from './MailComposer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const initial = (): ComposeSession => ({
  composeId: 'c1',
  accountId: 'a1',
  provider: 'gmail',
  from: 'me@example.com',
  kind: 'new',
  target: { kind: 'new', accountId: 'a1' },
  fields: { to: 'you@example.com', cc: '', bcc: '', subject: 'Hello', markdown: 'Hello **world**' },
  revision: 1,
  localSavedRevision: 1,
  providerSavedRevision: 1,
  capabilities: {
    newMessage: true,
    reply: true,
    replyAll: true,
    forward: true,
    editDraft: true,
    unavailableReason: null,
  },
  attachments: [],
  reused: false,
  status: {
    composeId: 'c1',
    revision: 1,
    localSavedRevision: 1,
    providerSavedRevision: 1,
    operationId: 'o1',
    state: 'saved',
  },
});
const api = {
  composeOpen: vi.fn(async () => initial()),
  composeSave: vi.fn(
    async (_id: string, revision: number, fields: ComposeSession['fields']): Promise<ComposeSession> => ({
      ...initial(),
      fields,
      revision: revision + 1,
      localSavedRevision: revision + 1,
      providerSavedRevision: revision + 1,
    }),
  ),
  composeFlush: vi.fn(async () => initial()),
  composeClose: vi.fn(async () => ({ kind: 'closed', localSavedRevision: 1, providerSavedRevision: 1 })),
  composeSend: vi.fn(async () => ({
    ...initial(),
    status: { ...initial().status, state: 'undo' as const, sendsAt: Date.now() + 5000, attemptId: 'attempt' },
  })),
  composeUndo: vi.fn(async () => initial()),
  composeCheckSent: vi.fn(async () => initial()),
  composeDiscard: vi.fn(async () => ({ kind: 'discarded' as const })),
  composeAbandon: vi.fn(async () => undefined),
  composeAccounts: vi.fn(async () => [{ accountId: 'a1', address: 'me@example.com', provider: 'gmail' as const }]),
  composePickAttachments: vi.fn(async () => ({ session: initial(), refused: 0, unreadable: 0 })),
  composeRemoveAttachment: vi.fn(async () => initial()),
  composeResolveConflict: vi.fn(async () => initial()),
  composeCloneFrom: vi.fn(async () => initial()),
  composeResolveImport: vi.fn(async (): Promise<ComposeSession> => initial()),
  enableMailSending: vi.fn(async () => ({ allowed: true })),
  inspectContent: vi.fn(async (): Promise<unknown> => null),
  openExternal: vi.fn(async () => undefined),
};
let host: HTMLDivElement;
let root: Root;
const onClosed = vi.fn();
const statuses = new Set<(status: ComposeStatus) => void>();

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  statuses.clear();
  onClosed.mockReset();
  for (const value of Object.values(api)) value.mockClear();
  setBriefForTests({
    ...api,
    onComposeStatus: (listener: (status: ComposeStatus) => void) => {
      statuses.add(listener);
      return () => statuses.delete(listener);
    },
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearComposeSessionsForTests();
  setBriefForTests(null);
  vi.useRealTimers();
});

const render = async (account?: { accountId: string; address: string; provider: 'gmail' }) =>
  act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'new', accountId: 'a1' },
        placement: 'pane',
        onClosed,
        autoFocus: false,
        account,
      }),
    ),
  );
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
const named = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
/** A recipient field's input (To, Cc, Bcc) and its chips' shown text. */
const field = (name: 'to' | 'cc' | 'bcc') => host.querySelector<HTMLInputElement>(`input[name="${name}"]`);
const chipsOf = (name: 'to' | 'cc' | 'bcc') =>
  [...(field(name)?.closest('.recipient-field')?.querySelectorAll('.recipient-field__chip-label') ?? [])].map(
    (chip) => chip.textContent,
  );
const typeIn = async (input: HTMLInputElement, value: string): Promise<void> =>
  act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = async (input: HTMLElement, key: string, init: KeyboardEventInit = {}): Promise<void> =>
  act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
/** Types an entry into a recipient field and commits it as a chip with Enter. */
const addRecipient = async (name: 'to' | 'cc' | 'bcc', value: string): Promise<void> => {
  await typeIn(field(name)!, value);
  await press(field(name)!, 'Enter');
};

it('does not expose editable fields until the exact opening session is ready', async () => {
  let release!: (session: ComposeSession) => void;
  api.composeOpen.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        release = resolve;
      }),
  );
  act(() =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'new', accountId: 'a1' },
        placement: 'pane',
        onClosed,
        autoFocus: false,
      }),
    ),
  );
  expect(host.querySelector('section[aria-busy="true"]')).toBeTruthy();
  expect(field('to')).toBeNull();
  expect(host.querySelector('[contenteditable="true"]')).toBeNull();
  await act(async () => release(initial()));
  expect(chipsOf('to')).toEqual(['you@example.com']);
});

it('focuses To only after the opening New message has mounted its fields', async () => {
  await act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'new', accountId: 'a1' },
        placement: 'pane',
        onClosed,
        autoFocus: true,
      }),
    ),
  );
  expect(document.activeElement?.getAttribute('name')).toBe('to');
});

it('lets an accepted send check exact evidence without authorizing another send', async () => {
  const accepted = {
    ...initial(),
    status: { ...initial().status, state: 'accepted' as const, attemptId: 'attempt' },
  };
  api.composeOpen.mockResolvedValueOnce(accepted);
  api.composeCheckSent.mockResolvedValueOnce(accepted);
  await render();
  expect(button('Check again')).toBeDefined();
  await act(async () => button('Check again')!.click());
  expect(api.composeCheckSent).toHaveBeenCalledOnce();
  expect(api.composeCheckSent).toHaveBeenCalledWith('c1');
  expect(api.composeSend).not.toHaveBeenCalled();
  expect(button('Send')?.disabled).toBe(true);
});

it('releases a finished composer before navigation and makes a repeated close harmless', async () => {
  await render();
  const handle = openComposers().find((composer) => composer.composeId() === 'c1')!;
  expect(handle).toBeDefined();
  let heldDuringNavigation = true;
  onClosed.mockImplementationOnce(() => {
    heldDuringNavigation = openComposers().some((composer) => composer.composeId() === 'c1');
  });
  api.composeClose.mockImplementationOnce(async () => {
    for (const listener of statuses) listener({ ...initial().status, state: 'closed' });
    return { kind: 'closed', localSavedRevision: 1, providerSavedRevision: 1 };
  });
  await act(async () => button('Close')!.click());
  expect(onClosed).toHaveBeenCalledOnce();
  expect(heldDuringNavigation).toBe(false);
  expect(await handle.close()).toBe('closed');
  expect(api.composeClose).toHaveBeenCalledOnce();
});

const typeSubject = async (value: string): Promise<void> => {
  const input = host.querySelector<HTMLInputElement>('input[name="subject"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

it('opens provider-neutral Markdown and labels the two save truths', async () => {
  await render();
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'new', accountId: 'a1' });
  expect(host.textContent).toContain('Saved to Gmail');
  expect(host.textContent).toContain('Hello');
});
it('prompts for the Gmail grant on explicit open and retries the same target only after consent', async () => {
  api.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
  await render({ accountId: 'a1', address: 'me@example.com', provider: 'gmail' });
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('me@example.com');
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  expect(api.composeSave).not.toHaveBeenCalled();
  const enable = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === 'Enable sending',
  )!;
  await act(async () => enable.click());
  expect(api.enableMailSending).toHaveBeenCalledWith('a1');
  expect(api.composeOpen).toHaveBeenCalledTimes(2);
  expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'new', accountId: 'a1' });
  expect(api.composeSave).not.toHaveBeenCalled();
});
it('does not create or save a Gmail preparation when the grant is denied and the dialog is cancelled', async () => {
  api.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
  api.enableMailSending.mockResolvedValueOnce({ allowed: false });
  await render({ accountId: 'a1', address: 'me@example.com', provider: 'gmail' });
  const enable = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === 'Enable sending',
  )!;
  await act(async () => enable.click());
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  expect(api.composeSave).not.toHaveBeenCalled();
  const cancel = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === 'Cancel',
  )!;
  await act(async () => cancel.click());
  expect(onClosed).toHaveBeenCalledTimes(1);
});
it('asks for the destination Gmail grant before creating a separate From draft', async () => {
  api.composeAccounts.mockResolvedValueOnce([
    { accountId: 'a1', address: 'me@example.com', provider: 'gmail' },
    { accountId: 'a2', address: 'other@example.com', provider: 'gmail' },
  ]);
  api.composeCloneFrom.mockRejectedValueOnce(new Error('compose-not-allowed'));
  api.enableMailSending.mockResolvedValueOnce({ allowed: false });
  await render();
  await act(async () => {
    button('me@example.com')?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) =>
    item.textContent?.includes('other@example.com'),
  );
  expect(option).toBeTruthy();
  await act(async () => option?.click());
  await act(async () => button('Create separate draft')?.click());
  expect(api.composeCloneFrom).toHaveBeenCalledWith('c1', 1, 'a2');
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('other@example.com');
  const enable = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === 'Enable sending',
  )!;
  await act(async () => enable.click());
  expect(api.composeCloneFrom).toHaveBeenCalledTimes(1);
  const cancel = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === 'Cancel',
  )!;
  await act(async () => cancel.click());
  expect(onClosed).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe('Hello');
  expect(api.composeSave).not.toHaveBeenCalled();
});
it('shows the current provider save acknowledgement even when its session object is older', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    providerSavedRevision: 0,
    status: { ...initial().status, providerSavedRevision: 0, state: 'local' },
  });
  await render();
  expect(host.textContent).toContain('Saved locally · Not saved to Gmail');
  await act(async () => {
    for (const listener of statuses) listener({ ...initial().status, providerSavedRevision: 1, state: 'saved' });
  });
  expect(host.textContent).toContain('Saved to Gmail');
  expect(host.textContent).not.toContain('Saved locally · Not saved to Gmail');
});
it('does not use a previous revision acknowledgement for a newer local edit', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    revision: 2,
    localSavedRevision: 2,
    providerSavedRevision: 1,
    status: { ...initial().status, revision: 2, localSavedRevision: 2, providerSavedRevision: 1, state: 'local' },
  });
  await render();
  await act(async () => {
    for (const listener of statuses)
      listener({ ...initial().status, revision: 1, providerSavedRevision: 1, state: 'saved' });
  });
  expect(host.textContent).toContain('Saved locally · Not saved to Gmail');
});

it('sends exactly the held revision and offers Undo', async () => {
  await render();
  await act(async () => button('Send')?.click());
  expect(api.composeSend).toHaveBeenCalledWith('c1', 1);
  expect(button('Undo')).toBeTruthy();
  await act(async () => button('Undo')?.click());
  expect(api.composeUndo).toHaveBeenCalledWith('c1');
});
it('quitting Undo shows the quit note and Undo still cancels', async () => {
  await render();
  expect(openComposers()[0]?.sendPending?.()).toBe(false);
  await act(async () => button('Send')?.click());
  expect(host.textContent).not.toContain('Brief will quit after this message is sent.');
  expect(openComposers()[0]?.sendPending?.()).toBe(true);
  await act(async () => {
    for (const listener of statuses)
      listener({
        ...initial().status,
        state: 'undo',
        sendsAt: Date.now() + 3000,
        attemptId: 'attempt',
        quitting: true,
      });
  });
  expect(host.textContent).toContain('Brief will quit after this message is sent.');
  expect(button('Undo')).toBeTruthy();
  await act(async () => button('Undo')?.click());
  expect(api.composeUndo).toHaveBeenCalledWith('c1');
  expect(host.textContent).not.toContain('Brief will quit after this message is sent.');
  expect(openComposers()[0]?.sendPending?.()).toBe(false);
});
// Value: protects=WS-08 final I3: from the Send click until main answers (the renderer flush and main's provider flush
// and verify), the composer reports a pending Send, so a quit that begins then keeps it open for the drain instead of
// closing it; fails_when=sendPending counts only undo/sending/accepted (the old silent cancel window);
// why_new=WS-08 final I3; seam=ComposerHandle.sendPending
it('the quit guard keeps a composer whose Send request is in flight', async () => {
  type SendAnswer = Awaited<ReturnType<typeof api.composeSend>>;
  let answer!: (session: SendAnswer) => void;
  api.composeSend.mockImplementationOnce(
    () =>
      new Promise<SendAnswer>((resolve) => {
        answer = resolve;
      }),
  );
  await render();
  expect(openComposers()[0]?.sendPending?.()).toBe(false);
  await act(async () => button('Send')?.click());
  expect(api.composeSend).toHaveBeenCalledWith('c1', 1);
  expect(openComposers()[0]?.sendPending?.()).toBe(true);
  const quitting: ComposeSession = {
    ...initial(),
    status: { ...initial().status, state: 'undo', sendsAt: Date.now() + 5000, attemptId: 'attempt', quitting: true },
  };
  await act(async () => answer(quitting as SendAnswer));
  expect(openComposers()[0]?.sendPending?.()).toBe(true);
  expect(host.textContent).toContain('Brief will quit after this message is sent.');
});
// Value: protects=a Send main refused because Brief was quitting reads as Not sent with that reason, and offers Send
// again; fails_when=the code falls to the generic "could not be confirmed" text; why_new=WS-08 final I3; seam=reason()
it('a Send refused at quit says Brief quit before sending', async () => {
  await render();
  await act(async () => {
    for (const listener of statuses)
      listener({ ...initial().status, state: 'not-sent', code: 'email-compose-quitting' });
  });
  expect(host.textContent).toContain('Not sent. Brief quit before sending.');
  expect(button('Send again')).toBeTruthy();
});
it('keeps one open session when the same logical target is passed as a new object', async () => {
  await render();
  await render();
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  expect(api.composeClose).not.toHaveBeenCalled();
});
it('continues an explicitly clicked Send if its reader row unmounts during flush', async () => {
  let releaseFlush!: (session: ComposeSession) => void;
  api.composeFlush.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        releaseFlush = resolve;
      }),
  );
  await render();
  await act(async () => {
    button('Send')?.click();
    await Promise.resolve();
  });
  expect(api.composeFlush).toHaveBeenCalledWith('c1');
  act(() => root.render(React.createElement('div')));
  expect(api.composeClose).not.toHaveBeenCalled();
  await act(async () => releaseFlush(initial()));
  expect(api.composeSend).toHaveBeenCalledTimes(1);
  expect(api.composeSend).toHaveBeenCalledWith('c1', 1);
});
it('sends the latest saved revision if the row unmounts during the Send save', async () => {
  let releaseSave!: (session: ComposeSession) => void;
  api.composeSave.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        releaseSave = resolve;
      }),
  );
  const saved = {
    ...initial(),
    fields: { ...initial().fields, subject: 'Updated subject' },
    revision: 2,
    localSavedRevision: 2,
    providerSavedRevision: 2,
    status: { ...initial().status, revision: 2, localSavedRevision: 2, providerSavedRevision: 2 },
  };
  api.composeFlush.mockResolvedValueOnce(saved);
  await render();
  await typeSubject('Updated subject');
  await act(async () => {
    button('Send')?.click();
    await Promise.resolve();
  });
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, expect.objectContaining({ subject: 'Updated subject' }));
  act(() => root.render(React.createElement('div')));
  expect(api.composeClose).not.toHaveBeenCalled();
  await act(async () => releaseSave(saved));
  expect(api.composeSend).toHaveBeenCalledWith('c1', 2);
  expect(api.composeSave).toHaveBeenCalledTimes(1);
});
it('keeps the newest local text for remount when Send save fails after row unmount', async () => {
  openAnswer('r1', 'reply');
  api.composeOpen.mockResolvedValue({ ...initial(), kind: 'reply', target: { kind: 'reply', recordId: 'r1' } });
  const renderReply = () =>
    act(async () =>
      root.render(
        React.createElement(MailComposer, {
          target: { kind: 'reply', recordId: 'r1' },
          placement: 'inline',
          onClosed,
          onSession: (id: string, accountId: string) => answerSession('r1', 'reply', id, accountId),
          autoFocus: false,
        }),
      ),
    );
  let rejectSave!: (error: Error) => void;
  api.composeSave.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((_resolve, reject) => {
        rejectSave = reject;
      }),
  );
  await renderReply();
  await typeSubject('Newest unsaved subject');
  await act(async () => {
    button('Send')?.click();
    await Promise.resolve();
  });
  act(() => root.render(React.createElement('div')));
  await act(async () => rejectSave(new Error('helper-unavailable')));
  expect(api.composeSend).not.toHaveBeenCalled();
  await renderReply();
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe('Newest unsaved subject');
  expect(api.composeSend).not.toHaveBeenCalled();
});
it.each(['undo', 'sending', 'accepted', 'unknown'] as const)(
  'disables Discard while the %s send attempt remains held',
  async (state) => {
    api.composeOpen.mockResolvedValueOnce({
      ...initial(),
      status: { ...initial().status, state, attemptId: 'attempt', sendsAt: Date.now() + 5000 } as ComposeStatus,
    });
    await render();
    expect((button('Discard') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => button('Discard')?.click());
    expect(api.composeDiscard).not.toHaveBeenCalled();
  },
);

it('blocks Send on conflict and keeps two explicit resolution actions', async () => {
  api.composeOpen.mockResolvedValueOnce({ ...initial(), status: { ...initial().status, state: 'conflict' } });
  await render();
  expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
  expect(button('Load provider version')).toBeTruthy();
  expect(button('Keep Brief as separate draft')).toBeTruthy();
});

it('resolves a provider-gone draft as a separate copy at its current local revision', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    revision: 3,
    localSavedRevision: 3,
    providerSavedRevision: 2,
    status: {
      ...initial().status,
      revision: 3,
      localSavedRevision: 3,
      providerSavedRevision: 2,
      state: 'draft-gone',
    },
  });
  await render();

  await act(async () => button('Keep as separate draft')?.click());

  expect(api.composeResolveConflict).toHaveBeenCalledWith('c1', 'keep-separate', 3);
  expect(api.composeCloneFrom).not.toHaveBeenCalled();
});

it('saves newer unsaved fields locally before keeping a provider-gone draft separately', async () => {
  const newer = { ...initial().fields, subject: 'Newest local subject' };
  api.composeSave.mockResolvedValueOnce({
    ...initial(),
    fields: newer,
    revision: 2,
    localSavedRevision: 2,
    status: { ...initial().status, revision: 2, localSavedRevision: 2, state: 'draft-gone' },
  });
  api.composeResolveConflict.mockResolvedValueOnce({
    ...initial(),
    composeId: 'separate',
    fields: newer,
    revision: 1,
    status: { ...initial().status, composeId: 'separate', revision: 1, state: 'local' },
  });
  await render();
  await typeSubject(newer.subject);
  await act(async () => {
    for (const listener of statuses) listener({ ...initial().status, state: 'draft-gone' });
  });

  await act(async () => button('Keep as separate draft')?.click());

  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, newer);
  expect(api.composeResolveConflict).toHaveBeenCalledWith('c1', 'keep-separate', 2);
  expect(api.composeSave.mock.invocationCallOrder[0]).toBeLessThan(
    api.composeResolveConflict.mock.invocationCallOrder[0]!,
  );
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe(newer.subject);
});

it('saves newer unsaved fields locally before keeping a conflicted draft separately', async () => {
  const newer = { ...initial().fields, subject: 'Newest conflicted subject' };
  api.composeSave.mockResolvedValueOnce({
    ...initial(),
    fields: newer,
    revision: 2,
    localSavedRevision: 2,
    status: { ...initial().status, revision: 2, localSavedRevision: 2, state: 'conflict' },
  });
  await render();
  await typeSubject(newer.subject);
  await act(async () => {
    for (const listener of statuses) listener({ ...initial().status, state: 'conflict' });
  });

  await act(async () => button('Keep Brief as separate draft')?.click());

  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, newer);
  expect(api.composeResolveConflict).toHaveBeenCalledWith('c1', 'keep-separate', 2);
  expect(api.composeSave.mock.invocationCallOrder[0]).toBeLessThan(
    api.composeResolveConflict.mock.invocationCallOrder[0]!,
  );
});

it('lets the author correct unsupported Markdown and autosaves the corrected source', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    status: { ...initial().status, state: 'unsupported', reasons: ['Raw HTML is unsupported'] },
  });
  await render();
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.readOnly).toBe(false);
  expect(host.querySelector('.email-body-editor__content')?.getAttribute('contenteditable')).toBe('true');
  expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
  await typeSubject('Corrected');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, expect.objectContaining({ subject: 'Corrected' }));
});

it('keeps a lossy imported draft private while edits are saved locally', async () => {
  const lossy = {
    ...initial(),
    providerSavedRevision: 0,
    status: {
      ...initial().status,
      providerSavedRevision: 0,
      state: 'unsupported' as const,
      reasons: ['Unsupported imported HTML'],
    },
  };
  api.composeOpen.mockResolvedValueOnce(lossy);
  api.composeSave.mockResolvedValueOnce({
    ...lossy,
    fields: { ...lossy.fields, subject: 'Local correction' },
    revision: 2,
    localSavedRevision: 2,
    status: { ...lossy.status, revision: 2, localSavedRevision: 2 },
  });
  await render();
  await typeSubject('Local correction');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(api.composeSave).toHaveBeenCalledTimes(1);
  expect(api.composeFlush).not.toHaveBeenCalled();
  expect(api.composeSend).not.toHaveBeenCalled();
  expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
});

/** A provider draft whose formatting cannot round-trip, held until the user chooses (REV-08, D5). */
const lossyDraft = (): ComposeSession => ({
  ...initial(),
  kind: 'draft',
  target: { kind: 'draft', recordId: 'gmail:d1' },
  draftRecordId: 'gmail:d1',
  providerSavedRevision: 0,
  status: {
    ...initial().status,
    providerSavedRevision: 0,
    state: 'unsupported',
    reasons: ['remote-image', 'table', 'custom-style'],
    importBlocked: true,
  },
});
const renderDraft = async () =>
  act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'draft', recordId: 'gmail:d1' },
        placement: 'pane',
        onClosed,
        autoFocus: false,
      }),
    ),
  );
const panel = () => host.querySelector('[role="group"][aria-label="Draft formatting"]');

// Value: protects=REV-08's explicit choice for a lossy provider draft, named in plain words with Send held;
// fails_when=raw import codes show, a choice is missing, Send is offered, or a choice calls the wrong request;
// why_new=complete-uat-ws08-compose-sending 2.4 (D5); seam=none
it('a lossy draft offers Convert, separate copy and Continue in Gmail, and Send stays unavailable', async () => {
  api.composeOpen.mockResolvedValueOnce(lossyDraft());
  await renderDraft();
  expect(panel()?.textContent).toContain(
    "Brief can't keep everything in this draft: remote images, tables and custom styling.",
  );
  // The import codes are not shown as an editor error.
  expect(host.textContent).not.toContain('remote-image');
  expect(host.textContent).not.toContain('custom-style');
  for (const name of ['Convert this draft', 'Edit a separate copy', 'Continue in Gmail'])
    expect(button(name), name).toBeDefined();
  expect(panel()?.querySelectorAll('button')).toHaveLength(3);
  expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => vi.advanceTimersByTime(5000));
  expect(api.composeFlush).not.toHaveBeenCalled();
  expect(api.composeSend).not.toHaveBeenCalled();

  // Convert: the private edit is saved first, and the returned (advanced) revision is adopted.
  await typeSubject('Offsite plan, final');
  api.composeSave.mockResolvedValueOnce({
    ...lossyDraft(),
    fields: { ...lossyDraft().fields, subject: 'Offsite plan, final' },
    revision: 2,
    localSavedRevision: 2,
    status: { ...lossyDraft().status, revision: 2, localSavedRevision: 2 },
  });
  api.composeResolveImport.mockResolvedValueOnce({
    ...lossyDraft(),
    fields: { ...lossyDraft().fields, subject: 'Offsite plan, final' },
    revision: 3,
    localSavedRevision: 3,
    status: { ...initial().status, revision: 3, localSavedRevision: 3, providerSavedRevision: 0, state: 'local' },
  });
  await act(async () => button('Convert this draft')!.click());
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, expect.objectContaining({ subject: 'Offsite plan, final' }));
  expect(api.composeResolveImport).toHaveBeenCalledWith('c1', 'convert', 2);
  expect(api.composeSave.mock.invocationCallOrder[0]!).toBeLessThan(
    api.composeResolveImport.mock.invocationCallOrder[0]!,
  );
  expect(panel()).toBeNull();
  await typeSubject('Offsite plan, v2');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(api.composeSave).toHaveBeenLastCalledWith('c1', 3, expect.objectContaining({ subject: 'Offsite plan, v2' }));
});

// Value: protects=Continue in Gmail opening the held draft's own link through MailDetail's open action, writing
// nothing; fails_when=it calls a compose request, opens another record's link, or drops the choice afterwards;
// why_new=complete-uat-ws08-compose-sending 2.4 (D5); seam=none
it('Continue in Gmail opens the held draft and keeps the choice', async () => {
  api.composeOpen.mockResolvedValueOnce(lossyDraft());
  api.inspectContent.mockResolvedValueOnce({
    source: 'gmail',
    deepLinkUri: 'https://mail.google.com/mail/u/me/#all/m1',
  });
  await renderDraft();
  await act(async () => button('Continue in Gmail')!.click());
  expect(api.inspectContent).toHaveBeenCalledWith('gmail:d1');
  expect(api.openExternal).toHaveBeenCalledWith('https://mail.google.com/mail/u/me/#all/m1');
  expect(api.composeResolveImport).not.toHaveBeenCalled();
  expect(api.composeSave).not.toHaveBeenCalled();
  expect(panel()).not.toBeNull();
});

// Value: protects=the spec's "Separate copy without a held parent": the composer says the copy will not be threaded;
// fails_when=the copy opens silently as a new message, or the notice shows for a threaded copy;
// why_new=complete-uat-ws08-compose-sending 2.4 (D5); seam=none
it('Edit a separate copy opens the copy and says when it will not be threaded', async () => {
  api.composeOpen.mockResolvedValueOnce(lossyDraft());
  api.composeResolveImport.mockResolvedValueOnce({
    ...initial(),
    composeId: 'c2',
    status: { ...initial().status, composeId: 'c2', state: 'local' },
    unthreadedCopy: true,
  });
  await renderDraft();
  await act(async () => button('Edit a separate copy')!.click());
  expect(api.composeResolveImport).toHaveBeenCalledWith('c1', 'separate', 1);
  expect(panel()).toBeNull();
  expect(host.textContent).toContain(
    "This copy is a new message. It won't be threaded with the original conversation.",
  );
});

it('authored unsupported Markdown still shows its editor error, not the lossy panel', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    status: { ...initial().status, state: 'unsupported', reasons: ['unsupported-syntax'] },
  });
  await render();
  expect(panel()).toBeNull();
  expect(button('Convert this draft')).toBeUndefined();
});

it('an edit during Undo cancels the pending send through the revision-bound save', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    status: { ...initial().status, state: 'undo', sendsAt: Date.now() + 5000, attemptId: 'a1' },
  });
  await render();
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.readOnly).toBe(false);
  expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
  expect(named('Attach files')?.getAttribute('aria-disabled')).toBe('true');
  await typeSubject('Changed during Undo');
  // An edit near the five-second deadline must cancel Send before the autosave idle delay.
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, expect.objectContaining({ subject: 'Changed during Undo' }));
  expect(api.composeUndo).not.toHaveBeenCalled();
  expect(api.composeSend).not.toHaveBeenCalled();
});

it('starting an input-method composition cancels Undo without saving partial text', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    status: { ...initial().status, state: 'undo', sendsAt: Date.now() + 5000, attemptId: 'a1' },
  });
  await render();
  const subject = host.querySelector<HTMLInputElement>('input[name="subject"]')!;
  await act(async () => subject.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  expect(api.composeUndo).toHaveBeenCalledWith('c1');
  await typeSubject('Partial composition');
  expect(api.composeSave).not.toHaveBeenCalled();
  await act(async () => subject.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await act(async () => vi.advanceTimersByTime(2000));
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, expect.objectContaining({ subject: 'Partial composition' }));
});

it('confirms loading the provider version when the current revision is local-only', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    providerSavedRevision: 0,
    status: { ...initial().status, providerSavedRevision: 0, state: 'conflict' },
  });
  await render();
  await act(async () => button('Load provider version')?.click());
  expect(button('Replace my changes')).toBeTruthy();
  expect(api.composeResolveConflict).not.toHaveBeenCalled();
  await act(async () => button('Replace my changes')?.click());
  expect(api.composeResolveConflict).toHaveBeenCalledWith('c1', 'load-provider', 1);
});

it('autosaves the full Markdown draft only after two idle seconds with its expected revision', async () => {
  await render();
  await typeSubject('Updated subject');
  await act(async () => vi.advanceTimersByTime(1999));
  expect(api.composeSave).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, {
    to: 'you@example.com',
    cc: '',
    bcc: '',
    subject: 'Updated subject',
    markdown: 'Hello **world**',
  });
});

it('queues the newest edit behind a save in flight and advances the expected revision', async () => {
  let resolveFirst: (session: ComposeSession) => void = () => {};
  api.composeSave.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        resolveFirst = resolve;
      }),
  );
  await render();
  await typeSubject('First edit');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(api.composeSave).toHaveBeenCalledTimes(1);
  await typeSubject('Newest edit');
  await act(async () =>
    resolveFirst({
      ...initial(),
      fields: { ...initial().fields, subject: 'First edit' },
      revision: 2,
      localSavedRevision: 2,
      providerSavedRevision: 2,
      status: { ...initial().status, revision: 2, localSavedRevision: 2, providerSavedRevision: 2 },
    }),
  );
  expect(api.composeSave).toHaveBeenCalledTimes(2);
  expect(api.composeSave).toHaveBeenLastCalledWith('c1', 2, expect.objectContaining({ subject: 'Newest edit' }));
});

it('does not autosave an unfinished input-method composition', async () => {
  await render();
  const subject = host.querySelector<HTMLInputElement>('input[name="subject"]')!;
  await act(async () => subject.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await typeSubject('Unfinished composition');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(api.composeSave).not.toHaveBeenCalled();
  await act(async () => subject.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await act(async () => vi.advanceTimersByTime(2000));
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, expect.objectContaining({ subject: 'Unfinished composition' }));
});

it('Check again on an unknown outcome makes only the read-only outcome request', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    status: { ...initial().status, state: 'unknown', operation: 'send' },
  });
  await render();
  expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => button('Check again')?.click());
  expect(api.composeCheckSent).toHaveBeenCalledWith('c1');
  expect(api.composeSend).not.toHaveBeenCalled();
  expect(api.composeSave).not.toHaveBeenCalled();
  expect(api.composeDiscard).not.toHaveBeenCalled();
});

it('closing an Outcome unknown composer releases its main session', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    status: { ...initial().status, state: 'unknown', operation: 'send' },
  });
  await render();
  await act(async () => button('Close')?.click());
  expect(onClosed).toHaveBeenCalledOnce();
  // Main's session (and its Gmail read hold) ends without a save, a send or a provider effect (BUG-016).
  expect(api.composeAbandon).toHaveBeenCalledOnce();
  expect(api.composeAbandon).toHaveBeenCalledWith('c1');
  expect(api.composeSend).not.toHaveBeenCalled();
  expect(api.composeSave).not.toHaveBeenCalled();
  expect(api.composeFlush).not.toHaveBeenCalled();
  expect(api.composeDiscard).not.toHaveBeenCalled();
});

it('keeps an unknown save in the editor when Close is requested', async () => {
  api.composeOpen.mockResolvedValueOnce({
    ...initial(),
    status: { ...initial().status, state: 'unknown', operation: 'save' },
  });
  await render();
  await act(async () => button('Close')?.click());
  expect(onClosed).not.toHaveBeenCalled();
  expect(api.composeFlush).not.toHaveBeenCalled();
  expect(api.composeClose).not.toHaveBeenCalled();
  expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
});

it('holds the editor and asks before leaving when the newest text cannot be saved', async () => {
  api.composeSave.mockRejectedValueOnce(new Error('helper-unavailable'));
  await render();
  await typeSubject('Latest unsaved subject');
  await act(async () => button('Close')?.click());
  expect(api.composeClose).not.toHaveBeenCalled();
  expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain('Your last changes are not saved');
  expect(onClosed).not.toHaveBeenCalled();
});

it('asks for the account grant after a refused autosave and retries only the save', async () => {
  api.composeSave.mockRejectedValueOnce(new Error('compose-not-allowed'));
  await render();
  await typeSubject('Needs grant');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('me@example.com');
  const enable = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (candidate) => candidate.textContent === 'Enable sending',
  )!;
  await act(async () => enable.click());
  expect(api.enableMailSending).toHaveBeenCalledWith('a1');
  expect(api.composeSave).toHaveBeenCalledTimes(2);
  expect(api.composeSend).not.toHaveBeenCalled();
});

it('stages files against the revision returned after saving a pending edit', async () => {
  const next = {
    ...initial(),
    fields: { ...initial().fields, subject: 'Edited' },
    revision: 2,
    localSavedRevision: 2,
    providerSavedRevision: 2,
    status: { ...initial().status, revision: 2, localSavedRevision: 2, providerSavedRevision: 2 },
  };
  api.composeFlush.mockResolvedValueOnce(next);
  await render();
  await typeSubject('Edited');
  await act(async () => named('Attach files')?.click());
  expect(api.composeSave).toHaveBeenCalledWith('c1', 1, expect.objectContaining({ subject: 'Edited' }));
  expect(api.composePickAttachments).toHaveBeenCalledWith('c1', 2);
});

it('attach is an icon in the footer', async () => {
  await render();
  expect(button('Attach')).toBeUndefined();
  const attach = named('Attach files');
  expect(attach?.closest('.mail-composer__footer')).not.toBeNull();
  expect(attach?.querySelector('.brief-icon')?.textContent).toBe('attach_file');
  expect(attach?.title).toBe('');
  const status = host.querySelector('.mail-composer__status')!;
  expect(attach!.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(attach?.getAttribute('aria-disabled')).toBeNull();
  await act(async () => attach?.click());
  expect(api.composePickAttachments).toHaveBeenCalledWith('c1', 1);
});

it('file Remove is an icon', async () => {
  const withFile = (): ComposeSession => ({
    ...initial(),
    attachments: [{ attachmentId: 'f1', name: 'notes.pdf', size: 2048, forwarded: false }],
  });
  api.composeOpen.mockResolvedValueOnce(withFile());
  await render();
  expect(button('Remove')).toBeUndefined();
  const remove = named('Remove notes.pdf');
  expect(remove?.closest('.mail-composer__file')).not.toBeNull();
  expect(remove?.querySelector('.brief-icon')?.textContent).toBe('close');
  expect(remove?.title).toBe('');
  await act(async () => remove?.click());
  expect(api.composeRemoveAttachment).toHaveBeenCalledWith('c1', 1, 'f1');
});

// align-contact-page-with-mocks D6a: a Contact's reply box carries text into and out of a mail channel.
const renderWith = async (extra: Record<string, unknown>) =>
  act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'new', accountId: 'a1' },
        placement: 'inline',
        onClosed,
        autoFocus: false,
        ...extra,
      }),
    ),
  );
it('initialBody fills a new message’s body and saves it', async () => {
  api.composeOpen.mockImplementationOnce(async () => ({
    ...initial(),
    fields: { ...initial().fields, subject: '', markdown: '' },
  }));
  await renderWith({ initialBody: 'Carried line' });
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ markdown: 'Carried line' });
});
it('exchange saves the next body, keeps the Subject and returns the body it held', async () => {
  const carryRef: { current: { text(): string; exchange(next: string): Promise<string | null> } | null } = {
    current: null,
  };
  await renderWith({ carryRef });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(carryRef.current?.text()).toBe('Hello **world**');
  let taken: string | null = null;
  await act(async () => {
    taken = await carryRef.current!.exchange('');
  });
  expect(taken).toBe('Hello **world**');
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ subject: 'Hello', markdown: '' });
});
it('exchange returns null when the body cannot be saved', async () => {
  const carryRef: { current: { text(): string; exchange(next: string): Promise<string | null> } | null } = {
    current: null,
  };
  await renderWith({ carryRef });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  api.composeSave.mockRejectedValueOnce(new Error('email-compose-local-save-failed'));
  let taken: string | null = 'unset';
  await act(async () => {
    taken = await carryRef.current!.exchange('');
  });
  expect(taken).toBeNull();
});

// Value: protects=a box target with no session yet mounts its editor at once and opens nothing until the first edit
// (design D4); fails_when=composeOpen runs on mount or the editor waits for a session; why_new=task 9.1;
// seam=placement 'box'
it('box placement shows its editor at once and opens on the first edit', async () => {
  await renderBoxReply();
  expect(api.composeOpen).not.toHaveBeenCalled();
  expect(host.querySelector('.email-body-editor__content')?.getAttribute('contenteditable')).toBe('true');
  expect(button('Send')?.disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(api.composeOpen).not.toHaveBeenCalled();
});

// ---- Box placement, fix round 1 (improve-inbox-reply-composers task 9) ----

const renderBoxForward = (extra: Record<string, unknown> = {}) =>
  act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'forward', recordId: 'm3' },
        placement: 'box',
        seed: { to: '', cc: '', subject: 'Fwd: Budget', names: {} },
        account: { accountId: 'a1', address: 'me@example.com', provider: 'gmail' },
        onClosed,
        autoFocus: false,
        ...extra,
      }),
    ),
  );
const typeInput = async (name: string, value: string): Promise<void> =>
  typeIn(host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!, value);
const forwardSession = (): ComposeSession => ({
  ...initial(),
  kind: 'forward',
  target: { kind: 'forward', recordId: 'm3' },
  fields: { to: '', cc: '', bcc: '', subject: 'Fwd: Budget', markdown: '\n\n> Original' },
});

// Value: protects=a Forward's To typed before the deferred session opens is the draft's To (fix 1); fails_when=main's
// empty To replaces it; why_new=task 9 review; seam=a late composeOpen
it('Forward: a To typed before the session opens is saved', async () => {
  let release!: (session: ComposeSession) => void;
  api.composeOpen.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        release = resolve;
      }),
  );
  await renderBoxForward();
  // Before the session the fields show the holding account and the Forward subject.
  expect(host.querySelector('.mail-composer__from')?.textContent).toContain('me@example.com');
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe('Fwd: Budget');
  await addRecipient('to', 'ben@example.com');
  expect(api.composeOpen).toHaveBeenCalledOnce();
  await act(async () => release(forwardSession()));
  expect(chipsOf('to')).toEqual(['ben@example.com']);
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(api.composeSave.mock.calls[0]?.[2]).toMatchObject({
    to: 'ben@example.com',
    subject: 'Fwd: Budget',
    markdown: '\n\n> Original',
  });
});

// Value: the same rule when the box changes target while the session opens (fix 1, unmount branch).
it('Forward: a To typed before an unmount during the open is saved', async () => {
  let release!: (session: ComposeSession) => void;
  api.composeOpen.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        release = resolve;
      }),
  );
  await renderBoxForward();
  await addRecipient('to', 'ben@example.com');
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => release(forwardSession()));
  expect(api.composeSave.mock.calls[0]?.[2]).toMatchObject({ to: 'ben@example.com', subject: 'Fwd: Budget' });
});

// Value: protects=declining the grant on a box's first edit keeps the typed text and the composer (fix 3), and the
// grant is the user's own action (fix 8); fails_when=Cancel ends the composer; why_new=task 9 review; seam=grant dialog
it('a declined grant on a box keeps its text and composer; Enable sending retries once', async () => {
  api.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
  await renderBoxForward();
  await addRecipient('to', 'ben@example.com');
  const dialogButton = (name: string) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
  expect(dialogButton('Enable sending')).toBeDefined();
  // Asked by the user's own edit: Enable sending takes focus.
  expect(document.activeElement).toBe(dialogButton('Enable sending'));
  await act(async () => dialogButton('Cancel')!.click());
  expect(onClosed).not.toHaveBeenCalled();
  expect(chipsOf('to')).toEqual(['ben@example.com']);
  // The next edit asks again; this time the grant is given, and an edit during the retry opens nothing more.
  api.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
  await addRecipient('to', 'cy@example.com');
  expect(api.composeOpen).toHaveBeenCalledTimes(2);
  let release!: (session: ComposeSession) => void;
  api.composeOpen.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        release = resolve;
      }),
  );
  await act(async () => dialogButton('Enable sending')!.click());
  expect(api.composeOpen).toHaveBeenCalledTimes(3);
  await addRecipient('to', 'dee@example.com');
  expect(api.composeOpen).toHaveBeenCalledTimes(3);
  await act(async () => release(forwardSession()));
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({
    to: 'ben@example.com, cy@example.com, dee@example.com',
  });
});

// Value: protects=text typed in a box whose session turns out to be held by another composer is kept, with a notice,
// never dropped (fix 4); fails_when=the box yields and its text goes; why_new=task 9 review; seam=composeRegistry
it('a box whose opened session another composer holds keeps its typed text with a notice', async () => {
  const holder = { focus: vi.fn(), composeId: () => 'c1', close: async () => 'closed' as const, abandon: () => {} };
  const release = claimComposer('draft-elsewhere', holder);
  const onYielded = vi.fn();
  await renderBoxForward({ onYielded });
  await addRecipient('to', 'ben@example.com');
  expect(api.composeOpen).toHaveBeenCalledOnce();
  expect(onYielded).not.toHaveBeenCalled();
  expect(host.textContent).toContain('This reply is open in another composer');
  expect(chipsOf('to')).toEqual(['ben@example.com']);
  expect(holder.focus).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(api.composeSave).not.toHaveBeenCalled();
  if (release) release();
});

// ---- Final review fixes (improve-inbox-reply-composers) ----

// Value: protects=text typed in a box that never opened a session is never lost silently (final review item 1): the
// leave guard reports it unsaved, and an unmount hands it to the box; fails_when=close() answers closed, or the unmount
// drops the text; why_new=final review item 1; seam=composeRegistry handle and onUnsavedText
it('a box with typed text and no session reports unsaved and hands its text over on unmount', async () => {
  api.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
  const onUnsavedText = vi.fn();
  await renderBoxForward({ onUnsavedText });
  await addRecipient('to', 'ben@example.com');
  const dialogButton = (name: string) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
  await act(async () => dialogButton('Cancel')!.click());
  const handle = openComposers()[0]!;
  let result = '';
  await act(async () => {
    result = await handle.close();
  });
  expect(result).toBe('unsaved');
  act(() => root.unmount());
  root = createRoot(host);
  expect(onUnsavedText).toHaveBeenCalledOnce();
  expect(onUnsavedText).toHaveBeenCalledWith({ markdown: '', changed: { to: 'ben@example.com' } });
});

// Value: the same rule when the open fails after the box changed target (final review item 1, late failure).
it('a box whose open fails after it unmounted hands its text over', async () => {
  let fail!: (error: Error) => void;
  api.composeOpen.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((_resolve, reject) => {
        fail = reject;
      }),
  );
  const onUnsavedText = vi.fn();
  await renderBoxForward({ onUnsavedText });
  await addRecipient('to', 'ben@example.com');
  act(() => root.unmount());
  root = createRoot(host);
  expect(onUnsavedText).not.toHaveBeenCalled();
  await act(async () => fail(new Error('compose-unavailable')));
  expect(onUnsavedText).toHaveBeenCalledWith({ markdown: '', changed: { to: 'ben@example.com' } });
});

// Value: protects=text handed back to a box shows again and waits for the next edit (no grant prompt or provider
// request from coming back); fails_when=the text is missing or composeOpen runs on mount; why_new=final review item 1;
// seam=boxText
it('a box shows text handed back to it and opens only at the next edit', async () => {
  await renderBoxForward({ boxText: { markdown: '', changed: { to: 'ben@example.com' }, opens: false } });
  expect(chipsOf('to')).toEqual(['ben@example.com']);
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(api.composeOpen).not.toHaveBeenCalled();
  expect(await openComposers()[0]!.close()).toBe('unsaved');
  api.composeOpen.mockResolvedValueOnce(forwardSession());
  await typeInput('subject', 'Fwd: Budget for Q4');
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({
    to: 'ben@example.com',
    subject: 'Fwd: Budget for Q4',
  });
});

// Value: protects=browsing a thread with a saved draft makes no provider request (inbox-conversations: "the box itself
// SHALL make no provider request"); fails_when=an unedited resumed box saves or flushes on unmount; why_new=final review
// item 5; seam=composeSave/composeFlush stubs
it('an unedited resumed box only closes its session on unmount', async () => {
  await act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'resume', composeId: 'c1' },
        placement: 'box',
        onClosed,
        autoFocus: false,
      }),
    ),
  );
  expect(api.composeOpen).toHaveBeenCalledOnce();
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(api.composeSave).not.toHaveBeenCalled();
  expect(api.composeFlush).not.toHaveBeenCalled();
  expect(api.composeClose).toHaveBeenCalledWith('c1');
});

// Value: protects=a box mounted on a target that already has a draft keeps text carried in from another target, above
// the draft's body (final review item 3); fails_when=the resumed draft's body replaces the carried text;
// why_new=final review item 3; seam=boxText on a resume target
it('a box carries text into a resumed draft, above its body', async () => {
  await act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'resume', composeId: 'c1' },
        placement: 'box',
        boxText: { markdown: 'Carried line', changed: {}, opens: true },
        onClosed,
        autoFocus: false,
      }),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ markdown: 'Carried line\n\nHello **world**' });
});

// ---- Recipient fields (edit-email-recipients task 4) ----

type Seed = { to: string; cc: string; subject: string; names: Record<string, string> } | null;
const replySeed = (over: Partial<NonNullable<Seed>> = {}): NonNullable<Seed> => ({
  to: 'ana@example.com',
  cc: '',
  subject: 'Re: Budget',
  names: { 'ana@example.com': 'Ana Ruiz' },
  ...over,
});
const boxReplyProps = (seed: Seed, extra: Record<string, unknown> = {}) => ({
  target: { kind: 'reply-all' as const, recordId: 'm3' },
  placement: 'box' as const,
  seed,
  account: { accountId: 'a1', address: 'me@example.com', provider: 'gmail' as const },
  onClosed,
  autoFocus: false,
  ...extra,
});
function renderBoxReply(seed: Seed = replySeed(), extra: Record<string, unknown> = {}) {
  return act(async () => root.render(React.createElement(MailComposer, boxReplyProps(seed, extra))));
}
const replySession = (fields: Partial<ComposeSession['fields']> = {}): ComposeSession => ({
  ...initial(),
  kind: 'reply-all',
  target: { kind: 'reply-all', recordId: 'm3' },
  fields: { to: 'ana@example.com', cc: '', bcc: '', subject: 'Re: Budget', markdown: '\n\n> Quote', ...fields },
});
const lateOpen = (): { release: (session: ComposeSession) => void } => {
  const handle = { release: (_session: ComposeSession) => {} };
  api.composeOpen.mockImplementationOnce(
    () =>
      new Promise<ComposeSession>((resolve) => {
        handle.release = resolve;
      }),
  );
  return handle;
};

// Value: protects=every mail composer edits To as chips and offers Cc and Bcc on demand (email-compose "Recipient
// fields edit addresses as chips with suggestions"); fails_when=a placement keeps the plain input, or Cc/Bcc show
// before they are asked for; why_new=edit-email-recipients 4.1; seam=placement
it.each([
  ['pane', { target: { kind: 'new', accountId: 'a1' } }],
  ['inline', { target: { kind: 'new', accountId: 'a1' } }],
  ['box', { target: { kind: 'resume', composeId: 'c1' } }],
] as const)('every placement renders RecipientField for To and Cc/Bcc on demand: %s', async (placement, extra) => {
  await act(async () =>
    root.render(React.createElement(MailComposer, { placement, onClosed, autoFocus: false, ...extra })),
  );
  expect(field('to')?.getAttribute('role')).toBe('combobox');
  expect(chipsOf('to')).toEqual(['you@example.com']);
  expect(host.querySelectorAll('.recipient-field')).toHaveLength(1);
  expect(field('cc')).toBeNull();
  expect(field('bcc')).toBeNull();
  expect(button('Cc and Bcc')).toBeUndefined();
  await act(async () => button('Cc')!.click());
  expect(field('cc')?.getAttribute('role')).toBe('combobox');
  expect(document.activeElement).toBe(field('cc'));
  expect(button('Cc')).toBeUndefined();
  expect(button('Bcc')).toBeDefined();
});

// Value: protects="Cc and Bcc rows": each control shows only its own row, with focus, and an emptied row stays;
// fails_when=Bcc also opens Cc, or the row hides when its last chip goes; why_new=edit-email-recipients D2;
// seam=placement 'pane'
it('Cc and Bcc open separately and stay open', async () => {
  await render();
  await act(async () => button('Bcc')!.click());
  expect(field('bcc')).not.toBeNull();
  expect(document.activeElement).toBe(field('bcc'));
  expect(field('cc')).toBeNull();
  expect(button('Cc')).toBeDefined();
  await addRecipient('bcc', 'x@y.example');
  expect(chipsOf('bcc')).toEqual(['x@y.example']);
  await act(async () => named('Remove x@y.example')!.click());
  expect(chipsOf('bcc')).toEqual([]);
  expect(field('bcc')).not.toBeNull();
  expect(button('Bcc')).toBeUndefined();
});

it('rows with addresses start open', async () => {
  api.composeOpen.mockResolvedValueOnce({ ...initial(), fields: { ...initial().fields, cc: 'c@x.example' } });
  await render();
  expect(chipsOf('cc')).toEqual(['c@x.example']);
  expect(field('bcc')).toBeNull();
  expect(button('Cc')).toBeUndefined();
  expect(button('Bcc')).toBeDefined();
  act(() => root.unmount());
  root = createRoot(host);
  api.composeOpen.mockResolvedValueOnce({ ...initial(), fields: { ...initial().fields, bcc: 'b@x.example' } });
  await render();
  expect(chipsOf('bcc')).toEqual(['b@x.example']);
  expect(field('cc')).toBeNull();
});

// Value: protects=the reply box shows its real From and To before any draft, with no one-line summary (inbox-
// conversations "The email reply box shows and edits its real recipients"); fails_when=the summary span comes back or
// To is not a chip field; why_new=edit-email-recipients D3; seam=seed
it('the box shows From and To chips before the session', async () => {
  await renderBoxReply(replySeed({ cc: 'cara@example.com' }));
  expect(api.composeOpen).not.toHaveBeenCalled();
  expect(host.querySelector('.mail-composer__summary')).toBeNull();
  expect(host.querySelector('.mail-composer__from')?.textContent).toContain('me@example.com');
  expect(chipsOf('to')).toEqual(['Ana Ruiz']);
  expect(chipsOf('cc')).toEqual(['cara@example.com']);
  expect(field('bcc')).toBeNull();
  expect(field('to')?.readOnly).toBe(false);
  // Reply keeps its subject behind Edit subject.
  expect(host.querySelector('input[name="subject"]')).toBeNull();
  expect(button('Edit subject')).toBeDefined();
});

// Value: protects=review focus 1: a chip removed before the session opens stays removed when composeOpen answers late
// with the computed To; fails_when=main's To brings Ben back; why_new=edit-email-recipients 4.1; seam=a late composeOpen
it('a removal before the session stays removed', async () => {
  const open = lateOpen();
  await renderBoxReply(replySeed({ to: 'ana@example.com, ben@example.com' }));
  expect(named('Remove Ana Ruiz (ana@example.com)')).not.toBeNull();
  await act(async () => named('Remove ben@example.com')!.click());
  expect(api.composeOpen).toHaveBeenCalledOnce();
  expect(chipsOf('to')).toEqual(['Ana Ruiz']);
  await act(async () => open.release(replySession({ to: 'ana@example.com, ben@example.com' })));
  expect(chipsOf('to')).toEqual(['Ana Ruiz']);
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ to: 'ana@example.com', markdown: '\n\n> Quote' });
});

// Value: protects=no early edit can drop computed recipients while the preview is pending (D4); fails_when=To or Cc
// accept edits before the preview answers; why_new=edit-email-recipients 4.1; seam=seed null
it('To and Cc are read-only until the preview answers', async () => {
  await renderBoxReply(null);
  expect(field('to')?.readOnly).toBe(true);
  expect(field('to')?.closest('.recipient-field')?.getAttribute('aria-busy')).toBe('true');
  expect(chipsOf('to')).toEqual([]);
  await act(async () => button('Cc')!.click());
  expect(field('cc')?.readOnly).toBe(true);
  await renderBoxReply(replySeed({ cc: 'cara@example.com' }));
  expect(field('to')?.readOnly).toBe(false);
  expect(field('to')?.closest('.recipient-field')?.hasAttribute('aria-busy')).toBe(false);
  expect(chipsOf('to')).toEqual(['Ana Ruiz']);
  expect(chipsOf('cc')).toEqual(['cara@example.com']);
  expect(api.composeOpen).not.toHaveBeenCalled();
});

// Value: protects="Chip names": names come from the preview and chosen suggestions, and computed recipients stay bare
// addresses in the draft; fails_when=the draft's To gains "Ana Ruiz <…>", or a chosen name is lost after the session
// opens; why_new=edit-email-recipients D4 "Chip names"; seam=emailRecipientSuggestions stub
it('chip names come from the preview and suggestions while the draft text keeps bare addresses', async () => {
  const emailRecipientSuggestions = vi.fn(async () => [
    { address: 'ben@example.com', name: 'Ben Ode', contactId: 'k2', kind: 'person' as const },
  ]);
  setBriefForTests({ ...api, emailRecipientSuggestions, onComposeStatus: () => () => {} });
  api.composeOpen.mockResolvedValueOnce(replySession());
  await renderBoxReply();
  expect(chipsOf('to')).toEqual(['Ana Ruiz']);
  await act(async () => button('Cc')!.click());
  await typeIn(field('cc')!, 'be');
  await act(async () => vi.advanceTimersByTimeAsync(120));
  await press(field('cc')!, 'ArrowDown');
  await press(field('cc')!, 'Enter');
  expect(chipsOf('cc')).toEqual(['Ben Ode']);
  expect(api.composeOpen).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(chipsOf('to')).toEqual(['Ana Ruiz']);
  expect(chipsOf('cc')).toEqual(['Ben Ode']);
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({
    to: 'ana@example.com',
    cc: 'Ben Ode <ben@example.com>',
  });
});

// Value: protects=the reply subject is reachable and a changed subject keeps its row (D3); fails_when=Reply has no way
// to see the subject, or the row hides after a change; why_new=edit-email-recipients D3; seam=placement 'box'
it('Edit subject shows the subject for replies', async () => {
  await renderBoxReply();
  await act(async () => button('Edit subject')!.click());
  const subject = host.querySelector<HTMLInputElement>('input[name="subject"]')!;
  expect(subject.value).toBe('Re: Budget');
  expect(document.activeElement).toBe(subject);
  expect(button('Edit subject')).toBeUndefined();
  await typeInput('subject', 'Re: Budget for Q4');
  expect(api.composeOpen).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(2_500));
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe('Re: Budget for Q4');
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ subject: 'Re: Budget for Q4' });
});

// Value: protects=ruling 5: Send takes text still in a recipient input, by button or Cmd+Enter in that input;
// fails_when=Send stays off with only pending text, or sends without it; why_new=edit-email-recipients task 4 ruling 5;
// seam=composeSave/composeSend stubs
it('Send commits a pending recipient first', async () => {
  api.composeOpen.mockResolvedValueOnce({ ...initial(), fields: { ...initial().fields, to: '' } });
  await render();
  expect(button('Send')?.disabled).toBe(true);
  await typeIn(field('to')!, 'cy@example.com');
  expect(button('Send')?.disabled).toBe(false);
  await act(async () => button('Send')!.click());
  expect(chipsOf('to')).toEqual(['cy@example.com']);
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ to: 'cy@example.com' });
  expect(api.composeSend).toHaveBeenCalledOnce();
});

it('Cmd+Enter in a recipient input commits the chip and sends', async () => {
  await render();
  await typeIn(field('to')!, 'cy@example.com');
  await press(field('to')!, 'Enter', { metaKey: true });
  expect(chipsOf('to')).toEqual(['you@example.com', 'cy@example.com']);
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ to: 'you@example.com, cy@example.com' });
  expect(api.composeSend).toHaveBeenCalledOnce();
});

// ---- Final review fixes (edit-email-recipients) ----

// Value: protects=text still in a recipient input is part of the draft on every close, not only on Send (final review
// 1); fails_when=Escape, Close or the leave guard's close drops the typed address; why_new=final review 1;
// seam=commitRef, composeSave stub
it('Escape in a pane composer saves the pending To', async () => {
  await render();
  await typeIn(field('to')!, 'cy@example.com');
  await press(field('to')!, 'Escape');
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ to: 'you@example.com, cy@example.com' });
  expect(api.composeClose).toHaveBeenCalledOnce();
  expect(onClosed).toHaveBeenCalledOnce();
});

// Value: the same rule through the composer handle the leave guard (ComposeGuard) and quit use (final review 1).
it('the composer handle close saves the pending To', async () => {
  await render();
  await typeIn(field('to')!, 'cy@example.com');
  const handle = openComposers().find((composer) => composer.composeId() === 'c1')!;
  let result = '';
  await act(async () => {
    result = await handle.close();
  });
  expect(result).toBe('closed');
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ to: 'you@example.com, cy@example.com' });
  expect(chipsOf('to')).toEqual(['you@example.com', 'cy@example.com']);
});

// Value: the box's Escape saves and stays; it also takes the pending To first (final review 1, box branch).
it('Escape in the box saves the pending To and keeps the box', async () => {
  await act(async () =>
    root.render(
      React.createElement(MailComposer, {
        target: { kind: 'resume', composeId: 'c1' },
        placement: 'box',
        onClosed,
        autoFocus: false,
      }),
    ),
  );
  await typeIn(field('to')!, 'cy@example.com');
  await press(field('to')!, 'Escape');
  expect(chipsOf('to')).toEqual(['you@example.com', 'cy@example.com']);
  expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ to: 'you@example.com, cy@example.com' });
  expect(api.composeFlush).toHaveBeenCalledOnce();
  expect(api.composeClose).not.toHaveBeenCalled();
  expect(onClosed).not.toHaveBeenCalled();
});

// Value: protects=no early edit replaces the subject the preview computes (final review 7, like To and Cc in D4);
// fails_when=the Subject accepts typing while the preview is pending; why_new=final review 7; seam=seed null
it('Subject is read-only until the preview answers', async () => {
  await renderBoxForward({ seed: null });
  const subject = () => host.querySelector<HTMLInputElement>('input[name="subject"]')!;
  expect(subject().readOnly).toBe(true);
  expect(subject().getAttribute('aria-busy')).toBe('true');
  await renderBoxForward();
  expect(subject().readOnly).toBe(false);
  expect(subject().hasAttribute('aria-busy')).toBe(false);
  expect(subject().value).toBe('Fwd: Budget');
  expect(api.composeOpen).not.toHaveBeenCalled();
});

it('reports actual save, Undo and unknown state to a mounted collapsed host', async () => {
  const presentation = vi.fn();
  await renderWith({ onPresentationChange: presentation });
  expect(presentation.mock.calls.at(-1)?.[0].statusText).toBe('Saved to Gmail');
  await typeIn(host.querySelector<HTMLInputElement>('input[name="subject"]')!, 'Changed subject');
  expect(presentation.mock.calls.at(-1)?.[0].statusText).toContain('Unsaved');
  await act(async () => {
    for (const listener of statuses)
      listener({ ...initial().status, state: 'undo', sendsAt: Date.now() + 5000, attemptId: 'attempt' });
  });
  expect(presentation.mock.calls.at(-1)?.[0].statusText).toContain('Undo');
  await act(async () => {
    for (const listener of statuses) listener({ ...initial().status, state: 'unknown', operation: 'send' });
  });
  expect(presentation.mock.calls.at(-1)?.[0].blockingError).toContain('Outcome unknown');
  expect(api.composeSend).not.toHaveBeenCalled();
});
