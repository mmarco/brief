// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AttentionSetting } from './AttentionSetting';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;
it('explicitly selects the inherited current value and labels all three pressed options', async () => {
  const save = vi.fn(async () => {});
  act(() =>
    root.render(
      React.createElement(AttentionSetting, {
        label: 'Ana needs your attention',
        value: 'always',
        provenance: 'From Favorites',
        onSave: save,
      }),
    ),
  );
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toBe('Ana needs your attention');
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Always', 'By priority', 'Never']);
  expect(button('Always').getAttribute('aria-pressed')).toBe('true');
  await act(async () => button('Always').click());
  expect(save).toHaveBeenCalledWith('always');
  expect(host.textContent).not.toContain('Reset');
});
it('keeps the committed choice during a pending write, reports rejection and supports Reset', async () => {
  let reject: (error: Error) => void = () => {};
  const reset = vi.fn(async () => {});
  const save = vi.fn(
    () =>
      new Promise((_resolve, no) => {
        reject = no;
      }),
  );
  act(() =>
    root.render(
      React.createElement(AttentionSetting, {
        label: 'Ana needs your attention',
        value: 'always',
        explicit: true,
        provenance: 'Set directly',
        onSave: save,
        onReset: reset,
      }),
    ),
  );
  act(() => {
    button('Never').focus();
    button('Never').click();
  });
  expect(button('Always').getAttribute('aria-pressed')).toBe('true');
  expect(button('Never').disabled).toBe(true);
  expect(host.textContent).toContain('Saving…');
  await act(async () => reject(new Error('fixture-failure')));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('fixture-failure');
  expect(button('Always').getAttribute('aria-pressed')).toBe('true');
  expect(button('Never').disabled).toBe(false);
  await act(async () => button('Reset').click());
  expect(reset).toHaveBeenCalledOnce();
});
it('retains native keyboard focus and exposes every option in a compact container', async () => {
  host.style.width = '260px';
  const save = vi.fn(async () => {});
  act(() =>
    root.render(React.createElement(AttentionSetting, { label: 'Compact rule', value: 'priorities', onSave: save })),
  );
  button('Never').focus();
  expect(document.activeElement).toBe(button('Never'));
  await act(async () => button('Never').click());
  expect(document.activeElement).toBe(button('Never'));
  expect([...host.querySelectorAll('button')].every((b) => !b.disabled && b.tabIndex === 0)).toBe(true);
});

// Value: protects=the Why panel's opt-in layout (pabt visual fix 7): `fullWidth` marks the setting for sentence-case
// labels in three equal segments, and every other use keeps the default look; fails_when=the class is missing with the
// prop, or present without it; why_new=pabt visual fix 7
it('opts in to the full-width layout only with fullWidth', () => {
  const draw = (fullWidth?: boolean) =>
    act(() =>
      root.render(
        React.createElement(AttentionSetting, {
          label: 'When Ana writes',
          value: 'always',
          onSave: vi.fn(async () => {}),
          ...(fullWidth === undefined ? {} : { fullWidth }),
        }),
      ),
    );
  draw();
  expect(host.querySelector('.brief-attention-setting')?.classList.contains('brief-attention-setting--full')).toBe(
    false,
  );
  draw(true);
  expect(host.querySelector('.brief-attention-setting')?.classList.contains('brief-attention-setting--full')).toBe(
    true,
  );
  expect(button('By priority').getAttribute('aria-pressed')).toBe('false');
});
