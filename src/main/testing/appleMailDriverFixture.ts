import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db';
import type { AppleMailRunOptions } from '../appleMailSourceDriver';
import {
  buildFixtureEnvelopeIndex,
  writeFixtureEmlxStore,
  buildEmlxFile,
  FIXTURE_INBOX_URL,
} from '../../connectors/apple-mail/test-fixtures';
export async function appleMailDriverFixture(): Promise<{
  root: string;
  db: Db;
  options: AppleMailRunOptions;
}> {
  const root = mkdtempSync(join(tmpdir(), 'brief-mail-driver-'));
  const mail = join(root, 'Mail');
  mkdirSync(join(mail, 'MailData'), { recursive: true });
  const indexPath = join(mail, 'MailData/Envelope Index');
  const source = buildFixtureEnvelopeIndex([
    {
      rowid: 1,
      messageIdHeader: '<test@example.test>',
      subject: 'Test',
      subjectPrefix: '',
      summary: 'preview',
      senderAddress: 'sender@gmail.com',
      senderName: 'Sender',
      recipients: [],
      dateReceivedSec: 100000,
      dateSentSec: 99999,
      conversationId: 3,
      deleted: 0,
      mailboxUrl: FIXTURE_INBOX_URL,
    },
  ]);
  source.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
  await source.backup(indexPath);
  source.close();
  writeFixtureEmlxStore({
    mailRoot: mail,
    files: [
      {
        rowid: 1,
        contents: buildEmlxFile(
          'Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nHello world\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=report.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\ncGRm\r\n--b--\r\n',
        ),
      },
    ],
  });
  const db = open(join(root, 'brief.db'));
  // A per-test Accounts database path, so a run never looks beside the shared temp folder.
  const options = {
    indexPath,
    accountsDbPath: join(root, 'Accounts4.sqlite'),
    activate: true,
    controlGeneration: 0,
    days: 365,
    workDomains: [],
    filesRoot: join(root, 'source-files'),
    signal: new AbortController().signal,
    now: () => 100001000,
  };
  return { root, db, options };
}
