// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { InboxOutboxRow } from '../../../../shared/web/inboxConversations';
import { setBriefForTests } from '../../lib/brief.js';
import {
  InboxOutboxList,
  OUTBOX_PLACE,
  editDraftPath,
  editsDraftInBrief,
  mailDraftNotice,
  outboxItem,
} from './InboxOutboxList';
import { TooltipProvider } from '../ui/tooltip';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setBriefForTests({});
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const row = (over: Partial<InboxOutboxRow>): InboxOutboxRow => ({
  id: 'draft:d1',
  kind: 'local-draft',
  source: 'slack',
  accountId: 'S',
  recordId: null,
  draftId: 'd1',
  to: '#general',
  subject: null,
  excerpt: 'Hello',
  timestamp: 2,
  conversation: null,
  ...over,
});
const onOpen = vi.fn();
const render = (rows: InboxOutboxRow[], selectedId: string | null = null) =>
  act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InboxOutboxList, {
            rows,
            selectedId,
            onOpen,
          }),
        ),
      ),
    ),
  );

it('leads each row with To, then subject and excerpt, in two lines', async () => {
  await render([
    row({}),
    row({
      id: 'record:g1',
      kind: 'mail-draft',
      source: 'gmail',
      accountId: 'G',
      recordId: 'g1',
      draftId: null,
      to: 'ana@example.com',
      subject: 'Plan',
    }),
    row({
      id: 'record:s1',
      kind: 'sent',
      source: 'whatsapp',
      accountId: 'W',
      recordId: 's1',
      draftId: null,
      to: 'Ana Lopez',
    }),
  ]);
  const lines = [...host.querySelectorAll('[data-testid="inbox-row"]')].map((r) => r.textContent ?? '');
  expect(lines[0]).toMatch(/^To #general/);
  expect(lines[0]).toContain('“Hello”');
  expect(lines[1]).toMatch(/^To ana@example\.com.*Plan/);
  expect(lines[2]).toMatch(/^To Ana Lopez/);
  // Two lines (compact-inbox-density-and-controls D1): the place is in the sender card, not the row.
  expect(lines.join('')).not.toMatch(/Saved in Brief|Draft in Gmail/);
  expect(lines.join('')).not.toMatch(/Personal|Work|Ambiguous/); // no fabricated context
});

it('opens a row without any read call', async () => {
  const setRecordRead = vi.fn(),
    markChatConversationRead = vi.fn();
  setBriefForTests({ setRecordRead, markChatConversationRead });
  await render([row({ id: 'record:s1', kind: 'sent', recordId: 's1', draftId: null })]);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-row"]')!.click());
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'record:s1' }));
  expect(setRecordRead).not.toHaveBeenCalled();
  expect(markChatConversationRead).not.toHaveBeenCalled();
});

it('marks the selected row pressed and never draws an outbox row unread', async () => {
  await render([row({}), row({ id: 'record:s1', kind: 'sent', recordId: 's1', draftId: null })], 'record:s1');
  const rows = [...host.querySelectorAll<HTMLElement>('[data-testid="inbox-row"]')];
  expect(rows.map((r) => r.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
  expect(rows.some((r) => r.dataset.unread)).toBe(false);
});

it('names where each kind lives, and the app a mail draft is edited in', () => {
  expect(OUTBOX_PLACE['local-draft']('whatsapp')).toBe('Saved in Brief');
  expect(OUTBOX_PLACE['email-draft']('apple-mail')).toBe('Saved in Brief');
  expect(OUTBOX_PLACE['mail-draft']('gmail')).toBe('Draft in Gmail');
  expect(OUTBOX_PLACE['mail-draft']('apple-mail')).toBe('Draft in Apple Mail');
  expect(OUTBOX_PLACE.sent('imessage')).toBe('Sent');
  expect(mailDraftNotice('apple-mail')).toBe('This draft is edited in Apple Mail.');
  expect(OUTBOX_PLACE['mail-draft']('outlook-mail')).toBe('Draft in Outlook');
  expect(OUTBOX_PLACE.sent('outlook-mail')).toBe('Sent');
  expect(mailDraftNotice('outlook-mail')).toBe('This draft is edited in Outlook.');
  // The recipient leads as "To …": the anti-spoof label main resolved, never a sender-written name.
  expect(outboxItem(row({ to: 'Ana' })).who).toEqual({
    kind: 'person',
    name: 'Ana',
    to: true,
    more: 0,
    contact: null,
    identity: null,
  });
});

it('opens held drafts from every supported mail provider at the composer address', () => {
  expect(editsDraftInBrief('gmail')).toBe(true);
  expect(editsDraftInBrief('apple-mail')).toBe(true);
  expect(editsDraftInBrief('outlook-mail')).toBe(true);
  expect(editsDraftInBrief('slack')).toBe(false);
  expect(editDraftPath('g1')).toBe('/inbox/compose?draft=g1');
  // A record id is one parameter, whatever it holds.
  expect(new URL(editDraftPath('a&b=c d'), 'https://x').searchParams.get('draft')).toBe('a&b=c d');
});
