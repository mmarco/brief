// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NewMessageDestination, NewMessageSend } from '../../../shared/web/newMessageSend';
import { setBriefForTests } from './brief';
import { useNewMessageDestination } from './useNewMessageDestination';

let host: HTMLDivElement;
let root: Root;
let location: { pathname: string; search: string } = { pathname: '', search: '' };
let back: () => void = () => {};
let stopped = false;
let setSend: (send: NewMessageSend | null) => void = () => {};
const destination = vi.fn<(send: NewMessageSend) => Promise<NewMessageDestination>>();

const whatsapp: NewMessageSend = { source: 'whatsapp', accountId: 'wa', draftId: 'draft', attemptId: 'batch' };

// New message unmounts once it opens the conversation, as the page does in the app.
function Probe({ initial }: { initial: NewMessageSend | null }): null {
  const [send, set] = useState(initial);
  setSend = set;
  stopped = useNewMessageDestination(send, send?.accountId ?? '');
  return null;
}

function Watch(): null {
  const current = useLocation();
  const navigate = useNavigate();
  location = current;
  back = () => navigate(-1);
  return null;
}

async function mount(send: NewMessageSend | null): Promise<void> {
  await act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/inbox', '/chat/new?compose=message'], initialIndex: 1 },
        createElement(Watch),
        createElement(
          Routes,
          null,
          createElement(Route, { path: '/chat/new', element: createElement(Probe, { initial: send }) }),
          createElement(Route, { path: '*', element: null }),
        ),
      ),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  destination.mockReset();
  setBriefForTests({ newMessageDestination: destination });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setBriefForTests(null);
  vi.unstubAllGlobals();
});

it('opens a known conversation whose message is not imported yet, replacing New message', async () => {
  destination.mockResolvedValue({
    state: 'ready',
    recordId: null,
    conversation: { source: 'whatsapp', accountId: 'wa', identity: { kind: 'native', id: 'peer@s.whatsapp.net' } },
  });
  await mount(whatsapp);
  expect(location.pathname).toBe('/chat/conversation/wa/peer%40s.whatsapp.net');
  expect(new URLSearchParams(location.search).get('source')).toBe('whatsapp');
  expect(new URLSearchParams(location.search).has('message')).toBe(false);
  await act(async () => back());
  expect(location.pathname).toBe('/inbox');
});

it('opens the imported message of a known conversation', async () => {
  destination.mockResolvedValue({
    state: 'ready',
    recordId: 'whatsapp:rec',
    conversation: { source: 'whatsapp', accountId: 'wa', identity: { kind: 'native', id: 'peer@s.whatsapp.net' } },
  });
  await mount(whatsapp);
  expect(new URLSearchParams(location.search).get('message')).toBe('whatsapp:rec');
});

it('mail opens the Sent thread only once its record is imported', async () => {
  const conversation = { source: 'gmail' as const, accountId: 'mail', identity: { kind: 'native' as const, id: 't' } };
  destination
    .mockResolvedValueOnce({ state: 'ready', recordId: null, conversation })
    .mockResolvedValue({ state: 'ready', recordId: 'gmail:sent', conversation });
  await mount({ source: 'gmail', accountId: 'mail', draftId: 'draft', attemptId: 'attempt' });
  expect(location.pathname).toBe('/chat/new');
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 900));
  });
  expect(location.pathname).toBe('/inbox/sent');
  expect(new URLSearchParams(location.search).get('record')).toBe('gmail:sent');
});

it('a send started again after Retry restarts a stopped check and opens the conversation', async () => {
  destination.mockResolvedValueOnce({ state: 'stopped' });
  await mount(whatsapp);
  expect(stopped).toBe(true);
  expect(destination).toHaveBeenCalledTimes(1);
  destination.mockResolvedValue({
    state: 'ready',
    recordId: null,
    conversation: { source: 'whatsapp', accountId: 'wa', identity: { kind: 'native', id: 'peer@s.whatsapp.net' } },
  });
  await act(async () => setSend({ ...whatsapp }));
  expect(stopped).toBe(false);
  expect(destination).toHaveBeenCalledTimes(2);
  expect(location.pathname).toBe('/chat/conversation/wa/peer%40s.whatsapp.net');
});
