import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly, type Db } from './index';
import { ensureSourceAccount } from './source/sourceAccounts';
import { forgetReadMemos, READ_MEMO_LIMIT, readMemo } from './readMemo';

let dir: string;
let writer: Db;
let reader: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-read-memo-'));
  writer = open(join(dir, 'brief.db'));
  reader = openReadOnly(join(dir, 'brief.db'));
});
afterEach(() => {
  reader.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});
/** As the reader worker answers: one deferred read transaction per read. */
const inRead = <T>(db: Db, fn: () => T): T => db.transaction(fn).deferred();
const accounts = (db: Db): number => (db.prepare('SELECT count(*) n FROM source_accounts').get() as { n: number }).n;

// Value: protects=the SQLite behaviour the memo's key rests on (D1); fails_when=data_version moves inside an open read transaction or stays put across another connection's commit; why_new=new mechanism; seam=none
it('data_version holds inside a read transaction and moves after another connection commits', () => {
  const version = (): number => reader.pragma('data_version', { simple: true }) as number;
  let inside = 0;
  inRead(reader, () => {
    accounts(reader);
    inside = version();
    ensureSourceAccount(writer, 'gmail', 'a@example.com');
    expect(version()).toBe(inside);
    expect(accounts(reader)).toBe(0);
  });
  expect(inRead(reader, () => (accounts(reader), version()))).not.toBe(inside);
});

// Value: protects=a repeat is answered from memory and a commit elsewhere recomputes; fails_when=a hit recomputes or a commit is missed; why_new=new mechanism; seam=none
it('answers a repeat from memory and recomputes after another connection commits', () => {
  const compute = vi.fn(() => ({ n: accounts(reader) }));
  expect(inRead(reader, () => readMemo(reader, 'r', 'k', compute))).toEqual({ n: 0 });
  expect(inRead(reader, () => readMemo(reader, 'r', 'k', compute))).toEqual({ n: 0 });
  expect(compute).toHaveBeenCalledTimes(1);
  ensureSourceAccount(writer, 'gmail', 'a@example.com');
  expect(inRead(reader, () => readMemo(reader, 'r', 'k', compute))).toEqual({ n: 1 });
  expect(compute).toHaveBeenCalledTimes(2);
});

// Value: protects=answers never cross requests or reads; fails_when=a different key or name reuses an answer; why_new=new mechanism; seam=none
it('keeps different keys and names apart', () => {
  const compute = vi.fn((tag: string) => tag);
  expect(inRead(reader, () => readMemo(reader, 'r', 'a', () => compute('a')))).toBe('a');
  expect(inRead(reader, () => readMemo(reader, 'r', 'b', () => compute('b')))).toBe('b');
  expect(inRead(reader, () => readMemo(reader, 'other', 'a', () => compute('other')))).toBe('other');
  expect(compute).toHaveBeenCalledTimes(3);
});

// Value: protects=a writable connection never serves an answer its own write made stale (D2); fails_when=the writer memoizes; why_new=new mechanism; seam=none
it('never memoizes on a writable connection or outside a transaction', () => {
  const onWriter = vi.fn(() => accounts(writer));
  inRead(writer, () => readMemo(writer, 'r', 'k', onWriter));
  ensureSourceAccount(writer, 'gmail', 'a@example.com');
  expect(inRead(writer, () => readMemo(writer, 'r', 'k', onWriter))).toBe(1);
  const outside = vi.fn(() => accounts(reader));
  readMemo(reader, 'r', 'k', outside);
  readMemo(reader, 'r', 'k', outside);
  expect(outside).toHaveBeenCalledTimes(2);
});

// Value: protects=memory stays bounded; fails_when=entries grow past the limit or the oldest is kept; why_new=new mechanism; seam=none
it(`holds at most ${READ_MEMO_LIMIT} answers, dropping the oldest`, () => {
  const compute = vi.fn((i: number) => i);
  for (let i = 0; i <= READ_MEMO_LIMIT; i++) inRead(reader, () => readMemo(reader, 'r', `k${i}`, () => compute(i)));
  inRead(reader, () => readMemo(reader, 'r', `k${READ_MEMO_LIMIT}`, () => compute(-1)));
  expect(compute).toHaveBeenCalledTimes(READ_MEMO_LIMIT + 1);
  inRead(reader, () => readMemo(reader, 'r', 'k0', () => compute(0)));
  expect(compute).toHaveBeenCalledTimes(READ_MEMO_LIMIT + 2);
});

// Value: protects=a caller mutating an answer cannot change the next one (Review Focus 4); fails_when=the held object is returned or held by reference; why_new=new mechanism; seam=none
it('hands out copies, so a mutated answer never changes the next one', () => {
  const first = inRead(reader, () => readMemo(reader, 'r', 'k', () => ({ rows: [1, 2] })));
  first.rows.length = 0;
  expect(inRead(reader, () => readMemo(reader, 'r', 'k', () => ({ rows: [9] })))).toEqual({ rows: [1, 2] });
});

// Value: protects=the hot-read probe times real reads, not memo hits (final review F2); fails_when=forgetting leaves an answer held or forgets another connection's; why_new=new helper; seam=none
it("forgets one connection's answers, so its next read recomputes", () => {
  const other = openReadOnly(join(dir, 'brief.db'));
  try {
    const compute = vi.fn(() => accounts(reader));
    const onOther = vi.fn(() => accounts(other));
    inRead(reader, () => readMemo(reader, 'r', 'k', compute));
    inRead(other, () => readMemo(other, 'r', 'k', onOther));
    forgetReadMemos(reader);
    inRead(reader, () => readMemo(reader, 'r', 'k', compute));
    inRead(other, () => readMemo(other, 'r', 'k', onOther));
    expect(compute).toHaveBeenCalledTimes(2);
    expect(onOther).toHaveBeenCalledTimes(1);
  } finally {
    other.close();
  }
});
