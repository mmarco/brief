// @vitest-environment jsdom
import { it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useNavigate, type NavigateFunction } from 'react-router-dom';
import { InspectedContentPage } from './InspectedContentPage';
import type {
  InspectionDetail,
  GmailDetail,
  ImessageDetail,
  AppleMailDetail,
  AppleNotesDetail,
  WhatsappDetail,
} from '../../../shared/web/sourceInspection';
import { setBriefForTests } from '../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, container: HTMLDivElement, navigate: NavigateFunction;
function Probe() {
  navigate = useNavigate();
  return null;
}
function detail(id: string): GmailDetail {
  return {
    id,
    source: 'gmail',
    accountId: 'a',
    accountLabel: 'Fixture',
    title: id,
    preview: '',
    timestamp: null,
    context: 'personal',
    bodyMd: 'Readable body',
    bodyStatus: 'ok',
    bodyFormat: 'html',
    deepLinkUri: null,
    participants: [],
    labels: [],
    attachments: [],
    fields: [],
    enabled: true,
  };
}
function mount() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content/first'] },
        React.createElement(Probe),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/content/:id', element: React.createElement(InspectedContentPage) }),
        ),
      ),
    ),
  );
}
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

it('shows safe import details for a failed body and copies only allowed facts', async () => {
  const failed = detail('failed');
  failed.bodyStatus = 'failed';
  failed.bodyMd = null;
  failed.preview = 'Private preview';
  failed.fields = [{ label: 'raw error', value: 'Secret error' }];
  const writeText = vi.fn(async (_value: string) => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const inspectContent = vi.fn(async () => failed);
  setBriefForTests({ inspectContent });
  mount();
  await act(async () => undefined);
  expect(container.querySelector('[data-testid="import-issues"]')?.textContent).toContain('Body');
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="import-issues"] button')?.click());
  expect(writeText).toHaveBeenCalledOnce();
  expect(writeText.mock.calls[0]?.[0]).not.toMatch(/Private|Secret/);
  expect(inspectContent).toHaveBeenCalledTimes(1);
});
/** Reveal of a mail file: its chip's menu, then the item (unify-inbox-reader-headers D4). */
async function revealFromMenu(): Promise<void> {
  const menus = container.querySelectorAll<HTMLButtonElement>('[aria-label="File actions"]');
  await act(async () =>
    menus[menus.length - 1]!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    ),
  );
  await act(async () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((item) => item.textContent === 'Reveal in Finder')!
      .click(),
  );
}

