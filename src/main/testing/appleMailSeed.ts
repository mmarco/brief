/**
 * Test-only: the earlier local Apple Mail data of a profile, as the removed Envelope Index reader of this Mac left it
 * (add-browser-session-sources task 17.10): 1 store binding, 1 source account keyed `[epoch, authority]` with its own
 * address, and by default 1 message with a text body part and the attachment `report.pdf`, committed through the real
 * ingestion and repository. With a files root, the parts are also downloaded there through the shared source-file
 * store, as the removed .emlx copy left them.
 */
import { writeFile } from 'node:fs/promises';
import type { Db } from '../../db';
import { appleMailRepository } from '../../db/apple/appleMail';
import {
  bindAppleMailStore,
  completeAppleMailCutover,
  mailControlGeneration,
  recordAppleMailOwnAddresses,
  type AppleMailAccount,
} from '../../db/apple/appleMailAccounts';
import { beginSourceOperation, getSourceConnection } from '../../db/source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import type { SourcePayloads } from '../../source/contract';
import { appleMailFileJobs, verifiedAppleMailFile } from '../storage/appleMailFileStore';
import { publishSourceFiles } from '../storage/sourceFileStore';

/** The stream of the removed Envelope Index reader. */
const LOCAL_MAIL_STREAM = 'apple-mail-source-v1';
/** The Mail account of the earlier local store: the authority of its mailbox URLs. */
export const LOCAL_MAIL_AUTHORITY = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
const LOCAL_MAIL_INBOX = `imap://${LOCAL_MAIL_AUTHORITY}/INBOX`;
/** The account's own address, as the macOS Accounts database gave it. */
const LOCAL_MAIL_ADDRESS = 'fixture-user@icloud.example';
/** The earlier local store's Envelope Index. */
const LOCAL_MAIL_BINDING = {
  path: '/Users/fixture/Library/Mail/V10/MailData/Envelope Index',
  device: '1',
  inode: '2',
};
const RECEIVED_AT = 100_000_000;
const WINDOW_DAYS = 365;

/** 1 message of the earlier local store: a text body part (`1.1`) and 1 attached file (`1.2`). */
export interface LocalMailMessage {
  /** The native key, which is also the message id. */
  key: string;
  subject: string;
  sender: { value: string; name: string };
  /** The `to` addresses. */
  to: readonly string[];
  rfcMessageId: string;
  receivedAt: number;
  body: string;
  file: { name: string; mimeType: string; bytes: string };
}

/** The 1 message that `seedLocalAppleMail` seeds by default. */
const LOCAL_MAIL_MESSAGE: LocalMailMessage = {
  key: '1',
  subject: 'Test',
  sender: { value: 'sender@gmail.com', name: 'Sender' },
  to: [],
  rfcMessageId: '<test@example.test>',
  receivedAt: RECEIVED_AT,
  body: 'Hello world',
  file: { name: 'report.pdf', mimeType: 'application/pdf', bytes: 'pdf' },
};

export interface LocalAppleMail {
  account: AppleMailAccount;
  /** The source record of the first message. */
  recordId: string;
  /** The downloaded copy of the first message's file; null when no files root was given. */
  file: { id: string; path: string } | null;
}

/** Binds the earlier local store again with `activate`, as the removed reader's reconnect did. */
export function reconnectLocalAppleMail(db: Db): void {
  bindAppleMailStore(
    db,
    LOCAL_MAIL_BINDING,
    [LOCAL_MAIL_AUTHORITY],
    true,
    mailControlGeneration(db),
    RECEIVED_AT - WINDOW_DAYS * 86_400_000,
  );
}

