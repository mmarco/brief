// @vitest-environment jsdom
/**
 * The account block (clarify-source-connection-settings D3, SBA "Each account shows its connection and what Brief
 * holds"): the name, the Work / Personal / Both control under it, 1 connection status line with its 1 action, the
 * labelled actions and the app rows.
 */
import React, { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountBlock, type AccountBlockProps } from './AccountBlock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const NOW = Date.UTC(2026, 11, 9, 12);
function show(over: Partial<AccountBlockProps> = {}): AccountBlockProps {
  const props: AccountBlockProps = {
    title: 'alex@example.test',
    source: 'outlook-mail',
    testId: 'account-alex',
    now: NOW,
    connection: { state: 'connected', checkedAt: NOW - 120_000, action: null },
    onConnectionAction: vi.fn(),
    kind: { label: 'What alex@example.test is for', value: 'work', onChange: vi.fn() },
    contentTo: '/content?scopeBrand=microsoft&scopeAccount=alex',
    onDisconnect: vi.fn(),
    apps: [
      {
        source: 'outlook-mail',
        name: 'Outlook Mail',
        kind: 'on',
        label: '5,424 messages',
        detail: 'Back to Dec 9, 2025 · checked 2 min ago',
      },
    ],
    ...over,
  };
  act(() => root.render(React.createElement(MemoryRouter, null, React.createElement(AccountBlock, props))));
  return props;
}
const q = <T extends Element = HTMLElement>(id: string): T | null =>
  container.querySelector<T>(`[data-testid="${id}"]`);

