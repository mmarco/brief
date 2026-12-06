// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ComposerActions,
  ComposerFormatRow,
  ComposerTip,
  composerControlMeta,
  composerControlSet,
  type ComposerControl,
} from './ComposerControls';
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
});
const buttons = (): HTMLButtonElement[] => [...host.querySelectorAll('button')];
/** The open app tooltip's text; Radix draws it in a portal, with a hidden copy for assistive technology. */
const tooltip = (): string | null => document.querySelector('.brief-ui-tooltip')?.firstChild?.textContent ?? null;

it('draws icon buttons with names and tooltips', () => {
  const bold = vi.fn();
  const controls: ComposerControl[] = [
    { id: 'bold', icon: 'format_bold', label: 'Bold', onActivate: bold },
    { id: 'link', icon: 'link', label: 'Link', onActivate: vi.fn() },
  ];
  act(() => root.render(React.createElement(ComposerFormatRow, { controls, label: 'Slack formatting' })));
  const row = host.querySelector('[role="toolbar"]')!;
  expect(row.getAttribute('aria-label')).toBe('Slack formatting');
  // The name shows in the app's tooltip, never also as the system tooltip (composer-controls "Composer icons show
  // the app tooltip").
  expect(buttons().map((b) => [b.getAttribute('aria-label'), b.title, b.textContent])).toEqual([
    ['Bold', '', 'format_bold'],
    ['Link', '', 'link'],
  ]);
  expect(tooltip()).toBeNull();
  act(() => buttons()[1]!.focus());
  expect(tooltip()).toBe('Link');
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  buttons()[0]!.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  act(() => buttons()[0]!.click());
  expect(bold).toHaveBeenCalledTimes(1);
});

it('marks toggles pressed', () => {
  const controls: ComposerControl[] = [
    { id: 'preview', icon: 'visibility', label: 'Preview', pressed: true, onActivate: vi.fn() },
    { id: 'attach', icon: 'attach_file', label: 'Attach files', onActivate: vi.fn() },
  ];
  act(() => root.render(React.createElement(ComposerActions, { controls })));
  expect(buttons()[0]!.getAttribute('aria-pressed')).toBe('true');
  expect(buttons()[1]!.hasAttribute('aria-pressed')).toBe(false);
});

it('disables with the reason and stays reachable by Tab', () => {
  const attach = vi.fn();
  const controls: ComposerControl[] = [
    { id: 'attach', icon: 'attach_file', label: 'Attach files', disabled: 'Sending…', onActivate: attach },
  ];
  act(() => root.render(React.createElement(ComposerActions, { controls })));
  const [button] = buttons();
  // aria-disabled, not the native attribute: a disabled button leaves the Tab order and hides its reason.
  expect(button!.disabled).toBe(false);
  expect(button!.getAttribute('aria-disabled')).toBe('true');
  expect(button!.title).toBe('');
  expect(button!.getAttribute('aria-description')).toBe('Sending…');
  expect(button!.getAttribute('aria-label')).toBe('Attach files');
  act(() => button!.focus());
  expect(document.activeElement).toBe(button);
  // A control that cannot act shows its reason in place of its name.
  expect(tooltip()).toBe('Sending…');
  act(() => button!.click());
  expect(attach).not.toHaveBeenCalled();
});

it('an enabled control has no aria-disabled', () => {
  const controls: ComposerControl[] = [{ id: 'bold', icon: 'format_bold', label: 'Bold', onActivate: vi.fn() }];
  act(() => root.render(React.createElement(ComposerFormatRow, { controls, label: 'Slack formatting' })));
  expect(buttons()[0]!.hasAttribute('aria-disabled')).toBe(false);
  expect(buttons()[0]!.hasAttribute('aria-description')).toBe(false);
});

it('draws no row for no controls', () => {
  act(() => root.render(React.createElement(ComposerFormatRow, { controls: [], label: 'Formatting' })));
  expect(host.innerHTML).toBe('');
});

