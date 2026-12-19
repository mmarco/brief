// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { WhatsappBatch, WhatsappOperation } from '../../../../shared/web/whatsappSend';
import { useConversationSends, type ConversationSend } from '../../lib/useConversationSends';
import { setBriefForTests } from '../../lib/brief.js';
import { SentMessageState, SentMessageStateList, type SentMessageStateProps } from './SentMessageState';

let host: HTMLDivElement;
let root: Root;
const actions = {
  onCheck: vi.fn(),
  onRetry: vi.fn(),
  onSendAgain: vi.fn(),
  onSendRemaining: vi.fn(),
  onCancelRemaining: vi.fn(),
  onDismiss: vi.fn(),
};
const send = (extra: Partial<ConversationSend> = {}): ConversationSend => ({
  partId: 'part',
  source: 'whatsapp',
  dispatchedAt: 1,
  nativeMessageId: null,
  state: 'sent',
  service: null,
  batchId: 'batch',
  revision: 2,
  accountId: 'account',
  draftId: 'draft',
  kind: 'text',
  text: null,
  filename: null,
  errorCode: null,
  superseded: false,
  remaining: 'none',
  batchUnsent: false,
  syncPending: false,
  blocksDraft: false,
  ...extra,
});
async function render(
  value: ConversationSend,
  props: Omit<Partial<SentMessageStateProps>, 'send'> = actions,
): Promise<void> {
  await act(async () => root.render(createElement(SentMessageState, { send: value, ...props })));
}
const buttons = (): string[] => [...host.querySelectorAll('button')].map((button) => button.textContent ?? '');
const button = (text: string): HTMLButtonElement =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  for (const action of Object.values(actions)) action.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setBriefForTests(null);
  vi.unstubAllGlobals();
});

it('Not confirmed by WhatsApp shows Check and Send again', async () => {
  await render(send({ state: 'uncertain', errorCode: 'offline' }));
  expect(host.textContent).toContain('Not confirmed by WhatsApp');
  // Review S12: a code never reaches the page.
  expect(host.textContent).not.toContain('offline');
  expect(buttons()).toEqual(['Check', 'Send again…', 'Dismiss']);
  expect(button('Check').getAttribute('aria-label')).toBe('Check delivery');
  await act(async () => button('Check').click());
  expect(actions.onCheck).toHaveBeenCalledTimes(1);
  expect(actions.onSendAgain).not.toHaveBeenCalled();
});

it('Send again opens the duplicate-risk confirmation', async () => {
  await render(send({ state: 'uncertain' }));
  const trigger = button('Send again…');
  await act(async () => trigger.click());
  expect(actions.onSendAgain).not.toHaveBeenCalled();
  const dialog = host.querySelector('[role="alertdialog"]')!;
  // An inline region that does not trap focus is not modal (review M10).
  expect(dialog.getAttribute('aria-modal')).toBeNull();
  expect(dialog.textContent).toContain('Sending again could create a duplicate.');
  expect(document.activeElement?.textContent).toBe('Send again despite duplicate risk');
  // Escape closes it without sending and returns focus to the trigger.
  await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(actions.onSendAgain).not.toHaveBeenCalled();
  await act(async () => trigger.click());
  await act(async () => button('Keep checking').click());
  expect(actions.onSendAgain).not.toHaveBeenCalled();
  await act(async () => trigger.click());
  await act(async () => button('Send again despite duplicate risk').click());
  expect(actions.onSendAgain).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
});

it('Not sent shows Retry', async () => {
  await render(send({ state: 'not-sent', errorCode: 'whatsapp-send-preflight-failed' }));
  expect(host.textContent).toContain('Not sent');
  expect(buttons()).toEqual(['Retry', 'Dismiss']);
  await act(async () => button('Retry').click());
  expect(actions.onRetry).toHaveBeenCalledTimes(1);
});

it('interrupted batch shows Send remaining and Cancel remaining', async () => {
  await render(send({ state: 'sent', remaining: 'ready' }));
  expect(buttons()).toEqual(['Send remaining', 'Cancel remaining']);
  await act(async () => button('Send remaining').click());
  expect(actions.onSendRemaining).toHaveBeenCalledTimes(1);
  await act(async () => button('Cancel remaining').click());
  expect(actions.onCancelRemaining).toHaveBeenCalledTimes(1);
});