it('ignores an old detail response after the user selects another item', async () => {
  const replies = new Map<string, (d: InspectionDetail) => void>();
  setBriefForTests({
    inspectContent: (id: string) => new Promise<InspectionDetail>((resolve) => replies.set(id, resolve)),
  });
  mount();
  await act(async () => navigate('/content/second'));
  await act(async () => replies.get('second')!(detail('second')));
  await act(async () => replies.get('first')!(detail('first')));
  expect(container.querySelector('h1')?.textContent).toBe('second');
});
it('does not replace the current item when a previous attachment action finishes', async () => {
  let finish: () => void = () => {};
  const first = detail('first');
  first.attachments = [
    {
      id: 'attachment',
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      size: 10,
      bytes: null,
      state: 'failed',
      error: 'download-failed',
    },
  ];
  setBriefForTests({
    inspectContent: async (id: string) => (id === 'first' ? first : detail(id)),
    attachmentAction: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  });
  mount();
  await act(async () => {});
  const retry = Array.from(container.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === 'Retry download',
  )!;
  act(() => retry.click());
  await act(async () => navigate('/content/second'));
  await act(async () => finish());
  expect(container.querySelector('h1')?.textContent).toBe('second');
});
it.each(['retry', 'cancel'] as const)(
  'does not refresh the next selection when a %s action finishes',
  async (action) => {
    let finish: () => void = () => {};
    const first = detail('first');
    first.attachments = [
      {
        id: 'file',
        filename: 'report.pdf',
        mimeType: 'application/pdf',
        size: 10,
        bytes: null,
        state: action === 'retry' ? 'failed' : 'pending',
        error: null,
      },
    ];
    const inspectContent = vi.fn(async (id: string) => (id === 'first' ? first : detail(id)));
    setBriefForTests({
      inspectContent,
      attachmentAction: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    mount();
    await act(async () => {});
    const label = action === 'retry' ? 'Retry download' : 'Cancel download';
    act(() =>
      Array.from(container.querySelectorAll('button'))
        .find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)!
        .click(),
    );
    await act(async () => navigate('/content/second'));
    await act(async () => finish());
    expect(container.querySelector('h1')?.textContent).toBe('second');
    expect(inspectContent.mock.calls.map(([id]) => id)).toEqual(['first', 'second']);
  },
);
it('refreshes only on the selected account change and shows a record removed during the read', async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  const emit = (change: { accountId: string; sequence: number }) => {
    for (const cb of subscribers) cb(change);
  };
  const inspectContent = vi
    .fn<() => Promise<InspectionDetail | null>>()
    .mockResolvedValueOnce(detail('first'))
    .mockResolvedValueOnce(null);
  setBriefForTests({
    inspectContent,
    contentMedia: async () => null,
    releaseContentMedia: async () => {},
    onSourceDataChanged: (callback: typeof emit) => {
      subscribers.add(callback);
      return () => {
        subscribers.delete(callback);
      };
    },
  });
  mount();
  await act(async () => {});
  await act(async () => emit?.({ accountId: 'other', sequence: 1 }));
  expect(inspectContent).toHaveBeenCalledTimes(1);
  await act(async () => emit?.({ accountId: 'a', sequence: 2 }));
  expect(inspectContent).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('Content unavailable');
  expect(container.textContent).not.toContain('Readable body');
});
it('keeps the last valid detail visible and reports a failed refresh', async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  const emit = (change: { accountId: string; sequence: number }) => {
    for (const cb of subscribers) cb(change);
  };
  const inspectContent = vi
    .fn<() => Promise<InspectionDetail | null>>()
    .mockResolvedValueOnce(detail('first'))
    .mockRejectedValueOnce(new Error('Refresh failed'));
  setBriefForTests({
    inspectContent,
    contentMedia: async () => null,
    releaseContentMedia: async () => {},
    onSourceDataChanged: (callback: typeof emit) => {
      subscribers.add(callback);
      return () => {
        subscribers.delete(callback);
      };
    },
  });
  mount();
  await act(async () => {});
  await act(async () => emit?.({ accountId: 'a', sequence: 1 }));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Refresh failed');
  expect(container.querySelector('h1')?.textContent).toBe('first');
  expect(container.textContent).toContain('Readable body');
});
it.each([
  ['source-empty', 'This item has no body.'],
  ['not-downloaded', 'The body has not been downloaded'],
  ['partial', 'Only part of this body could be read'],
  ['encrypted', 'This item is password-protected'],
  ['failed', 'Brief could not decode this body'],
] as const)('preserves the %s body notice', async (status, notice) => {
  const d = detail('first');
  d.bodyStatus = status;
  d.bodyMd = status === 'partial' ? 'Partial text' : null;
  setBriefForTests({ inspectContent: async () => d });
  mount();
  await act(async () => {});
  expect(container.querySelector(`[data-testid="content-body-notice-${status}"]`)?.textContent).toContain(notice);
  expect(container.textContent).not.toContain('Readable body');
});
it('shows removed items and request failures without leaving a loading state', async () => {
  setBriefForTests({
    inspectContent: async (id: string) => {
      if (id === 'first') return null;
      throw new Error('Storage unavailable');
    },
  });
  mount();
  await act(async () => {});
  expect(container.textContent).toContain('Content unavailable');
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/content');
  await act(async () => navigate('/content/failed'));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Storage unavailable');
  expect(container.querySelector('[role="status"]')).toBeNull();
});
it('keeps attachment retry disabled for retained disconnected records while allowing reveal', async () => {
  const d = detail('first');
  d.enabled = false;
  d.attachments = [
    {
      id: 'missing',
      filename: 'missing.pdf',
      mimeType: 'application/pdf',
      size: 10,
      bytes: null,
      state: 'missing',
      error: 'local-file-missing',
    },
    {
      id: 'downloaded',
      filename: 'saved.pdf',
      mimeType: 'application/pdf',
      size: 10,
      bytes: 10,
      state: 'downloaded',
      error: null,
    },
  ];
  const actions: Array<[string, string]> = [];
  setBriefForTests({
    inspectContent: async () => d,
    attachmentAction: async (id: string, action: string) => {
      actions.push([id, action]);
    },
  });
  mount();
  await act(async () => {});
  const buttons = Array.from(container.querySelectorAll('button'));
  const retry = buttons.find((b) => (b.getAttribute('aria-label') ?? b.textContent) === 'Reconnect to retry')!;
  expect(retry.disabled).toBe(true);
  act(() => retry.click());
  expect(actions).toEqual([]);
  await revealFromMenu();
  expect(actions).toEqual([['downloaded', 'reveal']]);
});
it('cancels a pending attachment by stored ID and renders the refreshed retry state', async () => {
  const d = detail('first');
  d.attachments = [
    {
      id: 'pending-id',
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      size: 10,
      bytes: null,
      state: 'pending',
      error: null,
    },
  ];
  const actions: Array<[string, string]> = [];
  setBriefForTests({
    inspectContent: async () => ({ ...d, attachments: d.attachments.map((a) => ({ ...a })) }),
    attachmentAction: async (id: string, action: string) => {
      actions.push([id, action]);
      d.attachments[0]!.state = 'cancelled';
    },
  });
  mount();
  await act(async () => {});
  await act(async () =>
    Array.from(container.querySelectorAll('button'))
      .find((b) => (b.getAttribute('aria-label') ?? b.textContent) === 'Cancel download')!
      .click(),
  );
  expect(actions).toEqual([['pending-id', 'cancel']]);
  expect(container.querySelector('[aria-label="Retry download"]')).not.toBeNull();
  expect(container.textContent).not.toContain('Cancel download');
});
it('renders a message in its own shape: chat, From and To with the user as Me, reactions and copy states', async () => {
  const base = detail('first');
  const d: ImessageDetail = {
    id: base.id,
    accountId: 'a',
    accountLabel: 'Fixture',
    title: null,
    preview: '',
    timestamp: null,
    context: 'personal',
    bodyMd: 'Readable body',
    bodyStatus: 'ok',
    bodyFormat: 'text',
    enabled: true,
    fields: [],
    source: 'imessage',
    direction: 'incoming',
    replyTo: null,
    participants: [
      { role: 'sender', self: false, address: 'bob@example.com', contact: null },
      { role: 'to', self: true, address: 'me@icloud.example', contact: null },
      { role: 'to', self: false, address: '(508) 555-1234 (+15085551234)', contact: null },
    ],
    chat: {
      name: 'Family',
      identifier: 'chat-family',
      isGroup: true,
      service: 'iMessage',
      receivingHandle: 'me@icloud.example',
      contact: null,
    },
    reactions: [
      {
        emoji: '❤️',
        type: 'love',
        sender: '+14155551234',
        contact: { id: 'reaction-person', name: 'Avery Chen', verified: true },
        direction: 'incoming',
        timestamp: 1,
      },
    ],
    attachments: [
      {
        id: 'copied',
        filename: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 18,
        bytes: 18,
        state: 'copied',
        error: null,
      },
      {
        id: 'offloaded',
        filename: 'offloaded.pdf',
        mimeType: 'application/pdf',
        size: 48213,
        bytes: null,
        state: 'unavailable',
        error: 'source-file-unavailable',
      },
      {
        id: 'copying',
        filename: 'video.mov',
        mimeType: 'video/quicktime',
        size: null,
        bytes: null,
        state: 'copying',
        error: null,
      },
    ],
  };
  const actions: Array<[string, string]> = [];
  setBriefForTests({
    inspectContent: async () => d,
    attachmentAction: async (id: string, action: string) => {
      actions.push([id, action]);
    },
  });
  mount();
  await act(async () => {});
  expect(container.querySelector('h1')?.textContent).toBe('Family');
  expect(container.textContent).toContain('Received');
  expect(container.querySelector('[data-testid="message-chat"]')?.textContent).toBe('Family · Group · iMessage');
  expect(container.querySelector('[data-testid="message-chat"] span[title]')?.getAttribute('title')).toBe(
    'Your handle me@icloud.example',
  );
  const parties = Array.from(container.querySelectorAll('.content-inspector__participants>div')).map(
    (row) => row.textContent,
  );
  expect(parties).toEqual(['Frombob@example.com', 'ToMe, (508) 555-1234 (+15085551234)']);
  const reaction = container.querySelector<HTMLButtonElement>('[data-testid="message-reactions"] button');
  expect(reaction?.textContent).toBe('❤️ 1');
  await act(async () => reaction?.click());
  const reactionDetails = document.querySelector('[role="dialog"]');
  expect(reactionDetails?.querySelector('a[href$="/contact/reaction-person"]')?.textContent).toBe('Avery Chen');
  expect(reactionDetails?.querySelector('time')?.getAttribute('datetime')).toBe('1970-01-01T00:00:00.001Z');
  expect(container.textContent).toContain('Not on this Mac');
  expect(container.textContent).toContain('Copying…');
  // No mail-only parts: labels, an Open in button or download wording.
  expect(container.querySelector('.content-inspector__labels')).toBeNull();
  const buttons = Array.from(container.querySelectorAll('button'));
  expect(buttons.map((b) => b.textContent)).toEqual(
    expect.arrayContaining(['Reveal in Finder', 'Retry copy', 'Cancel copy']),
  );
  expect(buttons.some((b) => b.textContent === 'Retry download' || b.textContent?.startsWith('Open in'))).toBe(false);
  await act(async () => buttons.find((b) => b.textContent === 'Retry copy')!.click());
  expect(actions).toEqual([['offloaded', 'retry']]);
});
it('renders Apple Mail with its mailbox and flags, and asks Mail to fetch a server-only part', async () => {
  const base = detail('first');
  const d: AppleMailDetail = {
    id: base.id,
    accountId: 'a',
    accountLabel: 'Work',
    title: 'Invoice',
    preview: '',
    timestamp: null,
    context: 'work',
    bodyMd: 'Body',
    bodyStatus: 'ok',
    bodyFormat: 'html',
    enabled: true,
    fields: [],
    source: 'apple-mail',
    deepLinkUri: null,
    mailbox: 'INBOX',
    read: false,
    flagged: true,
    participants: [
      { role: 'sender', name: 'Anna', address: 'anna@example.com', contact: null },
      { role: 'cc', name: '', address: 'bob@example.com', contact: null },
      { role: 'cc', name: 'Anna', address: 'anna@example.com', contact: null },
      { role: 'bcc', name: 'Bea', address: 'bea@example.com', contact: null },
    ],
    attachments: [
      {
        id: 'server',
        filename: 'report.pdf',
        mimeType: 'application/pdf',
        size: 10,
        bytes: null,
        state: 'not-downloaded',
        error: 'not-downloaded',
      },
    ],
  };
  setBriefForTests({
    inspectContent: async () => d,
    attachmentAction: async () => {},
    composeAccounts: async () => [],
  });
  mount();
  await act(async () => {});
  const metadata = container.querySelector<HTMLDetailsElement>('.content-inspector__metadata')!;
  expect(metadata.open).toBe(false);
  expect(metadata.textContent).toContain('MailboxINBOX');
  expect(metadata.textContent).toContain('Source statusUnread · Flagged');
  expect(
    Array.from(container.querySelectorAll('.content-inspector__participants dt')).map((t) => t.textContent),
  ).toEqual(['From', 'Cc', 'Bcc']);
  expect(
    Array.from(container.querySelectorAll('.content-inspector__participants dd')).map((t) => t.textContent),
  ).toEqual(['Anna · anna@example.com', 'bob@example.com, Anna · anna@example.com', 'Bea · bea@example.com']);
  expect(container.textContent).toContain('Download this attachment in Mail, then Retry.');
  expect(
    Array.from(container.querySelectorAll('button')).some(
      (b) => (b.getAttribute('aria-label') ?? b.textContent) === 'Retry download',
    ),
  ).toBe(true);
  expect(container.querySelector('[data-testid="message-chat"]')).toBeNull();
});
it('renders retained Gmail receivers and omits missing roles', async () => {
  const d = detail('first');
  d.enabled = false;
  d.participants = [
    { role: 'sender', name: 'Ada', address: 'ada@example.com', contact: null },
    { role: 'to', name: 'Bob', address: 'bob@example.com', contact: null },
    { role: 'to', name: 'Cee', address: 'cee@example.com', contact: null },
    { role: 'cc', name: 'Bob', address: 'bob@example.com', contact: null },
  ];
  setBriefForTests({ inspectContent: async () => d });
  mount();
  await act(async () => {});
  const rows = Array.from(container.querySelectorAll('.content-inspector__participants>div'));
  expect(rows.map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent])).toEqual([
    ['From', 'Ada · ada@example.com'],
    ['To', 'Bob · bob@example.com, Cee · cee@example.com'],
    ['Cc', 'Bob · bob@example.com'],
  ]);
  expect(container.textContent).toContain('Readable body');
  expect(container.textContent).not.toContain('Bcc');
});
it('renders WhatsApp group receivers on one row and never invents a Cc role', async () => {
  const base = detail('first');
  const d: WhatsappDetail = {
    ...base,
    source: 'whatsapp',
    direction: 'incoming',
    chat: { name: 'Family', kind: 'group', contact: null },
    participants: [
      { role: 'sender', self: false, name: 'Ana', address: '+14155550001', contact: null },
      { role: 'to', self: true, name: null, address: '+14155550002', contact: null },
      { role: 'to', self: false, name: 'Bob', address: '+14155550003', contact: null },
    ],
    quoted: null,
    forwarded: false,
    editedAt: null,
    deleted: null,
    reactions: [],
    attachments: [],
  };
  setBriefForTests({ inspectContent: async () => d });
  mount();
  await act(async () => {});
  const rows = Array.from(container.querySelectorAll('.content-inspector__participants>div'));
  expect(rows.map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent])).toEqual([
    ['From', 'Ana · +14155550001'],
    ['To', 'Me, Bob · +14155550003'],
  ]);
  expect(container.querySelectorAll('.content-inspector__participants dt')).toHaveLength(2);
});
it('renders a note without mail or message parts', async () => {
  const base = detail('first');
  const d: AppleNotesDetail = {
    id: base.id,
    accountId: null,
    accountLabel: null,
    title: 'Standup',
    preview: '',
    timestamp: null,
    context: 'ambiguous',
    bodyMd: 'Agenda',
    bodyStatus: 'ok',
    bodyFormat: 'html',
    enabled: false,
    fields: [{ label: 'Folder', value: 'Room 4' }],
    source: 'apple-notes',
    deepLinkUri: null,
    participants: ['Anna', 'Bob'],
  };
  setBriefForTests({ inspectContent: async (): Promise<InspectionDetail> => d });
  mount();
  await act(async () => {});
  expect(container.querySelector('h1')?.textContent).toBe('Standup');
  expect(
    Array.from(container.querySelectorAll('.content-inspector__participants dd')).map((t) => t.textContent),
  ).toEqual(['Anna', 'Bob']);
  expect(container.textContent).toContain('Room 4');
  expect(container.querySelector('.content-inspector__attachments')).toBeNull();
});
it('explains a message body too large to show instead of printing its code', async () => {
  const d = detail('big');
  d.attachments = [
    {
      id: 'body',
      filename: 'Message body (html)',
      mimeType: 'text/html',
      size: 40_000_000,
      bytes: 40_000_000,
      state: 'downloaded',
      error: 'mail-body-envelope-limit',
    },
  ];
  setBriefForTests({ inspectContent: async () => d, attachmentAction: async () => {} });
  mount();
  await act(async () => {});
  expect(container.textContent).toContain('Too large to show in Brief; Reveal in Finder to open it.');
  expect(container.textContent).not.toContain('mail-body-envelope-limit');
  // Reveal and Save a copy are in the chip's menu (unify-inbox-reader-headers D4).
  expect(container.querySelector('[aria-label="File actions"]')).not.toBeNull();
});
it('keeps an available copy revealable after a repeatable local naming error', async () => {
  const d = detail('first');
  d.attachments = [
    {
      id: 'file',
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      size: 10,
      bytes: 10,
      state: 'downloaded',
      error: null,
    },
  ];
  const action = vi.fn().mockRejectedValueOnce(Error('Local naming failed')).mockResolvedValue(undefined);
  setBriefForTests({ inspectContent: async () => d, attachmentAction: action });
  mount();
  await act(async () => {});
  await revealFromMenu();
  expect(container.textContent).toContain('Local naming failed');
  expect(container.querySelector<HTMLButtonElement>('[aria-label="File actions"]')!.disabled).toBe(false);
  await revealFromMenu();
  expect(action).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('report.pdf');
});

