// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IconKey, MDXEditorMethods } from '@mdxeditor/editor';
import { EmailBodyEditor, mdxIconFor } from './EmailBodyEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('renders a labeled formatted editor without reporting initial normalization as an edit', async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, { markdown: '**Hello**', onChange, readOnly: false, error: null }),
    ),
  );

  expect(host.querySelector('[role="textbox"][aria-label="Message body"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Bold"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Source mode"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Underline"]')).toBeNull();
  expect(host.querySelector('[aria-label="Check list"]')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it('opens the shared link dialog and leaves mail untouched on cancel', async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, {
        markdown: 'Read the guide.',
        onChange,
        readOnly: false,
        error: null,
      }),
    ),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Link"],[aria-label="Create link"]')!.click(),
  );
  const dialog = document.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('Add link');
  expect(document.activeElement).toBe(dialog?.querySelector('input[type=url]'));
  await act(async () =>
    Array.from(dialog!.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')!
      .click(),
  );
  expect(document.querySelector('[role=dialog]')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it('retains unsupported source for correction without executing it', async () => {
  const onChange = vi.fn();
  const unsupported = '<img src="https://example.com/pixel.png" />';
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, { markdown: unsupported, onChange, readOnly: false, error: null }),
    ),
  );

  const source = host.querySelector('textarea') ?? host.querySelector('[role="textbox"]');
  expect(source?.textContent ?? (source as HTMLTextAreaElement | null)?.value).toContain(unsupported);
  expect(host.querySelector('img')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it('starts authored reply text before an imported quote without altering the quoted original', async () => {
  const onChange = vi.fn();
  const editor = React.createRef<MDXEditorMethods>();
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, {
        ref: editor,
        markdown: '> Original quote',
        onChange,
        readOnly: false,
      }),
    ),
  );
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => {
    editor.current!.focus(undefined, { defaultSelection: 'rootStart' });
    editor.current!.insertMarkdown('Authored reply');
  });
  expect(editor.current!.getMarkdown()).toBe('Authored reply\n\n> Original quote');
});

it('exposes an accessible error and disables editing when read only', async () => {
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, {
        markdown: 'Hello',
        onChange: vi.fn(),
        readOnly: true,
        error: 'Unsupported Markdown',
      }),
    ),
  );

  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Unsupported Markdown');
  expect(host.querySelector('[role="textbox"]')?.getAttribute('aria-readonly')).toBe('true');
});

it('emits Markdown after a formatted edit and accepts a later provider value', async () => {
  const onChange = vi.fn();
  const editor = React.createRef<MDXEditorMethods>();
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, {
        ref: editor,
        markdown: 'Hello',
        externalVersion: 0,
        onChange,
        readOnly: false,
        error: null,
      }),
    ),
  );

  await act(async () => {
    editor.current?.focus();
    editor.current?.insertMarkdown(' **world**');
  });
  expect(onChange).toHaveBeenCalledWith(expect.stringContaining('**world**'));

  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, {
        ref: editor,
        markdown: 'Provider version',
        externalVersion: 1,
        onChange,
        readOnly: false,
        error: null,
      }),
    ),
  );
  expect(editor.current?.getMarkdown()).toBe('Provider version');
});

it('does not replay a stale parent render over a newer rich-text edit', async () => {
  const onChange = vi.fn();
  const editor = React.createRef<MDXEditorMethods>();
  await act(async () =>
    root.render(React.createElement(EmailBodyEditor, { ref: editor, markdown: 'Quote', onChange, readOnly: false })),
  );
  await act(async () => {
    editor.current?.focus();
    editor.current?.insertMarkdown(' first');
  });
  const first = editor.current!.getMarkdown();
  await act(async () => {
    editor.current?.focus();
    editor.current?.insertMarkdown(' second');
  });
  const latest = editor.current!.getMarkdown();
  expect(latest).not.toBe(first);
  await act(async () =>
    root.render(React.createElement(EmailBodyEditor, { ref: editor, markdown: first, onChange, readOnly: false })),
  );
  expect(editor.current?.getMarkdown()).toBe(latest);
});

