// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ComposeConflict } from './ComposeConflict';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (name: string): HTMLButtonElement => {
  const match = [...host.querySelectorAll('button')].find((item) => item.textContent === name);
  if (!match) throw new Error(`Missing button: ${name}`);
  return match;
};

it('requires confirmation before replacing a different Brief version with the provider version', () => {
  const onLoadProviderVersion = vi.fn();
  const onKeepBriefSeparate = vi.fn();
  act(() =>
    root.render(
      React.createElement(ComposeConflict, {
        kind: 'changed',
        hasUnsavedChanges: true,
        onLoadProviderVersion,
        onKeepBriefSeparate,
        onCheckAgain: vi.fn(),
      }),
    ),
  );

  act(() => button('Load provider version').click());
  expect(onLoadProviderVersion).not.toHaveBeenCalled();
  expect(host.textContent).toContain('replace your Brief version');

  act(() => button('Cancel').click());
  expect(onLoadProviderVersion).not.toHaveBeenCalled();
  act(() => button('Load provider version').click());
  act(() => button('Replace my changes').click());
  expect(onLoadProviderVersion).toHaveBeenCalledOnce();
  expect(onKeepBriefSeparate).not.toHaveBeenCalled();
});

it('keeps Brief as a separate draft through its own action', () => {
  const onKeepBriefSeparate = vi.fn();
  const onLoadProviderVersion = vi.fn();
  act(() =>
    root.render(
      React.createElement(ComposeConflict, {
        kind: 'changed',
        hasUnsavedChanges: false,
        onLoadProviderVersion,
        onKeepBriefSeparate,
        onCheckAgain: vi.fn(),
      }),
    ),
  );

  act(() => button('Keep Brief as separate draft').click());
  expect(onKeepBriefSeparate).toHaveBeenCalledOnce();
  expect(onLoadProviderVersion).not.toHaveBeenCalled();
});

it('offers only a read-only check for an unknown outcome', () => {
  const onCheckAgain = vi.fn();
  act(() =>
    root.render(
      React.createElement(ComposeConflict, {
        kind: 'unknown',
        hasUnsavedChanges: true,
        onLoadProviderVersion: vi.fn(),
        onKeepBriefSeparate: vi.fn(),
        onCheckAgain,
      }),
    ),
  );

  expect(host.textContent).toContain('Outcome unknown');
  expect(host.querySelectorAll('button')).toHaveLength(1);
  act(() => button('Check again').click());
  expect(onCheckAgain).toHaveBeenCalledOnce();
});
