// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ReaderAttachmentRow } from './ReaderAttachmentRow';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('associates actions with each filename and preserves native disabled behavior, feedback and progress', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const retry = vi.fn();
  const cancel = vi.fn();
  try {
    await act(async () =>
      root.render(
        React.createElement(
          'ul',
          null,
          React.createElement(ReaderAttachmentRow, {
            attachmentId: 'file-one',
            filename: 'First file.txt',
            size: 10,
            mimeType: 'text/plain',
            bytes: null,
            state: 'failed',
            filenameAction: { disabled: true, unavailableReason: 'Reconnect', onActivate: undefined },
            feedback: React.createElement('p', null, 'Source-specific failure'),
            actions: [
              { key: 'retry', label: 'Reconnect to retry', onClick: retry, disabled: true, testId: 'retry-one' },
            ],
          }),
          React.createElement(ReaderAttachmentRow, {
            attachmentId: 'file-two',
            filename: 'Second file.txt',
            size: null,
            mimeType: 'text/plain',
            bytes: 4,
            state: 'copying',
            filenameAction: { onActivate: open },
            progress: 'Copying…',
            actions: [{ key: 'cancel', label: 'Cancel copy', onClick: cancel }],
          }),
        ),
      ),
    );
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button:not(.reader-attachment)')];
    expect(buttons.map((button) => button.type)).toEqual(['button', 'button']);
    const descriptions = buttons.map((button) => button.getAttribute('aria-describedby'));
    expect(descriptions[0]).not.toBe(descriptions[1]);
    expect(descriptions[0]).toContain('file-one');
    expect(descriptions[1]).toContain('file-two');
    expect(document.getElementById(descriptions[0]!)?.textContent).toContain('First file.txt');
    expect(document.getElementById(descriptions[1]!)?.textContent).toContain('Second file.txt');
    expect(buttons[0]?.getAttribute('data-testid')).toBe('retry-one');
    expect(host.textContent).toContain('Source-specific failure');
    expect(host.textContent).toContain('4 bytes stored');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Copying…');
    expect(retry).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => {
      buttons[0]!.click();
      buttons[1]!.click();
    });
    expect(retry).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('does not invent actions, status or feedback from a source state string', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        React.createElement(
          'ul',
          null,
          React.createElement(ReaderAttachmentRow, {
            attachmentId: 'terminal',
            filename: 'Terminal file.txt',
            size: null,
            mimeType: 'text/plain',
            bytes: null,
            state: 'unavailable',
            filenameAction: { onActivate: undefined },
            actions: [],
          }),
        ),
      ),
    );
    expect(host.querySelectorAll('button:not(.reader-attachment), p, [role="status"]')).toHaveLength(0);
    expect(host.textContent).toContain('Size not recorded');
    expect(host.querySelector<HTMLButtonElement>('.reader-attachment')?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it('groups actions after a named filename part', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const row = (attachmentId: string, actions: { key: string; label: string; onClick: () => void }[]) =>
    React.createElement(ReaderAttachmentRow, {
      attachmentId,
      filename: `${attachmentId}.pdf`,
      size: 10,
      mimeType: 'application/pdf',
      bytes: 10,
      state: 'available',
      filenameAction: { onActivate: vi.fn() },
      actions,
    });
  try {
    await act(async () =>
      root.render(
        React.createElement(
          'ul',
          null,
          row('with-actions', [
            { key: 'reveal', label: 'Reveal in Finder', onClick: vi.fn() },
            { key: 'save', label: 'Save a copy', onClick: vi.fn() },
          ]),
          row('without-actions', []),
        ),
      ),
    );
    const [withActions, withoutActions] = [...host.querySelectorAll('li')];
    const name = withActions!.firstElementChild!;
    expect(name.classList.contains('reader-attachment-row__name')).toBe(true);
    expect(name.querySelector('.reader-attachment')?.textContent).toContain('with-actions.pdf');
    const groups = withActions!.querySelectorAll('.reader-attachment-row__actions');
    expect(groups).toHaveLength(1);
    expect([...groups[0]!.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Reveal in Finder',
      'Save a copy',
    ]);
    expect(withoutActions!.querySelector('.reader-attachment-row__actions')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
