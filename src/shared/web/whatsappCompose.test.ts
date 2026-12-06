import { describe, expect, it } from 'vitest';
import { canonicalWhatsappPartBytes, serializeWhatsappDraft, whatsappSendPreview } from './whatsappCompose';
import type { WhatsappSendSnapshot } from './whatsappSend';

const digest = 'a'.repeat(64);
const file = (id: string, mime = 'image/png', bytes = 12) => ({
  id,
  sha256: digest,
  bytes,
  filename: `${id}.png`,
  mime,
  presentation: 'image' as const,
});
const snapshot = (changes: Partial<WhatsappSendSnapshot> = {}): WhatsappSendSnapshot => ({
  draftId: 'draft-1',
  revision: 3,
  accountId: 'wa:one',
  accountJid: '100@s.whatsapp.net',
  accountGeneration: 4,
  storeBinding: 'store-1',
  targetJid: '200@s.whatsapp.net',
  text: 'Hello',
  mentions: [],
  quote: null,
  files: [],
  ...changes,
});

describe('WhatsApp composition', () => {
  it('keeps Unicode, newlines, backslashes and control-like strings literally', () => {
    const text = 'Hi 🧡\n\\n @someone <>& \u2028';
    const [part] = serializeWhatsappDraft(snapshot({ text }));
    expect(part).toMatchObject({ kind: 'text', text, mentions: [] });
    expect(part?.canonicalContent).toContain('\\\\n @someone');
    expect(serializeWhatsappDraft(snapshot({ text }))).toEqual([part]);
    expect(new TextDecoder().decode(canonicalWhatsappPartBytes(part!))).toBe(part?.canonicalContent);
  });

  it('mentions only selected native identities, leaving typed lookalikes literal', () => {
    const text = '@Alex says hi to @someone';
    const [part] = serializeWhatsappDraft(
      snapshot({ text, mentions: [{ start: 0, end: 5, label: 'Alex', jid: '123@s.whatsapp.net' }] }),
    );
    expect(part).toMatchObject({ kind: 'text', text, mentions: ['123@s.whatsapp.net'] });
  });

  it.each([
    [
      { start: 0, end: 5, label: 'Alex', jid: '123@s.whatsapp.net' },
      { start: 0, end: 5, label: 'Alex', jid: '123@s.whatsapp.net' },
    ],
    [
      { start: 0, end: 5, label: 'Alex', jid: '123@s.whatsapp.net' },
      { start: 4, end: 8, label: 'x', jid: '456@s.whatsapp.net' },
    ],
  ])('refuses repeated or overlapping mention ranges', (...mentions) => {
    expect(() => serializeWhatsappDraft(snapshot({ text: '@Alex hi', mentions }))).toThrow('invalid-whatsapp-mention');
  });

  it('sends text once, then files in display order, with quote and mentions only on text', () => {
    const quote = {
      accountId: 'wa:one',
      chatJid: '200@s.whatsapp.net',
      recordId: 'record-1',
      messageId: 'native-1',
      senderJid: '300@s.whatsapp.net',
      recordRevision: 1,
    };
    const input = snapshot({
      text: '@Alex hi',
      mentions: [{ start: 0, end: 5, label: 'Alex', jid: '123@s.whatsapp.net' }],
      quote,
      files: [file('first'), file('second')],
    });
    const parts = serializeWhatsappDraft(input);
    expect(parts.map((part) => part.kind)).toEqual(['text', 'file', 'file']);
    expect(parts.map((part) => part.quote)).toEqual([quote, null, null]);
    expect(parts.map((part) => part.mentions)).toEqual([['123@s.whatsapp.net'], [], []]);
    expect(parts.filter((part) => part.kind === 'file').map((part) => part.file?.id)).toEqual(['first', 'second']);
    expect(whatsappSendPreview(input).parts).toEqual(parts);
  });

  it('puts a file-only quote on the first file', () => {
    const quote = {
      accountId: 'wa:one',
      chatJid: '200@s.whatsapp.net',
      recordId: 'record-1',
      messageId: 'native-1',
      senderJid: '300@s.whatsapp.net',
      recordRevision: 1,
    };
    expect(
      serializeWhatsappDraft(snapshot({ text: '', quote, files: [file('first'), file('second')] })).map(
        (part) => part.quote,
      ),
    ).toEqual([quote, null]);
  });

  it('refuses zero content and enforces the 20-file and 100 MiB boundaries', () => {
    expect(() => serializeWhatsappDraft(snapshot({ text: '' }))).toThrow('empty-whatsapp-draft');
    expect(
      serializeWhatsappDraft(
        snapshot({
          text: '',
          files: Array.from({ length: 20 }, (_, i) => file(`${i}`, 'image/png', 100 * 1024 * 1024)),
        }),
      ).length,
    ).toBe(20);
    expect(() =>
      serializeWhatsappDraft(snapshot({ files: Array.from({ length: 21 }, (_, i) => file(`${i}`)) })),
    ).toThrow('too-many-whatsapp-files');
    expect(() =>
      serializeWhatsappDraft(snapshot({ files: [file('large', 'image/png', 100 * 1024 * 1024 + 1)] })),
    ).toThrow('whatsapp-file-too-large');
  });

  it('shows document fallback for media that cannot be sent natively', () => {
    const input = snapshot({ text: '', files: [file('animated', 'image/gif')] });
    expect(serializeWhatsappDraft(input)[0]).toMatchObject({
      kind: 'file',
      file: { presentation: 'document' },
      fallback: true,
    });
    expect(whatsappSendPreview(input).documentFallbacks).toEqual(['animated']);
  });

  it('refuses private file paths even when a typed caller supplies extra properties', () => {
    const leaked = { ...file('first'), path: '/private/copy' };
    expect(() => serializeWhatsappDraft(snapshot({ files: [leaked] }))).toThrow('invalid-whatsapp-file');
  });

  it('refuses unreviewed native envelope fields on a quote', () => {
    const quote = {
      accountId: 'wa:one',
      chatJid: '200@s.whatsapp.net',
      recordId: 'record-1',
      messageId: 'native-1',
      senderJid: '300@s.whatsapp.net',
      recordRevision: 1,
      nativeEnvelope: 'private',
    };
    expect(() => serializeWhatsappDraft(snapshot({ quote }))).toThrow('invalid-whatsapp-quote');
  });

  it('enforces the helper 64 KiB UTF-8 text boundary', () => {
    expect(() => serializeWhatsappDraft(snapshot({ text: 'é'.repeat(32 * 1024) }))).not.toThrow();
    expect(() => serializeWhatsappDraft(snapshot({ text: 'é'.repeat(32 * 1024) + 'a' }))).toThrow(
      'invalid-whatsapp-snapshot',
    );
  });

  it('refuses both kinds of lone UTF-16 surrogate before producing canonical bytes', () => {
    expect(() => serializeWhatsappDraft(snapshot({ text: 'ok\uD800' }))).toThrow('invalid-whatsapp-snapshot');
    expect(() => serializeWhatsappDraft(snapshot({ text: '\uDC00ok' }))).toThrow('invalid-whatsapp-snapshot');
  });

  it('enforces the helper 32 native-mention limit after identity deduplication', () => {
    const text = '@X '.repeat(33);
    const mentions = Array.from({ length: 33 }, (_, i) => ({
      start: i * 3,
      end: i * 3 + 2,
      label: 'X',
      jid: `${i + 1}@s.whatsapp.net`,
    }));
    expect(() => serializeWhatsappDraft(snapshot({ text, mentions: mentions.slice(0, 32) }))).not.toThrow();
    expect(() => serializeWhatsappDraft(snapshot({ text, mentions }))).toThrow('too-many-whatsapp-mentions');
  });

  it('checks the helper 256-byte store binding including multibyte characters', () => {
    expect(() => serializeWhatsappDraft(snapshot({ storeBinding: 'é'.repeat(128) }))).not.toThrow();
    expect(() => serializeWhatsappDraft(snapshot({ storeBinding: 'é'.repeat(128) + 'a' }))).toThrow(
      'invalid-whatsapp-snapshot',
    );
  });

  it('checks the helper 256-byte quote message ID', () => {
    const quote = {
      accountId: 'wa:one',
      chatJid: '200@s.whatsapp.net',
      recordId: 'record-1',
      messageId: 'é'.repeat(128),
      senderJid: '300@s.whatsapp.net',
      recordRevision: 1,
    };
    expect(() => serializeWhatsappDraft(snapshot({ quote }))).not.toThrow();
    expect(() => serializeWhatsappDraft(snapshot({ quote: { ...quote, messageId: quote.messageId + 'a' } }))).toThrow(
      'invalid-whatsapp-quote',
    );
  });

  it('checks the helper 255-byte display filename', () => {
    const filename = 'é'.repeat(127) + 'a';
    expect(() => serializeWhatsappDraft(snapshot({ files: [{ ...file('first'), filename }] }))).not.toThrow();
    expect(() => serializeWhatsappDraft(snapshot({ files: [{ ...file('first'), filename: filename + 'a' }] }))).toThrow(
      'invalid-whatsapp-file',
    );
  });

  it('checks the helper 255-byte MIME field', () => {
    const mime = `${'a'.repeat(127)}/${'b'.repeat(127)}`;
    expect(() => serializeWhatsappDraft(snapshot({ files: [{ ...file('first'), mime }] }))).not.toThrow();
    expect(() => serializeWhatsappDraft(snapshot({ files: [{ ...file('first'), mime: mime + 'b' }] }))).toThrow(
      'invalid-whatsapp-file',
    );
  });
});
