// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { ReaderMailEnvelope } from './ReaderMailEnvelope';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it('summarizes the selected mail and exposes full addressing and the exact date', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const participants = [
    { role: 'sender' as const, name: 'Anna', address: 'anna@example.com', contact: null },
    { role: 'to' as const, name: 'Marco', address: 'person-4@example.invalid', contact: null },
    { role: 'cc' as const, name: 'Ben', address: 'ben@example.com', contact: null },
  ];
  try {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ReaderMailEnvelope, {
            mail: { participants, accountAddress: 'person-4@example.invalid' },
            timestamp: 1,
          }),
        ),
      ),
    );
    expect(host.textContent).toContain('Anna');
    expect(host.textContent).toContain('to me +1');
    // The date is on the frame's first line, not on the sender line (unify-inbox-reader-headers D2).
    expect(host.querySelector('time')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Message details"]')!.click());
    const details = document.querySelector('[data-testid="reader-mail-details"]')!;
    expect(details.textContent).toContain('anna@example.com');
    expect(details.textContent).toContain('ben@example.com');
    expect(details.querySelector('time')?.getAttribute('datetime')).toBe('1970-01-01T00:00:00.001Z');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each(['cc', 'bcc'] as const)('keeps a %s-only recipient role truthful', async (role) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        React.createElement(ReaderMailEnvelope, {
          mail: {
            participants: [{ role, name: 'Ben', address: 'ben@example.com', contact: null }],
            accountAddress: null,
          },
          timestamp: null,
        }),
      ),
    );
    expect(host.querySelector('.reader-mail-envelope__summary')?.textContent).toBe(
      `${role === 'cc' ? 'Cc' : 'Bcc'} Ben`,
    );
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
