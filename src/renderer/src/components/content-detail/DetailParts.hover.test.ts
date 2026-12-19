// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { PartyName } from './DetailParts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('offers a Contact profile on a resolved source participant while preserving its link', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(PartyName, {
          text: 'Ana <ana@example.test>',
          contact: { id: 'ana', name: 'Ana', verified: true },
        }),
      ),
    ),
  );
  expect(host.querySelector('[data-contact-profile-trigger="ana"]')).not.toBeNull();
  expect(host.querySelector('a[href="/contact/ana"]')?.textContent).toBe('Ana');
  act(() => root.unmount());
  host.remove();
});

it('PartyName without a Contact opens the no-Contact card on focus', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(PartyName, {
          text: '+1 (555) 014-2290',
          contact: null,
          unresolved: {
            identifier: '+1 (555) 014-2290',
            searchValue: '+15550142290',
            suggestedName: 'Lena',
            source: 'whatsapp',
            conversationLabel: 'Harbor Lofts Residents',
          },
        }),
      ),
    ),
  );
  const trigger = host.querySelector<HTMLElement>('[data-contact-profile-trigger]');
  expect(trigger?.textContent).toBe('+1 (555) 014-2290');
  act(() => trigger!.focus());
  const card = document.querySelector('[role="dialog"]');
  expect(card?.textContent).toContain('~ Lena');
  expect(card?.querySelector('a')?.getAttribute('href')).toBe('/contacts?query=%2B15550142290&status=all');
  act(() => root.unmount());
  host.remove();
});

it('shows every holder of a shared participant without choosing one Contact link', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(PartyName, {
          text: 'home@example.test',
          shared: {
            label: 'Home',
            holders: [
              { id: 'ana', name: 'Ana' },
              { id: 'ben', name: 'Ben' },
            ],
          },
        }),
      ),
    ),
  );
  expect(host.querySelector('[data-contact-profile-trigger="ana"]')).not.toBeNull();
  expect(host.querySelector('a')).toBeNull();
  act(() => root.unmount());
  host.remove();
});
