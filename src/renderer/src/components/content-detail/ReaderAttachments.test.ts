// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { MailAttachments } from './MailDetail';
import { MessageAttachments } from './MessageDetail';
import { SlackFiles } from './SlackDetail';
import { WhatsappAttachments } from './WhatsappDetail';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// Mail draws chips, with its own tests (MailAttachmentChips.test.ts; unify-inbox-reader-headers D4).
const sources = [
  {
    name: 'Messages',
    Component: MessageAttachments,
    ready: 'copied',
    active: 'copying',
    verb: 'copy',
    reconnect: 'Reconnect to retry',
  },
  {
    name: 'Slack',
    Component: SlackFiles,
    ready: 'downloaded',
    active: 'downloading',
    verb: 'download',
    reconnect: 'Sign in again to retry',
  },
  {
    name: 'WhatsApp',
    Component: WhatsappAttachments,
    ready: 'downloaded',
    active: 'downloading',
    verb: 'download',
    reconnect: 'Reconnect to retry',
  },
] as const;

describe.each(sources)('$name attachment presentation', (source) => {
  it.each(['ready', 'pending', 'active', 'failed', 'disconnected', 'missing', 'cancelled'] as const)(
    'preserves exact actions, filename association and callbacks for %s',
    async (phase) => {
      const host = document.createElement('div');
      document.body.append(host);
      const root = createRoot(host);
      const onAttachment = vi.fn();
      const state =
        phase === 'ready'
          ? source.ready
          : phase === 'active'
            ? source.active
            : phase === 'disconnected'
              ? 'failed'
              : phase;
      const label =
        phase === 'ready'
          ? ['Reveal in Finder', 'Save a copy']
          : phase === 'pending' || phase === 'active'
            ? [`Cancel ${source.verb}`]
            : phase === 'disconnected'
              ? [source.reconnect]
              : [`Retry ${source.verb}`];
      try {
        await act(async () =>
          root.render(
            React.createElement(
              source.Component as typeof MailAttachments,
              {
                // Every adapter consumes these same stored-file fields. Extra native fields are fixture values only.
                attachments: [
                  {
                    id: 'exact-file-id',
                    filename: 'long résumé.txt',
                    name: 'long résumé.txt',
                    mediaType: 'document',
                    mimeType: 'text/plain',
                    size: 20,
                    bytes: null,
                    state,
                    error: null,
                  },
                ] as never,
                enabled: phase !== 'disconnected',
                onAttachment,
                onOpenExternal: vi.fn(),
                opened: false,
              } as never,
            ),
          ),
        );
        const buttons = [...host.querySelectorAll<HTMLButtonElement>('button:not(.reader-attachment)')];
        expect(buttons.map((button) => button.textContent)).toEqual(label);
        expect(onAttachment).not.toHaveBeenCalled();
        for (const [index, button] of buttons.entries()) {
          const filename = document.getElementById(button.getAttribute('aria-describedby')!);
          expect(filename?.textContent).toContain('long résumé.txt');
          button.focus();
          expect(onAttachment).not.toHaveBeenCalled();
          await act(async () => button.click());
          if (phase === 'disconnected') {
            expect(button.disabled).toBe(true);
            expect(onAttachment).not.toHaveBeenCalled();
          } else {
            expect(onAttachment).toHaveBeenLastCalledWith(
              'exact-file-id',
              phase === 'ready'
                ? index === 0
                  ? 'reveal'
                  : 'save-copy'
                : phase === 'active' || phase === 'pending'
                  ? 'cancel'
                  : 'retry',
            );
            onAttachment.mockClear();
          }
        }
        expect(host.querySelector('[role="status"]')?.textContent ?? null).toBe(
          phase === 'active' ? (source.verb === 'copy' ? 'Copying…' : 'Downloading…') : null,
        );
      } finally {
        await act(async () => root.unmount());
        host.remove();
      }
    },
  );
});

it.each([
  { Component: SlackFiles, error: 'slack-file-not-downloadable', text: 'Slack has no file to download' },
  { Component: WhatsappAttachments, error: 'whatsapp-media-over-limit', text: 'Larger than WhatsApp allows' },
  { Component: WhatsappAttachments, error: 'whatsapp-media-not-on-phone', text: 'Your phone no longer has' },
])('keeps terminal file $error unavailable without Retry', async ({ Component, error, text }) => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onAttachment = vi.fn();
  try {
    await act(async () =>
      root.render(
        React.createElement(
          Component as typeof MailAttachments,
          {
            attachments: [
              {
                id: 'terminal-file',
                name: 'terminal.txt',
                filename: 'terminal.txt',
                mimeType: 'text/plain',
                mediaType: 'document',
                size: 20,
                bytes: null,
                state: 'unavailable',
                error,
              },
            ] as never,
            enabled: true,
            onAttachment,
            onOpenExternal: vi.fn(),
            opened: false,
          } as never,
        ),
      ),
    );
    expect(host.textContent).toContain(text);
    expect(host.querySelectorAll('button:not(.reader-attachment)')).toHaveLength(0);
    expect(onAttachment).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
