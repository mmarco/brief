// @vitest-environment jsdom
/**
 * The Contact page's email pane (native-email-rendering D11): the opened email's held thread in the shared reader,
 * closing itself when the email leaves (deleted from Brief, or no longer in the Contact's history).
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief.js';
import { ContactEmailPane } from './ContactEmailPane.js';

vi.mock('../inbox/SourceReader', async () => {
  const R = await import('react');
  return {
    SourceReader: ({ selection }: { selection: { recordId: string } }) =>
      R.createElement('div', { 'data-testid': 'shared-reader' }, `Reader ${selection.recordId}`),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
let changed: (() => void) | null;
const target = {
  recordId: 'gmail:statement',
  conversation: { source: 'gmail', accountId: 'a', identity: { kind: 'thread', id: 't' } },
  key: 'k',
  latestId: 'gmail:statement',
  messageCount: 1,
  previousId: null,
  nextId: null,
  accountLabel: 'person-5@example.invalid',
};
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  changed = null;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('shows the opened email in the shared reader, reading under the Contact', async () => {
  const contactEmailThread = vi.fn(async () => target);
  setBriefForTests({ contactEmailThread, onSourceDataChanged: () => () => undefined } as never);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ContactEmailPane, { contactId: 'ana', recordId: 'gmail:statement', onClose: vi.fn() }),
      ),
    ),
  );
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  expect(contactEmailThread).toHaveBeenCalledWith({
    contactId: 'ana',
    recordId: 'gmail:statement',
    scope: 'exchanges',
  });
  expect(host.querySelector('[data-testid="shared-reader"]')?.textContent).toBe('Reader gmail:statement');
});

it('closes when a refresh finds the email gone', async () => {
  let current: typeof target | null = target;
  const onClose = vi.fn();
  setBriefForTests({
    contactEmailThread: async () => current,
    onSourceDataChanged: (cb: () => void) => {
      changed = cb;
      return () => undefined;
    },
  } as never);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ContactEmailPane, { contactId: 'ana', recordId: 'gmail:statement', onClose }),
      ),
    ),
  );
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  current = null;
  await act(async () => {
    changed?.();
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('keeps the original account generation when Back restores an email selection', async () => {
  const onClose = vi.fn();
  const contactEmailThread = vi.fn(async () => null);
  setBriefForTests({ contactEmailThread, onSourceDataChanged: () => () => undefined } as never);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ContactEmailPane, {
          contactId: 'ana',
          recordId: 'gmail:statement',
          expectedGeneration: 3,
          onClose,
        }),
      ),
    ),
  );
  expect(contactEmailThread).toHaveBeenCalledWith({
    contactId: 'ana',
    recordId: 'gmail:statement',
    scope: 'exchanges',
    generation: 3,
  });
  expect(onClose).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-testid="shared-reader"]')).toBeNull();
});
