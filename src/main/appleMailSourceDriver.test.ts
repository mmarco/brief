import { describe, it, expect } from 'vitest';
import { rmSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { appleMailDriverFixture as fixture } from './testing/appleMailDriverFixture';
import { runAppleMailSource } from './appleMailSourceDriver';
import {
  writeFixtureAccountsDb,
  buildEmlxFile,
  FIXTURE_ACCOUNT_UUID,
  FIXTURE_STORE_UUID,
} from '../connectors/apple-mail/test-fixtures';
import { appleMailAccounts } from '../db/apple/appleMailAccounts';
import { beginSourceDisconnect, removeSourceRecords } from '../db/source/sourceRetention';
import { getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { inspectionSummaries, listInspectedContent, inspectContent } from '../db/source/sourceInspection';
import { inboxAccountCounts, isInboxRecord } from '../db/inbox/inboxMembership';
import { verifiedAppleMailFile } from './storage/appleMailFileStore';
import { runSourceDeletion } from './sourceRetention';
import { inProcessRetentionPorts } from './testing/inProcessRetention';
import { getSourceLifecycle } from '../db/source/sourceLifecycle';
describe('Apple Mail production driver', () => {
  it('imports typed mail, copies attachments, hydrates body, inspects without QMD and replays unchanged', async () => {
    const { root, db, options } = await fixture();
    try {
      await runAppleMailSource(db, options);
      const account = appleMailAccounts(db)[0]!;
      expect(getSourceConnection(db, account.id).enabled).toBe(1);
      const summary = inspectionSummaries(db).find((x) => x.accountId === account.id)!;
      expect(summary.count).toBe(1);
      expect(summary.pendingAttachments).toBe(0);
      const page = listInspectedContent(db, { source: 'apple-mail', accountId: account.id, limit: 10 });
      const detail = inspectContent(db, page.rows[0]!.id)!;
      if (detail.source !== 'apple-mail') throw new Error('expected an Apple Mail detail');
      expect(detail).not.toHaveProperty('reactions');
      expect(typeof detail.mailbox).toBe('string');
      expect(detail.bodyMd).toBe('Hello world');
      expect(detail.bodyStatus).toBe('ok');
      expect(detail.context).toBe('personal');
      expect(detail.attachments).toHaveLength(2);
      const file = detail.attachments.find((a) => a.filename === 'report.pdf')!;
      expect(file.state).toBe('downloaded');
      const path = await verifiedAppleMailFile(db, options.filesRoot, file.id);
      expect(readFileSync(path!, 'utf8')).toBe('pdf');
      const revision = db.prepare('SELECT revision FROM source_records').get();
      await runAppleMailSource(db, { ...options, activate: false });
      expect(db.prepare('SELECT revision FROM source_records').get()).toEqual(revision);
      beginSourceDisconnect(db, 'apple-mail', 'delete', account.id);
      removeSourceRecords(db, 'apple-mail', account.id);
      expect(inspectContent(db, detail.id)).toBeNull();
      expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeDefined();
      expect(
        await runSourceDeletion(db, 'apple-mail', inProcessRetentionPorts(db, { mailFilesRoot: options.filesRoot })),
      ).toEqual({ cleanup: 'complete' });
      expect(getSourceConnection(db, account.id).phase).toBe('idle');
      expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeUndefined();
      expect(db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get()).toEqual({ n: 0 });
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
  // Both the shared delete Disconnect (which also advances the mail control
  // generation) and a bare account disable (account generation only) fence
  // the run on their own.
  for (const [how, disable] of [
    [
      'a delete Disconnect',
      (other: Db, id: string) => {
        beginSourceDisconnect(other, 'apple-mail', 'delete', id);
        removeSourceRecords(other, 'apple-mail', id);
      },
    ],
    [
      'a bare disable',
      (other: Db, id: string) => {
        setSourceEnabled(other, id, false);
      },
    ],
  ] as const)
    it(`rolls back late pages after an independent connection disables the account (${how})`, async () => {
      const { root, db, options } = await fixture();
      try {
        const other = open(join(root, 'brief.db'));
        let fired = false;
        try {
          await expect(
            runAppleMailSource(db, {
              ...options,
              beforeAccept: async () => {
                if (!fired) {
                  fired = true;
                  disable(other, appleMailAccounts(other)[0]!.id);
                }
              },
            }),
          ).rejects.toThrow();
        } finally {
          other.close();
        }
        expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 0 });
      } finally {
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  it('requires explicit replacement reimport, isolates reused ROWIDs and resumes only the new epoch', async () => {
    const { root, db, options } = await fixture();
    try {
      await runAppleMailSource(db, options);
      const priorAccount = appleMailAccounts(db)[0]!;
      const priorRecord = db
        .prepare('SELECT record_id,message_id,title FROM apple_mail_messages WHERE account_id=?')
        .get(priorAccount.id) as { record_id: string; message_id: string; title: string };
      const file = options.indexPath;
      // Rename a separately allocated inode so replacement cannot reuse the old inode.
      writeFileSync(file + '.replacement', readFileSync(file));
      renameSync(file + '.replacement', file);
      await expect(runAppleMailSource(db, { ...options, activate: false })).rejects.toThrow(
        'mail-store-reimport-required',
      );
      expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 1 });
      const controlGeneration = advanceMailControl(db);
      await runAppleMailSource(db, { ...options, controlGeneration });
      const accounts = appleMailAccounts(db);
      expect(accounts).toHaveLength(2);
      const fresh = accounts.find((a) => a.id !== priorAccount.id)!;
      expect(fresh.epoch).not.toBe(priorAccount.epoch);
      expect(fresh.authority).toBe(priorAccount.authority);
      expect(getSourceConnection(db, priorAccount.id).enabled).toBe(0);
      expect(getSourceConnection(db, fresh.id).enabled).toBe(1);
      const freshRecord = db
        .prepare('SELECT record_id,message_id FROM apple_mail_messages WHERE account_id=?')
        .get(fresh.id) as { record_id: string; message_id: string };
      expect(freshRecord.record_id).not.toBe(priorRecord.record_id);
      expect(freshRecord.message_id).toBe(priorRecord.message_id);
      const priorConnection = getSourceConnection(db, priorAccount.id);
      const replacement = new Database(file);
      try {
        replacement.prepare('UPDATE subjects SET subject=?').run('Replacement store edit');
      } finally {
        replacement.close();
      }
      await runAppleMailSource(db, { ...options, controlGeneration, activate: false });
      expect(getSourceConnection(db, priorAccount.id)).toEqual(priorConnection);
      expect(
        db
          .prepare('SELECT record_id,message_id,title FROM apple_mail_messages WHERE account_id=?')
          .get(priorAccount.id),
      ).toEqual(priorRecord);
      expect(db.prepare('SELECT title FROM apple_mail_messages WHERE account_id=?').get(fresh.id)).toEqual({
        title: 'Replacement store edit',
      });
      expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 2 });
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
import Database from 'better-sqlite3';
import { advanceMailControl } from '../db/apple/appleMailAccounts';
it('imports three concrete accounts beside an empty Exchange root', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(`ews://${FIXTURE_ACCOUNT_UUID}/`);
    source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run('ews://ROOT-ONLY/');
    for (const [id, authority] of [
      [2, 'ACCOUNT-B'],
      [3, 'Account-C'],
    ] as const) {
      const mailbox = source
        .prepare('INSERT INTO mailboxes(url) VALUES(?)')
        .run(`imap://${authority}/INBOX`).lastInsertRowid;
      source
        .prepare(
          `INSERT INTO messages(ROWID,message_id,sender,subject,summary,date_received,mailbox,deleted,flags,read,flagged)
        SELECT ?,?,sender,subject,summary,date_received,?,0,0,0,0 FROM messages WHERE ROWID=1`,
        )
        .run(id, id, mailbox);
    }
    const metadata = { ...options, step: 'metadata' as const };
    await runAppleMailSource(db, metadata);
    expect(
      appleMailAccounts(db)
        .map((a) => a.authority)
        .sort(),
    ).toEqual([FIXTURE_ACCOUNT_UUID, 'ACCOUNT-B', 'Account-C'].sort());
    expect(liveMail(db)).toEqual({ n: 3 });
    const before = db.prepare('SELECT id,revision FROM source_records ORDER BY id').all();
    await runAppleMailSource(db, { ...metadata, activate: false });
    expect(db.prepare('SELECT id,revision FROM source_records ORDER BY id').all()).toEqual(before);
    // A root is safe catalog metadata, but cannot silently stand in for a message folder.
    source
      .prepare('UPDATE messages SET mailbox=(SELECT ROWID FROM mailboxes WHERE url=?) WHERE ROWID=1')
      .run(`ews://${FIXTURE_ACCOUNT_UUID}/`);
    await expect(runAppleMailSource(db, { ...metadata, activate: false })).rejects.toThrow('mail-account-unavailable');
    expect(liveMail(db)).toEqual({ n: 3 });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('a remaining account root cannot authorize retained-message deletion', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    const sibling = source.prepare("INSERT INTO mailboxes(url) VALUES('imap://SIBLING/INBOX')").run().lastInsertRowid;
    source
      .prepare(
        `INSERT INTO messages(ROWID,message_id,sender,subject,date_received,mailbox,deleted,flags,read,flagged)
      SELECT 2,2,sender,subject,date_received,?,0,0,0,0 FROM messages WHERE ROWID=1`,
      )
      .run(sibling);
    const metadata = { ...options, step: 'metadata' as const };
    await runAppleMailSource(db, metadata);
    const account = appleMailAccounts(db).find((a) => a.authority === FIXTURE_ACCOUNT_UUID)!;
    const other = appleMailAccounts(db).find((a) => a.authority === 'SIBLING')!;
    source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(`ews://${FIXTURE_ACCOUNT_UUID}/`);
    source.exec('DELETE FROM messages WHERE ROWID=1');
    source.prepare('DELETE FROM mailboxes WHERE url=?').run(`imap://${FIXTURE_ACCOUNT_UUID}/INBOX`);
    const result = runAppleMailSource(db, { ...metadata, activate: false });
    await expect(result).rejects.toMatchObject({
      accountOutcomes: expect.arrayContaining([
        expect.objectContaining({ accountId: account.id, state: 'failed', errorCode: 'mail-account-unavailable' }),
        expect.objectContaining({ accountId: other.id, state: 'completed' }),
      ]),
    });
    expect(liveMail(db)).toEqual({ n: 2 });
    expect(db.prepare('SELECT phase FROM apple_mail_cutover_state WHERE account_id=?').get(account.id)).toEqual({
      phase: 'error',
    });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('retains out-of-window and unprovably missing records and marks flagged or removed keys deleted', async () => {
  const { root, db, options } = await fixture();
  try {
    await runAppleMailSource(db, options);
    const source = new Database(options.indexPath);
    try {
      source.exec('UPDATE messages SET date_received=1');
      await runAppleMailSource(db, { ...options, activate: false, days: 90 });
      expect(liveMail(db)).toEqual({ n: 1 });
      source.exec('UPDATE messages SET deleted=1');
      await runAppleMailSource(db, { ...options, activate: false, days: 90 });
      expect(liveMail(db)).toEqual({ n: 0 });
      source.exec('UPDATE messages SET deleted=0,date_received=100000');
      await runAppleMailSource(db, { ...options, activate: false });
      expect(liveMail(db)).toEqual({ n: 1 });
      source.exec('DELETE FROM messages');
      // Without Mail's AUTOINCREMENT sequence a key could be reused: absence proves nothing.
      source.exec("DELETE FROM sqlite_sequence WHERE name='messages'");
      await runAppleMailSource(db, { ...options, activate: false });
      expect(liveMail(db)).toEqual({ n: 1 });
      // A key above the sequence was never passed by this table.
      source.exec("INSERT INTO sqlite_sequence(name,seq) VALUES('messages',0)");
      await runAppleMailSource(db, { ...options, activate: false });
      expect(liveMail(db)).toEqual({ n: 1 });
      source.exec("UPDATE sqlite_sequence SET seq=1 WHERE name='messages'");
      // An account no longer in the store is unavailable, never a mass deletion.
      source.prepare('UPDATE mailboxes SET url=replace(url,?,?)').run(FIXTURE_ACCOUNT_UUID, 'OTHER-ACCOUNT');
      await expect(runAppleMailSource(db, { ...options, activate: false })).rejects.toThrow('mail-account-unavailable');
      expect(liveMail(db)).toEqual({ n: 1 });
      source.prepare('UPDATE mailboxes SET url=replace(url,?,?)').run('OTHER-ACCOUNT', FIXTURE_ACCOUNT_UUID);
      await runAppleMailSource(db, { ...options, activate: false });
      expect(liveMail(db)).toEqual({ n: 0 });
    } finally {
      source.close();
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('marks a draft Deleted at source when Mail removes its row, outright or by reinserting it in Trash', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    const mailbox = (url: string): number =>
      Number(source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(url).lastInsertRowid);
    const drafts = mailbox(`imap://${FIXTURE_ACCOUNT_UUID}/Drafts`);
    const trash = mailbox(`imap://${FIXTURE_ACCOUNT_UUID}/Deleted%20Messages`);
    const archive = mailbox(`imap://${FIXTURE_ACCOUNT_UUID}/Archive`);
    const copy =
      source.prepare(`INSERT INTO messages(ROWID,message_id,sender,subject_prefix,subject,summary,date_sent,date_received,conversation_id,mailbox,deleted,flags,read,flagged,size,is_urgent)
            SELECT ?,?,sender,subject_prefix,subject,summary,date_sent,date_received,conversation_id,?,0,flags,read,flagged,size,is_urgent
            FROM messages WHERE ROWID=1`);
    copy.run(2, 2000002, drafts);
    copy.run(3, 2000003, drafts);
    copy.run(5, 2000005, drafts);
    await runAppleMailSource(db, options);
    const record = (key: string) =>
      db.prepare("SELECT id,state FROM source_records WHERE kind='apple-mail' AND native_key=?").get(key) as
        { id: string; state: string } | undefined;
    expect(record('2')?.state).toBe('live');
    expect(record('3')?.state).toBe('live');
    // Deleting a draft in Mail removes its row: expunged, or reinserted under a new ROWID in Trash.
    source.exec('DELETE FROM messages WHERE ROWID=2');
    source.exec('DELETE FROM messages WHERE ROWID=3');
    copy.run(4, 2000003, trash);
    // A move that reinserts the message outside Trash leaves it in Mail: not a deletion.
    source.exec('DELETE FROM messages WHERE ROWID=5');
    copy.run(6, 2000005, archive);
    // An account removed from the store during the check fails it instead of deleting.
    const rename = source.prepare('UPDATE mailboxes SET url=replace(url,?,?)');
    let renamed = false;
    await expect(
      runAppleMailSource(db, {
        ...options,
        activate: false,
        beforeAccept: async () => {
          if (!renamed) {
            renamed = true;
            rename.run(FIXTURE_ACCOUNT_UUID, 'OTHER-ACCOUNT');
          }
        },
      }),
    ).rejects.toThrow('mail-account-unavailable');
    expect(record('2')?.state).toBe('live');
    rename.run('OTHER-ACCOUNT', FIXTURE_ACCOUNT_UUID);
    await runAppleMailSource(db, { ...options, activate: false });
    for (const key of ['2', '3']) {
      const removed = record(key)!;
      expect(removed.state).toBe('deleted');
      expect(getSourceLifecycle(db, removed.id)?.state).toBe('deleted-at-source');
      expect(db.prepare('SELECT 1 FROM apple_mail_messages WHERE record_id=?').get(removed.id)).toBeDefined();
    }
    for (const key of ['1', '4', '5', '6']) expect(record(key)?.state).toBe('live');
    // Repeating the check is harmless.
    await runAppleMailSource(db, { ...options, activate: false });
    expect(record('2')?.state).toBe('deleted');
    expect(liveMail(db)).toEqual({ n: 4 });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('reconciles a retained folder move both ways without losing its body or verified file', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    await runAppleMailSource(db, options);
    const before = db.prepare("SELECT id,revision FROM source_records WHERE kind='apple-mail'").get() as {
      id: string;
      revision: number;
    };
    const fileBefore = db
      .prepare(
        "SELECT attachment_id,state,relative_path FROM apple_mail_attachment_downloads WHERE state='downloaded' ORDER BY attachment_id",
      )
      .all();
    expect(isInboxRecord(db, before.id)).toBe(true);
    const inboxMailbox = source
      .prepare('SELECT ROWID FROM mailboxes WHERE url=?')
      .pluck()
      .get('imap://AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/INBOX') as number;
    const archiveMailbox = Number(
      source.prepare("INSERT INTO mailboxes(url) VALUES('imap://AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/Archive')").run()
        .lastInsertRowid,
    );
    source.prepare('UPDATE messages SET mailbox=? WHERE ROWID=1').run(archiveMailbox);
    // The old row is outside this new walk window; verification must update it.
    const older = { ...options, activate: false, days: 90, now: () => Date.now(), step: 'metadata' as const };
    await runAppleMailSource(db, older);
    expect(isInboxRecord(db, before.id)).toBe(false);
    expect(inboxAccountCounts(db)[0]?.count).toBe(0);
    expect(db.prepare("SELECT id,revision FROM source_records WHERE kind='apple-mail'").get()).toEqual({
      id: before.id,
      revision: before.revision + 1,
    });
    expect(
      db
        .prepare(
          "SELECT attachment_id,state,relative_path FROM apple_mail_attachment_downloads WHERE state='downloaded' ORDER BY attachment_id",
        )
        .all(),
    ).toEqual(fileBefore);
    expect(inspectContent(db, before.id)).toMatchObject({
      bodyMd: 'Hello world',
      mailbox: 'imap://AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/Archive',
    });
    source.prepare('UPDATE messages SET mailbox=? WHERE ROWID=1').run(inboxMailbox);
    await runAppleMailSource(db, older);
    expect(isInboxRecord(db, before.id)).toBe(true);
    expect(inboxAccountCounts(db)[0]?.count).toBe(1);
    expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 1 });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('keeps a recent moved message’s verified bytes while applying other Mail metadata changes', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    await runAppleMailSource(db, options);
    const before = db.prepare("SELECT id,revision FROM source_records WHERE kind='apple-mail'").get() as {
      id: string;
      revision: number;
    };
    const copyBefore = db
      .prepare(
        "SELECT attachment_id,state,relative_path FROM apple_mail_attachment_downloads WHERE state='downloaded' ORDER BY attachment_id",
      )
      .all();
    const inboxMailbox = source
      .prepare('SELECT ROWID FROM mailboxes WHERE url=?')
      .pluck()
      .get(`imap://${FIXTURE_ACCOUNT_UUID}/INBOX`) as number;
    const archiveMailbox = Number(
      source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(`imap://${FIXTURE_ACCOUNT_UUID}/Archive`)
        .lastInsertRowid,
    );
    const data = join(root, 'Mail', FIXTURE_ACCOUNT_UUID);
    const inboxFile = join(data, 'INBOX.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages', '1.emlx');
    const archiveFile = join(data, 'Archive.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages', '1.emlx');
    mkdirSync(join(data, 'Archive.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages'), { recursive: true });
    renameSync(inboxFile, archiveFile);
    source.prepare('UPDATE messages SET mailbox=?,read=1 WHERE ROWID=1').run(archiveMailbox);
    source.prepare('UPDATE subjects SET subject=?').run('Updated after move');
    await runAppleMailSource(db, { ...options, activate: false, step: 'metadata' });
    expect(isInboxRecord(db, before.id)).toBe(false);
    expect(db.prepare("SELECT id,revision FROM source_records WHERE kind='apple-mail'").get()).toEqual({
      id: before.id,
      revision: before.revision + 1,
    });
    expect(
      db
        .prepare(
          "SELECT attachment_id,state,relative_path FROM apple_mail_attachment_downloads WHERE state='downloaded' ORDER BY attachment_id",
        )
        .all(),
    ).toEqual(copyBefore);
    expect(inspectContent(db, before.id)).toMatchObject({
      bodyMd: 'Hello world',
      title: 'Updated after move',
      read: true,
      mailbox: `imap://${FIXTURE_ACCOUNT_UUID}/Archive`,
    });
    const attachment = db
      .prepare(
        "SELECT attachment_id FROM apple_mail_attachment_downloads WHERE state='downloaded' AND attachment_id IN (SELECT id FROM apple_mail_attachments WHERE filename='report.pdf')",
      )
      .pluck()
      .get() as string;
    expect(readFileSync((await verifiedAppleMailFile(db, options.filesRoot, attachment))!, 'utf8')).toBe('pdf');
    renameSync(archiveFile, inboxFile);
    source.prepare('UPDATE messages SET mailbox=? WHERE ROWID=1').run(inboxMailbox);
    await runAppleMailSource(db, { ...options, activate: false, step: 'metadata' });
    expect(isInboxRecord(db, before.id)).toBe(true);
    expect(inspectContent(db, before.id)).toMatchObject({ bodyMd: 'Hello world', title: 'Updated after move' });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('keeps verified attachments when the moved Mail file is only partial', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    await runAppleMailSource(db, options);
    const record = db.prepare("SELECT id FROM source_records WHERE kind='apple-mail'").get() as { id: string };
    const report = db
      .prepare(
        `SELECT a.id FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
            WHERE a.record_id=? AND a.filename='report.pdf' AND d.state='downloaded'`,
      )
      .pluck()
      .get(record.id) as string;
    const copy = await verifiedAppleMailFile(db, options.filesRoot, report);
    const archiveMailbox = Number(
      source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(`imap://${FIXTURE_ACCOUNT_UUID}/Archive`)
        .lastInsertRowid,
    );
    source.prepare('UPDATE messages SET mailbox=?,read=1 WHERE ROWID=1').run(archiveMailbox);
    source.prepare('UPDATE subjects SET subject=?').run('Moved while partial');
    const data = join(root, 'Mail', FIXTURE_ACCOUNT_UUID);
    const oldFile = join(data, 'INBOX.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages', '1.emlx');
    const partialDir = join(data, 'Archive.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages');
    mkdirSync(partialDir, { recursive: true });
    renameSync(oldFile, join(partialDir, '1.emlx'));
    renameSync(join(partialDir, '1.emlx'), join(partialDir, '1.partial.emlx'));
    writeFileSync(join(partialDir, '1.partial.emlx'), buildEmlxFile('Content-Type: text/plain\r\n\r\nIncomplete body'));
    await runAppleMailSource(db, { ...options, activate: false, step: 'metadata' });
    expect(isInboxRecord(db, record.id)).toBe(false);
    expect(inspectContent(db, record.id)).toMatchObject({
      title: 'Moved while partial',
      read: true,
      bodyMd: 'Hello world',
    });
    expect(db.prepare('SELECT state FROM apple_mail_attachment_downloads WHERE attachment_id=?').get(report)).toEqual({
      state: 'downloaded',
    });
    expect(await verifiedAppleMailFile(db, options.filesRoot, report)).toBe(copy);
    expect(readFileSync(copy!, 'utf8')).toBe('pdf');
    // A second check sees the same partial source after mailbox membership
    // was already committed; it must not discard the last verified copy.
    await runAppleMailSource(db, { ...options, activate: false, step: 'metadata' });
    expect(await verifiedAppleMailFile(db, options.filesRoot, report)).toBe(copy);
    expect(inspectContent(db, record.id)).toMatchObject({ bodyMd: 'Hello world' });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('rebinds an older moved message’s pending attachment after Mail supplies its new file', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    await runAppleMailSource(db, { ...options, step: 'metadata' });
    await runAppleMailSource(db, { ...options, activate: false, step: 'files', maxFileJobs: 1 });
    const record = db.prepare("SELECT id FROM source_records WHERE kind='apple-mail'").get() as { id: string };
    const copied = db
      .prepare(
        `SELECT a.id FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
            WHERE a.record_id=? AND d.state='downloaded'`,
      )
      .pluck()
      .all(record.id) as string[];
    const pending = db
      .prepare(
        `SELECT a.id FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
            WHERE a.record_id=? AND d.state='pending'`,
      )
      .pluck()
      .all(record.id) as string[];
    expect(copied).toHaveLength(1);
    expect(pending).toHaveLength(1);
    const copiedPath = await verifiedAppleMailFile(db, options.filesRoot, copied[0]!);
    const archiveMailbox = Number(
      source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(`imap://${FIXTURE_ACCOUNT_UUID}/Archive`)
        .lastInsertRowid,
    );
    source.prepare('UPDATE messages SET mailbox=? WHERE ROWID=1').run(archiveMailbox);
    const older = { ...options, activate: false, days: 90, now: () => Date.now(), step: 'metadata' as const };
    await runAppleMailSource(db, older);
    expect(isInboxRecord(db, record.id)).toBe(false);
    const oldLocator = db
      .prepare('SELECT locator_json FROM apple_mail_attachments WHERE id=?')
      .pluck()
      .get(pending[0]!) as string;
    expect(JSON.parse(oldLocator).path).toContain('/INBOX.mbox/');
    const data = join(root, 'Mail', FIXTURE_ACCOUNT_UUID);
    const inboxFile = join(data, 'INBOX.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages', '1.emlx');
    const archiveFile = join(data, 'Archive.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages', '1.emlx');
    mkdirSync(join(data, 'Archive.mbox', FIXTURE_STORE_UUID, 'Data', 'Messages'), { recursive: true });
    renameSync(inboxFile, archiveFile);
    await runAppleMailSource(db, older);
    const newLocator = db
      .prepare('SELECT locator_json FROM apple_mail_attachments WHERE id=?')
      .pluck()
      .get(pending[0]!) as string;
    expect(JSON.parse(newLocator).path).toContain('/Archive.mbox/');
    expect(
      db.prepare('SELECT state FROM apple_mail_attachment_downloads WHERE attachment_id=?').get(pending[0]!),
    ).toEqual({ state: 'pending' });
    expect(await verifiedAppleMailFile(db, options.filesRoot, copied[0]!)).toBe(copiedPath);
    await runAppleMailSource(db, { ...older, step: 'files' });
    expect(await verifiedAppleMailFile(db, options.filesRoot, pending[0]!)).not.toBeNull();
    expect(await verifiedAppleMailFile(db, options.filesRoot, copied[0]!)).toBe(copiedPath);
    expect(inspectContent(db, record.id)).toMatchObject({
      bodyMd: 'Hello world',
      mailbox: `imap://${FIXTURE_ACCOUNT_UUID}/Archive`,
    });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('commits a retained deletion before a move and resumes after the move acknowledgment is lost', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    source.exec(`INSERT INTO messages(ROWID,message_id,sender,subject_prefix,subject,summary,date_sent,date_received,conversation_id,mailbox,deleted,flags,read,flagged,size,is_urgent)
            SELECT 2,2000006,sender,subject_prefix,subject,summary,date_sent,date_received,conversation_id,mailbox,0,flags,read,flagged,size,is_urgent
            FROM messages WHERE ROWID=1`);
    await runAppleMailSource(db, options);
    const records = db
      .prepare("SELECT id,native_key nativeKey,revision FROM source_records WHERE kind='apple-mail' ORDER BY id")
      .all() as Array<{ id: string; nativeKey: string; revision: number }>;
    expect(records).toHaveLength(2);
    const [deleted, moved] = records as [(typeof records)[number], (typeof records)[number]];
    const archiveMailbox = Number(
      source.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(`imap://${FIXTURE_ACCOUNT_UUID}/Archive`)
        .lastInsertRowid,
    );
    source.prepare('UPDATE messages SET deleted=1 WHERE ROWID=?').run(Number(deleted.nativeKey));
    source.prepare('UPDATE messages SET mailbox=? WHERE ROWID=?').run(archiveMailbox, Number(moved.nativeKey));
    const older = { ...options, activate: false, days: 90, now: () => Date.now(), step: 'metadata' as const };
    let interrupted = false;
    await expect(
      runAppleMailSource(db, {
        ...older,
        afterAccept: async (envelope) => {
          if (
            !interrupted &&
            envelope.type === 'batch' &&
            envelope.mutations.some(
              (m) =>
                m.type === 'upsert' && m.payload.source === 'apple-mail' && m.payload.mailboxKey.endsWith('/Archive'),
            )
          ) {
            interrupted = true;
            throw new Error('lost move acknowledgment');
          }
        },
      }),
    ).rejects.toThrow('mail-import-failed');
    // The verified deletion committed: the record is Deleted at source (its content retained), no longer current.
    expect(db.prepare('SELECT state FROM source_records WHERE id=?').pluck().get(deleted.id)).toBe('deleted');
    expect(getSourceLifecycle(db, deleted.id)?.state).toBe('deleted-at-source');
    expect(isInboxRecord(db, moved.id)).toBe(false);
    const committedRevision = db
      .prepare('SELECT revision FROM source_records WHERE id=?')
      .pluck()
      .get(moved.id) as number;
    expect(committedRevision).toBe(moved.revision + 1);
    await runAppleMailSource(db, older);
    // The verified deletion committed: the record is Deleted at source (its content retained), no longer current.
    expect(db.prepare('SELECT state FROM source_records WHERE id=?').pluck().get(deleted.id)).toBe('deleted');
    expect(getSourceLifecycle(db, deleted.id)?.state).toBe('deleted-at-source');
    expect(db.prepare('SELECT revision FROM source_records WHERE id=?').pluck().get(moved.id)).toBe(committedRevision);
    expect(liveMail(db)).toEqual({ n: 1 });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('resumes a committed folder move after a lost acknowledgment without duplicating it', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    await runAppleMailSource(db, options);
    const before = db.prepare("SELECT id,revision FROM source_records WHERE kind='apple-mail'").get() as {
      id: string;
      revision: number;
    };
    const archiveMailbox = Number(
      source.prepare("INSERT INTO mailboxes(url) VALUES('imap://AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/Archive')").run()
        .lastInsertRowid,
    );
    source.prepare('UPDATE messages SET mailbox=? WHERE ROWID=1').run(archiveMailbox);
    const older = { ...options, activate: false, days: 90, now: () => Date.now(), step: 'metadata' as const };
    let interrupted = false;
    await expect(
      runAppleMailSource(db, {
        ...older,
        afterAccept: async (e) => {
          if (
            !interrupted &&
            e.type === 'batch' &&
            e.mutations.some(
              (m) =>
                m.type === 'upsert' && m.payload.source === 'apple-mail' && m.payload.mailboxKey.endsWith('/Archive'),
            )
          ) {
            interrupted = true;
            throw new Error('lost acknowledgment');
          }
        },
      }),
    ).rejects.toThrow('mail-import-failed');
    expect(isInboxRecord(db, before.id)).toBe(false);
    await runAppleMailSource(db, older);
    expect(db.prepare("SELECT id,revision FROM source_records WHERE kind='apple-mail'").get()).toEqual({
      id: before.id,
      revision: before.revision + 1,
    });
    expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 1 });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('keeps committed mailbox membership when the Mail store becomes unavailable', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    await runAppleMailSource(db, options);
    const id = (db.prepare("SELECT id FROM source_records WHERE kind='apple-mail'").get() as { id: string }).id;
    source.exec('DROP TABLE recipients');
    await expect(runAppleMailSource(db, { ...options, activate: false, step: 'metadata' })).rejects.toThrow();
    expect(isInboxRecord(db, id)).toBe(true);
    expect(inspectContent(db, id)).toMatchObject({ bodyMd: 'Hello world' });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('keeps committed pages across cancellation and lost acknowledgments, then completes on resume', async () => {
  for (const cancel of [true, false]) {
    const { root, db, options } = await fixture();
    try {
      const abort = new AbortController();
      let fired = false;
      await expect(
        runAppleMailSource(db, {
          ...options,
          signal: abort.signal,
          afterAccept: async (e) => {
            if (!fired && e.type === 'batch' && e.mutations.length) {
              fired = true;
              if (cancel) abort.abort();
              else throw new Error('lost acknowledgment');
            }
          },
        }),
      ).rejects.toThrow();
      expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 1 });
      await runAppleMailSource(db, { ...options, activate: false });
      expect(
        db.prepare("SELECT count(*) n FROM apple_mail_attachment_downloads WHERE state='downloaded'").get(),
      ).toEqual({ n: 2 });
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});
it('gates newly discovered accounts and preserves a successful account when another fails', async () => {
  const { root, db, options } = await fixture();
  try {
    await runAppleMailSource(db, options);
    const source = new Database(options.indexPath);
    try {
      source.exec(
        "INSERT INTO mailboxes(ROWID,url) VALUES(999,'local://other/Inbox');INSERT INTO messages(ROWID,message_id,date_received,mailbox,sender,deleted,flags,read,flagged) VALUES(99,999,100000,999,1,0,0,0,0);INSERT INTO recipients(message,address,type,position) VALUES(99,1,9,0)",
      );
      await runAppleMailSource(db, { ...options, activate: false });
      expect(appleMailAccounts(db)).toHaveLength(1);
      await expect(runAppleMailSource(db, { ...options, controlGeneration: advanceMailControl(db) })).rejects.toThrow();
      expect(appleMailAccounts(db)).toHaveLength(2);
      expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 1 });
      const phases = db.prepare('SELECT phase FROM apple_mail_cutover_state ORDER BY phase').all();
      expect(phases).toEqual([{ phase: 'complete' }, { phase: 'error' }]);
    } finally {
      source.close();
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('rejects a second live owner and resumes only an explicitly bound store', async () => {
  const { root, db, options } = await fixture();
  try {
    await expect(runAppleMailSource(db, { ...options, activate: false })).rejects.toThrow(
      'mail-store-reimport-required',
    );
    let entered!: () => void, release!: () => void;
    const reached = new Promise<void>((r) => (entered = r)),
      barrier = new Promise<void>((r) => (release = r));
    const running = runAppleMailSource(db, {
      ...options,
      beforeAccept: async () => {
        entered();
        await barrier;
      },
    });
    await reached;
    await expect(runAppleMailSource(db, options)).rejects.toThrow('mail-import-already-running');
    release();
    await running;
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('fences body hydration when another connection changes the committed revision', async () => {
  const { root, db, options } = await fixture();
  const other = open(join(root, 'brief.db'));
  try {
    await runAppleMailSource(db, { ...options, step: 'metadata' });
    await runAppleMailSource(db, {
      ...options,
      activate: false,
      step: 'files',
      maxFileJobs: 1,
      beforeBodyAccept: async (id) => {
        other
          .prepare(
            'UPDATE source_records SET revision=revision+1 WHERE id=(SELECT record_id FROM apple_mail_attachments WHERE id=?)',
          )
          .run(id);
      },
    });
    expect(db.prepare('SELECT body FROM apple_mail_messages').get()).toEqual({ body: '' });
    await runAppleMailSource(db, { ...options, activate: false, step: 'metadata' });
    await runAppleMailSource(db, { ...options, activate: false, step: 'files', maxFileJobs: 1 });
    expect(db.prepare('SELECT body FROM apple_mail_messages').get()).toEqual({ body: 'Hello world' });
  } finally {
    other.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('rejects unsupported source schemas before activating and preserves known metadata without emlx', async () => {
  const { root, db, options } = await fixture();
  const source = new Database(options.indexPath);
  try {
    source.exec('DROP TABLE attachments');
    await expect(runAppleMailSource(db, options)).rejects.toThrow('attachments');
    expect(appleMailAccounts(db)).toHaveLength(0);
    source.exec(
      "CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT);INSERT INTO attachments VALUES(1,'2','offline.pdf')",
    );
    rmSync(join(root, 'Mail', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'), { recursive: true, force: true });
    await runAppleMailSource(db, options);
    expect(db.prepare('SELECT attachment_coverage FROM apple_mail_messages').get()).toEqual({
      attachment_coverage: 'unknown',
    });
    expect(db.prepare("SELECT filename FROM apple_mail_attachments WHERE filename='offline.pdf'").get()).toEqual({
      filename: 'offline.pdf',
    });
  } finally {
    source.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('prepares hydration outside the writer lock and rejects a revision changed before publication', async () => {
  const { root, db, options } = await fixture(),
    other = open(join(root, 'brief.db'));
  try {
    let called = 0;
    await runAppleMailSource(db, {
      ...options,
      beforeBodyCommit: () => {
        called++;
        expect(db.inTransaction).toBe(false);
        other.prepare('UPDATE source_records SET revision=revision+1').run();
      },
    });
    expect(called).toBe(1);
    expect(db.prepare('SELECT body FROM apple_mail_messages').get()).toEqual({ body: '' });
    await runAppleMailSource(db, { ...options, activate: false });
    expect(db.prepare('SELECT body FROM apple_mail_messages').get()).toEqual({ body: 'Hello world' });
  } finally {
    other.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('persists excluded unknown-date counts through inspection and restart', async () => {
  const { root, db, options } = await fixture();
  try {
    const source = new Database(options.indexPath);
    source.exec(`INSERT INTO messages(ROWID,message_id,date_received,mailbox,deleted,flags,read,flagged)
          VALUES(2,2,0,1,0,0,0,0),(3,3,NULL,1,0,0,0,0),(4,4,0,1,1,0,0,0)`);
    source.close();
    await runAppleMailSource(db, options);
    const account = appleMailAccounts(db)[0]!;
    expect(inspectionSummaries(db).find((x) => x.accountId === account.id)).toMatchObject({
      count: 1,
      excludedUnknownDateCount: 2,
    });
    const reopened = open(join(root, 'brief.db'));
    try {
      expect(inspectionSummaries(reopened).find((x) => x.accountId === account.id)?.excludedUnknownDateCount).toBe(2);
    } finally {
      reopened.close();
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('resumes a budgeted walk from its committed checkpoint after a body hydration between slices', async () => {
  const { root, db, options } = await fixture();
  try {
    const first = await runAppleMailSource(db, { ...options, step: 'metadata', maxCommittedPages: 1 });
    expect(first.yielded).toBe(true);
    const account = appleMailAccounts(db)[0]!;
    await runAppleMailSource(db, { ...options, activate: false, step: 'files' });
    // The body drain opened its own operation, switching the connection's stream.
    expect(getSourceConnection(db, account.id).stream_id).toBe('apple-mail-body-v1');
    const upserts: string[] = [];
    const second = await runAppleMailSource(db, {
      ...options,
      activate: false,
      step: 'metadata',
      beforeAccept: async (e) => {
        if (e.type === 'batch') for (const m of e.mutations) if (m.type === 'upsert') upserts.push(m.payload.nativeKey);
      },
    });
    expect(second.yielded).toBe(false);
    // The walked page is not re-read: the slice continues at the verification pass.
    expect(upserts).toEqual([]);
    expect(second.accountOutcomes).toEqual([expect.objectContaining({ accountId: account.id, state: 'completed' })]);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('starts a fresh walk after a generation change, even when a body hydration ran last', async () => {
  const { root, db, options } = await fixture();
  try {
    expect((await runAppleMailSource(db, { ...options, step: 'metadata', maxCommittedPages: 1 })).yielded).toBe(true);
    const account = appleMailAccounts(db)[0]!;
    await runAppleMailSource(db, { ...options, activate: false, step: 'files' });
    // Cancel, then Reimport: the old walk position belongs to a previous generation.
    setSourceEnabled(db, account.id, false);
    setSourceEnabled(db, account.id, true);
    const upserts: string[] = [];
    await runAppleMailSource(db, {
      ...options,
      activate: false,
      step: 'metadata',
      beforeAccept: async (e) => {
        if (e.type === 'batch') for (const m of e.mutations) if (m.type === 'upsert') upserts.push(m.payload.nativeKey);
      },
    });
    expect(upserts.length).toBeGreaterThan(0);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("records each account's own address from the Accounts database, and clears it when the account is no longer described", async () => {
  const f = await fixture();
  try {
    writeFixtureAccountsDb(f.options.accountsDbPath!, [
      { uuid: FIXTURE_ACCOUNT_UUID, username: null, smtp: { uuid: 'SMTP-UUID', identity: 'me@icloud.example' } },
    ]);
    await runAppleMailSource(f.db, f.options);
    expect(appleMailAccounts(f.db).map((a) => a.own_address)).toEqual(['me@icloud.example']);
    const records = (
      f.db.prepare("SELECT count(*) n FROM source_records WHERE kind='apple-mail'").get() as { n: number }
    ).n;
    rmSync(f.options.accountsDbPath!);
    await runAppleMailSource(f.db, { ...f.options, activate: false });
    expect(appleMailAccounts(f.db).map((a) => a.own_address)).toEqual([null]);
    // The address changes nothing else: the same records, no new parties counted as the user.
    expect(
      (f.db.prepare("SELECT count(*) n FROM source_records WHERE kind='apple-mail'").get() as { n: number }).n,
    ).toBe(records);
    expect(
      (
        f.db
          .prepare("SELECT count(*) n FROM source_participant_identifiers WHERE self=1 AND value='me@icloud.example'")
          .get() as { n: number }
      ).n,
    ).toBe(0);
  } finally {
    f.db.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

/** Apple Mail messages that are current: a verified deletion keeps its row, Deleted at source. */
function liveMail(db: Db): { n: number } {
  return db
    .prepare(
      "SELECT count(*) n FROM apple_mail_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'",
    )
    .get() as { n: number };
}
