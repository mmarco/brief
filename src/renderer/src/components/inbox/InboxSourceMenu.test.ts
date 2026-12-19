// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InboxSourceMenu, inboxChoiceLabel, inboxChoiceShortLabel, type InboxMenuAccount } from './InboxSourceMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const accounts: InboxMenuAccount[] = [
  { source: 'gmail', accountId: 'G1', label: 'Work' },
  { source: 'gmail', accountId: 'G2', label: 'Personal' },
  { source: 'slack', accountId: 'S', label: 'Team' },
];
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const options = () => [...host.querySelectorAll<HTMLButtonElement>('.inbox-sources__option')];
const counts = (nodes: HTMLElement[]) =>
  nodes.map((node) => node.querySelector('.inbox-menu__count')?.firstChild?.textContent);
async function show(props: Partial<React.ComponentProps<typeof InboxSourceMenu>> = {}) {
  await act(async () =>
    root.render(
      React.createElement(InboxSourceMenu, {
        choice: { kind: 'all' },
        view: 'unread',
        accounts,
        count: (choice) => (choice.kind === 'group' ? 0 : null),
        onChoose: vi.fn(),
        status: (id) => (id === 'S' ? 'Checked 3m ago' : 'Status unavailable'),
        coverage: '2 Gmail accounts',
        providerStatus: () => ({ kind: 'off' as const, label: 'Status unavailable' }),
        countsUnavailable: false,
        ...props,
      }),
    ),
  );
}
it('lists scopes and providers in order and distinguishes pending counts from zero', async () => {
  const onChoose = vi.fn();
  await show({ onChoose });
  expect(
    options().map(
      (node) =>
        (node.querySelector('.inbox-sources__label > strong') ?? node.querySelector('.inbox-sources__label'))
          ?.firstChild?.textContent,
    ),
  ).toEqual(['All sources', 'Email only', 'Messaging only', 'Gmail', 'Slack']);
  expect(counts(options())).toEqual(['…', '0', '0', '…', '…']);
  expect(options()[0]?.getAttribute('aria-pressed')).toBe('true');
  expect(options()[4]?.textContent).toContain('Checked 3m ago');
  await act(async () => options()[2]!.click());
  expect(onChoose).toHaveBeenCalledOnce();
  expect(onChoose).toHaveBeenCalledWith({ kind: 'group', group: 'messaging' });
});
it('opens provider accounts with their own selection and status', async () => {
  const onChoose = vi.fn();
  const choice = { kind: 'source', source: 'gmail', accountId: 'G2' } as const;
  await show({ onChoose, choice, countsUnavailable: true });
  expect(inboxChoiceLabel(choice, accounts)).toBe('Gmail · Personal');
  expect(inboxChoiceShortLabel(choice, accounts)).toBe('Personal');
  expect(inboxChoiceShortLabel(choice, [])).toBe('Gmail');
  expect(counts(options())[0]).toBe('—');
  const gmail = options()[3]!;
  await act(async () => gmail.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const items = [...document.querySelectorAll<HTMLElement>('.inbox-menu--accounts [role="menuitemradio"]')];
  expect(items).toHaveLength(3);
  expect(items[2]?.getAttribute('aria-checked')).toBe('true');
  expect(items[1]?.textContent).toContain('Status unavailable');
  await act(async () => items[1]!.click());
  expect(onChoose).toHaveBeenCalledOnce();
  expect(onChoose).toHaveBeenCalledWith({ kind: 'source', source: 'gmail', accountId: 'G1' });
});
// unify-teams-shared-surfaces 5.4 (inbox-filters delta "Microsoft Teams is an Inbox source choice"): Microsoft Teams is
// a Messaging provider after Slack, with its count and one entry per account.
it('lists Microsoft Teams after Slack with its count and one entry per account', async () => {
  const onChoose = vi.fn();
  const teams: InboxMenuAccount[] = [
    ...accounts,
    { source: 'teams', accountId: 'T1', label: 'Contoso' },
    { source: 'teams', accountId: 'T2', label: 'Fabrikam' },
  ];
  await show({
    onChoose,
    accounts: teams,
    count: (choice) => (choice.kind === 'source' && choice.source === 'teams' ? (choice.accountId ? 2 : 4) : 0),
  });
  const labels = options().map(
    (node) =>
      (node.querySelector('.inbox-sources__label > strong') ?? node.querySelector('.inbox-sources__label'))?.firstChild
        ?.textContent,
  );
  expect(labels).toEqual(['All sources', 'Email only', 'Messaging only', 'Gmail', 'Slack', 'Microsoft Teams']);
  expect(counts(options()).at(-1)).toBe('4');
  await act(async () =>
    options()
      .at(-1)!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  );
  const items = [...document.querySelectorAll<HTMLElement>('.inbox-menu--accounts [role="menuitemradio"]')];
  expect(items.map((item) => item.querySelector('strong')?.textContent ?? item.textContent)).toEqual([
    expect.stringContaining('All accounts'),
    'Contoso',
    'Fabrikam',
  ]);
  await act(async () => items[2]!.click());
  expect(onChoose).toHaveBeenCalledWith({ kind: 'source', source: 'teams', accountId: 'T2' });
  expect(inboxChoiceLabel({ kind: 'source', source: 'teams', accountId: 'T2' }, teams)).toBe(
    'Microsoft Teams · Fabrikam',
  );
});