it('draws no actions for no controls', () => {
  act(() => root.render(React.createElement(ComposerActions, { controls: [] })));
  expect(host.innerHTML).toBe('');
});

it('control set per source', () => {
  const slack = {
    format: ['bold', 'italic', 'strike', 'code', 'block', 'quote', 'link'],
    actions: ['emoji', 'mention', 'preview'],
  };
  expect(composerControlSet('slack', { group: false })).toEqual(slack);
  expect(composerControlSet('slack', { group: true })).toEqual(slack);
  expect(composerControlSet('whatsapp', { group: false })).toEqual({
    format: ['bold', 'italic', 'strike', 'block'],
    actions: ['attach', 'emoji'],
  });
  expect(composerControlSet('whatsapp', { group: true })).toEqual({
    format: ['bold', 'italic', 'strike', 'block'],
    actions: ['attach', 'emoji', 'mention'],
  });
  expect(composerControlSet('imessage', { group: true })).toEqual({ format: [], actions: ['attach', 'emoji'] });
  expect(composerControlSet('imessage', { group: false })).toEqual({ format: [], actions: ['attach', 'emoji'] });
  // Email composers offer no emoji control (composer-controls).
  for (const mail of ['gmail', 'outlook-mail', 'apple-mail'] as const)
    expect(composerControlSet(mail, { group: false })).toEqual({ format: [], actions: ['attach'] });
  expect(composerControlMeta('block', 'slack')).toEqual({ icon: 'data_object', label: 'Code block' });
  expect(composerControlMeta('block', 'whatsapp')).toEqual({ icon: 'data_object', label: 'Monospace' });
  expect(composerControlMeta('mention', 'slack')).toEqual({ icon: 'alternate_email', label: 'Mention' });
  // The same bundled icon as the emoji picker's own custom tab and the gallery trigger.
  for (const source of ['slack', 'whatsapp', 'imessage'] as const)
    expect(composerControlMeta('emoji', source)).toEqual({ icon: 'add_reaction', label: 'Emoji' });
});

it('draws a control inside its wrapper, keeping the name, tooltip and selection guard', () => {
  const emoji = vi.fn();
  const controls: ComposerControl[] = [
    {
      id: 'emoji',
      icon: 'add_reaction',
      label: 'Emoji',
      onActivate: emoji,
      wrap: (button) => React.createElement('span', { 'data-testid': 'wrapper' }, button),
    },
  ];
  act(() => root.render(React.createElement(ComposerActions, { controls })));
  const wrapper = host.querySelector('[data-testid="wrapper"]')!;
  const [button] = buttons();
  expect(wrapper.contains(button!)).toBe(true);
  expect([button!.getAttribute('aria-label'), button!.title, button!.textContent]).toEqual([
    'Emoji',
    '',
    'add_reaction',
  ]);
  act(() => button!.focus());
  expect(tooltip()).toBe('Emoji');
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  button!.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  act(() => button!.click());
  expect(emoji).toHaveBeenCalledTimes(1);
});

// Value: protects=a composer icon that is not one of the shared controls (the formatting disclosure, Collapse reply)
// shows the same app tooltip on keyboard focus (composer-controls "Composer icons show the app tooltip");
// fails_when=the tooltip does not show or the child loses its own name; why_new=those icons had no tooltip or the
// system one.
it('ComposerTip shows its label on focus and keeps the child as it is', () => {
  act(() =>
    root.render(
      React.createElement(ComposerTip, {
        label: 'Text formatting',
        children: React.createElement(
          'button',
          { type: 'button', 'aria-label': 'Text formatting', 'aria-expanded': false },
          'A',
        ),
      }),
    ),
  );
  const [button] = buttons();
  expect([button!.getAttribute('aria-label'), button!.getAttribute('aria-expanded'), button!.title]).toEqual([
    'Text formatting',
    'false',
    '',
  ]);
  expect(tooltip()).toBeNull();
  act(() => button!.focus());
  expect(tooltip()).toBe('Text formatting');
});
