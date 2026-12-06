// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from './brief.js';
import {
  resetMessageReactionsForTests,
  useMessageReaction,
  useMessageReactionsChanged,
  type MessageReactionControl,
} from './useMessageReaction';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const action = vi.fn();
let emit: ((change: { recordId: string }) => void) | null = null;
const subscribe = vi.fn((listener: (change: { recordId: string }) => void) => {
  emit = listener;
  return () => {
    emit = null;
  };
});
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  resetMessageReactionsForTests();
  action.mockReset().mockResolvedValue({ ok: true });
  subscribe.mockClear();
  setBriefForTests({ messageReactionAction: action, onMessageReactionsChanged: subscribe });
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  setBriefForTests(null);
});

function Probe({ recordId, out }: { recordId: string; out: { current: MessageReactionControl | null } }): null {
  out.current = useMessageReaction(recordId);
  return null;
}

it('sends each choice with a new request ID and only the record, the emoji and the action', async () => {
  const out: { current: MessageReactionControl | null } = { current: null };
  act(() => root.render(h(Probe, { recordId: 'slack:1', out })));
  expect(action).not.toHaveBeenCalled();
  await act(async () => void (await out.current!.react({ char: '👍' }, 'add')));
  await act(async () => void (await out.current!.react({ char: '👍' }, 'add')));
  expect(action).toHaveBeenCalledTimes(2);
  const [first, second] = action.mock.calls.map(([args]) => args as Record<string, unknown>);
  expect(Object.keys(first!).sort()).toEqual(['action', 'emoji', 'recordId', 'requestId']);
  expect(first).toMatchObject({ recordId: 'slack:1', emoji: { char: '👍' }, action: 'add' });
  expect(first!.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(second!.requestId).not.toBe(first!.requestId);
});

it('keeps a refusal with its emoji until the next choice or Dismiss, and a thrown call reads as not sent', async () => {
  const out: { current: MessageReactionControl | null } = { current: null };
  act(() => root.render(h(Probe, { recordId: 'whatsapp:1', out })));
  action.mockResolvedValueOnce({ ok: false, reason: 'request-pending' });
  await act(async () => void (await out.current!.react({ char: '❤️' }, 'add')));
  expect(out.current!.refusal).toEqual({ emoji: { char: '❤️' }, reason: 'request-pending' });
  act(() => out.current!.clearRefusal());
  expect(out.current!.refusal).toBeNull();
  action.mockRejectedValueOnce(new Error('reactions-unavailable'));
  await act(async () => void (await out.current!.react({ char: '😂' }, 'add')));
  expect(out.current!.refusal).toEqual({ emoji: { char: '😂' }, reason: 'not-dispatched' });
  await act(async () => void (await out.current!.react({ char: '😂' }, 'add')));
  expect(out.current!.refusal).toBeNull();
});

it('dismisses a request by its own ID and sends no new request ID', async () => {
  const out: { current: MessageReactionControl | null } = { current: null };
  act(() => root.render(h(Probe, { recordId: 'slack:1', out })));
  const requestId = '00000000-0000-4000-8000-000000000001';
  await act(async () => void (await out.current!.dismiss(requestId, { slackName: '+1' })));
  expect(action).toHaveBeenCalledWith({
    requestId,
    recordId: 'slack:1',
    emoji: { slackName: '+1' },
    action: 'dismiss',
  });
});

function Watcher({ recordId, onChange }: { recordId: string; onChange: () => void }): null {
  useMessageReactionsChanged(recordId, onChange);
  return null;
}

it('calls a view back only for its own record, through one shared subscription', () => {
  const a = vi.fn(),
    b = vi.fn();
  act(() =>
    root.render(
      h(React.Fragment, null, h(Watcher, { recordId: 'r1', onChange: a }), h(Watcher, { recordId: 'r2', onChange: b })),
    ),
  );
  expect(subscribe).toHaveBeenCalledTimes(1);
  act(() => emit!({ recordId: 'r2' }));
  expect(a).not.toHaveBeenCalled();
  expect(b).toHaveBeenCalledTimes(1);
  act(() => root.render(h(React.Fragment)));
  expect(emit).toBeNull();
});
