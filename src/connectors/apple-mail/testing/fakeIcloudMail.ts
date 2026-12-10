/**
 * A test-only iCloud Mail client (the seam's `IcloudMailReads`, source-client.ts). TEST HARNESS, NOT A FIXTURE: the
 * `BRIEF_APPLE_MAIL_FIXTURE` pages are browser/__fixtures__/mailWeb.ts.
 *
 * The Apple Account holds 1 folder, `INBOX`, with 1 message received 1 second before `now`: a text part `1` and, with
 * `attachment`, the attachment `report.pdf` as part `2`. `partBytes` gives the attachment's 3 bytes unless the test
 * replaces it.
 */
import type { IcloudMailPart, IcloudMailReads } from '../source-client';

/** The Apple Account of the fake: the account key of an iCloud Mail account (D12). */
export const FAKE_ICLOUD_MAIL_ADDRESS = 'ada@icloud.example';
/** The bytes of `report.pdf`. */
export const FAKE_ICLOUD_MAIL_FILE = Buffer.from('pdf');

export interface FakeIcloudMailOptions {
  now: number;
  /** Adds the attachment `report.pdf` as part `2`. */
  attachment?: boolean;
  /** With `attachment`: adds `n` more attachments, `report-1.pdf` as part `3` and on. */
  moreFiles?: number;
  sendFrom?: () => Promise<string>;
  partBytes?: IcloudMailReads['partBytes'];
}

const part = (over: Partial<IcloudMailPart> & Pick<IcloudMailPart, 'partId' | 'contentType'>): IcloudMailPart => ({
  params: null,
  encoding: '7bit',
  size: 0,
  isAttach: false,
  disposition: null,
  fileName: null,
  contentId: null,
  ...over,
});

export function fakeIcloudMail(o: FakeIcloudMailOptions): IcloudMailReads {
  const parts = [
    part({ partId: '1', contentType: 'text/plain', params: 'charset=utf-8', size: 6 }),
    ...(o.attachment
      ? [
          part({
            partId: '2',
            contentType: 'application/pdf',
            encoding: 'binary',
            size: FAKE_ICLOUD_MAIL_FILE.length,
            isAttach: true,
            disposition: 'attachment',
            fileName: 'report.pdf',
          }),
          ...Array.from({ length: o.moreFiles ?? 0 }, (_, i) =>
            part({
              partId: String(i + 3),
              contentType: 'application/pdf',
              encoding: 'binary',
              size: FAKE_ICLOUD_MAIL_FILE.length,
              isAttach: true,
              disposition: 'attachment',
              fileName: `report-${i + 1}.pdf`,
            }),
          ),
        ]
      : []),
  ];
  const item = {
    identifier: 'i1',
    uid: 3,
    threadId: 't1',
    flags: 0,
    receivedAt: o.now - 1000,
    size: 10,
    hasAttachment: !!o.attachment,
  };
  return {
    account: async () => FAKE_ICLOUD_MAIL_ADDRESS,
    ...(o.sendFrom ? { sendFrom: o.sendFrom } : {}),
    mailboxes: async () => [{ id: '1', name: 'INBOX', uidValidity: 7, messageCount: 1, unseenCount: 1 }],
    list: async (_box, page) => (page.before === null ? [item] : []),
    listUids: async (_box, uids) => (uids.includes(item.uid) ? [item] : []),
    thread: async () => ({
      messages: [
        {
          uid: 3,
          folder: 'INBOX',
          subject: 'Hello',
          from: ['Dee <dee@example.com>'],
          to: [FAKE_ICLOUD_MAIL_ADDRESS],
          cc: [],
          bcc: [],
          sentAt: o.now - 2000,
          receivedAt: o.now - 1000,
          flags: [],
          messageId: '<m3@example.com>',
          parts,
        },
      ],
      bad: [],
    }),
    content: async () => ({ header: 'Message-ID: <m3@example.com>\r\nSubject: Hello', parts: { '1': 'Hi Ada' } }),
    partBytes: o.partBytes ?? (async () => FAKE_ICLOUD_MAIL_FILE),
    changePoint: async () => ({ modseq: 1, threadmodseq: 1 }),
    vanished: async () => ({ uids: [], modseq: 1, threadmodseq: 1 }),
  };
}
