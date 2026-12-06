// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from './sheet.js';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './dialog.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './dropdown-menu.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip.js';
import { Segmented } from './segmented.js';
import { ScopeTabs } from './scope-tabs.js';
import { Tabs, TabsList, TabsTrigger } from './tabs.js';
import { Button, IconButton, InlineAction } from './button.js';

let root: Root | null = null;
let host: HTMLDivElement | null = null;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(element: React.ReactElement): void {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(element));
}

function key(target: Element, value: string): void {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
  });
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.className = '';
  vi.restoreAllMocks();
});

describe('Radix primitives', () => {
  test('Dialog exposes a title and closes on Escape', async () => {
    mount(
      React.createElement(
        Dialog,
        null,
        React.createElement(DialogTrigger, null, 'Open details'),
        React.createElement(DialogContent, null, React.createElement(DialogTitle, null, 'Record details')),
      ),
    );
    const trigger = document.querySelector('button') as HTMLButtonElement;
    act(() => trigger.click());
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Record details');
    expect(dialog.querySelector('[aria-label="Close dialog"]')).not.toBeNull();
    key(dialog, 'Escape');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  test('Sheet has a named dialog, traps focus, closes on Escape and restores trigger focus', async () => {
    document.body.classList.add('brief-theme');
    mount(
      React.createElement(
        Sheet,
        null,
        React.createElement(SheetTrigger, null, 'Open navigation'),
        React.createElement(
          SheetContent,
          null,
          React.createElement(SheetTitle, null, 'Navigation'),
          React.createElement('a', { href: '#/today' }, 'Today'),
        ),
      ),
    );

    const trigger = document.querySelector('button') as HTMLButtonElement;
    act(() => trigger.click());
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Navigation');
    expect(dialog.parentElement).toBe(document.body); // Radix portal inherits the body theme.
    expect(document.body.classList.contains('brief-theme')).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);

    key(dialog, 'Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(trigger);
  });

  test('DropdownMenu opens by keyboard, has named items and Escape restores focus', async () => {
    mount(
      React.createElement(
        DropdownMenu,
        null,
        React.createElement(DropdownMenuTrigger, null, 'More actions'),
        React.createElement(
          DropdownMenuContent,
          { 'aria-label': 'More actions' },
          React.createElement(DropdownMenuItem, null, 'Open in source'),
        ),
      ),
    );

    const trigger = document.querySelector('button') as HTMLButtonElement;
    trigger.focus();
    key(trigger, 'ArrowDown');
    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.getAttribute('aria-label')).toBe('More actions');
    expect(document.querySelector('[role="menuitem"]')?.textContent).toBe('Open in source');
    key(menu, 'Escape');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(document.activeElement).toBe(trigger);
  });

  test('Tooltip gives a focused control a name and closes on Escape', async () => {
    mount(
      React.createElement(TooltipProvider, {
        delayDuration: 0,
        children: React.createElement(
          Tooltip,
          null,
          React.createElement(TooltipTrigger, null, 'More information'),
          React.createElement(TooltipContent, null, 'Source details'),
        ),
      }),
    );
    const trigger = document.querySelector('button') as HTMLButtonElement;
    act(() => trigger.focus());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Source details');
    key(trigger, 'Escape');
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('The two switches', () => {
  test('Segmented presses one option and reports only a change', () => {
    const changes: string[] = [];
    mount(
      React.createElement(Segmented<'search' | 'ask'>, {
        label: 'Mode',
        value: 'search',
        onChange: (v) => changes.push(v),
        options: [
          { value: 'search', label: 'Search' },
          { value: 'ask', label: 'Ask' },
        ],
      }),
    );
    const group = document.querySelector('[role="group"]')!;
    expect(group.getAttribute('aria-label')).toBe('Mode');
    expect(group.className).toContain('brief-segmented');
    const [search, ask] = [...group.querySelectorAll('button')];
    expect(search!.getAttribute('aria-pressed')).toBe('true');
    expect(ask!.getAttribute('aria-pressed')).toBe('false');
    act(() => search!.click());
    act(() => ask!.click());
    expect(changes).toEqual(['ask']);
  });

  test('Segmented main size is the 36px control', () => {
    mount(
      React.createElement(Segmented<'a' | 'b'>, {
        label: 'View',
        value: 'a',
        size: 'main',
        onChange: () => {},
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
      }),
    );
    expect(document.querySelector('.brief-segmented--main')).not.toBeNull();
  });

  test('Scope tabs choose with arrows, Home and End, and keep one tab in the tab order', () => {
    const chosen: string[] = [];
    mount(
      React.createElement(ScopeTabs<'all' | 'mail' | 'notes'>, {
        label: 'Sources',
        selected: 'all',
        onSelect: (id) => chosen.push(id),
        tabs: [
          { id: 'all', label: 'All' },
          { id: 'mail', label: 'Mail', count: '6' },
          { id: 'notes', label: 'Notes', count: '9' },
        ],
      }),
    );
    const list = document.querySelector('[role="tablist"]')!;
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    expect(tabs[0]!.className).toContain('brief-scope-tab--active');
    expect(tabs[1]!.querySelector('.brief-scope-tab__count')?.textContent).toBe('6');
    key(tabs[0]!, 'ArrowRight');
    key(tabs[0]!, 'End');
    key(tabs[0]!, 'ArrowLeft');
    expect(chosen).toEqual(['mail', 'notes', 'notes']);
  });

  test('Radix tabs take the scope variant or stay segmented', () => {
    mount(
      React.createElement(
        Tabs,
        { defaultValue: 'records' },
        React.createElement(
          TabsList,
          { variant: 'scope', 'aria-label': 'Content sections' },
          React.createElement(TabsTrigger, { value: 'records' }, 'Records'),
          React.createElement(TabsTrigger, { value: 'cards' }, 'Apple cards'),
        ),
        React.createElement(
          TabsList,
          { 'aria-label': 'View' },
          React.createElement(TabsTrigger, { value: 'records' }, 'Today'),
        ),
      ),
    );
    const [scope, segmented] = [...document.querySelectorAll('[role="tablist"]')];
    expect(scope!.className).toContain('brief-ui-tabs-list--scope');
    expect(segmented!.className).toContain('brief-segmented');
  });
});

describe('Buttons', () => {
  test('inline actions forward native refs, selection events and busy policy without submitting a form', () => {
    expect(InlineAction).toBeDefined();
    const ref = React.createRef<HTMLButtonElement>();
    const click = vi.fn();
    const mouseDown = vi.fn((event: React.MouseEvent) => event.preventDefault());
    mount(
      React.createElement(
        'form',
        { onSubmit: vi.fn() },
        React.createElement(InlineAction, {
          ref,
          className: 'host-action',
          onClick: click,
          onMouseDown: mouseDown,
          'aria-busy': true,
          'aria-description': 'Pending action',
          children: 'Retry',
        }),
      ),
    );
    const button = host!.querySelector('button')!;
    expect(ref.current).toBe(button);
    expect(button.type).toBe('button');
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-description')).toBe('Pending action');
    expect(button.classList.contains('host-action')).toBe(true);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => {
      button.dispatchEvent(down);
      button.click();
    });
    expect(down.defaultPrevented).toBe(true);
    expect(mouseDown).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
  });

  test('unavailable actions stay focusable, announce their reason and ignore activation', () => {
    const click = vi.fn();
    mount(
      React.createElement(
        'div',
        null,
        React.createElement(Button, { unavailableReason: 'Select text first', onClick: click, children: 'Bold' }),
        React.createElement(IconButton, {
          label: 'Italic',
          unavailableReason: 'Not in plain text',
          'aria-description': 'Caller text',
          'aria-disabled': false,
          onClick: click,
          children: 'I',
        }),
      ),
    );
    const [button, icon] = [...host!.querySelectorAll('button')];
    expect(button!.getAttribute('aria-disabled')).toBe('true');
    expect(button!.getAttribute('aria-description')).toBe('Select text first');
    expect(button!.hasAttribute('disabled')).toBe(false);
    expect(button!.classList.contains('brief-ui-button--unavailable')).toBe(true);
    button!.focus();
    expect(document.activeElement).toBe(button);
    act(() => {
      button!.click();
      button!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      icon!.click();
    });
    expect(click).not.toHaveBeenCalled();
    expect(icon!.getAttribute('aria-description')).toBe('Caller text');
    expect(icon!.getAttribute('aria-disabled')).toBe('true');
  });

  test('inline icon actions use the inline size', () => {
    mount(React.createElement(IconButton, { label: 'Remove Ana', size: 'inline', children: '×' }));
    const button = host!.querySelector('button')!;
    expect(button.classList.contains('brief-ui-button--inline')).toBe(true);
    expect(button.classList.contains('brief-ui-button--icon')).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Remove Ana');
  });

  test('inline actions map tone, size and weight to modifier classes', () => {
    mount(React.createElement(InlineAction, { children: 'Plain' }));
    expect([...host!.querySelector('button')!.classList]).toEqual(['linklike']);
    act(() => root!.unmount());
    mount(
      React.createElement(InlineAction, {
        tone: 'link',
        size: 'small',
        strong: true,
        className: 'host',
        children: 'Styled',
      }),
    );
    const styled = host!.querySelector('button')!;
    for (const name of ['linklike', 'linklike--link', 'linklike--small', 'linklike--strong', 'host']) {
      expect(styled.classList.contains(name)).toBe(true);
    }
    expect(styled.hasAttribute('tone')).toBe(false);
    expect(styled.hasAttribute('strong')).toBe(false);
    act(() => root!.unmount());
    mount(React.createElement(InlineAction, { tone: 'brand', children: 'Brand' }));
    expect(host!.querySelector('button')!.classList.contains('linklike--link')).toBe(false);
  });

  test('inline actions preserve explicit submit and native disabled behavior', () => {
    expect(InlineAction).toBeDefined();
    const click = vi.fn();
    mount(React.createElement(InlineAction, { type: 'submit', disabled: true, onClick: click, children: 'Save' }));
    const button = host!.querySelector('button')!;
    expect(button.type).toBe('submit');
    act(() => button.click());
    expect(click).not.toHaveBeenCalled();
  });

  test('icon actions retain names, refs, sizing and caller events without owning busy policy', () => {
    expect(IconButton).toBeDefined();
    const ref = React.createRef<HTMLButtonElement>();
    const click = vi.fn();
    const keyDown = vi.fn();
    mount(
      React.createElement(IconButton, {
        label: 'Back',
        ref,
        'aria-busy': true,
        'aria-pressed': true,
        onClick: click,
        onKeyDown: keyDown,
        children: React.createElement('span', { 'aria-hidden': true }, 'chevron_left'),
      }),
    );
    const button = host!.querySelector('button')!;
    expect(ref.current).toBe(button);
    expect(button.getAttribute('aria-label')).toBe('Back');
    expect(button.type).toBe('button');
    expect(button.classList.contains('brief-ui-button--icon')).toBe(true);
    expect(button.classList.contains('brief-ui-button--compact')).toBe(false);
    expect(button.classList.contains('brief-ui-button--ghost')).toBe(true);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    key(button, 'Enter');
    act(() => button.click());
    expect(keyDown).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });

  test('compact icon actions preserve submit and distinct unavailable policies', () => {
    expect(IconButton).toBeDefined();
    const disabledClick = vi.fn();
    const unavailableClick = vi.fn();
    mount(
      React.createElement(
        'div',
        null,
        React.createElement(IconButton, {
          label: 'Submit',
          size: 'compact',
          type: 'submit',
          disabled: true,
          onClick: disabledClick,
          children: 'send',
        }),
        React.createElement(IconButton, {
          label: 'Unavailable',
          size: 'compact',
          'aria-disabled': true,
          'aria-description': 'No permission',
          onClick: unavailableClick,
          children: 'send',
        }),
        React.createElement(Button, { asChild: true }, React.createElement('a', { href: '#destination' }, 'Open')),
      ),
    );
    const [disabled, unavailable] = host!.querySelectorAll('button');
    expect(disabled!.type).toBe('submit');
    expect(disabled!.classList.contains('brief-ui-button--compact')).toBe(true);
    act(() => disabled!.click());
    expect(disabledClick).not.toHaveBeenCalled();
    unavailable!.focus();
    expect(document.activeElement).toBe(unavailable);
    act(() => unavailable!.click());
    expect(unavailableClick).toHaveBeenCalledTimes(1);
    expect(host!.querySelector('a')?.hasAttribute('type')).toBe(false);
  });

  test('two heights: default and compact, and a disabled button stays a button', () => {
    mount(
      React.createElement(
        'div',
        null,
        React.createElement(Button, null, 'Connect'),
        React.createElement(Button, { size: 'compact', variant: 'secondary' }, 'Refresh'),
        React.createElement(Button, { disabled: true }, 'Ask'),
      ),
    );
    const [connect, refresh, ask] = [...document.querySelectorAll('button')];
    expect(connect!.className).toBe('brief-ui-button');
    expect(refresh!.className).toContain('brief-ui-button--compact');
    expect(refresh!.className).toContain('brief-ui-button--secondary');
    expect(ask!.disabled).toBe(true);
    expect(ask!.getAttribute('type')).toBe('button');
  });
});
