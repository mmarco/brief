// @vitest-environment jsdom
import React, { act, createRef, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReaderReplyTray, type ReaderReplyTrayHandle } from './ReaderReplyTray';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const empty = { hasDraft: false, statusText: null, blockingError: null };
const opener = () => host.querySelector<HTMLButtonElement>('[data-testid="reader-reply-opener"]')!;
const collapse = () => host.querySelector<HTMLButtonElement>('[aria-label="Collapse reply"]')!;
const editor = () => host.querySelector<HTMLElement>('[data-testid="reader-reply-editor"]')!;
const openerText = () => opener().querySelector('.reader-reply-tray__opener-label')?.textContent;

it('keeps the same editor mounted across collapse and restores opener focus', () => {
  const mounted = vi.fn(),
    unmounted = vi.fn(),
    changed = vi.fn();
  function Editor() {
    useEffect(() => {
      mounted();
      return unmounted;
    }, []);
    return React.createElement('textarea', { onChange: changed, defaultValue: 'Saved work' });
  }
  act(() =>
    root.render(
      React.createElement(
        ReaderReplyTray,
        { label: 'Reply to Anna…', presentation: empty, children: null },
        React.createElement(Editor),
      ),
    ),
  );
  const field = host.querySelector('textarea');
  expect(editor().hidden).toBe(true);
  expect(opener().getAttribute('aria-expanded')).toBe('false');
  for (let i = 0; i < 3; i++) {
    act(() => opener().click());
    expect(editor().hidden).toBe(false);
    expect(document.activeElement).toBe(field);
    act(() => collapse().click());
    expect(editor().hidden).toBe(true);
    expect(host.querySelector('textarea')).toBe(field);
    expect(document.activeElement).toBe(opener());
  }
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it('reveals before running an explicit source reply request', () => {
  const handle = createRef<ReaderReplyTrayHandle>();
  act(() =>
    root.render(
      React.createElement(
        ReaderReplyTray,
        { ref: handle, label: 'Reply', presentation: empty, children: null },
        React.createElement('textarea'),
      ),
    ),
  );
  let visibleAtTarget = false;
  act(() =>
    handle.current!.reveal(() => {
      visibleAtTarget = !editor().hidden;
    }),
  );
  expect(visibleAtTarget).toBe(true);
});

it('keeps targeting before focus when both requests arrive before reveal commits', () => {
  const handle = createRef<ReaderReplyTrayHandle>();
  act(() =>
    root.render(
      React.createElement(
        ReaderReplyTray,
        { ref: handle, label: 'Reply', presentation: empty, children: null },
        React.createElement('textarea'),
      ),
    ),
  );
  const order: string[] = [];
  act(() => {
    handle.current!.reveal(() => order.push('target'));
    handle.current!.reveal(() => order.push('focus'));
  });
  expect(order).toEqual(['target', 'focus']);
});

it('marks a restored draft without opening or taking focus and exposes delayed errors', () => {
  const show = (blockingError: string | null) =>
    act(() =>
      root.render(
        React.createElement(
          ReaderReplyTray,
          {
            label: 'Reply to Anna…',
            children: null,
            presentation: { hasDraft: true, statusText: 'Saving…', blockingError },
          },
          React.createElement('textarea'),
        ),
      ),
    );
  show(null);
  expect(opener().textContent).toContain('Continue reply');
  expect(editor().hidden).toBe(true);
  expect(document.activeElement).not.toBe(host.querySelector('textarea'));
  expect(host.textContent).toContain('Saving…');
  show('Could not save this draft.');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('Could not save');
  act(() => opener().click());
  act(() => collapse().click());
  expect(editor().hidden).toBe(false);
});

it('collapses on Escape only after a nested popup has handled its own Escape', () => {
  act(() =>
    root.render(
      React.createElement(
        ReaderReplyTray,
        { label: 'Reply', presentation: empty, children: null },
        React.createElement('textarea'),
      ),
    ),
  );
  act(() => opener().click());
  const field = host.querySelector('textarea')!;
  const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  prevented.preventDefault();
  act(() => {
    field.dispatchEvent(prevented);
  });
  expect(editor().hidden).toBe(false);
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => {
    field.dispatchEvent(escape);
  });
  expect(editor().hidden).toBe(true);
  expect(escape.defaultPrevented).toBe(true);
});

it('lets an IME consume Escape without hiding its editor', () => {
  act(() =>
    root.render(
      React.createElement(ReaderReplyTray, {
        label: 'Reply',
        presentation: empty,
        children: React.createElement('textarea'),
      }),
    ),
  );
  act(() => opener().click());
  act(() => {
    host
      .querySelector('textarea')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }),
      );
  });
  expect(editor().hidden).toBe(false);
});