it('waiting parts of a batch that never left Brief can be resumed or cancelled', async () => {
  await render(send({ state: 'waiting', remaining: 'ready' }));
  expect(host.textContent).toContain('Not sent yet');
  expect(buttons()).toEqual(['Send remaining', 'Cancel remaining']);
});

it('WhatsApp Send remaining waits for a check of the uncertain part', async () => {
  await render(send({ state: 'uncertain', remaining: 'after-check' }));
  expect(button('Send remaining').disabled).toBe(true);
  expect(button('Cancel remaining').disabled).toBe(false);
  expect(host.textContent).toContain('Send remaining waits until the earlier parts are sent.');
});

it('iMessage state names SMS', async () => {
  await render(send({ source: 'imessage', service: 'SMS', state: 'sent' }));
  expect(host.textContent).toContain('Sent · SMS');
  await render(send({ source: 'imessage', service: null, state: 'sent' }));
  expect(host.textContent).toContain('Sent · Unknown');
});

it('Sent never claims delivery or reading', async () => {
  await render(send({ state: 'sent' }));
  expect(host.textContent).toBe('Sent');
  expect(buttons()).toEqual([]);
});

it('a superseded part keeps its state and offers only Dismiss', async () => {
  await render(send({ state: 'uncertain', superseded: true }));
  expect(host.textContent).toContain('Not confirmed by WhatsApp');
  expect(buttons()).toEqual(['Dismiss']);
});

it('an action that is not wired shows no button', async () => {
  await render(send({ state: 'uncertain' }), { onCheck: actions.onCheck });
  expect(buttons()).toEqual(['Check']);
});

it('busy disables every action', async () => {
  await act(async () =>
    root.render(createElement(SentMessageState, { send: send({ state: 'not-sent' }), busy: true, ...actions })),
  );
  expect([...host.querySelectorAll('button')].every((item) => item.disabled)).toBe(true);
});

it('Slack keeps Check delivery, Send again and Sync sent message', async () => {
  const prepareSendAgain = vi.fn(async () => ({ body: 'Hello', version: 3 }));
  await render(send({ source: 'slack', state: 'uncertain' }), { ...actions, prepareSendAgain });
  expect(host.textContent).toContain('Not confirmed by Slack');
  expect(buttons()).toEqual(['Check', 'Send again…', 'Dismiss']);
  await render(send({ source: 'slack', state: 'sent', syncPending: true }));
  expect(buttons()).toEqual(['Sync sent message']);
  await act(async () => button('Sync sent message').click());
  expect(actions.onCheck).toHaveBeenCalledTimes(1);
  expect(actions.onSendAgain).not.toHaveBeenCalled();
});

it('Slack offers Cancel before send until the post leaves Brief', async () => {
  await render(send({ source: 'slack', state: 'waiting' }));
  expect(buttons()).toEqual(['Cancel before send']);
  await act(async () => button('Cancel before send').click());
  expect(actions.onCancelRemaining).toHaveBeenCalledTimes(1);
  await render(send({ source: 'slack', state: 'not-sent', errorCode: 'not_in_channel' }));
  // Review S12: a Slack code reads as plain words, never as the code.
  expect(host.textContent).toContain('Not sent · Something went wrong');
  expect(host.textContent).not.toMatch(/not.in.channel/);
  expect(buttons()).toEqual(['Retry', 'Dismiss']);
});

const denialCopy = (app: string): string =>
  `Messages didn't allow Brief to send. Allow ${app} under System Settings › Privacy & Security › Automation › Messages, then choose Send remaining.`;
const AUTOMATION_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation';
const denied = send({
  source: 'imessage',
  service: 'iMessage',
  state: 'not-sent',
  errorCode: 'imessage-automation-denied',
  remaining: 'ready',
  batchUnsent: true,
});

it('automation denial shows the recovery and no Retry', async () => {
  const openExternal = vi.fn().mockResolvedValue(undefined);
  setBriefForTests({ openExternal });
  await render(denied);
  expect(host.textContent).toContain(denialCopy('Brief'));
  // Send remaining is the recovery: Dismiss waits until the batch has no remaining work (review Important 1).
  expect(buttons()).toEqual(['Open System Settings', 'Send remaining', 'Cancel remaining']);
  await act(async () => button('Open System Settings').click());
  expect(openExternal).toHaveBeenCalledWith(AUTOMATION_SETTINGS);
  expect(actions.onRetry).not.toHaveBeenCalled();
});

