/**
 * retain-deleted-source-records, tasks 2 and 3: a source's deletion now keeps
 * the record's typed rows (the content is retained, Deleted at source). Content
 * lists keep showing it, labelled (content-inspection "Source lists reflect
 * stored data"), while every count and file count that read typed tables
 * directly keeps its pre-retention answer: current (registry-live) records only,
 * with retained records counted apart (`deletedAtSourceCount`).
 *
 * The regressed readers are those of sources whose acquisition sends deletion
 * evidence that tombstones the registry: Gmail, Apple Mail, Outlook Mail and
 * Google Drive. (Apple Notes, Obsidian, Apple Contacts and Google Contacts
 * readers already join the live registry; WhatsApp's tombstone keeps its
 * registry row live; iMessage, Slack and the calendars send no deletions.)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import { inspectionSummaries, listInspectedContent } from './sourceInspection';
import { getCurrentSourceVersion, readSourceVersion, retainedDeletedContent } from './sourceVersions';
import { outlookMailMessageCount } from '../outlook-mail/outlookMailAccounts';
import type { InspectionSource } from '../../shared/web/sourceInspection';
import type { SourcePayload, SourcePayloads } from '../../source/contract';

let fixtures: RetentionFixture[] = [];
afterEach(() => {
  for (const h of fixtures) h.close();
  fixtures = [];
});

const SOURCES = ['gmail', 'apple-mail', 'outlook-mail', 'google-drive'] as const;

/** Two attachments of the source's own shape (Drive keeps metadata only and has none). */
function withAttachments(p: SourcePayload): SourcePayload {
  if (p.source === 'gmail')
    return {
      ...p,
      attachments: [1, 2].map((i) => ({
        partKey: String(i),
        attachmentId: `provider${i}`,
        filename: `file${i}.pdf`,
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 1024,
        bodyFormat: null,
        charset: null,
        inlineData: null,
      })),
    } as SourcePayloads['gmail'];
  if (p.source === 'apple-mail')
    return {
      ...p,
      attachments: [1, 2].map((i) => ({
        partKey: String(i),
        filename: `file${i}.pdf`,
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 1024,
        bodyFormat: null,
        charset: null,
        locator: null,
      })),
    } as SourcePayloads['apple-mail'];
  if (p.source === 'outlook-mail')
    return {
      ...p,
      attachments: [1, 2].map((i) => ({
        attachmentId: `att-${i}`,
        kind: 'file' as const,
        filename: `file${i}.pdf`,
        mimeType: 'application/pdf',
        size: 1024,
        isInline: false,
        contentId: null,
        link: null,
      })),
    } as SourcePayloads['outlook-mail'];
  return p;
}

describe.each(SOURCES)('%s Content reads after a retained source deletion', (source) => {
  function setup() {
    const h = createRetentionFixture(source);
    fixtures.push(h);
    if (source === 'apple-mail') {
      // Apple Mail's summaries list accounts bound to a Mail store.
      h.db.prepare("INSERT INTO apple_mail_stores(epoch,path,device,inode) VALUES('e','/fixture/Mail','1','2')").run();
      h.db
        .prepare("INSERT INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,'e','fixture')")
        .run(h.accountId);
    }
    const kept = h.deliver('kept', 'still here');
    h.deliver('gone', 'deleted at source');
    h.send([{ type: 'upsert', payload: withAttachments(h.payload('gone')) }]);
    const filesBefore = summary(h).pendingAttachments + summary(h).failedAttachments;
    h.proveDeletion('gone');
    return { h, kept, filesBefore };
  }
  function summary(h: RetentionFixture) {
    return inspectionSummaries(h.db).find((s) => s.source === source && s.accountId === h.accountId)!;
  }

  it('lists current records and retained history, labelled Deleted at source', () => {
    const { h, kept } = setup();
    const rows = listInspectedContent(h.db, {
      source: source as InspectionSource,
      accountId: h.accountId,
      limit: 50,
    }).rows;
    const gone = h.recordId('gone');
    expect(rows.map((r) => r.id).sort()).toEqual([kept.recordId, gone].sort());
    expect(rows.find((r) => r.id === gone)?.sourceStatus).toMatchObject({ state: 'deleted-at-source' });
    expect(rows.find((r) => r.id === kept.recordId)?.sourceStatus).toBeUndefined();
  });

  it('counts only current records and their files', () => {
    const { h, filesBefore } = setup();
    // The deleted message's files counted before its deletion (Drive has none).
    expect(filesBefore).toBe(source === 'google-drive' ? 0 : 2);
    expect(summary(h)).toMatchObject({
      count: 1,
      deletedAtSourceCount: 1,
      pendingBodies: 0,
      pendingAttachments: 0,
      failedAttachments: 0,
    });
    if (source === 'outlook-mail') expect(outlookMailMessageCount(h.db, h.accountId)).toBe(1);
  });

  it.runIf(source === 'outlook-mail')('counts retained history only where the list shows it (held folders)', () => {
    const { h } = setup();
    // The deleted message was last seen outside every folder Brief holds: the list does not show it.
    h.db.prepare('UPDATE outlook_mail_messages SET held=0 WHERE record_id=?').run(h.recordId('gone'));
    expect(listInspectedContent(h.db, { source: 'outlook-mail', accountId: h.accountId, limit: 50 }).rows).toHaveLength(
      1,
    );
    expect(summary(h).deletedAtSourceCount).toBeUndefined();
  });
});

describe('retained content of a page of records', () => {
  it('reads every retained record’s last acquired content in one statement, and only theirs', () => {
    const h = createRetentionFixture('imessage');
    fixtures.push(h);
    h.deliver('kept', 'still here');
    h.deliver('one', 'first gone words');
    h.deliver('two', 'second gone words');
    h.proveDeletion('one');
    h.proveDeletion('two');
    const ids = ['kept', 'one', 'two'].map((k) => h.recordId(k));
    const expected = new Map(
      ids.slice(1).map((id) => [id, readSourceVersion(h.db, getCurrentSourceVersion(h.db, id)!)!.value.normalized]),
    );
    const runs: string[] = [];
    const prepare = h.db.prepare.bind(h.db);
    const spy = vi.spyOn(h.db, 'prepare').mockImplementation(((sql: string) => {
      const statement = prepare(sql);
      for (const method of ['get', 'all', 'iterate'] as const) {
        const run = (statement[method] as (...a: unknown[]) => unknown).bind(statement);
        (statement as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
          runs.push(sql);
          return run(...args);
        };
      }
      return statement;
    }) as typeof h.db.prepare);
    try {
      expect(retainedDeletedContent(h.db, [...ids, 'unknown-record'])).toEqual(expected);
      expect(runs).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});
