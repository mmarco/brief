// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { InboxOutboxRow, OutboxEntry } from '../../../../shared/web/inboxConversations';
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
const render = (rows: OutboxEntry[], selectedId: string | null = null) =>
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

// unify-teams-shared-surfaces 5.6: a Teams draft is an ordinary local chat draft row.
it('shows a Teams draft as an ordinary local draft row', async () => {
  await render(
    [
      {
        id: 'draft:t',
        kind: 'local-draft',
        source: 'teams',
        accountId: 'T',
        recordId: null,
        draftId: 't',
        conversation: null,
        subject: null,
        timestamp: Date.now(),
        to: 'Launch',
        excerpt: 'Move it to Thursday.',
      },
    ],
    'draft:t',
  );
  const row = host.querySelector('.brief-inbox__row');
  expect(row?.textContent).toContain('Launch');
  expect(row?.textContent).toContain('Move it to Thursday.');
  expect(row?.classList.contains('teams-outbox-row')).toBe(false);
  expect(row?.getAttribute('aria-pressed')).toBe('true');
});

// Value: protects=unify-teams-shared-surfaces (a Teams draft whose send is uncertain says so in Drafts, as the earlier
// Teams outbox row did); fails_when=the row drops the pending mark or shows it on a draft that is not pending;
// seam=InboxOutboxList over InboxOutboxRow.pending
it('shows "Send status unknown" after the bar on a pending Teams draft, and nothing on the others', async () => {
  const teams = row({ id: 'draft:t', source: 'teams', accountId: 'T', draftId: 't', to: 'Ada', excerpt: 'Ship it' });
  await render([
    { ...teams, pending: true },
    { ...teams, id: 'draft:u', draftId: 'u', excerpt: 'Later' },
  ]);
  const rows = [...host.querySelectorAll('[data-testid="inbox-row"]')];
  expect(rows[0]?.querySelector('.inbox-row__subject')?.textContent).toBe('Send status unknown');
  expect(rows[0]?.textContent).toMatch(/^To Ada.*Send status unknown.*“Ship it”/);
  expect(rows[1]?.querySelector('.inbox-row__subject')).toBeNull();
  expect(rows[1]?.textContent).not.toContain('Send status unknown');
});