it('denial copy names the running app from its bundle path', async () => {
  const getAppBundlePath = vi.fn().mockResolvedValue('/Users/me/Library/Application Support/Brief-Dev/Brief-Dev.app');
  setBriefForTests({ openExternal: vi.fn(), getAppBundlePath });
  await render(denied);
  await act(async () => Promise.resolve());
  expect(getAppBundlePath).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain(denialCopy('Brief-Dev'));
});

it('a failed System Settings open is reported', async () => {
  const openExternal = vi.fn().mockRejectedValue(new Error('open failed'));
  setBriefForTests({ openExternal, getAppBundlePath: vi.fn().mockResolvedValue('/Applications/Brief.app') });
  await render(denied);
  expect(host.querySelector('[role="status"]')).toBeNull();
  await act(async () => button('Open System Settings').click());
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    'Could not open System Settings. Open it from the Apple menu.',
  );
});

it('iMessage failures use plain words', async () => {
  await render(
    send({ source: 'imessage', service: 'iMessage', state: 'uncertain', errorCode: 'private-helper-detail' }),
  );
  expect(host.textContent).toContain('Not confirmed by Messages');
  expect(host.textContent).toContain('Check Messages before trying again.');
  expect(host.textContent).not.toContain('private-helper-detail');
});

it('Slack Send again shows the exact text it will send and sends that revision', async () => {
  // The draft was edited after the uncertain send: Send again sends the saved draft, so the user sees that text.
  const prepareSendAgain = vi.fn(async () => ({ body: 'Edited text', version: 4 }));
  await render(send({ source: 'slack', state: 'uncertain' }), { ...actions, prepareSendAgain, draftVersion: 4 });
  await act(async () => button('Send again…').click());
  expect(prepareSendAgain).toHaveBeenCalledTimes(1);
  const dialog = host.querySelector('[role="alertdialog"]')!;
  expect(dialog.querySelector('pre')?.textContent).toBe('Edited text');
  expect(actions.onSendAgain).not.toHaveBeenCalled();
  await act(async () => button('Send again despite duplicate risk').click());
  expect(actions.onSendAgain).toHaveBeenCalledWith({ body: 'Edited text', version: 4 });
});

it('Slack Send again closes when the draft changes before the user confirms', async () => {
  const prepareSendAgain = vi.fn(async () => ({ body: 'First text', version: 4 }));
  const value = send({ source: 'slack', state: 'uncertain' });
  await render(value, { ...actions, prepareSendAgain, draftVersion: 4 });
  await act(async () => button('Send again…').click());
  expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
  await render(value, { ...actions, prepareSendAgain, draftVersion: 5 });
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(host.textContent).toContain('The draft changed. Review the current text before sending again.');
  expect(actions.onSendAgain).not.toHaveBeenCalled();
});

it('Slack shows no Send again when it cannot show the text first', async () => {
  await render(send({ source: 'slack', state: 'uncertain' }));
  expect(buttons()).toEqual(['Check', 'Dismiss']);
  const prepareSendAgain = vi.fn(async () => null);
  await render(send({ source: 'slack', state: 'uncertain' }), { ...actions, prepareSendAgain });
  await act(async () => button('Send again…').click());
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(host.textContent).toContain('Save the draft in this conversation before sending again.');
});

it('the confirmation closes when the part is no longer uncertain', async () => {
  await render(send({ state: 'uncertain' }));
  await act(async () => button('Send again…').click());
  await render(send({ state: 'sent' }));
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(buttons()).not.toContain('Send again despite duplicate risk');
});

it('a superseded part still shows the Send remaining of its batch', async () => {
  await render(send({ state: 'uncertain', superseded: true, remaining: 'ready', batchUnsent: true }));
  expect(buttons()).toEqual(['Send remaining', 'Cancel remaining']);
});

it('a part whose batch still has unsent parts offers no Dismiss, so Send remaining and Cancel remaining stay', async () => {
  await render(send({ state: 'uncertain', remaining: 'after-check', batchUnsent: true }));
  expect(buttons()).toEqual(['Check', 'Send again…', 'Send remaining', 'Cancel remaining']);
  // Another part of that batch waits too: the controls sit under the last part, never behind a Dismiss.
  await render(send({ state: 'not-sent', batchUnsent: true }));
  expect(buttons()).toEqual(['Retry']);
});