// Value: protects=the Content reader's explicit Delete from Brief and its truthful status; fails_when=the control is
// missing, the mail provider Delete placeholder becomes enabled, a retained record reads current, or a purge accepted in
// another window leaves source content on screen; seam=bridge fake with a captured onSourceEvidencePurged listener.
it('offers Delete from Brief beside the disabled mail Delete placeholder and labels a record deleted at source', async () => {
  const retained = detail('first');
  retained.sourceStatus = {
    state: 'deleted-at-source',
    epoch: 1,
    reason: 'source-deleted',
    sourceDeletedAt: null,
    observedAt: Date.UTC(2026, 9, 2),
  };
  setBriefForTests({ inspectContent: async () => retained, onSourceEvidencePurged: () => () => undefined });
  mount();
  await act(async () => {});
  const remove = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Delete from Brief')!;
  expect(remove).toBeUndefined();
  expect(container.querySelector('[data-testid="source-status-note"]')?.textContent).toContain('Deleted at source');
  // The provider placeholder stays a disabled item in the message's More menu.
  const more = container.querySelector('[aria-label="Show more"]') as HTMLButtonElement;
  await act(async () => {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const items = document.querySelectorAll('[role="menuitem"]');
  expect(items[items.length - 1]?.textContent).toContain('Delete from Brief');
  expect(document.querySelectorAll('[data-testid="source-record-delete"]')).toHaveLength(1);
  const providerDelete = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
    (item) => item.textContent === 'Delete',
  );
  expect(providerDelete?.getAttribute('data-disabled')).not.toBeNull();
});

it('drops a record’s content at once when Delete from Brief is accepted in another window, and shows its cleanup', async () => {
  let purged!: (change: { recordIds: string[]; accountIds: string[] }) => void;
  const shown = detail('first');
  shown.title = 'Secret retained title';
  let gone = false;
  const progress = vi.fn(async () => ({
    jobId: '7b0f7c64-1d38-4c64-8c1d-5d8c3f0f2b10',
    source: 'gmail',
    status: 'pending' as const,
    errorCode: null,
  }));
  setBriefForTests({
    inspectContent: async () => (gone ? null : shown),
    sourceRecordPurgeProgress: progress,
    onSourceDataChanged: () => () => undefined,
    onSourceEvidencePurged: (cb: typeof purged) => {
      purged = cb;
      return () => undefined;
    },
  });
  mount();
  await act(async () => {});
  expect(container.textContent).toContain('Secret retained title');
  // Another account's purge changes nothing here.
  await act(async () => purged({ recordIds: ['other'], accountIds: ['b'] }));
  expect(container.textContent).toContain('Secret retained title');
  gone = true;
  await act(async () => purged({ recordIds: ['first'], accountIds: [] }));
  await act(async () => {});
  const afterPurgeText = container.textContent!;
  expect(afterPurgeText).toContain('Deleted from Brief');
  expect(afterPurgeText).not.toContain('Secret retained title');
  expect(afterPurgeText).not.toContain('Readable body');
  expect(afterPurgeText).toContain('still in progress');
  expect(progress).toHaveBeenCalledWith({ recordId: 'first' });
});

// Value: protects=focus after the user's own Delete from Brief when the broadcast precedes the reply (the Delete control
// unmounts mid-flight); fails_when=focus is left on the page body or the heading only appears after the cleanup read;
// seam=the real dialog with a bridge fake that emits onSourceEvidencePurged before resolving sourceRecordDelete.
it('moves focus to the page’s Deleted from Brief heading when the broadcast arrives before the confirmation’s reply', async () => {
  const { deleteBridge, confirmDeleteFromBrief } = await import('../components/testing/deleteFromBrief.js');
  let gone = false;
  const bridge = deleteBridge('first');
  setBriefForTests({
    ...bridge,
    inspectContent: async () => (gone ? null : detail('first')),
    onSourceDataChanged: () => () => undefined,
    sourceRecordDelete: async (request: { recordId: string; token: string }) => {
      gone = true;
      return bridge.sourceRecordDelete(request);
    },
  });
  mount();
  await act(async () => {});
  await confirmDeleteFromBrief(container);
  const heading = document.activeElement as HTMLElement;
  expect(heading.tagName).toBe('H1');
  expect(heading.textContent).toBe('Deleted from Brief');
  expect(container.querySelectorAll('h1')).toHaveLength(1);
  expect(container.textContent).not.toContain('Readable body');
  expect(container.textContent).toContain('still in progress');
});
