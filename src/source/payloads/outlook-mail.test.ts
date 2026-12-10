import { describe, expect, it } from 'vitest';
import { SourceContractError } from '../checks';
import { validateOutlookMailPayload, type OutlookMailPayload } from './outlook-mail';

const base = (): OutlookMailPayload => ({
  source: 'outlook-mail',
  nativeKey: 'AAMk-1',
  messageId: 'AAMk-1',
  threadId: 'conv-1',
  internetMessageId: '<a@b>',
  context: 'work',
  title: 'Subject',
  timestamp: 100,
  sentAt: 90,
  receivedAt: 100,
  body: '<p>Hi</p>',
  bodyFormat: 'html',
  bodyStatus: 'ok',
  preview: 'Hi',
  deepLink: 'https://outlook.office365.com/owa/?ItemID=x',
  participants: [{ role: 'sender', kind: 'email', value: 'ana@contoso.com', name: 'Ana' }],
  folder: { id: 'f-inbox', role: 'inbox', name: 'Inbox', held: true },
  isRead: false,
  flagged: true,
  isDraft: false,
  categories: ['Blue'],
  onBehalfOf: { address: 'assistant@contoso.com', name: null },
  replyTo: [{ address: 'team@contoso.com', name: 'Team' }],
  headers: [
    { name: 'Received', value: 'a' },
    { name: 'Received', value: 'b' },
  ],
  attachments: [
    {
      attachmentId: 'at-1',
      kind: 'file',
      filename: 'a.pdf',
      mimeType: 'application/pdf',
      size: 10,
      isInline: false,
      contentId: null,
      link: null,
    },
    {
      attachmentId: 'at-2',
      kind: 'reference',
      filename: 'Plan',
      mimeType: 'application/octet-stream',
      size: null,
      isInline: false,
      contentId: null,
      link: 'https://contoso.sharepoint.com/x',
    },
  ],
});
const refusal = (edit: (p: Record<string, unknown>) => void): string | null => {
  const p = structuredClone(base()) as unknown as Record<string, unknown>;
  edit(p);
  try {
    validateOutlookMailPayload(p);
    return null;
  } catch (e) {
    return e instanceof SourceContractError ? e.code : String(e);
  }
};

describe('validateOutlookMailPayload', () => {
  it('accepts a full message, duplicate headers included', () => expect(refusal(() => {})).toBeNull());
  it('keeps the first key of a message whose id a move changed (review 14.1, finding 4)', () =>
    expect(refusal((p) => (p.nativeKey = 'other'))).toBeNull());
  it('refuses an unknown folder role', () =>
    expect(refusal((p) => ((p.folder as { role: string }).role = 'clutter'))).toBe('invalid-folder-role'));
  it('allows a folder without a role', () =>
    expect(refusal((p) => ((p.folder as { role: null }).role = null))).toBeNull());
  it('refuses a non-boolean flag', () => expect(refusal((p) => (p.isRead = 1))).toBe('invalid-flag'));
  it('refuses duplicate attachment ids', () =>
    expect(refusal((p) => ((p.attachments as Array<{ attachmentId: string }>)[1]!.attachmentId = 'at-1'))).toBe(
      'duplicate-attachment-id',
    ));
  it('refuses a link on a file attachment', () =>
    expect(refusal((p) => ((p.attachments as Array<{ link: string | null }>)[0]!.link = 'https://x'))).toBe(
      'invalid-attachment-link',
    ));
  it('refuses a non-https cloud link', () =>
    expect(refusal((p) => ((p.attachments as Array<{ link: string | null }>)[1]!.link = 'http://x'))).toBe(
      'invalid-attachment-link',
    ));
  it('refuses a non-https deep link', () =>
    expect(refusal((p) => (p.deepLink = 'ms-outlook://x'))).toBe('invalid-deep-link'));

  type Mutable = Record<string, unknown>;
  const folder = (p: Mutable): Mutable => p.folder as Mutable;
  const attachment = (p: Mutable, i: number): Mutable => (p.attachments as Mutable[])[i]!;

  it('refuses a non-boolean held', () => expect(refusal((p) => (folder(p).held = 'yes'))).toBe('invalid-folder-held'));
  it('refuses a non-boolean flagged and isDraft', () => {
    expect(refusal((p) => (p.flagged = 'flagged'))).toBe('invalid-flag');
    expect(refusal((p) => (p.isDraft = null))).toBe('invalid-flag');
  });
  it('refuses an unknown attachment kind', () =>
    expect(refusal((p) => (attachment(p, 0).kind = 'inline'))).toBe('invalid-attachment-kind'));
  it('refuses a negative or fractional attachment size', () => {
    expect(refusal((p) => (attachment(p, 0).size = -1))).toBe('invalid-attachment-size');
    expect(refusal((p) => (attachment(p, 0).size = 1.5))).toBe('invalid-attachment-size');
  });
  it('refuses a non-boolean isInline', () =>
    expect(refusal((p) => (attachment(p, 0).isInline = 0))).toBe('invalid-attachment-inline'));

  describe('https links', () => {
    for (const link of ['https://', 'https://user@host.com/x', 'https://localhost/x']) {
      it(`refuses ${link} as a cloud link and as a deep link`, () => {
        expect(refusal((p) => (attachment(p, 1).link = link))).toBe('invalid-attachment-link');
        expect(refusal((p) => (p.deepLink = link))).toBe('invalid-deep-link');
      });
    }
    it('accepts an https link on a named host', () => {
      expect(refusal((p) => (attachment(p, 1).link = 'https://contoso.sharepoint.com/x'))).toBeNull();
      expect(refusal((p) => (p.deepLink = 'https://contoso.sharepoint.com/x'))).toBeNull();
    });
  });

  describe('on-behalf-of and reply-to', () => {
    it('accepts no on-behalf-of sender and an empty reply-to', () =>
      expect(
        refusal((p) => {
          p.onBehalfOf = null;
          p.replyTo = [];
        }),
      ).toBeNull());
    it('refuses a malformed on-behalf-of sender', () => {
      expect(refusal((p) => (p.onBehalfOf = 'assistant@contoso.com'))).toBe('invalid-on-behalf-of');
      expect(refusal((p) => (p.onBehalfOf = { address: '', name: null }))).toBe('invalid-on-behalf-of');
      expect(refusal((p) => (p.onBehalfOf = { address: 'assistant', name: null }))).toBe('invalid-on-behalf-of');
      expect(refusal((p) => (p.onBehalfOf = { address: 'a@b.com', name: 1 }))).toBe('invalid-on-behalf-of');
      expect(refusal((p) => delete p.onBehalfOf)).toBe('invalid-on-behalf-of');
    });
    it('refuses a malformed reply-to', () => {
      expect(refusal((p) => (p.replyTo = null))).toBe('invalid-reply-to');
      expect(refusal((p) => (p.replyTo = [{ address: 'team', name: null }]))).toBe('invalid-reply-to');
      expect(refusal((p) => (p.replyTo = [{ address: 'team@contoso.com' }]))).toBe('invalid-reply-to');
      expect(refusal((p) => (p.replyTo = ['team@contoso.com']))).toBe('invalid-reply-to');
    });
  });
});
