/**
 * Task 14.8: which accounts a run changed, read per source through the
 * account index, never by scanning every source record on main.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import {
  changedAccounts,
  liveGoogleDriveRecordId,
  liveSourceRecordCount,
  onlineGoogleDriveRecordId,
  sourceRecordSignatures,
  SOURCE_RECORD_SIGNATURES_SQL,
} from './sourceRecords';

const opened: Db[] = [];
afterEach(() => {
  for (const d of opened.splice(0)) d.close();
});
const db = (): Db => {
  const d = open(':memory:');
  opened.push(d);
  return d;
};

describe('sourceRecordSignatures', () => {
  it('counts only live records and resolves both Drive lookup shapes within their account', () => {
    const d = db();
    const one = seedRecord(d, 'google-drive', 'one', { accountKey: 'first' });
    const other = seedRecord(d, 'google-drive', 'two', { accountKey: 'second' });
    expect(liveSourceRecordCount(d, one.account_id)).toBe(1);
    expect(liveGoogleDriveRecordId(d, one.account_id, one.native_key)).toBe(one.id);
    expect(onlineGoogleDriveRecordId(d, other.account_id, one.native_key)).toBeUndefined();
    d.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(one.id);
    expect(liveSourceRecordCount(d, one.account_id)).toBe(0);
    expect(liveGoogleDriveRecordId(d, one.account_id, one.native_key)).toBeUndefined();
  });
  it("reads one source's accounts through the account index, never a full scan", () => {
    const d = db();
    const plan = (
      d.prepare(`EXPLAIN QUERY PLAN ${SOURCE_RECORD_SIGNATURES_SQL}`).all('gmail') as Array<{ detail: string }>
    ).map((r) => r.detail);
    expect(
      plan.some((detail) => /SEARCH .*source_records|SEARCH r /.test(detail)),
      plan.join(' | '),
    ).toBe(true);
    expect(
      plan.filter((detail) => /^SCAN (source_records|r)\b/.test(detail)),
      plan.join(' | '),
    ).toEqual([]);
  });

  it('changes for an account when one of its records is added, edited or deleted, and only for that source', () => {
    const d = db();
    const a = seedRecord(d, 'gmail', 'a', { accountKey: 'one' });
    seedRecord(d, 'gmail', 'b', { accountKey: 'two' });
    const other = seedRecord(d, 'imessage', 'x');
    const before = sourceRecordSignatures(d, 'gmail');
    expect([...before.keys()].sort()).toHaveLength(2);
    expect(before.has(other.account_id)).toBe(false);

    seedRecord(d, 'gmail', 'c', { accountKey: 'one' });
    expect(changedAccounts(before, sourceRecordSignatures(d, 'gmail'))).toEqual([a.account_id]);

    const added = sourceRecordSignatures(d, 'gmail');
    d.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(a.id);
    expect(changedAccounts(added, sourceRecordSignatures(d, 'gmail'))).toEqual([a.account_id]);

    const edited = sourceRecordSignatures(d, 'gmail');
    d.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(a.id);
    expect(changedAccounts(edited, sourceRecordSignatures(d, 'gmail'))).toEqual([a.account_id]);

    const same = sourceRecordSignatures(d, 'gmail');
    seedRecord(d, 'imessage', 'y');
    expect(changedAccounts(same, sourceRecordSignatures(d, 'gmail'))).toEqual([]);
  });

  it('an account that appears during the run counts as changed', () => {
    const d = db();
    const before = sourceRecordSignatures(d, 'gmail');
    const r = seedRecord(d, 'gmail', 'new');
    expect(changedAccounts(before, sourceRecordSignatures(d, 'gmail'))).toEqual([r.account_id]);
  });
});
