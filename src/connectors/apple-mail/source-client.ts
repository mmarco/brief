/**
 * The Apple Mail acquisition seam (add-browser-session-sources D14, task 10.1). `runAppleMailSource` reads Apple Mail
 * only through `IcloudMailReads`: the iCloud Mail web app in the signed-in browser (`createIcloudMailBrowserClient`,
 * browser/client.ts). It gives the folders, the messages of a folder by date, each message's header block and text
 * parts with "do not mark as read", attachment parts, and the IMAP change events of a folder (`VANISHED` for removed
 * messages).
 *
 * The messages map to the existing `apple-mail` payload (browser/connector.ts), so the payload and the repository do
 * not change.
 */

export interface IcloudMailbox {
  /** The folder's id in the mail service. */
  id: string;
  /** The folder's IMAP name, such as `INBOX` or `Sent Messages`. */
  name: string;
  uidValidity: number;
  messageCount: number;
  unseenCount: number;
}

/** 1 message of a folder listing. */
export interface IcloudMailItem {
  /** The message's id in the mail service. */
  identifier: string;
  uid: number;
  threadId: string;
  /** IMAP flags as a bit set: \Answered 2, \Flagged 4, \Deleted 8, \Draft 16, \Seen 32. */
  flags: number;
  /** When the server received the message, in milliseconds. */
  receivedAt: number;
  size: number;
  hasAttachment: boolean;
}

export interface IcloudMailPart {
  partId: string;
  contentType: string;
  params: string | null;
  encoding: string | null;
  size: number;
  isAttach: boolean;
  disposition: string | null;
  fileName: string | null;
  contentId: string | null;
}

/** A message's metadata in its folder, as the thread read gives it. */
export interface IcloudMailMeta {
  uid: number;
  folder: string;
  subject: string;
  from: string[];
  to: string[];
  cc: string[];
  bcc: string[];
  sentAt: number | null;
  receivedAt: number | null;
  flags: string[];
  messageId: string | null;
  parts: IcloudMailPart[];
}

/**
 * A thread read (make-source-imports-resilient 11.2): the messages of the expected form, and the UID of each message
 * of another form (null when it has no usable UID). Only the message of another form fails.
 */
export interface IcloudMailThread {
  messages: IcloudMailMeta[];
  bad: Array<string | null>;
}

/** A message's header block and the content of the asked parts, read without marking the message read. */
export interface IcloudMailContent {
  header: string;
  parts: Record<string, string>;
}

/** The change point of a folder: IMAP CONDSTORE and QRESYNC mod-sequences. */
export interface IcloudMailChangePoint {
  modseq: number;
  threadmodseq: number;
}

export interface IcloudMailReads {
  /** The signed-in Apple Account's address, lower case. */
  account(): Promise<string>;
  /**
   * The account's iCloud Mail From address (its mail preference `sendMailFromAddress`). It can differ from the Apple
   * Account's address, which need not be an iCloud Mail address.
   */
  sendFrom?(): Promise<string>;
  mailboxes(): Promise<IcloudMailbox[]>;
  /**
   * The messages of a folder received at or after `since`, newest first, received before `before` when given. A
   * refused list throws a `SourceItemError` of the folder (`folder`, its name).
   */
  list(mailbox: IcloudMailbox, o: { since: number; before: number | null; limit: number }): Promise<IcloudMailItem[]>;
  /** The listed messages of a folder with these UIDs, for the retry of a set-aside message (D6). */
  listUids(mailbox: IcloudMailbox, uids: readonly number[]): Promise<IcloudMailItem[]>;
  /** The messages of a thread in a folder. A failed read throws a `SourceItemError` of a message with no key. */
  thread(folder: string, threadId: string): Promise<IcloudMailThread>;
  /**
   * The header block and parts of 1 message, with "do not mark as read". A failed read throws a `SourceItemError` of a
   * message with no key.
   */
  content(folder: string, uid: number, partIds: readonly string[]): Promise<IcloudMailContent>;
  /** The bytes of 1 part of a message, with "do not mark as read". */
  partBytes(folder: string, uid: number, partId: string): Promise<Buffer>;
  /** The folder's change point now. */
  changePoint(folder: string): Promise<IcloudMailChangePoint>;
  /**
   * The UIDs that the folder removed after `since` (`* VANISHED` events), and the change point after them. `expired`
   * when the provider no longer knows `since`.
   */
  vanished(
    folder: string,
    since: IcloudMailChangePoint,
  ): Promise<({ uids: number[] } & IcloudMailChangePoint) | { expired: true }>;
}
