// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SourceCardReader } from './SourceCardReader.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

it('leads with name and source, keeps a square initials fallback, and hides safe identifiers by default', () => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SourceCardReader, {
          source: 'google-contacts',
          title: 'Anna Lindqvist',
          accountLabel: 'anna@example.com',
          contactId: null,
          importFields: [{ label: 'Google card ID', value: 'people/123' }],
          children: React.createElement('p', null, 'Work email: anna@work.example'),
        }),
      ),
    ),
  );
  const detail = container.querySelector('[aria-label="Google card detail"]')!;
  expect(detail.querySelector('h2')?.textContent).toBe('Anna Lindqvist');
  expect(detail.textContent).toContain('Google Contacts · anna@example.com');
  expect(detail.querySelector('[data-testid="source-card-avatar"]')?.textContent).toBe('AL');
  expect(detail.querySelector('[data-testid="source-card-avatar"]')?.className).toContain('source-card-reader__avatar');
  expect(detail.textContent).toContain('Work email: anna@work.example');
  expect(detail.querySelector('details')?.open).toBe(false);
  expect(detail.querySelector('a')).toBeNull();
});

it('shows the Brief Contact destination only for a verified association', () => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SourceCardReader, {
          source: 'apple-contacts',
          title: 'Mina Park',
          accountLabel: null,
          contactId: 'contact-1',
          importFields: [],
          children: null,
        }),
      ),
    ),
  );
  expect(container.querySelector('a')?.textContent).toBe('View Contact in Brief');
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/contact/contact-1');
  expect(container.textContent).toContain('source card is shown as imported');
});
