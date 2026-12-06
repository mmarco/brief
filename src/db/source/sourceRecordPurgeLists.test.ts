/**
 * Delete from Brief denies access from acceptance (retain-deleted-source-records): between the accepting commit and
 * the worker's records phase a chat message's typed row still exists, and a transfer of one of its attachments that is
 * still in flight holds that phase back. No list may show the row meanwhile: Content, the source's own Inbox list and
 * the All sources feed (its id walks and the hydration of the rows it keeps must agree).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '../index';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import {
  acceptRecordDeletion,
  previewRecordDeletion,
  recordPurgeStatus,
  runRecordPurgePages,
} from './sourceRecordPurge';
import { RECORD_FILE_OWNERS } from './sourceRecordFiles';
import { imessageSummaries, inspectionSummaries, listInboxSource, listInspectedContent } from './sourceInspection';
import { listInboxFeed } from '../inbox/inboxFeed';
import { whatsappMessageCount } from '../whatsapp/whatsappInspection';
import { slackMessageCount } from '../slack/slackAccounts';

let h: RetentionFixture | undefined;
afterEach(() => {
  h?.close();
  h = undefined;
});

const NOW = 1_800_000_000_000;
/** The fixture's messages are dated at the epoch's first moments, after the chat account's unread start (chatUnreadStarts). */
const LIST_NOW = 1_000;
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

/** A value for a NOT NULL column with no default, by its declared type. */
const filler = (type: string): string | number => (/INT|REAL|NUM/i.test(type) ? 0 : 'x');

/**
 * One attachment of `recordId` and its transfer row in the source's active (in-flight) state, written column by
 * column from the live schema so the test does not restate every source's attachment shape.
 */
function transferInFlight(db: Db, source: 'imessage' | 'whatsapp' | 'slack', recordId: string, accountId: string) {
  const owner = RECORD_FILE_OWNERS[source]!;
  const insert = (table: string, values: Record<string, string | number>) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
      pk: number;
    }>;
    const row: Record<string, string | number> = {};
    for (const c of columns)
      if (c.name in values) row[c.name] = values[c.name]!;
      else if (c.notnull && c.dflt_value === null) row[c.name] = filler(c.type);
    const names = Object.keys(row);
    db.prepare(`INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map((n) => '@' + n).join(',')})`).run(row);
  };
  db.pragma('foreign_keys = OFF');
  try {
    insert(owner.attachments, { id: `att-${source}`, record_id: recordId, account_id: accountId });
    insert(owner.jobs, {
      attachment_id: `att-${source}`,
      account_id: accountId,
      state: owner.active,
      temp_path: `${accountId}/staging-${source}`,
    });
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

const ids = (page: { rows: Array<{ id: string }> }): string[] => page.rows.map((r) => r.id);

describe('a purged chat record is absent from every list from acceptance, while its records phase waits', () => {
  it.each(['imessage', 'whatsapp', 'slack'] as const)('%s', (source) => {
    h = createRetentionFixture(source, { now: () => NOW });
    const purged = h.deliver('a', 'purged words');
    const kept = h.deliver('b', 'kept words');
    const lists = () => ({
      content: ids(listInspectedContent(h!.db, { source, accountId: h!.accountId, limit: 50 }, LIST_NOW)),
      inbox: ids(listInboxSource(h!.db, { source, accountId: h!.accountId, limit: 50 }, LIST_NOW)),
      unread: ids(listInboxSource(h!.db, { source, accountId: h!.accountId, limit: 50, unread: true }, LIST_NOW)),
      feed: ids(listInboxFeed(h!.db, { limit: 50 }, LIST_NOW)),
      feedUnread: ids(listInboxFeed(h!.db, { limit: 50, unread: true }, LIST_NOW)),
    });
    const before = lists();
    // Slack's unread state is the provider's (none in this fixture); the chats' is the week after a message.
    const unreadListed = source !== 'slack';
    for (const [name, list] of Object.entries(before))
      if (unreadListed || !/unread/i.test(name)) expect(list, name).toEqual(expect.arrayContaining([purged.recordId]));

    transferInFlight(h.db, source, purged.recordId, h.accountId);
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, purged.recordId)!, NOW);
    // The transfer holds the records phase: the typed row is still stored.
    expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'pending', phase: 'records' });
    expect(recordPurgeStatus(h.db, job.id)).toMatchObject({ phase: 'records' });
    expect(count(h.db, `SELECT count(*) n FROM ${source}_messages WHERE record_id=?`, purged.recordId)).toBe(1);

    const after = lists();
    for (const [name, list] of Object.entries(after)) {
      expect(list, name).not.toContain(purged.recordId);
      if (unreadListed || !/unread/i.test(name)) expect(list, name).toContain(kept.recordId);
    }
  });

  it('the iMessage Content count leaves out a record whose records phase has not run', () => {
    h = createRetentionFixture('imessage', { now: () => NOW });
    const purged = h.deliver('a', 'purged words');
    h.deliver('b', 'kept words');
    const countOf = () => imessageSummaries(h!.db).find((s) => s.accountId === h!.accountId)!.count;
    expect(countOf()).toBe(2);
    acceptRecordDeletion(h.db, previewRecordDeletion(h.db, purged.recordId)!, NOW);
    expect(count(h.db, 'SELECT count(*) n FROM imessage_messages WHERE record_id=?', purged.recordId)).toBe(1);
    expect(countOf()).toBe(1);
  });

  it.each(['whatsapp', 'slack'] as const)(
    'the %s Content and Settings counts leave out a record whose records phase has not run',
    (source) => {
      h = createRetentionFixture(source, { now: () => NOW });
      const purged = h.deliver('a', 'purged words');
      h.deliver('b', 'kept words');
      const counts = () => ({
        content: inspectionSummaries(h!.db).find((s) => s.source === source && s.accountId === h!.accountId)!.count,
        settings: (source === 'whatsapp' ? whatsappMessageCount : slackMessageCount)(h!.db, h!.accountId),
      });
      expect(counts()).toEqual({ content: 2, settings: 2 });
      transferInFlight(h.db, source, purged.recordId, h.accountId);
      const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, purged.recordId)!, NOW);
      expect(runRecordPurgePages(h.db, job.id)).toMatchObject({ status: 'pending', phase: 'records' });
      expect(count(h.db, `SELECT count(*) n FROM ${source}_messages WHERE record_id=?`, purged.recordId)).toBe(1);
      expect(counts()).toEqual({ content: 1, settings: 1 });
    },
  );

  it('the iMessage Content count is current records, with retained history counted apart like every source', () => {
    h = createRetentionFixture('imessage', { now: () => NOW });
    h.deliver('a', 'kept words');
    h.deliver('gone', 'deleted at source');
    h.proveDeletion('gone');
    expect(h.status(h.recordId('gone'))).toMatchObject({ state: 'deleted-at-source' });
    expect(
      inspectionSummaries(h.db).find((s) => s.source === 'imessage' && s.accountId === h!.accountId),
    ).toMatchObject({ count: 1, deletedAtSourceCount: 1 });
  });
});
