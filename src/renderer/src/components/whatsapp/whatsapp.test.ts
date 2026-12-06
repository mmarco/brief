// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WhatsappPairDialog, qrPath } from './WhatsappPairDialog';
import { whatsappAccountActions } from './WhatsappAccountRows';
import { WhatsappDetailView } from '../content-detail/WhatsappDetail';
import type { WhatsappDetail } from '../../../../shared/web/sourceInspection';
import type { WhatsappPairingEvent } from '../../../../shared/web/whatsappPairing';
import { setBriefForTests } from '../../lib/brief.js';
import { AttachmentAutoFetchContext } from '../content-detail/attachmentAutoFetch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
afterEach(() => {
  container?.remove();
});
function render(node: React.ReactElement): void {
  container = document.createElement('div');
  document.body.append(container);
  act(() => {
    createRoot(container).render(node);
  });
}

describe('WhatsappPairDialog', () => {
  it('shows the unofficial-client notice first, then draws each code as SVG and swaps it on rotation', () => {
    let emit: (e: WhatsappPairingEvent) => void = () => undefined;
    setBriefForTests({
      onWhatsappPairing: (cb: typeof emit) => {
        emit = cb;
        return () => undefined;
      },
    });
    const onCancel = vi.fn();
    render(React.createElement(WhatsappPairDialog, { onCancel, onClose: () => undefined }));
    expect(container.querySelector('[data-testid="whatsapp-unofficial-notice"]')?.textContent).toMatch(
      /not affiliated with WhatsApp or Meta/,
    );
    expect(container.querySelector('[data-testid="whatsapp-qr"]')).toBeNull();
    const modules = [
      [true, false],
      [false, true],
    ];
    act(() => emit({ pairingId: 'p', state: 'code', modules }));
    const path = container.querySelector('[data-testid="whatsapp-qr"] path')?.getAttribute('d');
    expect(path).toBe(qrPath(modules));
    expect(container.innerHTML).not.toMatch(/<script|fixture-qr/);
    act(() =>
      emit({
        pairingId: 'p',
        state: 'code',
        modules: [
          [false, true],
          [true, false],
        ],
      }),
    );
    expect(container.querySelector('[data-testid="whatsapp-qr-rotated"]')).not.toBeNull();
    (container.querySelector('[data-testid="whatsapp-pair-cancel"]') as HTMLButtonElement).click();
    expect(onCancel).toHaveBeenCalled();
    act(() => emit({ pairingId: 'p', state: 'connected' }));
    expect(container.querySelector('[data-testid="whatsapp-qr"]')).toBeNull();
    expect(container.querySelector('[data-testid="whatsapp-connected"]')).not.toBeNull();
    act(() => emit({ pairingId: 'p', state: 'failed', error: 'account-mismatch', expectedNumber: '+14155552699' }));
    expect(container.querySelector('[data-testid="whatsapp-pair-error"]')?.textContent).toContain('+14155552699');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('whatsapp-pair-close');
  });
});

describe('WhatsApp account actions', () => {
  it('offers only what each state allows', () => {
    expect(whatsappAccountActions({ id: 'a', state: 'connected', count: 3 })).toEqual(['disconnect']);
    expect(whatsappAccountActions({ id: 'a', state: 'importing', count: 3 })).toEqual(['cancel', 'disconnect']);
    expect(whatsappAccountActions({ id: 'a', state: 'link-lost', count: 3 })).toEqual(['relink', 'disconnect']);
    expect(whatsappAccountActions({ id: 'a', state: 'disconnected-retained', count: 3 })).toEqual(['relink', 'delete']);
    expect(whatsappAccountActions({ id: 'a', state: 'cleanup-pending', count: 3 })).toEqual([]);
  });
});

