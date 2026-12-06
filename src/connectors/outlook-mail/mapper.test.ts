import { describe, expect, it } from 'vitest';
import { validatePayload } from '../../source/contract';
import { mapOutlookMessage } from './mapper';
import type { GraphAttachmentMeta, GraphMessage } from './graph-client';

const msg = (over: Partial<GraphMessage> = {}): GraphMessage => ({
  id: 'AAMk-1',
  changeKey: 'ck1',
  conversationId: 'conv-1',
  internetMessageId: '<x@contoso.com>',
  parentFolderId: 'f-inbox',
  subject: 'Plan',
  bodyPreview: 'Short preview',
  body: { contentType: 'html', content: '<p>The full body, longer than the preview.</p>' },
  receivedDateTime: '2026-10-01T10:00:00Z',
  sentDateTime: '2026-10-01T09:59:00Z',
  isRead: false,
  isDraft: false,
  flag: { flagStatus: 'flagged' },
  categories: ['Red', 'Blue', 'Red'],
  webLink: 'https://outlook.office365.com/owa/?ItemID=AAMk-1',
  from: { emailAddress: { name: 'Ana Costa', address: 'Ana@Contoso.com' } },
  sender: null,
  toRecipients: [{ emailAddress: { name: 'Me', address: 'me@contoso.com' } }],
  ccRecipients: [],
  bccRecipients: [],
  replyTo: [],
  internetMessageHeaders: [
    { name: 'Received', value: 'a' },
    { name: 'Received', value: 'b' },
  ],
  hasAttachments: true,
  ...over,
});
const folder = { id: 'f-inbox', role: 'inbox' as const, name: 'Inbox', held: true };
const o = { selfEmail: 'me@contoso.com', workDomains: [], ownAddresses: ['me@contoso.com'], personalAddresses: [] };
const attachments: GraphAttachmentMeta[] = [
  {
    id: 'a1',
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: 'deck.pdf',
    contentType: 'application/pdf',
    size: 12,
    isInline: false,
  },
  {
    id: 'a2',
    '@odata.type': '#microsoft.graph.itemAttachment',
    name: 'Fwd',
    contentType: null,
    size: 30,
    isInline: false,
  },
  {
    id: 'a3',
    '@odata.type': '#microsoft.graph.referenceAttachment',
    name: 'Plan',
    contentType: null,
    size: null,
    isInline: false,
    sourceUrl: 'https://contoso.sharepoint.com/plan',
  },
  {
    id: 'a4',
    '@odata.type': '#microsoft.graph.referenceAttachment',
    name: 'Bad',
    contentType: null,
    size: null,
    isInline: false,
    sourceUrl: 'http://x',
  },
];
/** Maps and checks the result against the outlook-mail contract, as every mapped payload must pass it. */
const mapped = (...args: Parameters<typeof mapOutlookMessage>) => {
  const p = mapOutlookMessage(...args);
  validatePayload(p, 'outlook-mail');
  return p;
};