// Keys that @mdxeditor/editor 4.3.3 asks for from the toolbar and its menus, link dialog, table and code-block editors.
const TOOLBAR_ICON_KEYS: IconKey[] = [
  'undo',
  'redo',
  'format_bold',
  'format_italic',
  'strikeThrough',
  'code',
  'format_list_bulleted',
  'format_list_numbered',
  'link',
  'table',
  'frame_source',
  'horizontal_rule',
  'rich_text',
  'markdown',
  'arrow_drop_down',
  'check',
  'edit',
  'open_in_new',
  'content_copy',
  'link_off',
  'delete_small',
  'more_horiz',
  'add_column',
  'add_row',
  'insert_col_left',
  'insert_col_right',
  'insert_row_above',
  'insert_row_below',
  'format_align_left',
  'format_align_center',
  'format_align_right',
];

it('maps every toolbar icon key', () => {
  for (const key of TOOLBAR_ICON_KEYS) {
    act(() => root.render(mdxIconFor(key)));
    const icon = host.querySelector('.brief-icon');
    expect(icon, key).not.toBeNull();
    expect(icon?.textContent, key).toMatch(/^[a-z0-9_]+$/);
    expect(host.querySelector('svg'), key).toBeNull();
  }
});

it('falls back to the MDXEditor icon for an unmapped key', () => {
  act(() => root.render(mdxIconFor('add_photo')));
  expect(host.querySelector('.brief-icon')).toBeNull();
  expect(host.querySelector('svg')).not.toBeNull();
});

it('draws the toolbar with bundled icons', async () => {
  await act(async () =>
    root.render(React.createElement(EmailBodyEditor, { markdown: 'Hello', onChange: vi.fn(), readOnly: false })),
  );
  for (const label of ['Bold', 'Italic', 'Rich text', 'Source mode']) {
    const control = host.querySelector(`[aria-label="${label}"]`);
    expect(control?.querySelector('.brief-icon'), label).not.toBeNull();
    expect(control?.querySelector('svg'), label).toBeNull();
  }
});

it('switches between formatted and source views without changing Markdown', async () => {
  const onChange = vi.fn();
  const editor = React.createRef<MDXEditorMethods>();
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, {
        ref: editor,
        markdown: '**Hello**',
        onChange,
        readOnly: false,
        error: null,
      }),
    ),
  );

  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Source mode"]')!.click());
  expect(host.querySelector('.cm-sourceView')?.textContent).toContain('**Hello**');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Rich text"]')!.click());
  expect(editor.current?.getMarkdown()).toBe('**Hello**');
  expect(onChange).not.toHaveBeenCalled();
});

it('keeps source editable after failed rich switch and retains edits ahead of parent state', async () => {
  const editor = React.createRef<MDXEditorMethods>();
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, { ref: editor, markdown: 'Saved reply', onChange, readOnly: false }),
    ),
  );
  const current = 'Unsaved latest reply\n\n![Logo](https://example.invalid/logo)\n\nLast paragraph';
  await act(async () => editor.current!.setMarkdown(current));
  expect(editor.current!.getMarkdown()).toBe(current);
  expect(host.querySelector('.cm-content')).not.toBeNull();
  expect(host.querySelector('.cm-content')?.textContent).toContain('Unsaved latest reply');
  await act(async () =>
    root.render(
      React.createElement(EmailBodyEditor, { ref: editor, markdown: 'Saved reply', onChange, readOnly: false }),
    ),
  );
  expect(editor.current!.getMarkdown()).toBe(current);
  await act(async () => (host.querySelector('[aria-label="Rich text"]') as HTMLButtonElement).click());
  expect(host.querySelector('.cm-content')).not.toBeNull();
  expect(editor.current!.getMarkdown()).toBe(current);
});

it('recovers rich mode after correction and restores unsupported drafts without rewriting them', async () => {
  const editor = React.createRef<MDXEditorMethods>();
  const onChange = vi.fn();
  const original = 'Before\n\n![Logo](https://example.invalid/logo)\n\nAfter';
  await act(async () =>
    root.render(React.createElement(EmailBodyEditor, { ref: editor, markdown: original, onChange, readOnly: false })),
  );
  expect(editor.current!.getMarkdown()).toBe(original);
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => (host.querySelector('[aria-label="Rich text"]') as HTMLButtonElement).click());
  expect(host.querySelector('.cm-content')).not.toBeNull();
  await act(async () => editor.current!.setMarkdown('Corrected **reply**'));
  await act(async () => (host.querySelector('[aria-label="Rich text"]') as HTMLButtonElement).click());
  expect(host.querySelector('.mdxeditor-rich-text-editor')?.getAttribute('style')).not.toContain('display: none');
  expect(host.querySelector('.mdxeditor-rich-text-editor')?.textContent).toContain('Corrected reply');
});