// Value: protects=the account block keeps the connection status and the import state on 2 separate lines and puts
// each action where the spec says; fails_when=the status action leaves the status line, an app row joins the status
// line, an action loses its label, or the kind control moves away from the name; why_new=task 4.3; seam=none
describe('AccountBlock', () => {
  it('shows the status line and the app rows as separate elements', () => {
    show();
    const status = q('account-alex-status')!;
    const apps = q('account-alex-apps')!;
    expect(status.textContent).toBe('Connected');
    expect(q('account-alex-status-mark')!.dataset.status).toBe('on');
    expect(status.contains(apps)).toBe(false);
    expect(apps.contains(status)).toBe(false);
    const row = q('account-alex-app-outlook-mail')!;
    expect(apps.contains(row)).toBe(true);
    expect(q('account-alex-app-outlook-mail-status')!.textContent).toBe('5,424 messages');
    expect(q('account-alex-app-outlook-mail-detail')!.textContent).toBe('Back to Dec 9, 2025 · checked 2 min ago');
    // A connected account has no action on its status line.
    expect(q('account-alex-status-action')).toBeNull();
  });

  it('places account detail after the ruled header and service summary', () => {
    show({ detail: 'Personal Microsoft account' });
    const head = container.querySelector('.settings-account__head')!;
    const detail = container.querySelector('.settings-account__detail')!;
    expect(head.contains(detail)).toBe(false);
    expect(q('account-alex-apps')!.contains(detail)).toBe(true);
    expect(q('account-alex-app-outlook-mail')!.contains(detail)).toBe(true);
    expect(
      q('account-alex-app-outlook-mail-status')!.compareDocumentPosition(detail) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('puts the status action on the status line', () => {
    const props = show({ connection: { state: 'sign-in-needed', checkedAt: null, action: 'sign-in-again' } });
    const action = q<HTMLButtonElement>('account-alex-status-action')!;
    expect(q('account-alex-status')!.contains(action)).toBe(true);
    expect(action.textContent).toBe('Sign in again');
    expect(q('account-alex-status-mark')!.dataset.status).toBe('need');
    act(() => action.click());
    expect(props.onConnectionAction).toHaveBeenCalledWith('sign-in-again');

    show({ connection: { state: 'needs-update', checkedAt: null, action: 'check-again' } });
    expect(q('account-alex-status')!.textContent).toBe('Stopped. Brief needs an update.Check again');
    expect(q('account-alex-status-action')!.textContent).toBe('Check again');

    show({ connection: { state: 'needs-update', checkedAt: null, action: 'check-again' }, statusBusy: true });
    expect(q<HTMLButtonElement>('account-alex-status-action')!.disabled).toBe(true);
  });

  // Value: protects=the action that repairs the account stands out from View imported data and Disconnect…, as on
  // the Subframe page "Per source · Status and what is imported" (task 9.1); fails_when=the status action is Secondary
  // or leaves the compact size of the block's actions; why_new=task 9.1 visual review; seam=none
  it('makes the status action a compact Primary button', () => {
    show({ connection: { state: 'sign-in-needed', checkedAt: null, action: 'sign-in-again' } });
    const action = q('account-alex-status-action')!;
    expect(action.classList.contains('brief-ui-button--secondary')).toBe(false);
    expect(action.classList.contains('brief-ui-button--compact')).toBe(true);
    expect(q('account-alex-menu')).not.toBeNull();
  });

  it('puts account actions in a named menu', () => {
    const props = show();
    const trigger = q<HTMLButtonElement>('account-alex-menu')!;
    expect(trigger.getAttribute('aria-label')).toBe('Account actions for alex@example.test');
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    act(() => trigger.focus());
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const content = document.querySelector<HTMLAnchorElement>('[data-testid="account-alex-content"]')!;
    const disconnect = document.querySelector<HTMLElement>('[data-testid="account-alex-disconnect"]')!;
    expect(content.closest('[role="menu"]')).not.toBeNull();
    expect(disconnect.closest('[role="menu"]')).not.toBeNull();
    expect(content.textContent).toBe('View imported data');
    expect(content.getAttribute('href')).toBe('/content?scopeBrand=microsoft&scopeAccount=alex');
    expect(disconnect.textContent).toBe('Disconnect…');
    act(() => disconnect.click());
    expect(props.onDisconnect).toHaveBeenCalledOnce();
    expect(q('account-alex-status')!.contains(trigger)).toBe(false);
  });

  it('runs only the selected service action from a grouped account menu', () => {
    const disconnectMail = vi.fn();
    const deleteCalendar = vi.fn();
    show({
      apps: [
        { source: 'apple-mail', name: 'Mail', kind: 'on', label: '20 messages', detail: '' },
        { source: 'apple-calendar', name: 'Calendar', kind: 'off', label: '3 events', detail: '' },
      ],
      onDisconnect: undefined,
      menuActions: [
        { label: 'Disconnect Mail…', onSelect: disconnectMail, testId: 'disconnect-mail' },
        { label: 'Delete imported Calendar data', onSelect: deleteCalendar, testId: 'delete-calendar' },
      ],
    });
    const trigger = q<HTMLButtonElement>('account-alex-menu')!;
    act(() => trigger.focus());
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const disconnect = document.querySelector<HTMLElement>('[data-testid="disconnect-mail"]')!;
    const remove = document.querySelector<HTMLElement>('[data-testid="delete-calendar"]')!;
    expect(disconnect.closest('[role="menu"]')).not.toBeNull();
    expect(remove.closest('[role="menu"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="account-alex-disconnect"]')).toBeNull();
    act(() => disconnect.click());
    expect(disconnectMail).toHaveBeenCalledOnce();
    expect(deleteCalendar).not.toHaveBeenCalled();
  });

  it('keeps a single service action visible outside the account menu', () => {
    show({
      apps: [
        {
          source: 'outlook-mail',
          name: 'Outlook Mail',
          kind: 'on',
          label: '5,424 messages',
          detail: 'checked 2 min ago',
          actions: React.createElement('button', { 'data-testid': 'service-action' }, 'Reimport'),
        },
      ],
    });
    const action = q('service-action')!;
    expect(q('account-alex-actions')!.contains(action)).toBe(true);
    expect(q('account-alex-menu')!.contains(action)).toBe(false);
  });

  // Value: protects=a screen reader tells the actions of 2 accounts apart (review F10); fails_when=2 blocks give the
  // same accessible name, or the name drops the visible words; why_new=CSCS review F10; seam=none
  it('names each action with the account, and keeps the visible words', () => {
    show({
      connection: { state: 'sign-in-needed', checkedAt: null, action: 'sign-in-again' },
      apps: [
        {
          source: 'outlook-mail',
          name: 'Outlook Mail',
          kind: 'need',
          label: '5 messages imported. 2 conversations set aside.',
          detail: '',
          setAside: { accountId: 'a1', counts: { thread: 2 }, read: async () => [] },
        },
      ],
    });
    const trigger = q<HTMLButtonElement>('account-alex-menu')!;
    act(() => trigger.focus());
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.querySelector('[data-testid="account-alex-content"]')!.getAttribute('aria-label')).toBe(
      'View imported data of alex@example.test',
    );
    expect(document.querySelector('[data-testid="account-alex-content"]')!.textContent).toBe('View imported data');
    expect(document.querySelector('[data-testid="account-alex-disconnect"]')!.getAttribute('aria-label')).toBe(
      'Disconnect alex@example.test…',
    );
    expect(q('account-alex-status-action')!.getAttribute('aria-label')).toBe('Sign in again for alex@example.test');
    expect(q('account-alex-status-action')!.textContent).toBe('Sign in again');
    expect(q('account-alex-app-outlook-mail-set-aside')!.getAttribute('aria-label')).toBe(
      'Show the 2: 2 conversations set aside in Outlook Mail',
    );
    show({ connection: { state: 'needs-update', checkedAt: null, action: 'check-again' } });
    expect(q('account-alex-status-action')!.getAttribute('aria-label')).toBe('Check again for alex@example.test');
    show({ connection: { state: 'kept', checkedAt: null, action: 'connect' } });
    expect(q('account-alex-status-action')).toBeNull();
    const keptTrigger = q<HTMLButtonElement>('account-alex-menu')!;
    act(() => keptTrigger.focus());
    act(() => {
      keptTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.querySelector('[data-testid="account-alex-status-action"]')!.getAttribute('aria-label')).toBe(
      'Connect for alex@example.test',
    );
  });

  it('keeps the kind at the header edge after the identity and status', () => {
    const props = show();
    const title = container.querySelector('h3')!;
    const kind = q('account-alex-kind')!;
    expect(title.textContent).toBe('alex@example.test');
    const head = container.querySelector('.settings-account__head')!;
    expect(head.contains(kind)).toBe(true);
    expect(head.contains(q('account-alex-status'))).toBe(true);
    expect(title.compareDocumentPosition(q('account-alex-status')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(q('account-alex-status')!.compareDocumentPosition(kind) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(kind.classList.contains('settings-account__kind')).toBe(true);
    const group = kind.querySelector('[role="group"]')!;
    expect(group.getAttribute('aria-label')).toBe('What alex@example.test is for');
    const options = [...group.querySelectorAll('button')];
    expect(options.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['Work', 'true'],
      ['Personal', 'false'],
      ['Both', 'false'],
    ]);
    act(() => options[1]!.click());
    expect(props.kind!.onChange).toHaveBeenCalledWith('personal');
  });

  it('places the sign-in warning and repair button directly after the account name', () => {
    show({ connection: { state: 'sign-in-needed', checkedAt: null, action: 'sign-in-again' } });
    const identity = container.querySelector('.settings-account__identity')!;
    const title = identity.querySelector('.settings-account__title');
    expect(title?.nextElementSibling).toBe(q('account-alex-status'));
    expect(identity.textContent).toContain('alex@example.testSign-in neededSign in again');
    expect(identity.contains(q('account-alex-status-action'))).toBe(true);
  });

  it('uses one unified account row for one service and individual rows for several', () => {
    show();
    expect(q('account-alex')!.classList.contains('account-block--single')).toBe(true);
    expect(q('account-alex-app-outlook-mail')).not.toBeNull();
    show({
      apps: [
        { source: 'outlook-mail', name: 'Outlook Mail', kind: 'on', label: '5 messages', detail: 'checked now' },
        { source: 'gmail', name: 'Gmail', kind: 'on', label: '3 messages', detail: 'checked now' },
      ],
    });
    expect(q('account-alex')!.classList.contains('account-block--single')).toBe(false);
    expect(q('account-alex-apps')!.children).toHaveLength(2);
    show({ apps: [] });
    expect(q('account-alex-apps')!.children).toHaveLength(0);
    expect(q('account-alex-status')).not.toBeNull();
  });

  it('says linked for WhatsApp and shows a kept account', () => {
    show({ source: 'whatsapp', connection: { state: 'connected', checkedAt: null, action: null } });
    expect(q('account-alex-status')!.textContent).toBe('Linked');
    show({ connection: { state: 'kept', checkedAt: null, action: 'connect' } });
    expect(q('account-alex-status-mark')!.dataset.status).toBe('off');
    expect(q('account-alex-status')!.textContent).toBe('Disconnected');
    expect(q('account-alex-status-action')).toBeNull();
  });

  it('offers Delete imported data for a kept account', () => {
    const onDelete = vi.fn();
    const props = show({ connection: { state: 'kept', checkedAt: null, action: 'connect' }, onDelete });
    const trigger = q<HTMLButtonElement>('account-alex-menu')!;
    act(() => trigger.focus());
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.querySelector('[data-testid="account-alex-disconnect"]')).toBeNull();
    const connect = document.querySelector<HTMLElement>('[data-testid="account-alex-status-action"]')!;
    expect(connect.textContent).toBe('Connect');
    act(() => connect.click());
    expect(props.onConnectionAction).toHaveBeenCalledWith('connect');
    act(() => trigger.focus());
    act(() => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const item = document.querySelector<HTMLElement>('[data-testid="account-alex-delete"]')!;
    expect(item.textContent).toBe('Delete imported data');
    act(() => item.click());
    expect(onDelete).toHaveBeenCalledOnce();
  });

  it('shows the rows passed as children after the app rows', () => {
    show({
      children: React.createElement('div', { 'data-testid': 'extra-row' }, 'Gmail sending'),
    });
    const apps = q('account-alex-apps')!;
    expect(apps.lastElementChild).toBe(q('extra-row'));
  });

  it('leaves out the actions that the page does not give', () => {
    show({ kind: undefined, contentTo: undefined, onDisconnect: undefined });
    expect(q('account-alex-kind')).toBeNull();
    expect(q('account-alex-menu')).toBeNull();
  });

  // Value: protects=an app row with set-aside parts says them once, with the need mark and the action that shows them,
  // while the account stays "Connected" (CSCS 4.4, SBA "Set-aside parts are shown on their app's row"); fails_when=the
  // action is missing or unlabelled, the status line repeats the parts, or a row without parts gets the action;
  // why_new=clarify-source-connection-settings 4.4; seam=none
  it('shows the set-aside parts on the app row, with "Show the 2", and keeps the status line "Connected"', () => {
    show({
      apps: [
        {
          source: 'outlook-mail',
          name: 'Outlook Mail',
          kind: 'need',
          label: '5,424 messages imported. 2 conversations set aside.',
          detail: 'checked 2 min ago',
          setAside: { accountId: 'acct-1', counts: { thread: 2 } },
        },
        { source: 'gmail', name: 'Gmail', kind: 'on', label: '12 messages', detail: 'checked 2 min ago' },
      ],
    });
    const row = q('account-alex-app-outlook-mail')!;
    expect(q('account-alex-app-outlook-mail-status')!.textContent).toBe(
      '5,424 messages imported. 2 conversations set aside.',
    );
    expect(q('account-alex-app-outlook-mail-status')!.dataset.status).toBe('need');
    const action = q<HTMLButtonElement>('account-alex-app-outlook-mail-set-aside')!;
    expect(row.contains(action)).toBe(true);
    expect(action.textContent).toBe('Show the 2');
    // The status line says the connection only, and the parts are said once.
    expect(q('account-alex-status')!.textContent).toBe('Connected');
    expect(container.textContent!.match(/set aside/g)).toHaveLength(1);
    // A row with no set-aside parts has no action.
    expect(q('account-alex-app-gmail-set-aside')).toBeNull();
  });
});