describe('mapOutlookMessage', () => {
  // Value: protects=the star mapping (complete-uat-ws03-chat-threads-stars D7): only `flagged` is Outlook's star, so a
  // completed flag imports as not starred; fails_when=`complete` reads as starred; why_new=PR5; seam=none
  it('reads only a flagged message as starred; a completed flag is not a star', () => {
    expect(mapped(msg({ flag: { flagStatus: 'flagged' } }), folder, [], o).flagged).toBe(true);
    expect(mapped(msg({ flag: { flagStatus: 'complete' } }), folder, [], o).flagged).toBe(false);
    expect(mapped(msg({ flag: { flagStatus: 'notFlagged' } }), folder, [], o).flagged).toBe(false);
  });
  it('maps the full body, never the preview, with roles, flags and folder', () => {
    const p = mapped(msg(), folder, attachments, o);
    expect(p).toMatchObject({
      nativeKey: 'AAMk-1',
      messageId: 'AAMk-1',
      threadId: 'conv-1',
      title: 'Plan',
      bodyFormat: 'html',
      body: '<p>The full body, longer than the preview.</p>',
      preview: 'Short preview',
      isRead: false,
      flagged: true,
      isDraft: false,
      categories: ['Blue', 'Red'],
      providerRevision: 'ck1',
      receivedAt: Date.UTC(2026, 9, 1, 10),
      folder,
    });
    expect(p.participants).toEqual([
      { role: 'sender', kind: 'email', value: 'ana@contoso.com', name: 'Ana Costa' },
      { role: 'to', kind: 'email', value: 'me@contoso.com', name: 'Me' },
    ]);
    expect(p.headers).toHaveLength(2);
  });
  it('maps attachment kinds, keeps only https cloud links, and never fetches a link', () => {
    const p = mapped(msg(), folder, attachments, o);
    expect(p.attachments.map((a) => [a.kind, a.mimeType, a.link])).toEqual([
      ['file', 'application/pdf', null],
      ['item', 'message/rfc822', null],
      ['reference', 'application/octet-stream', 'https://contoso.sharepoint.com/plan'],
      ['reference', 'application/octet-stream', null],
    ]);
  });
  it('fails a body that is only the truncated preview (D140)', () => {
    const preview = 'x'.repeat(255);
    expect(() =>
      mapOutlookMessage(msg({ bodyPreview: preview, body: { contentType: 'text', content: preview } }), folder, [], o),
    ).toThrow('outlook-mail-body-fallback');
  });
  it('marks an empty body as source-empty, and requires a received time', () => {
    expect(
      mapped(msg({ body: { contentType: 'text', content: '  ' }, bodyPreview: '' }), folder, [], o).bodyStatus,
    ).toBe('source-empty');
    expect(() => mapOutlookMessage(msg({ receivedDateTime: null }), folder, [], o)).toThrow(
      'outlook-mail-missing-received-time',
    );
  });
  it("classifies a counterpart at the work account's own domain as work", () => {
    expect(mapped(msg(), folder, [], o).context).toBe('work');
  });
  it('keeps From as the sender role, a different Sender as on-behalf-of, and Reply-To', () => {
    const p = mapped(
      msg({
        sender: { emailAddress: { name: 'Assistant', address: 'Asst@Contoso.com' } },
        replyTo: [{ emailAddress: { name: 'Team', address: 'team@contoso.com' } }],
      }),
      folder,
      [],
      o,
    );
    expect(p.participants[0]).toEqual({ role: 'sender', kind: 'email', value: 'ana@contoso.com', name: 'Ana Costa' });
    expect(p.onBehalfOf).toEqual({ address: 'asst@contoso.com', name: 'Assistant' });
    expect(p.replyTo).toEqual([{ address: 'team@contoso.com', name: 'Team' }]);
    expect(mapped(msg(), folder, [], o)).toMatchObject({ onBehalfOf: null, replyTo: [] });
  });
  it('drops a non-https web link', () => {
    expect(mapped(msg({ webLink: 'ms-outlook://x' }), folder, [], o).deepLink).toBeUndefined();
  });
  it("drops only the link the payload's https rule refuses, and the payload stays valid", () => {
    const p = mapped(
      msg({ webLink: 'https://localhost/x' }),
      folder,
      [
        {
          id: 'r1',
          '@odata.type': '#microsoft.graph.referenceAttachment',
          name: 'Creds',
          contentType: null,
          size: null,
          isInline: false,
          sourceUrl: 'https://user@host.com/x',
        },
      ],
      o,
    );
    expect(p.deepLink).toBeUndefined();
    expect(p.attachments).toEqual([
      {
        attachmentId: 'r1',
        kind: 'reference',
        filename: 'Creds',
        mimeType: 'application/octet-stream',
        size: null,
        isInline: false,
        contentId: null,
        link: null,
      },
    ]);
  });
});
