// @vitest-environment jsdom
// Value: protects=the accounts mode menu keeps its name and its three modes as the icon rail's icon-only trigger
// (left-navigation-layout "The left navigation collapses to an icon rail"); fails_when=the compact trigger shows the
// label or the chevron, loses its accessible name or offers other modes; why_new=add-collapsible-left-navigation 4.2
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AccountModeMenu } from './AccountModeMenu';
import { TooltipProvider } from '../ui/tooltip';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  setBriefForTests({});
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (compact: boolean) =>
  act(() => root.render(React.createElement(TooltipProvider, null, React.createElement(AccountModeMenu, { compact }))));
const trigger = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('[data-testid="account-mode"]')!;

describe('AccountModeMenu', () => {
  it('names the mode beside its icon in the wide navigation', () => {
    render(false);
    expect(trigger().getAttribute('aria-label')).toBe('Accounts: All accounts');
    expect(trigger().querySelector('.sidebar__context-name')?.textContent).toBe('All accounts');
    expect(trigger().querySelectorAll('.brief-icon')).toHaveLength(2);
  });

  it('shows the icon only in the rail, with the same name and the same three modes', async () => {
    render(true);
    expect(trigger().getAttribute('aria-label')).toBe('Accounts: All accounts');
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger().querySelector('.sidebar__context-name')).toBeNull();
    expect(trigger().querySelectorAll('.brief-icon')).toHaveLength(1);
    await act(async () => {
      trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
    });
    const items = [...document.querySelectorAll('[role="menuitemradio"]')].map(
      (item) => item.querySelector('.inbox-menu__label')?.textContent,
    );
    expect(items).toEqual(['All accounts', 'Work', 'Personal']);
  });
});
