// @vitest-environment jsdom
import React, { act } from 'react';
import { expect, it } from 'vitest';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ContactNameMatchBanner } from './ContactNameMatchBanner.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('links a Contact to its focused name-match review', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ContactNameMatchBanner, { contactId: 'maya:1', otherCount: 3 }),
      ),
    ),
  );
  expect(host.textContent).toContain('3 other contacts have similar names');
  expect(host.querySelector('[data-testid="contact-review-matches"]')?.getAttribute('href')).toBe(
    '/contacts?view=review&item=name-match%3Amaya%3A1',
  );
  await act(async () => root.unmount());
  host.remove();
});