it('a part that blocks its live draft offers no Dismiss, so its Check, Send again or Retry stay reachable', async () => {
  await render(send({ state: 'uncertain', blocksDraft: true }));
  expect(buttons()).toEqual(['Check', 'Send again…']);
  await render(send({ state: 'not-sent', blocksDraft: true }));
  expect(buttons()).toEqual(['Retry']);
});

it('shows partial native group membership and keeps a user-selected group separate from Sent proof', async () => {
  await render(
    send({
      kind: 'create-group',
      state: 'sent',
      nativeMessageId: '456@g.us',
      group: {
        result: {
          groupJid: '456@g.us',
          members: [
            { jid: '1@s.whatsapp.net', state: 'added', code: null },
            { jid: '2@s.whatsapp.net', state: 'failed', code: 'not-added' },
          ],
        },
        userSelectedGroupJid: null,
      },
    }),
  );
  expect(host.textContent).toContain('Create group · Sent');
  const members = host.querySelector('[aria-label="Group membership result"]')!;
  expect(members.textContent).toContain('1@s.whatsapp.net · Added');
  // Review S12: a code that is not in the table reads as the general text, never as the code.
  expect(members.textContent).toContain('2@s.whatsapp.net · Not added: something went wrong');
  expect(host.textContent).not.toContain('not-added');
  await render(
    send({
      kind: 'create-group',
      state: 'uncertain',
      group: { result: null, userSelectedGroupJid: '789@g.us' },
    }),
  );
  expect(host.textContent).toContain('User-selected group: 789@g.us. Creation delivery remains uncertain.');
  expect(host.textContent).not.toContain('Create group · Sent');
  expect(host.querySelector('select[aria-label="Existing WhatsApp group"]')).toBeNull();
});

