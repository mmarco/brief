// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useConnectorStatusChanged } from './useConnectorStatusChanged';
import { setBriefForTests } from './brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  host.remove();
});

function Probe({ onChange }: { onChange: () => void }): null {
  useConnectorStatusChanged(onChange);
  return null;
}

it('calls back on each status hint while mounted and unsubscribes on unmount', async () => {
  let emit: (() => void) | undefined;
  const unsubscribe = vi.fn(() => {
    emit = undefined;
  });
  setBriefForTests({
    onConnectorStatusChanged: (cb: () => void) => {
      emit = cb;
      return unsubscribe;
    },
  });
  const onChange = vi.fn();
  await act(async () => {
    root.render(React.createElement(Probe, { onChange }));
  });
  await act(async () => emit?.());
  await act(async () => emit?.());
  expect(onChange).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('does nothing when the preload has no status channel', async () => {
  setBriefForTests({});
  await act(async () => {
    root.render(React.createElement(Probe, { onChange: () => undefined }));
  });
  act(() => root.unmount());
});
