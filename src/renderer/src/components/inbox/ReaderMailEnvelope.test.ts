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

// Value: protects=a mail sender and recipient no Contact holds preview their address (messaging-polish D1);
// fails_when=the sender, the summary recipient or a details row stays plain text; seam=ReaderMailEnvelope and MailEnvelope.
it('opens the no-Contact card on a mail sender, the summary recipient and the details rows', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ReaderMailEnvelope, {
            mail: {
              origin: { source: 'gmail', accountId: 'gmail-account' },
              participants: [
                { role: 'sender', name: 'Anna', address: 'anna@example.com', contact: null },
                { role: 'to', name: 'Ben', address: 'ben@example.com', contact: null },
              ],
              accountAddress: 'reader@example.test',
            },
            timestamp: 1,
          }),
        ),
      ),
    );
    const [sender, recipient] = host.querySelectorAll<HTMLElement>('[data-contact-profile-trigger]');
    expect(sender?.textContent).toBe('Anna');
    expect(recipient?.textContent).toBe('Ben');
    await act(async () => sender!.focus());
    const card = document.querySelector('[role="dialog"]');
    expect(card?.getAttribute('aria-label')).toBe('Profile for anna@example.com');
    expect(card?.textContent).toContain('~ Anna');
    expect(card?.querySelector('a')?.getAttribute('href')).toBe('/contacts?query=anna%40example.com&status=all');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Message details"]')!.click());
    const details = document.querySelector('[data-testid="reader-mail-details"]')!;
    expect([...details.querySelectorAll('[data-contact-profile-trigger]')].map((t) => t.textContent)).toEqual([
      'Anna · anna@example.com',
      'Ben · ben@example.com',
    ]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