// spec: inbox-conversations reply tray (compact-inbox-density-and-controls D9); fails_when=the closed opener shows the
// full name, loses the full label as its accessible name, or rendering or focusing it sends or creates a draft.
it('shows the first name on the closed opener and keeps the full label as its name', () => {
  const send = vi.fn(),
    createDraft = vi.fn();
  function Composer() {
    // A source composer double: it sends or saves only from its own controls.
    return React.createElement(
      'div',
      {},
      React.createElement('textarea', { onChange: createDraft }),
      React.createElement('button', { type: 'button', onClick: send }, 'Send'),
    );
  }
  const show = (presentation: typeof empty, statusText: string | null = null, blockingError: string | null = null) =>
    act(() =>
      root.render(
        React.createElement(
          ReaderReplyTray,
          {
            label: 'Reply to Anna Lindqvist…',
            person: true,
            presentation: { ...presentation, statusText, blockingError },
            children: null,
          },
          React.createElement(Composer),
        ),
      ),
    );
  show(empty);
  expect(openerText()).toBe('Reply to Anna…');
  expect(opener().getAttribute('aria-label')).toBe('Reply to Anna Lindqvist…');
  act(() => opener().focus());
  expect(document.activeElement).toBe(opener());
  expect(send).not.toHaveBeenCalled();
  expect(createDraft).not.toHaveBeenCalled();
  show({ ...empty, hasDraft: true });
  expect(openerText()).toBe('Continue reply');
  show(empty, 'Saving…', 'Could not save this draft.');
  expect(editor().hidden).toBe(true);
  expect(host.querySelector('[role="status"]')!.textContent).toBe('Saving…');
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Could not save this draft.');
  // A label of another form shows whole.
  act(() =>
    root.render(React.createElement(ReaderReplyTray, { label: 'Reply all', presentation: empty, children: null })),
  );
  expect(openerText()).toBe('Reply all');
  expect(send).not.toHaveBeenCalled();
  expect(createDraft).not.toHaveBeenCalled();
});

it('keeps the saved reply target in the accessible opener name', () => {
  act(() =>
    root.render(
      React.createElement(ReaderReplyTray, {
        label: 'Forward to Anna',
        presentation: { ...empty, hasDraft: true },
        children: null,
      }),
    ),
  );
  expect(opener().getAttribute('aria-label')).toContain('Forward to Anna');
});

// spec: inbox-conversations reply tray (compact-inbox-density-and-controls D9, task 8.2); fails_when=the mail reader's
// own label ("Reply to <name> · <date>", MailReplyBox) shows whole on the closed opener, so the reference's
// "Reply to Anna…" never appears on mail, or an address loses its domain.
it('shortens the mail reader label form to the first name', () => {
  const text = (label: string) => {
    act(() =>
      root.render(React.createElement(ReaderReplyTray, { label, person: true, presentation: empty, children: null })),
    );
    return { shown: openerText(), name: opener().getAttribute('aria-label') };
  };
  expect(text('Reply to Anna Lindqvist · 10:22 AM')).toEqual({
    shown: 'Reply to Anna…',
    name: 'Reply to Anna Lindqvist · 10:22 AM',
  });
  expect(text('Reply all to Anna Lindqvist · Oct 28').shown).toBe('Reply all to Anna…');
  // A sender with no display name: the address is the name, and it shows whole.
  expect(text('Reply to anna@example.com · 2:16 PM').shown).toBe('Reply to anna@example.com…');
  expect(text('Reply to Anna · Date not recorded').shown).toBe('Reply to Anna…');
  // A forward is no reply: it shows whole.
  expect(text('Forward the email from Anna Lindqvist · Oct 28').shown).toBe(
    'Forward the email from Anna Lindqvist · Oct 28',
  );
});

// spec: inbox-conversations reply tray (compact-inbox-density-and-controls D9); fails_when=a group, channel or
// several-person label is cut to its first word ("Reply to Celtics…"); why_new=review finding 4
it('keeps a group, channel or several-person label whole', () => {
  const shown = (label: string) => {
    act(() => root.render(React.createElement(ReaderReplyTray, { label, presentation: empty, children: null })));
    return openerText();
  };
  expect(shown('Reply to Celtics Game…')).toBe('Reply to Celtics Game…');
  expect(shown('Reply to #tds-traveling-band…')).toBe('Reply to #tds-traveling-band…');
  expect(shown('Reply to Anna Lindqvist, Luis Prado…')).toBe('Reply to Anna Lindqvist, Luis Prado…');
});
