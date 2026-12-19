import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import {
  attachmentKindFilterParams,
  attachmentKindFilterSql,
  conversationsWithAttachments,
  readAttachmentFacts,
} from './sourceAttachments';
import type { OutlookMailAttachment } from '../../source/payloads/outlook-mail';
import type { GmailAttachment } from '../../source/payloads/gmail';
import type { AppleMailAttachment } from '../../source/payloads/apple-mail';
import type { SlackAttachment } from '../../source/payloads/slack';
import type { WhatsappAttachment } from '../../source/payloads/whatsapp';
import type { ImessageAttachment } from '../../source/payloads/imessage';
import { visibleInboxAccounts } from '../inbox/inboxMembership';
import { inboxConversationOfRecord } from '../inbox/inboxConversations';
import { ensureSourceAccount } from './sourceAccounts';
import { INBOX_FEED_SOURCES } from '../../shared/web/sourceInspection';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

describe('source attachment facts', () => {
  it('keeps a downloaded WhatsApp copy available after its provider media expires', () => {
    seedRecord(db, 'whatsapp', 'expired', {
      edit: (p) => {
        if (p.source === 'whatsapp')
          p.attachments = [
            {
              key: 'media',
              mediaType: 'image',
              mimeType: 'image/jpeg',
              filename: 'photo.jpg',
              size: 42,
              caption: null,
              downloadable: false,
              unavailableAt: 1,
            },
          ];
      },
    });
    expect(readAttachmentFacts(db, 'whatsapp', 'whatsapp:expired').attachments[0]?.availability).toBe('unavailable');
    db.prepare(
      "UPDATE whatsapp_attachment_downloads SET state='downloaded' WHERE attachment_id IN (SELECT id FROM whatsapp_attachments WHERE record_id=?)",
    ).run('whatsapp:expired');
    expect(readAttachmentFacts(db, 'whatsapp', 'whatsapp:expired').attachments[0]?.availability).toBe('available');
  });
  it('keeps WhatsApp images, stickers, and video distinct for descriptors and SQL filters', async () => {
    for (const [key, kind, mime] of [
      ['photo', 'image', 'image/jpeg'],
      ['sticker', 'sticker', 'image/webp'],
      ['clip', 'video', 'video/mp4'],
    ] as const) {
      seedRecord(db, 'whatsapp', key, {
        edit: (p) => {
          if (p.source === 'whatsapp')
            p.attachments = [
              {
                key: 'media',
                mediaType: kind,
                mimeType: mime,
                filename: `../${key}`,
                size: 42,
                caption: null,
                downloadable: true,
                unavailableAt: null,
              },
            ];
        },
      });
    }
    await indexAll(db);
    const ids = (kind: 'image' | 'sticker' | 'video') =>
      db
        .prepare(`SELECT d.record_id FROM rag_documents d WHERE ${attachmentKindFilterSql('d')}`)
        .all(...attachmentKindFilterParams(kind)) as { record_id: string }[];
    expect(ids('image').map((r) => r.record_id)).toEqual(['whatsapp:photo']);
    expect(ids('sticker').map((r) => r.record_id)).toEqual(['whatsapp:sticker']);
    expect(ids('video').map((r) => r.record_id)).toEqual(['whatsapp:clip']);
    expect(readAttachmentFacts(db, 'whatsapp', 'whatsapp:sticker')).toEqual({
      coverage: 'complete',
      attachments: [
        {
          kind: 'sticker',
          filename: 'sticker',
          mimeType: 'image/webp',
          declaredSize: 42,
          availability: 'not-downloaded',
        },
      ],
    });
  });

  // Value: protects=the brief-mcp-tools "Slack file facts" scenario and the source-storage "Linked document" rule: kind, name, type, size and availability, a linked document unavailable, never a URL or path; fails_when=Slack files are unsupported, an external link reads as not downloaded, or the kind filter misses Slack; why_new=Slack is a new source; seam=none
  it('reports Slack files with kind and availability, a linked document as unavailable, and filters by kind', async () => {
    seedRecord(db, 'slack', 'files', {
      edit: (p) => {
        if (p.source === 'slack' && p.type === 'message')
          p.attachments = [
            {
              key: 'F1',
              name: 'Q3 plan.pdf',
              title: 'Q3 plan',
              mimeType: 'application/pdf',
              size: 2048,
              mode: 'hosted',
              downloadable: true,
              externalUrl: null,
            },
            {
              key: 'F2',
              name: 'shot.png',
              title: null,
              mimeType: 'image/png',
              size: 10,
              mode: 'hosted',
              downloadable: true,
              externalUrl: null,
            },
            {
              key: 'F3',
              name: null,
              title: 'Roadmap doc',
              mimeType: 'application/vnd.google-apps.document',
              size: null,
              mode: 'external',
              downloadable: false,
              externalUrl: 'https://docs.google.com/document/d/abc/edit',
            },
          ];
      },
    });
    db.prepare(
      "UPDATE slack_attachment_downloads SET state='on-demand' WHERE attachment_id IN (SELECT id FROM slack_attachments WHERE attachment_key='F1')",
    ).run();
    db.prepare(
      "UPDATE slack_attachment_downloads SET state='downloaded',relative_path='acc/shot.png' WHERE attachment_id IN (SELECT id FROM slack_attachments WHERE attachment_key='F2')",
    ).run();
    const facts = readAttachmentFacts(db, 'slack', 'slack:files');
    expect(facts).toEqual({
      coverage: 'complete',
      attachments: [
        {
          kind: 'document',
          filename: 'Q3 plan.pdf',
          mimeType: 'application/pdf',
          declaredSize: 2048,
          availability: 'not-downloaded',
        },
        { kind: 'image', filename: 'shot.png', mimeType: 'image/png', declaredSize: 10, availability: 'available' },
        {
          kind: 'document',
          filename: 'Roadmap doc',
          mimeType: 'application/vnd.google-apps.document',
          declaredSize: null,
          availability: 'unavailable',
        },
      ],
    });
    expect(JSON.stringify(facts)).not.toMatch(/acc\/shot|https?:/);
    seedRecord(db, 'slack', 'plain');
    await indexAll(db);
    const ids = (kind: 'image' | 'document' | 'video') =>
      (
        db
          .prepare(`SELECT d.record_id FROM rag_documents d WHERE ${attachmentKindFilterSql('d')}`)
          .all(...attachmentKindFilterParams(kind)) as { record_id: string }[]
      ).map((r) => r.record_id);
    expect([ids('image'), ids('document'), ids('video')]).toEqual([['slack:files'], ['slack:files'], []]);
  });

  it('classifies iMessage stickers ahead of image MIME and never emits original paths', () => {
    seedRecord(db, 'imessage', 'sticker', {
      edit: (p) => {
        if (p.source === 'imessage')
          p.attachments = [
            {
              key: 'a',
              filename: 'private.png',
              transferName: 'sticker.png',
              uti: 'public.png',
              mimeType: 'image/png',
              size: 10,
              sticker: true,
              originalPath: '/Users/private/file.png',
              missing: true,
            },
          ];
      },
    });
    const facts = readAttachmentFacts(db, 'imessage', 'imessage:sticker');
    expect(facts.attachments[0]).toMatchObject({
      kind: 'sticker',
      filename: 'sticker.png',
      availability: 'unavailable',
    });
    expect(JSON.stringify(facts)).not.toContain('/Users/private');
  });

  it('uses a source-reported image UTI when MIME is missing without reading the file', async () => {
    seedRecord(db, 'imessage', 'png', {
      edit: (p) => {
        if (p.source === 'imessage')
          p.attachments = [
            {
              key: 'a',
              filename: '/private/source/photo.png',
              transferName: '',
              uti: 'public.png',
              mimeType: null,
              size: 10,
              sticker: false,
              originalPath: '/private/source/photo.png',
              missing: true,
            },
          ];
      },
    });
    await indexAll(db);
    expect(readAttachmentFacts(db, 'imessage', 'imessage:png').attachments[0]).toMatchObject({
      kind: 'image',
      filename: 'photo.png',
    });
    const rows = db
      .prepare(`SELECT d.record_id FROM rag_documents d WHERE ${attachmentKindFilterSql('d')}`)
      .all(...attachmentKindFilterParams('image')) as { record_id: string }[];
    expect(rows.map((r) => r.record_id)).toEqual(['imessage:png']);
  });

  it('excludes mail body parts, retains a non-downloaded image, and reports unknown Apple Mail coverage', () => {
    seedRecord(db, 'gmail', 'mail', {
      edit: (p) => {
        if (p.source === 'gmail')
          p.attachments = [
            {
              partKey: 'body',
              attachmentId: 'secret-body',
              filename: '',
              mimeType: 'text/html',
              disposition: null,
              contentId: null,
              size: 10,
              bodyFormat: 'html',
              charset: null,
              inlineData: null,
            },
            {
              partKey: 'photo',
              attachmentId: 'secret-file',
              filename: 'photo.jpg',
              mimeType: 'image/jpeg',
              disposition: 'attachment',
              contentId: null,
              size: 20,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
      },
    });
    const gmail = readAttachmentFacts(db, 'gmail', 'gmail:mail');
    expect(gmail.attachments).toEqual([
      {
        kind: 'image',
        filename: 'photo.jpg',
        mimeType: 'image/jpeg',
        declaredSize: 20,
        availability: 'not-downloaded',
      },
    ]);
    expect(JSON.stringify(gmail)).not.toContain('secret');
    seedRecord(db, 'apple-mail', 'partial', {
      edit: (p) => {
        if (p.source === 'apple-mail') p.attachmentCoverage = 'unknown';
      },
    });
    expect(readAttachmentFacts(db, 'apple-mail', 'apple-mail:partial')).toEqual({
      coverage: 'unknown',
      attachments: [],
    });
    expect(readAttachmentFacts(db, 'apple-notes', 'unknown')).toEqual({ coverage: 'unsupported', attachments: [] });
  });

  describe('Outlook Mail', () => {
    const file = (attachmentId: string, filename: string, mimeType: string, size: number): OutlookMailAttachment => ({
      attachmentId,
      kind: 'file',
      filename,
      mimeType,
      size,
      isInline: false,
      contentId: null,
      link: null,
    });
    const seedOutlook = (key: string, attachments: OutlookMailAttachment[]) =>
      seedRecord(db, 'outlook-mail', key, {
        edit: (p) => {
          if (p.source === 'outlook-mail') p.attachments = attachments;
        },
      });

    it('lists file, attached-email and cloud-link descriptors; a cloud link is other and unavailable', () => {
      seedOutlook('mixed', [
        file('secret-photo', 'photo.jpg', 'image/jpeg', 20),
        { ...file('secret-item', 'Forwarded', 'message/rfc822', 30), kind: 'item' },
        {
          ...file('secret-link', 'Plan.docx', 'application/octet-stream', 0),
          kind: 'reference',
          size: null,
          link: 'https://contoso.sharepoint.com/secret-plan',
        },
      ]);
      const facts = readAttachmentFacts(db, 'outlook-mail', 'outlook-mail:mixed');
      expect(facts).toEqual({
        coverage: 'complete',
        attachments: [
          {
            kind: 'image',
            filename: 'photo.jpg',
            mimeType: 'image/jpeg',
            declaredSize: 20,
            availability: 'not-downloaded',
          },
          {
            kind: 'document',
            filename: 'Forwarded',
            mimeType: 'message/rfc822',
            declaredSize: 30,
            availability: 'not-downloaded',
          },
          {
            kind: 'other',
            filename: 'Plan.docx',
            mimeType: null,
            declaredSize: null,
            availability: 'unavailable',
          },
        ],
      });
      expect(JSON.stringify(facts)).not.toContain('secret');
      expect(JSON.stringify(facts)).not.toContain('https:');
      db.prepare(
        "UPDATE outlook_mail_attachment_downloads SET state='downloaded' WHERE attachment_id IN (SELECT id FROM outlook_mail_attachments WHERE kind='file')",
      ).run();
      expect(readAttachmentFacts(db, 'outlook-mail', 'outlook-mail:mixed').attachments[0]?.availability).toBe(
        'available',
      );
    });

    it('filters held Outlook records by image and document, never by a cloud link', async () => {
      seedOutlook('photo', [file('p', 'photo.jpg', 'image/jpeg', 20)]);
      seedOutlook('pdf', [file('d', 'report.pdf', 'application/pdf', 40)]);
      seedOutlook('link', [
        {
          ...file('l', 'Plan.docx', 'application/octet-stream', 0),
          kind: 'reference',
          link: 'https://contoso.sharepoint.com/plan',
        },
      ]);
      seedOutlook('moved', [file('m', 'moved.png', 'image/png', 20)]);
      await indexAll(db);
      // Moved out of a held folder after indexing: the filter still reads the message's held flag.
      db.prepare("UPDATE outlook_mail_messages SET held=0 WHERE record_id='outlook-mail:moved'").run();
      const ids = (kind: 'image' | 'document' | 'other') =>
        (
          db
            .prepare(`SELECT d.record_id FROM rag_documents d WHERE ${attachmentKindFilterSql('d')}`)
            .all(...attachmentKindFilterParams(kind)) as { record_id: string }[]
        ).map((r) => r.record_id);
      expect(ids('image')).toEqual(['outlook-mail:photo']);
      expect(ids('document')).toEqual(['outlook-mail:pdf']);
      expect(ids('other')).toEqual(['outlook-mail:link']);
      // Not held: Brief does not vouch for its attachments, so nothing reads as a confirmed-empty list.
      expect(readAttachmentFacts(db, 'outlook-mail', 'outlook-mail:moved')).toEqual({
        coverage: 'unsupported',
        attachments: [],
      });
    });
  });
});

describe('attachment facts of a record Deleted at source (retain-deleted-source-records)', () => {
  let db: Db;
  beforeEach(() => {
    db = open(':memory:');
  });
  afterEach(() => db.close());
  it('reports a file the deletion cancelled as unavailable (it is never acquired), and a held copy as available', () => {
    const r = seedRecord(db, 'gmail', 'deleted', {
      edit: (p) => {
        if (p.source === 'gmail')
          p.attachments = ['held', 'waiting'].map((partKey) => ({
            partKey,
            attachmentId: partKey,
            filename: `${partKey}.png`,
            mimeType: 'image/png',
            disposition: 'attachment',
            contentId: null,
            size: 1,
            bodyFormat: null,
            charset: null,
            inlineData: null,
          }));
      },
    });
    const ids = db
      .prepare('SELECT id FROM gmail_attachments WHERE record_id=? ORDER BY part_key')
      .pluck()
      .all(r.id) as [string, string];
    db.prepare("UPDATE gmail_attachment_downloads SET state='downloaded' WHERE attachment_id=?").run(ids[0]);
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='cancelled',error_code='source-deleted' WHERE attachment_id=?",
    ).run(ids[1]);
    expect(readAttachmentFacts(db, 'gmail', r.id).attachments.map((a) => [a.filename, a.availability])).toEqual([
      ['held.png', 'available'],
      ['waiting.png', 'unavailable'],
    ]);
  });
});

// Value: protects=the inbox-filters "Attachments filter" requirement (harmonize-inbox-view-controls D6): a conversation
// qualifies by a held message with a source-reported attachment, downloaded or not; fails_when=an inline signature
// image, a body part, a sticker, a Slack tombstone or a file deleted at source counts, a not-downloaded file does not,
// a message Brief does not hold counts, or an identity differs from the one the Inbox groups by; why_new=the
// Attachments filter is new; seam=conversationsWithAttachments
describe('conversations with a reported attachment (harmonize-inbox-view-controls D6)', () => {
  const part = (partKey: string, over: Partial<GmailAttachment> = {}): GmailAttachment => ({
    partKey,
    attachmentId: partKey,
    filename: `${partKey}.pdf`,
    mimeType: 'application/pdf',
    disposition: `attachment; filename="${partKey}.pdf"`,
    contentId: null,
    size: 10,
    bodyFormat: null,
    charset: null,
    inlineData: null,
    ...over,
  });
  const gmail = (key: string, threadId: string, attachments: GmailAttachment[]) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.threadId = threadId;
        p.attachments = attachments;
      },
    });
  const appleMail = (key: string, threadId: string, attachments: AppleMailAttachment[]) =>
    seedRecord(db, 'apple-mail', key, {
      edit: (p) => {
        if (p.source !== 'apple-mail') return;
        p.threadId = threadId;
        p.attachments = attachments;
      },
    });
  const outlook = (key: string, threadId: string, attachment: Partial<OutlookMailAttachment>, held = true) =>
    seedRecord(db, 'outlook-mail', key, {
      ...(held ? {} : { folder: { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false } }),
      edit: (p) => {
        if (p.source !== 'outlook-mail') return;
        p.threadId = threadId;
        p.attachments = [
          {
            attachmentId: key,
            kind: 'file',
            filename: 'report.pdf',
            mimeType: 'application/pdf',
            size: 10,
            isInline: false,
            contentId: null,
            link: null,
            ...attachment,
          },
        ];
      },
    });
  const imessage = (key: string, rowId: number, sticker: boolean) =>
    seedRecord(db, 'imessage', key, {
      edit: (p) => {
        if (p.source !== 'imessage') return;
        p.rowId = rowId;
        p.chatKey = `chat-${key}`;
        p.attachments = [
          {
            key: 'a',
            filename: 'file.png',
            transferName: 'file.png',
            uti: 'public.png',
            mimeType: 'image/png',
            size: 10,
            sticker,
            originalPath: '/private/source/file.png',
            missing: false,
          } satisfies ImessageAttachment,
        ];
      },
    });
  const whatsapp = (key: string, chatKey: string, attachment: Partial<WhatsappAttachment>) =>
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.chatKey = chatKey;
        p.nativeKey = JSON.stringify([chatKey, key]);
        p.attachments = [
          {
            key: 'media',
            mediaType: 'image',
            mimeType: 'image/jpeg',
            filename: 'photo.jpg',
            size: 42,
            caption: null,
            downloadable: true,
            unavailableAt: null,
            ...attachment,
          },
        ];
      },
    });
  const slack = (key: string, conversationId: string, attachment: Partial<SlackAttachment>) =>
    seedRecord(db, 'slack', key, {
      edit: (p) => {
        if (p.source !== 'slack' || p.type !== 'message') return;
        p.conversationId = conversationId;
        p.nativeKey = `message:${conversationId}:${p.ts}`;
        p.attachments = [
          {
            key: `F-${key}`,
            name: 'plan.pdf',
            title: 'Plan',
            mimeType: 'application/pdf',
            size: 10,
            mode: 'hosted',
            downloadable: true,
            externalUrl: null,
            ...attachment,
          },
        ];
      },
    });
  /** The identity the Inbox groups the record's conversation by. */
  const identity = (recordId: string): string => inboxConversationOfRecord(db, recordId)!.identity.id;
  const sorted = (sets: Map<string, Set<string>>): Record<string, string[]> =>
    Object.fromEntries([...sets].map(([account, ids]) => [account, [...ids].sort()]));

  it('lists each source’s conversations with a reported attachment, by the Inbox conversation identity', () => {
    const pdf = gmail('pdf', 't-pdf', [part('body', { bodyFormat: 'html', mimeType: 'text/html' }), part('report')]);
    gmail('pdf-reply', 't-pdf', []);
    // Signature logos: an inline disposition, or a Content-ID without an attachment disposition.
    gmail('sig', 't-sig', [
      part('logo', { mimeType: 'image/png', disposition: 'inline; filename="logo.png"', contentId: '<logo>' }),
      part('icon', { mimeType: 'image/png', disposition: null, contentId: '<icon>' }),
    ]);
    gmail('cid', 't-cid', [part('scan', { contentId: '<scan>' })]);
    gmail('body-only', 't-body', [part('body', { bodyFormat: 'html', mimeType: 'text/html' })]);
    // A part Gmail sends with its data inline (no attachment id) is still a file the reader lists.
    gmail('inline-data', 't-inline-data', [part('invite', { filename: '', inlineData: 'aGk=' })]);
    const gone = gmail('gone', 't-gone', [part('gone')]);
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='cancelled',error_code='source-deleted' WHERE attachment_id IN (SELECT id FROM gmail_attachments WHERE record_id=?)",
    ).run(gone.id);
    const deleted = gmail('deleted', 't-deleted', [part('deleted')]);
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(deleted.id);

    const apple = appleMail('a-file', 'at-file', [{ ...part('doc'), locator: null } as AppleMailAttachment]);
    appleMail('a-inline', 'at-inline', [
      {
        ...part('logo', { mimeType: 'image/png', disposition: 'inline', contentId: '<logo>' }),
        locator: null,
      } as AppleMailAttachment,
    ]);
    appleMail('a-body', 'at-body', [
      { ...part('body', { bodyFormat: 'html', mimeType: 'text/html' }), locator: null } as AppleMailAttachment,
    ]);

    const mailbox = outlook('o-file', 'ot-file', {});
    outlook('o-inline', 'ot-inline', { isInline: true, contentId: '<logo>', mimeType: 'image/png' });
    outlook('o-moved', 'ot-moved', {}, false);

    const file = imessage('i-file', 11, false);
    imessage('i-sticker', 12, true);

    // Never downloaded, and expired at WhatsApp without a copy: both still reported attachments.
    const pending = whatsapp('w-pending', 'pending@s.whatsapp.net', {});
    const expired = whatsapp('w-expired', 'expired@s.whatsapp.net', { downloadable: false, unavailableAt: 1 });
    whatsapp('w-sticker', 'sticker@s.whatsapp.net', { mediaType: 'sticker', mimeType: 'image/webp' });

    const hosted = slack('hosted', 'C1', {});
    const tomb = slack('tomb', 'C2', { mode: 'tombstone', mimeType: null, downloadable: false });
    expect(identity(tomb.id)).not.toBe(identity(hosted.id));

    expect(sorted(conversationsWithAttachments(db, visibleInboxAccounts(db)))).toEqual({
      [pdf.account_id]: ['t-cid', 't-inline-data', 't-pdf'],
      [apple.account_id]: ['at-file'],
      [mailbox.account_id]: ['ot-file'],
      [file.account_id]: [identity(file.id)],
      [pending.account_id]: [identity(expired.id), identity(pending.id)].sort(),
      [hosted.account_id]: [identity(hosted.id)],
    });
    expect(identity(pdf.id)).toBe('t-pdf');
  });

  // Value: protects=the Attachments filter counts a file the reader lists as a file, and leaves out exactly the images
  // the reader draws in place: an image part with a Content-ID (emailOriginalReads' inline parts, emailImages'
  // inlineSlot; native-email-rendering D12), whatever its disposition or Outlook isInline; fails_when=an
  // inline-disposition PDF (Apple Mail sends files so) or an Outlook inline file does not count, or a CID image counts
  // because its disposition says attachment or Outlook says not inline; why_new=9.1 controller rulings (align the set
  // with the reader); seam=conversationsWithAttachments
  it('counts an inline file the reader lists, and not an image the body shows in place', () => {
    const inlinePdf = gmail('inline-pdf', 't-inline-pdf', [
      part('scan', { disposition: 'inline; filename="scan.pdf"' }),
    ]);
    gmail('cid-sig', 't-cid-sig', [
      part('sig', { mimeType: 'image/png', disposition: 'inline; filename="sig.png"', contentId: '<sig@example>' }),
      part('small', { mimeType: 'image/gif', disposition: null, contentId: '<small>', inlineData: 'R0lG' }),
    ]);
    // The reader draws a CID image in place even when its disposition says attachment: it is not a listed file.
    gmail('attached-photo', 't-attached-photo', [
      part('photo', { mimeType: 'image/jpeg', disposition: 'attachment; filename="photo.jpg"', contentId: '<photo>' }),
    ]);
    const apple = appleMail('a-inline-pdf', 'at-inline-pdf', [
      {
        ...part('invoice', { disposition: 'inline; filename="invoice.pdf"', contentId: '<invoice@mac>' }),
        locator: null,
      } as AppleMailAttachment,
    ]);
    appleMail('a-sig', 'at-sig', [
      {
        ...part('logo', { mimeType: 'image/png', disposition: 'inline', contentId: '<logo@mac>' }),
        locator: null,
      } as AppleMailAttachment,
    ]);
    const mailbox = outlook('o-inline-file', 'ot-inline-file', { isInline: true });
    outlook('o-sig', 'ot-sig', { isInline: true, contentId: '<image001.png>', mimeType: 'image/png' });
    outlook('o-cid-not-inline', 'ot-cid-not-inline', {
      isInline: false,
      contentId: '<image002.png>',
      mimeType: 'image/png',
    });

    expect(sorted(conversationsWithAttachments(db, visibleInboxAccounts(db)))).toEqual({
      [inlinePdf.account_id]: ['t-inline-pdf'],
      [apple.account_id]: ['at-inline-pdf'],
      [mailbox.account_id]: ['ot-inline-file'],
    });
  });

  it('answers only for the accounts asked, with an empty set for an account without attachments', () => {
    const work = seedRecord(db, 'gmail', 'work', {
      accountKey: 'work@example.test',
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [part('report')];
      },
    });
    const home = seedRecord(db, 'gmail', 'home', { accountKey: 'home@example.test' });
    const accounts = visibleInboxAccounts(db);
    expect(sorted(conversationsWithAttachments(db, accounts))).toEqual({
      [work.account_id]: [identity(work.id)],
      [home.account_id]: [],
    });
    expect(
      sorted(
        conversationsWithAttachments(
          db,
          accounts.filter((a) => a.id === home.account_id),
        ),
      ),
    ).toEqual({ [home.account_id]: [] });
    expect(conversationsWithAttachments(db, []).size).toBe(0);
  });

  it('walks each source’s attachment rows once and seeks their messages, never walking a message table', () => {
    const accounts = INBOX_FEED_SOURCES.map((source) => ({
      id: ensureSourceAccount(db, source, `${source}-1`).id,
      source,
    }));
    const prepare = db.prepare.bind(db),
      sql: string[] = [];
    const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
      sql.push(text);
      return prepare(text);
    });
    conversationsWithAttachments(db, accounts);
    spy.mockRestore();
    expect(sql).toHaveLength(INBOX_FEED_SOURCES.length);
    for (const statement of sql) {
      const binds = new Array<string>((statement.match(/\?/g) ?? []).length).fill('x');
      const plan = (prepare(`EXPLAIN QUERY PLAN ${statement}`).all(...binds) as Array<{ detail: string }>).map(
        (row) => row.detail,
      );
      // A Teams message reports its files in its payload: the account's messages with files are read from
      // migration 128's partial index, never by a walk of the account's messages.
      if (statement.includes('FROM teams_messages m')) {
        expect(plan[0]).toMatch(/^SEARCH m USING (COVERING )?INDEX teams_messages_files \(account_id=\?\)$/);
        continue;
      }
      expect(plan[0]).toBe('SCAN a');
      expect(plan.some((row) => /^SEARCH m USING INDEX \w+ \(record_id=\?\)$/.test(row))).toBe(true);
      expect(plan.filter((row) => /^SCAN m\b/.test(row))).toEqual([]);
    }
  });
});
