/**
 * The answer forms of the iCloud Mail calls (`mailws2` on the account's `mccgateway` host), as the real web app
 * received them on 2026-12-06. `geqs/query` is the app's own query service over folders and messages; `thread/get`
 * gives the messages of a thread with their parts; `message/get` with `dontMarkAsRead` gives the header block and the
 * asked parts; `event/list` gives the IMAP change events of a folder after a mod-sequence.
 */
import { z } from 'zod';

export const sessionHeadersShape = z
  .object({ folder: z.string().nullable().optional(), modseq: z.number(), threadmodseq: z.number() })
  .passthrough();

export const mailboxesShape = z.object({
  domainObjects: z
    .array(
      z
        .object({
          identifier: z.string().min(1).max(100),
          name: z.string().min(1).max(1000),
          uidValidity: z.number(),
          messageCount: z.number().optional(),
          unseenCount: z.number().optional(),
        })
        .passthrough(),
    )
    .max(10_000),
});

export const messagesShape = z.object({
  domainObjects: z
    .array(
      z
        .object({
          identifier: z.string().min(1).max(200),
          uid: z.number().int().nonnegative(),
          appleThrid: z.string().min(1).max(200),
          flags: z.number().int(),
          stateInternalDate: z.number(),
          rfc822Size: z.number().optional(),
          hasAttachment: z.boolean().optional(),
        })
        .passthrough(),
    )
    .max(5000),
});

const partShape = z
  .object({
    partId: z.string().min(1).max(100),
    contentType: z.string().max(300).optional(),
    params: z.string().max(5000).optional(),
    encoding: z.string().max(100).optional(),
    size: z.number(),
    isAttach: z.boolean(),
    disposition: z.string().max(100).optional(),
    fileName: z.string().max(2000).optional(),
    contentId: z.string().max(2000).optional(),
  })
  .passthrough();

/** 1 message of a thread read. */
export const threadMessageShape = z
  .object({
    uid: z.string().regex(/^\d{1,15}$/),
    folder: z.string().min(1).max(1000),
    subject: z.string().max(100_000),
    messageId: z.string().max(2000).optional(),
    from: z.array(z.string().max(5000)).max(1000),
    to: z.array(z.string().max(5000)).max(10_000),
    cc: z.array(z.string().max(5000)).max(10_000),
    bcc: z.array(z.string().max(5000)).max(10_000),
    date: z.number(),
    sentDate: z.string().max(200).optional(),
    flags: z.array(z.string().max(100)).max(100),
    parts: z.array(partShape).max(1000),
  })
  .passthrough();

/**
 * A thread read is checked in 2 steps (make-source-imports-resilient D2): the frame here, then each message with
 * `threadMessageShape`, so that 1 message of another form fails only that message.
 */
export const threadFrameShape = z.object({ messageMetadataList: z.array(z.unknown()).max(5000) }).passthrough();

/** The UID of a raw thread message, when it has a usable one. */
export const threadMessageUid = (raw: unknown): string | null => {
  const uid = (raw as { uid?: unknown } | null)?.uid;
  return typeof uid === 'string' && /^\d{1,15}$/.test(uid) ? uid : null;
};

export const messageGetShape = z
  .object({
    longHeader: z.string().max(5_000_000),
    parts: z.array(z.object({ guid: z.string().max(2000), content: z.string() }).passthrough()).max(1000),
  })
  .passthrough();

export const eventListShape = z.object({
  sessionHeaders: sessionHeadersShape,
  events: z.array(z.string().max(1_000_000)).max(1_000_000),
});

export const threadSearchShape = z.object({ sessionHeaders: sessionHeadersShape }).passthrough();
