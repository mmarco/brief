// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UPDATING_ROUTE, UpdatingPage } from './UpdatingPage.js';
import { App } from '../App.js';

afterEach(() => {
  window.location.hash = '';
});

it('says what is happening and that Brief will open, without the preload API', () => {
  expect((window as { brief?: unknown }).brief).toBeUndefined();
  const html = renderToStaticMarkup(React.createElement(UpdatingPage));
  expect(html).toContain('Updating your data…');
  expect(html).toContain('Brief is tidying its database to give disk space back.');
  expect(html).toContain('This happens once and can take a few minutes. Brief will open when it is done.');
});

it('is the whole app at the updating route: no shell, no router, no IPC', () => {
  window.location.hash = UPDATING_ROUTE;
  const html = renderToStaticMarkup(React.createElement(App));
  expect(html).toContain('data-testid="updating"');
  expect(html).not.toContain('brief-shell');
  expect(html).not.toContain('<nav');
});
