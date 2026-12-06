import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import type { SourcePayloads } from '../../source/contract';
import { gmailAttachments } from './gmail';
import { gmailComposeTarget, gmailForwardableAttachments, gmailForwardedAttachment } from './gmailComposeTargets';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

type GmailPayload = SourcePayloads['gmail'];
const attachment = (partKey: string, filename: string, size: number): GmailPayload['attachments'][number] => ({
  partKey,
  attachmentId: `provider-${partKey}`,
  filename,
  mimeType: 'application/pdf',
  disposition: 'attachment',
  contentId: null,
  size,
  bodyFormat: null,
  charset: null,
  inlineData: null,
});

describe('gmailComposeTarget', () => {
  it('reads a held Gmail message by record id', () => {
    const record = seedRecord(db, 'gmail', 'm1', {
      edit: (p) => {
        const g = p as GmailPayload;
        g.messageId = 'gm-1';
        g.threadId = 'gt-1';
        g.body = '<p>Hello</p>';
        g.bodyFormat = 'html';
        g.labels = ['INBOX', 'IMPORTANT'];
        g.headers = [
          { name: 'From', value: 'Ana <ana@example.com>' },
          { name: 'subject', value: 'Plans' },
        ];
        g.participants = [
          { role: 'sender', kind: 'email', value: 'ana@example.com', name: 'Ana' },
          { role: 'to', kind: 'email', value: 'me@example.com' },
          { role: 'to', kind: 'phone', value: '+15550100' },
          { role: 'cc', kind: 'email', value: 'ben@example.com' },
        ];
      },
    });
    expect(gmailComposeTarget(db, record.id)).toEqual({
      recordId: record.id,
      accountId: record.account_id,
      messageId: 'gm-1',
      threadId: 'gt-1',
      isDraft: false,
      body: '<p>Hello</p>',
      bodyFormat: 'html',
      subject: 'Plans',
      replyTo: '',
      participants: [
        { role: 'sender', address: 'ana@example.com' },
        { role: 'to', address: 'me@example.com' },
        { role: 'cc', address: 'ben@example.com' },
      ],
    });
  });

  // Value: protects=R75, Reply answers the address a message asks replies to go to; fails_when=the stored Reply-To is
  // not read, so a reply goes to From; why_new=final fix wave C1; seam=gmail_message_headers
  it('reads the stored Reply-To header, whatever its case', () => {
    const record = seedRecord(db, 'gmail', 'rt1', {
      edit: (p) => {
        const g = p as GmailPayload;
        g.headers = [
          { name: 'Subject', value: 'List post' },
          { name: 'REPLY-TO', value: 'List <list@lists.example>, owner@example.com' },
        ];
      },
    });
    expect(gmailComposeTarget(db, record.id)?.replyTo).toBe('List <list@lists.example>, owner@example.com');
  });

  it('a message labelled DRAFT is a draft; a thread id may be absent', () => {
    const record = seedRecord(db, 'gmail', 'd1', {
      edit: (p) => {
        const g = p as GmailPayload;
        g.labels = ['DRAFT'];
        g.threadId = null;
      },
    });
    expect(gmailComposeTarget(db, record.id)).toMatchObject({
      isDraft: true,
      threadId: null,
      body: 'Hello world',
      bodyFormat: 'text',
      subject: '',
    });
  });

  it('is undefined for an Apple Mail record and an unknown id', () => {
    const apple = seedRecord(db, 'apple-mail', 'a1');
    expect(gmailComposeTarget(db, apple.id)).toBeUndefined();
    expect(gmailComposeTarget(db, 'gmail:nope')).toBeUndefined();
  });
});

describe('gmailForwardedAttachment', () => {
  it('matches the stored attachment by filename and declared size', () => {
    const record = seedRecord(db, 'gmail', 'f1', {
      edit: (p) => {
        (p as GmailPayload).attachments = [attachment('1', 'plan.pdf', 1200), attachment('2', 'plan.pdf', 3400)];
      },
    });
    const stored = gmailAttachments(db, record.id);
    const second = stored.find((a) => a.part_key === '2');
    expect(gmailForwardedAttachment(db, record.id, 'plan.pdf', 3400)).toEqual({ attachmentId: second?.id });
  });

  it('is undefined on a size or name mismatch, or for another record', () => {
    const record = seedRecord(db, 'gmail', 'f2', {
      edit: (p) => {
        (p as GmailPayload).attachments = [attachment('1', 'plan.pdf', 1200)];
      },
    });
    const other = seedRecord(db, 'gmail', 'f3');
    expect(gmailForwardedAttachment(db, record.id, 'plan.pdf', 1201)).toBeUndefined();
    expect(gmailForwardedAttachment(db, record.id, 'Plan.pdf', 1200)).toBeUndefined();
    expect(gmailForwardedAttachment(db, other.id, 'plan.pdf', 1200)).toBeUndefined();
  });
});

describe('gmailForwardableAttachments (R29)', () => {
  it('lists the attached files in part order, leaving out body parts and inline parts', () => {
    const record = seedRecord(db, 'gmail', 'f4', {
      edit: (p) => {
        (p as GmailPayload).attachments = [
          attachment('1', 'plan.pdf', 1200),
          { ...attachment('2', '', 50), bodyFormat: 'html', disposition: null },
          { ...attachment('3', 'logo.png', 300), disposition: 'Inline; filename="logo.png"', contentId: '<logo@x>' },
          { ...attachment('4', 'sig.png', 200), disposition: null, contentId: '<sig@x>' },
          {
            ...attachment('5', 'photo.png', 900),
            disposition: 'attachment; filename="photo.png"',
            contentId: '<photo@x>',
          },
          { ...attachment('6', 'notes.txt', 0), size: null, disposition: null },
        ];
      },
    });
    const stored = new Map(gmailAttachments(db, record.id).map((a) => [a.part_key, a.id]));
    expect(gmailForwardableAttachments(db, record.id)).toEqual([
      { attachmentId: stored.get('1'), filename: 'plan.pdf', size: 1200 },
      { attachmentId: stored.get('5'), filename: 'photo.png', size: 900 },
      { attachmentId: stored.get('6'), filename: 'notes.txt', size: 0 },
    ]);
    expect(gmailForwardableAttachments(db, 'missing')).toEqual([]);
  });
});
