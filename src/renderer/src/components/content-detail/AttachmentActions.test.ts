// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AttachmentActionProvider } from './AttachmentActions';
import { ContentMedia } from './ContentMedia';
import { MailAttachments } from './MailDetail';
import { MessageAttachments } from './MessageDetail';
import { SlackFiles } from './SlackDetail';
import { WhatsappAttachments } from './WhatsappDetail';
import { setBriefForTests } from '../../lib/brief';
const state = vi.hoisted(() => ({
  manifest: {
    recordId: 'r',
    accountId: 'a',
    grantId: 'grant',
    attachments: [{ id: 'pdf-id', filename: 'contract.pdf', kind: 'pdf', preview: 'unprepared', state: 'downloaded' }],
  },
  loading: false,
  error: false,
}));
const hook = vi.hoisted(() => vi.fn());
vi.mock('../../lib/useContentMedia', () => ({
  useContentMedia: (...args: unknown[]) => {
    hook(...args);
    return state;
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it('delegates a ready PDF filename to the mounted media owner and otherwise reveals the exact file', async () => {
  const host = document.createElement('div'),
    root = createRoot(host),
    openContentPdf = vi.fn().mockResolvedValue(true),
    onAttachment = vi.fn();
  setBriefForTests({ openContentPdf } as never);
  const attachments = [
    {
      id: 'pdf-id',
      filename: 'contract.pdf',
      mimeType: 'application/pdf',
      size: 100,
      bytes: 100,
      state: 'downloaded',
      error: null,
    },
    {
      id: 'txt-id',
      filename: 'notes.txt',
      mimeType: 'text/plain',
      size: 10,
      bytes: 10,
      state: 'downloaded',
      error: null,
    },
  ] as React.ComponentProps<typeof MailAttachments>['attachments'];
  await act(async () =>
    root.render(
      React.createElement(AttachmentActionProvider, {
        children: React.createElement(
          React.Fragment,
          null,
          React.createElement(ContentMedia, { recordId: 'r', accountId: 'a', fileState: 'downloaded' }),
          React.createElement(MailAttachments, { attachments, enabled: true, onAttachment }),
        ),
      }),
    ),
  );
  const filename = (text: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.classList.contains('reader-attachment') && b.textContent?.includes(text),
    )!;
  await act(async () => filename('contract.pdf').click());
  expect(openContentPdf).toHaveBeenCalledWith('grant', 'pdf-id');
  expect(onAttachment).not.toHaveBeenCalled();
  await act(async () => filename('notes.txt').click());
  expect(onAttachment).toHaveBeenCalledWith('txt-id', 'reveal');
  await act(async () => root.unmount());
  setBriefForTests(null);
});
it.each(['loading', 'error', 'context'] as const)(
  'keeps the PDF filename inert during %s without falling back to Reveal or acquiring media',
  async (phase) => {
    const host = document.createElement('div'),
      root = createRoot(host);
    const openContentPdf = vi.fn().mockResolvedValue(true),
      onAttachment = vi.fn();
    setBriefForTests({ openContentPdf } as never);
    hook.mockClear();
    state.loading = phase === 'loading';
    state.error = phase === 'error';
    const attachments = [
      {
        id: 'pdf-id',
        filename: phase === 'context' ? 'contract.bin' : 'contract.pdf',
        mimeType: 'application/pdf',
        size: 100,
        bytes: 100,
        state: 'downloaded',
        error: null,
      },
    ] as React.ComponentProps<typeof MailAttachments>['attachments'];
    try {
      await act(async () =>
        root.render(
          React.createElement(AttachmentActionProvider, {
            children: React.createElement(
              React.Fragment,
              null,
              phase === 'context'
                ? null
                : React.createElement(ContentMedia, { recordId: 'r', accountId: 'a', fileState: 'downloaded' }),
              React.createElement(MailAttachments, { attachments, enabled: true, onAttachment }),
            ),
          }),
        ),
      );
      const filename = host.querySelector<HTMLButtonElement>('.reader-attachment')!;
      expect(filename.disabled).toBe(true);
      expect(filename.title).toMatch(/PDF|preview/i);
      await act(async () => filename.click());
      expect(openContentPdf).not.toHaveBeenCalled();
      expect(onAttachment).not.toHaveBeenCalled();
      if (phase === 'context') expect(hook).not.toHaveBeenCalled();
      // Reveal stays available from the chip's menu (unify-inbox-reader-headers D4).
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>('[aria-label="File actions"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })),
      );
      await act(async () =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
          .find((item) => item.textContent === 'Reveal in Finder')!
          .click(),
      );
      expect(onAttachment).toHaveBeenCalledWith('pdf-id', 'reveal');
    } finally {
      await act(async () => root.unmount());
      state.loading = false;
      state.error = false;
      setBriefForTests(null);
    }
  },
);
it.each([
  ['iMessage', MessageAttachments, 'copied'],
  ['Slack', SlackFiles, 'downloaded'],
  ['WhatsApp', WhatsappAttachments, 'downloaded'],
] as const)('%s context PDF filename cannot silently reveal its file', async (_label, Attachments, ready) => {
  const host = document.createElement('div'),
    root = createRoot(host),
    onAttachment = vi.fn();
  const attachments = [
    {
      id: 'pdf-id',
      filename: 'report.pdf',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 100,
      bytes: 100,
      state: ready,
      error: null,
      mediaType: 'document',
    },
  ];
  await act(async () =>
    root.render(
      React.createElement(AttachmentActionProvider, {
        children: React.createElement(
          Attachments as typeof MailAttachments,
          {
            attachments: attachments as never,
            enabled: true,
            onAttachment,
            onOpenExternal: vi.fn(),
            opened: false,
          } as never,
        ),
      }),
    ),
  );
  try {
    const filename = host.querySelector<HTMLButtonElement>('.reader-attachment')!;
    expect(filename.disabled).toBe(true);
    await act(async () => filename.click());
    expect(onAttachment).not.toHaveBeenCalled();
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === 'Reveal in Finder')!
        .click(),
    );
    expect(onAttachment).toHaveBeenCalledWith('pdf-id', 'reveal');
  } finally {
    await act(async () => root.unmount());
  }
});
it('does not publish a PDF action from a different account manifest for the same record', async () => {
  const host = document.createElement('div'),
    root = createRoot(host),
    onAttachment = vi.fn();
  const attachments = [
    {
      id: 'pdf-id',
      filename: 'contract.pdf',
      mimeType: 'application/pdf',
      size: 100,
      bytes: 100,
      state: 'downloaded',
      error: null,
    },
  ] as React.ComponentProps<typeof MailAttachments>['attachments'];
  try {
    await act(async () =>
      root.render(
        React.createElement(AttachmentActionProvider, {
          children: React.createElement(
            React.Fragment,
            null,
            React.createElement(ContentMedia, { recordId: 'r', accountId: 'another-account', fileState: 'downloaded' }),
            React.createElement(MailAttachments, { attachments, enabled: true, onAttachment }),
          ),
        }),
      ),
    );
    expect(host.querySelector<HTMLButtonElement>('.reader-attachment')!.disabled).toBe(true);
    expect(onAttachment).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
it('withdraws a previously ready PDF action when media preparation becomes unavailable', async () => {
  const host = document.createElement('div'),
    root = createRoot(host),
    onAttachment = vi.fn();
  const openContentPdf = vi.fn().mockResolvedValue(true);
  setBriefForTests({ openContentPdf } as never);
  const attachments = [
    {
      id: 'pdf-id',
      filename: 'contract.pdf',
      mimeType: 'application/pdf',
      size: 100,
      bytes: 100,
      state: 'downloaded',
      error: null,
    },
  ] as React.ComponentProps<typeof MailAttachments>['attachments'];
  const render = () =>
    act(async () =>
      root.render(
        React.createElement(AttachmentActionProvider, {
          children: React.createElement(
            React.Fragment,
            null,
            React.createElement(ContentMedia, { recordId: 'r', accountId: 'a', fileState: 'downloaded' }),
            React.createElement(MailAttachments, { attachments, enabled: true, onAttachment }),
          ),
        }),
      ),
    );
  try {
    await render();
    expect(host.querySelector<HTMLButtonElement>('.reader-attachment')!.disabled).toBe(false);
    state.loading = true;
    await render();
    const filename = host.querySelector<HTMLButtonElement>('.reader-attachment')!;
    expect(filename.disabled).toBe(true);
    await act(async () => filename.click());
    expect(openContentPdf).not.toHaveBeenCalled();
    expect(onAttachment).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    state.loading = false;
    setBriefForTests(null);
  }
});