it('resolves an uncertain group creation only from a selected held account group', async () => {
  const catalog = vi.fn(async () => ({
    items: [
      {
        source: 'whatsapp',
        accountId: 'account',
        nativeConversationId: '789@g.us',
        kind: 'group',
        label: 'Family',
        unavailable: false,
        enabled: true,
      },
    ],
    nextCursor: null,
  }));
  setBriefForTests({ chatConversations: catalog });
  const onResolveGroup = vi.fn();
  await render(
    send({ kind: 'create-group', state: 'uncertain', group: { result: null, userSelectedGroupJid: null } }),
    {
      ...actions,
      onResolveGroup,
    },
  );
  expect(catalog).toHaveBeenCalledWith(
    expect.objectContaining({ scope: { sources: ['whatsapp'], accountIds: ['account'] }, kinds: ['group'] }),
  );
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Existing WhatsApp group"]')!;
  await act(async () => {
    select.value = '789@g.us';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => button('Use selected group').click());
  expect(onResolveGroup).toHaveBeenCalledWith('789@g.us');
  expect(actions.onSendRemaining).not.toHaveBeenCalled();
  expect(actions.onSendAgain).not.toHaveBeenCalled();
});

it('Dismiss is a Ghost button only on Not sent and Not confirmed parts', async () => {
  await render(send({ state: 'uncertain' }));
  expect(button('Dismiss').className).toContain('brief-ui-button--ghost');
  await act(async () => button('Dismiss').click());
  expect(actions.onDismiss).toHaveBeenCalledTimes(1);
  for (const state of ['sending', 'sent', 'waiting'] as const) {
    await render(send({ state }));
    expect(buttons()).not.toContain('Dismiss');
  }
});

it('Dismiss hides a Not confirmed part and it stays hidden after reload', async () => {
  const JID = 'peer@s.whatsapp.net';
  const part = (id: string, partIndex: number, state: WhatsappOperation['state']): WhatsappOperation => ({
    id,
    batchId: 'batch',
    partIndex,
    kind: 'text',
    requestDigest: 'a'.repeat(64),
    state,
    nativeMessageId: state === 'sent' ? `native-${id}` : null,
    errorCode: null,
    synchronizationPending: false,
  });
  const batch: WhatsappBatch = {
    id: 'batch',
    draftId: 'draft',
    revision: 2,
    accountId: 'wa',
    targetJid: JID,
    createdAt: 1,
    operations: [part('kept', 0, 'sent'), part('gone', 1, 'uncertain')],
  };
  // Main's dismissal store: it outlives the window, as the profile does.
  const stored = new Set<string>();
  const dismissChatSend = vi.fn(async (input: { source: string; operationId: string }) => {
    stored.add(`${input.source}:${input.operationId}`);
  });
  const dismissedChatSends = vi.fn(async (input: { source: string; operationIds: string[] }) =>
    input.operationIds
      .filter((id) => stored.has(`${input.source}:${id}`))
      .map((operationId) => ({ operationId, reason: 'user' })),
  );
  const whatsappSendAction = vi.fn();
  setBriefForTests({
    whatsappBatches: vi.fn(async () => ({ rows: [batch], nextCursor: null })),
    whatsappSendAction,
    onWhatsappSendChanged: () => () => {},
    onImessageSendChanged: () => () => {},
    onSlackSendChanged: () => () => {},
    dismissChatSend,
    dismissedChatSends,
    // The draft is gone, so the part blocks nothing and Dismiss shows.
    chatDraft: vi.fn(async () => null),
  });
  function Conversation(): ReturnType<typeof SentMessageStateList> {
    const sends = useConversationSends({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    return createElement(SentMessageStateList, { sends, source: 'whatsapp', accountId: 'wa' });
  }
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await act(async () => Promise.resolve());
  };
  await act(async () => root.render(createElement(Conversation)));
  await settle();
  expect(host.textContent).toContain('Text · Sent');
  expect(host.textContent).toContain('Text · Not confirmed by WhatsApp');
  await act(async () => button('Dismiss').click());
  await settle();
  expect(dismissChatSend).toHaveBeenCalledWith({ source: 'whatsapp', operationId: 'gone' });
  expect(host.textContent).toContain('Text · Sent');
  expect(host.textContent).not.toContain('Not confirmed');
  // Dismiss sends, checks and cancels nothing.
  expect(whatsappSendAction).not.toHaveBeenCalled();
  // A reload reads the send store and the dismissals again: the part stays hidden.
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(createElement(Conversation)));
  await settle();
  expect(host.textContent).toContain('Text · Sent');
  expect(host.textContent).not.toContain('Not confirmed');
});

it('an unconfirmed text with its file not yet sent keeps Send remaining and Cancel remaining and offers no Dismiss', async () => {
  const JID = 'peer@s.whatsapp.net';
  const part = (id: string, partIndex: number, state: WhatsappOperation['state']): WhatsappOperation => ({
    id,
    batchId: 'batch',
    partIndex,
    kind: partIndex === 0 ? 'text' : 'file',
    requestDigest: 'a'.repeat(64),
    state,
    nativeMessageId: null,
    errorCode: null,
    synchronizationPending: false,
  });
  setBriefForTests({
    whatsappBatches: vi.fn(async () => ({
      rows: [
        {
          id: 'batch',
          draftId: 'draft',
          revision: 2,
          accountId: 'wa',
          targetJid: JID,
          createdAt: 1,
          operations: [part('text', 0, 'uncertain'), part('file', 1, 'waiting')],
        } satisfies WhatsappBatch,
      ],
      nextCursor: null,
    })),
    onWhatsappSendChanged: () => () => {},
    onImessageSendChanged: () => () => {},
    onSlackSendChanged: () => () => {},
    dismissedChatSends: vi.fn(async () => []),
  });
  function Conversation(): ReturnType<typeof SentMessageStateList> {
    const sends = useConversationSends({ source: 'whatsapp', accountId: 'wa', nativeConversationId: JID });
    return createElement(SentMessageStateList, { sends, source: 'whatsapp', accountId: 'wa' });
  }
  await act(async () => root.render(createElement(Conversation)));
  for (let i = 0; i < 6; i++) await act(async () => Promise.resolve());
  expect(host.textContent).toContain('Text · Not confirmed by WhatsApp');
  expect(buttons()).toEqual(['Check', 'Send again…', 'Send remaining', 'Cancel remaining']);
});

it('a list names each part kind', async () => {
  await act(async () =>
    root.render(createElement(SentMessageState, { send: send({ kind: 'file', state: 'uncertain' }), labelled: true })),
  );
  expect(host.textContent).toContain('File · Not confirmed by WhatsApp');
});