describe('WhatsappDetailView', () => {
  const base: WhatsappDetail = {
    id: 'r',
    source: 'whatsapp',
    accountId: 'a',
    accountLabel: '+14155552699',
    title: null,
    preview: 'hi',
    timestamp: 1,
    context: 'personal',
    bodyMd: 'See you at 8',
    bodyStatus: 'ok',
    bodyFormat: 'text',
    enabled: true,
    fields: [{ label: 'Chat JID', value: 'x' }],
    direction: 'incoming',
    chat: { name: 'Family', kind: 'group', contact: null },
    participants: [
      { role: 'sender', self: false, name: 'Ana', address: '+14155552671', contact: null },
      { role: 'to', self: true, name: null, address: '+14155552699', contact: null },
    ],
    quoted: { messageId: 'q', sender: 'Ben', senderContact: null, preview: 'Dinner?' },
    forwarded: false,
    editedAt: null,
    deleted: null,
    reactions: [{ emoji: '👍', sender: 'Me', self: true, contact: null, timestamp: 2 }],
    attachments: [
      {
        id: 'm1',
        mediaType: 'video',
        filename: '',
        mimeType: 'video/mp4',
        size: 1,
        bytes: null,
        state: 'unavailable',
        error: 'whatsapp-media-over-limit',
      },
    ],
  };

  it('shows parties with names, the group chat, the quote, reactions and why media is unavailable (no Retry over the limit)', () => {
    render(React.createElement(WhatsappDetailView, { detail: base, onAttachment: () => undefined }));
    expect(container.textContent).toContain('Ana · +14155552671');
    expect(container.querySelector('.content-inspector__participants')?.textContent).not.toContain('+14155552699');
    expect(container.querySelector('span[title="+14155552699"]')?.textContent).toBe('Me');
    expect(container.querySelector('[data-testid="whatsapp-chat"]')?.textContent).toContain('Group chat');
    expect(container.querySelector('[data-testid="whatsapp-quote"]')?.textContent).toContain('Dinner?');
    expect(container.textContent).toContain('Larger than WhatsApp allows Brief to download');
    expect(container.textContent).not.toContain('Retry download');
  });

  it('a deleted message says who deleted it and when, and shows no text, quote, reactions or media', () => {
    render(
      React.createElement(WhatsappDetailView, {
        detail: { ...base, bodyMd: null, deleted: { at: 5, reason: 'sender-deleted' } },
        onAttachment: () => undefined,
      }),
    );
    expect(container.querySelector('[data-testid="whatsapp-deleted"]')?.textContent).toMatch(
      /deleted by the sender for everyone/,
    );
    expect(container.textContent).not.toMatch(/See you at 8|Dinner\?|👍|Media/);
  });

  // Value: protects=a message deleted at source after the upgrade shows the content Brief kept, labelled, instead of
  // claiming Brief kept only who and when; fails_when=the retained text, quote, reactions or files are hidden or the
  // copy denies them; seam=WhatsappDetailView with the reader's retained detail shape.
  it('a message deleted at source after Brief kept versions shows what Brief imported, with who deleted it and when', () => {
    render(
      React.createElement(WhatsappDetailView, {
        detail: { ...base, deleted: { at: 5, reason: 'sender-deleted' } },
        onAttachment: () => undefined,
      }),
    );
    const notice = container.querySelector('[data-testid="whatsapp-deleted"]')?.textContent ?? '';
    expect(notice).toMatch(/deleted by the sender for everyone/);
    expect(notice).toContain('Below is what Brief imported before the deletion');
    expect(notice).not.toContain('who and when');
    expect(container.textContent).toMatch(/See you at 8/);
    expect(container.textContent).toContain('Dinner?');
    expect(container.textContent).toContain('👍');
  });

  it('keeps a deleted message visible without offering a new media transfer', () => {
    const onAttachment = vi.fn();
    setBriefForTests({
      onConnectorStatusChanged: () => () => undefined,
      contentMedia: async () => null,
      releaseContentMedia: async () => undefined,
    });
    render(
      React.createElement(WhatsappDetailView, {
        detail: {
          ...base,
          deleted: { at: 5, reason: 'sender-deleted' },
          attachments: [
            {
              id: 'm2',
              mediaType: 'image',
              filename: '',
              mimeType: 'image/jpeg',
              size: 25_000_000,
              bytes: null,
              state: 'on-demand',
              error: null,
            },
          ],
        },
        onAttachment,
      }),
    );
    const download = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Download',
    );
    expect(download?.disabled).toBe(true);
    expect(onAttachment).not.toHaveBeenCalled();
  });

  it('on-demand media waits for explicit Download, which a disconnected account cannot start', () => {
    const older = {
      ...base,
      attachments: [
        {
          id: 'm2',
          mediaType: 'image',
          filename: '',
          mimeType: 'image/jpeg',
          size: 1,
          bytes: null,
          state: 'on-demand' as const,
          error: null,
        },
        {
          id: 'm3',
          mediaType: 'image',
          filename: '',
          mimeType: 'image/jpeg',
          size: 1,
          bytes: 1,
          state: 'downloaded' as const,
          error: null,
        },
      ],
    };
    const onAttachment = vi.fn();
    render(React.createElement(WhatsappDetailView, { detail: older, onAttachment }));
    expect(onAttachment).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Download this media when you need it.');
    act(() =>
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === 'Download')!
        .click(),
    );
    expect(onAttachment).toHaveBeenCalledWith('m2', 'fetch');
    const off = vi.fn();
    render(React.createElement(WhatsappDetailView, { detail: { ...older, enabled: false }, onAttachment: off }));
    expect(off).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Reconnect to download this media.');
  });

  it('does not ask for other media when Knowledge opens an exact attachment', () => {
    const onAttachment = vi.fn();
    render(
      React.createElement(
        AttachmentAutoFetchContext.Provider,
        { value: false },
        React.createElement(WhatsappDetailView, {
          detail: {
            ...base,
            attachments: [
              {
                id: 'm2',
                mediaType: 'image',
                filename: 'photo.jpg',
                mimeType: 'image/jpeg',
                size: 1,
                bytes: null,
                state: 'on-demand',
                error: null,
              },
            ],
          },
          onAttachment,
        }),
      ),
    );
    expect(onAttachment).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Queued to download now that you opened this message.');
  });

  it('expired media waits for explicit recovery, while media absent from the phone has no action', () => {
    const media = (id: string, error: string) => ({
      id,
      mediaType: 'image',
      filename: '',
      mimeType: 'image/jpeg',
      size: 1,
      bytes: null,
      state: 'unavailable' as const,
      error,
    });
    const onAttachment = vi.fn();
    render(
      React.createElement(WhatsappDetailView, {
        detail: {
          ...base,
          attachments: [media('e', 'whatsapp-media-expired'), media('g', 'whatsapp-media-not-on-phone')],
        },
        onAttachment,
      }),
    );
    expect(onAttachment).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Your phone no longer has this file.');
    // Only the expired one offers phone recovery.
    expect(
      [...container.querySelectorAll<HTMLButtonElement>('.content-inspector__attachments button')]
        .filter((button) => !button.disabled)
        .map((button) => button.textContent),
    ).toEqual(['Recover media']);
    act(() =>
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === 'Recover media')!
        .click(),
    );
    expect(onAttachment).toHaveBeenCalledWith('e', 'fetch');
    expect(container.querySelectorAll('button.reader-attachment:disabled').length).toBe(2);
  });
});