/** The source payload of `message` in the earlier local store `storeKey`. */
function localMailPayload(message: LocalMailMessage, storeKey: string): SourcePayloads['apple-mail'] {
  const locator = (start: number, end: number, encoding: string) => ({
    path: `${LOCAL_MAIL_AUTHORITY}/INBOX.mbox/Messages/${message.key}.emlx`,
    start,
    end,
    encoding,
    fingerprint: `fixture-emlx-${message.key}`,
  });
  return {
    ...(fixturePayload(message.key, 'apple-mail') as SourcePayloads['apple-mail']),
    context: 'personal',
    title: message.subject,
    body: message.body,
    timestamp: message.receivedAt,
    sentAt: message.receivedAt - 1000,
    receivedAt: message.receivedAt,
    messageId: message.key,
    participants: [
      { role: 'sender', kind: 'email', value: message.sender.value, name: message.sender.name },
      ...message.to.map((value) => ({ role: 'to' as const, kind: 'email' as const, value })),
    ],
    mailboxKey: LOCAL_MAIL_INBOX,
    storeKey,
    rfcMessageId: message.rfcMessageId,
    sourceMessageId: message.key,
    attachments: [
      {
        partKey: '1.1',
        filename: '',
        mimeType: 'text/plain',
        disposition: null,
        contentId: null,
        size: Buffer.byteLength(message.body),
        bodyFormat: 'text',
        charset: 'utf-8',
        locator: locator(100, 100 + Buffer.byteLength(message.body), '7bit'),
      },
      {
        partKey: '1.2',
        filename: message.file.name,
        mimeType: message.file.mimeType,
        disposition: 'attachment',
        contentId: null,
        size: Buffer.byteLength(message.file.bytes),
        bodyFormat: null,
        charset: null,
        locator: locator(200, 204, 'base64'),
      },
    ],
  };
}

/**
 * Seeds the earlier local Apple Mail data: `messages` (1 message by default) in the INBOX of 1 account. With
 * `filesRoot`, the 2 parts of each message are downloaded there.
 */
export async function seedLocalAppleMail(
  db: Db,
  filesRoot?: string,
  messages: readonly LocalMailMessage[] = [LOCAL_MAIL_MESSAGE],
): Promise<LocalAppleMail> {
  const latest = Math.max(...messages.map((message) => message.receivedAt));
  const since = latest - WINDOW_DAYS * 86_400_000;
  const { store, accounts } = bindAppleMailStore(
    db,
    LOCAL_MAIL_BINDING,
    [LOCAL_MAIL_AUTHORITY],
    true,
    mailControlGeneration(db),
    since,
  );
  const account = accounts[0]!;
  recordAppleMailOwnAddresses(db, store.epoch, new Map([[LOCAL_MAIL_AUTHORITY, LOCAL_MAIL_ADDRESS]]));
  const op = beginSourceOperation(db, account.id, LOCAL_MAIL_STREAM);
  new SourceIngestion(db, { 'apple-mail': appleMailRepository }, { limits: { records: 200, bytes: 1_000_000 } }).accept(
    {
      contractVersion: 1,
      source: 'apple-mail',
      accountId: account.id,
      streamId: LOCAL_MAIL_STREAM,
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'local-mail-1',
      sequence: 0,
      // The last checkpoint of the removed reader: its walk of the account is done.
      checkpoint: {
        version: 1,
        phase: 'done',
        since,
        through: messages.length,
        after: messages.length,
        retainedAfter: '',
        days: WINDOW_DAYS,
        epoch: store.epoch,
      },
      type: 'batch',
      terminal: true,
      mutations: messages.map((message) => ({
        type: 'upsert' as const,
        payload: localMailPayload(message, store.epoch),
      })),
    },
    'available',
  );
  completeAppleMailCutover(db, account.id, latest + 1000);
  const recordOf = (key: string) =>
    db
      .prepare('SELECT id FROM source_records WHERE account_id=? AND native_key=?')
      .pluck()
      .get(account.id, key) as string;
  const first = messages[0]!;
  const recordId = recordOf(first.key);
  if (!filesRoot) return { account, recordId, file: null };
  const bytes = new Map(
    messages.flatMap((message) => [
      [`${recordOf(message.key)}/1.1`, message.body],
      [`${recordOf(message.key)}/1.2`, message.file.bytes],
    ]),
  );
  await publishSourceFiles(
    db,
    appleMailFileJobs(db),
    filesRoot,
    account.id,
    getSourceConnection(db, account.id).generation,
    new AbortController().signal,
    {
      cancelledCode: 'download-cancelled',
      failedCode: 'download-failed',
      acquire: (job, tempPath) =>
        writeFile(tempPath, bytes.get(`${job.record_id}/${job.part_key}`) ?? '', { mode: 0o600, flag: 'wx' }),
    },
  );
  const id = db
    .prepare('SELECT id FROM apple_mail_attachments WHERE record_id=? AND filename=?')
    .pluck()
    .get(recordId, first.file.name) as string;
  const path = await verifiedAppleMailFile(db, filesRoot, id);
  if (!path) throw new Error('apple-mail-seed-file-missing');
  return { account, recordId, file: { id, path } };
}
