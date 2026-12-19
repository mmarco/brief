// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { Icon } from './Icon.js';
import { SourceLogo } from './SourceLogo.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const hosts: HTMLDivElement[] = [];
const roots: ReturnType<typeof createRoot>[] = [];

function render(element: React.ReactElement): HTMLDivElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  hosts.push(host);
  roots.push(root);
  return host;
}

afterEach(() => {
  for (const root of roots) act(() => root.unmount());
  for (const host of hosts) host.remove();
  roots.length = 0;
  hosts.length = 0;
});

test('all supported sources have a local image and an accessible name', () => {
  for (const [source, label] of [
    ['gmail', 'Gmail'],
    ['apple-mail', 'Apple Mail'],
    ['imessage', 'Messages'],
    ['apple-notes', 'Apple Notes'],
    ['apple-calendar', 'Apple Calendar'],
    ['apple-contacts', 'Apple Contacts'],
    ['google-calendar', 'Google Calendar'],
    ['google-contacts', 'Google Contacts'],
    ['slack', 'Slack'],
  ] as const) {
    const host = render(React.createElement(SourceLogo, { source }));
    expect(host.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(label);
    const image = host.querySelector('img');
    expect(image?.getAttribute('src')).toMatch(/\.(svg|webp)$/);
    expect(new URL(image?.getAttribute('src') ?? '').pathname).toContain('/assets/source-logos/');
  }
});

test('a known source without artwork keeps its accessible name in icon-only rows', () => {
  const missing = render(React.createElement(SourceLogo, { source: 'gmail' }));
  const image = missing.querySelector('img');
  expect(image).not.toBeNull();
  act(() => {
    image?.dispatchEvent(new Event('error'));
  });
  expect(missing.querySelector('img')).toBeNull();
  expect(missing.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Gmail');
  expect(missing.textContent).toBe('?');
});

test('a requested label remains visible when known artwork fails to load', () => {
  const labeled = render(React.createElement(SourceLogo, { source: 'gmail', showLabel: true }));
  act(() => {
    labeled.querySelector('img')?.dispatchEvent(new Event('error'));
  });
  expect(labeled.textContent).toBe('?Gmail');
});

test('unknown artwork exposes a visible, truthful fallback', () => {
  const unknown = render(React.createElement(SourceLogo, { source: 'unconnected-provider' }));
  expect(unknown.querySelector('img')).toBeNull();
  expect(unknown.textContent).toContain('Unknown source: unconnected-provider');
  const inheritedKey = render(React.createElement(SourceLogo, { source: 'toString' }));
  expect(inheritedKey.querySelector('img')).toBeNull();
  expect(inheritedKey.textContent).toContain('Unknown source: toString');
});

test('Material icon is decorative unless it has an explicit label', () => {
  const host = render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(Icon, { name: 'close' }),
      React.createElement(Icon, { name: 'star', label: 'Saved', filled: true }),
    ),
  );
  expect(host.querySelector('[aria-hidden="true"]')?.textContent).toBe('close');
  expect(host.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Saved');
});
