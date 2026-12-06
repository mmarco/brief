/**
 * A repeated repository write reuses one prepared statement per connection
 * (task 12.3). better-sqlite3 frees a statement only when it is garbage
 * collected, so a write path that prepares per call grows the backfill worker
 * with every record; `stmt()` keeps one statement per connection and SQL text.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from './index';
import { stmt } from './statements';
import { ensureSourceAccount, setSourceEnabled } from './source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from './source/sourceRecords';
import { tombstoneRecords } from './source/sourceRepositoryHelpers';
import type { SourceRepository } from './source/sourceRepository';
import { gmailRepository } from './gmail/gmail';
import { appleMailRepository } from './apple/appleMail';
import { imessageRepository } from './imessage/imessage';
import { appleNotesRepository, bindAppleNotesStore, selectAppleNotesAccounts } from './apple/appleNotes';
import { appleCalendarRepository } from './apple/appleCalendar';
import { googleCalendarRepository } from './google/googleCalendar';
import { googleContactsRepository } from './google/googleContactsRepository';
import { appleContactsRepository } from './apple/appleContactsRepository';
import { fixturePayload } from '../index/testing/sourceFixture';
import type { SourceKind, SourcePayload, SourcePayloads } from '../source/contract';

interface Case {
  repository: SourceRepository;
  account(db: Db): string;
  payload(key: string, account: string, db: Db): SourcePayload;
}
const plain =
  (source: SourceKind, key = `${source}:fixture`) =>
  (db: Db): string => {
    const account = ensureSourceAccount(db, source, key);
    setSourceEnabled(db, account.id, true);
    return account.id;
  };
const CASES: Record<string, Case> = {
  gmail: {
    repository: gmailRepository,
    account: plain('gmail'),
    payload: (key) => {
      const p = fixturePayload(key, 'gmail') as SourcePayloads['gmail'];
      p.headers = [
        { name: 'X-One', value: '1' },
        { name: 'X-Two', value: '2' },
      ];
      p.attachments = [1, 2].map((i) => ({
        partKey: String(i),
        attachmentId: `provider-${key}-${i}`,
        filename: 'a.pdf',
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 10,
        bodyFormat: null,
        charset: null,
        inlineData: null,
      }));
      return p;
    },
  },
  'apple-mail': {
    repository: appleMailRepository,
    account: plain('apple-mail'),
    payload: (key) => {
      const p = fixturePayload(key, 'apple-mail') as SourcePayloads['apple-mail'];
      p.sourceMessageId = key;
      p.headers = [{ name: 'X-One', value: '1' }];
      p.attachments = [1, 2].map((i) => ({
        partKey: String(i),
        filename: 'a.pdf',
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 10,
        bodyFormat: null,
        charset: null,
        locator: null,
      }));
      return p;
    },
  },
  imessage: {
    repository: imessageRepository,
    account: plain('imessage'),
    payload: (key) => {
      const p = fixturePayload(key, 'imessage') as SourcePayloads['imessage'];
      p.attachments = [
        {
          key: `att-${key}`,
          filename: 'a.jpg',
          transferName: 'a.jpg',
          uti: null,
          mimeType: 'image/jpeg',
          size: 10,
          sticker: false,
          originalPath: null,
          missing: true,
        },
      ];
      return p;
    },
  },
  'apple-notes': {
    repository: appleNotesRepository,
    account(db) {
      const store = bindAppleNotesStore(db, { path: '/fixture/NoteStore.sqlite', device: '1', inode: '1' }, true);
      return selectAppleNotesAccounts(db, store, ['fixture-account'], true)[0]!.id;
    },
    payload(key, account, db) {
      const binding = db
        .prepare('SELECT epoch,native_key FROM apple_notes_accounts WHERE account_id=?')
        .get(account) as { epoch: string; native_key: string };
      return {
        ...(fixturePayload(key, 'apple-notes') as SourcePayloads['apple-notes']),
        storeEpoch: binding.epoch,
        accountKey: binding.native_key,
      };
    },
  },
  'apple-calendar': {
    repository: appleCalendarRepository,
    account: plain('apple-calendar', 'calendar-account:fixture'),
    payload: (key) => {
      const p = fixturePayload(key, 'apple-calendar') as SourcePayloads['apple-calendar'];
      return {
        ...p,
        seriesId: 'series-1',
        series: { state: 'fetched', recurrence: ['RRULE:FREQ=DAILY'], updatedAt: 1 },
      };
    },
  },
  'google-calendar': {
    repository: googleCalendarRepository,
    account: plain('google-calendar'),
    payload: (key) => {
      const p = fixturePayload(key, 'google-calendar') as SourcePayloads['google-calendar'];
      return {
        ...p,
        seriesId: 'series-1',
        series: { state: 'unavailable' },
        attachments: [{ title: 'Doc', url: 'https://example.test/doc', mimeType: null, fileId: null }],
      };
    },
  },
  'google-contacts': {
    repository: googleContactsRepository,
    account: plain('google-contacts'),
    payload: (key) => fixturePayload(key, 'google-contacts'),
  },
  'apple-contacts': {
    repository: appleContactsRepository,
    account: plain('apple-contacts'),
    payload: (key) => fixturePayload(key, 'apple-contacts'),
  },
};

/** A new title; the first attachment changed (a new fingerprint) and the rest dropped. */
function edit(payload: SourcePayload): SourcePayload {
  const attachments = (payload as { attachments?: Array<Record<string, unknown>> }).attachments;
  if (!attachments?.length) return { ...payload, title: 'Edited' };
  const first = attachments[0]!;
  const changed = 'size' in first ? { ...first, size: 11 } : { ...first, title: 'Edited doc' };
  return { ...payload, title: 'Edited', attachments: [changed] } as SourcePayload;
}

/** Write (three times), read, enumerate and tombstone one record; returns how often `db.prepare` ran. */
function cycle(db: Db, c: Case, account: string, key: string): number {
  const payload = c.payload(key, account, db);
  const record: SourceRecord = {
    id: randomUUID(),
    account_id: account,
    native_key: payload.nativeKey,
    kind: c.repository.source,
    revision: 1,
    input_hash: key,
    normalization_version: 1,
    payload_hash: key,
    state: 'live',
  };
  const spy = vi.spyOn(db, 'prepare');
  try {
    db.transaction(() => {
      putSourceRecord(db, record);
      const write = (p: SourcePayload): void =>
        c.repository.write(db, record, {
          payload: p,
          normalized: { title: p.title, body: p.body, preview: p.body, bodyStatus: p.bodyStatus },
        });
      write(payload);
      expect(c.repository.readStored(db, record)?.payload).toEqual(payload);
      // The same payload again (every attachment unchanged), then an edit: the
      // upsert's conflict path, a changed attachment and a dropped one.
      write(payload);
      expect(c.repository.readStored(db, record)?.payload).toEqual(payload);
      const edited = edit(payload);
      write(edited);
      expect(c.repository.readStored(db, record)?.payload).toEqual(edited);
      expect(c.repository.enumerateScope(db, account, { kind: 'account' }, '', 50).map((r) => r.id)).toContain(
        record.id,
      );
      tombstoneRecords(db, c.repository, [record], 1);
    }).immediate();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

describe('stmt(): one prepared statement per connection and SQL text', () => {
  const opened: Db[] = [];
  const connection = (): Db => {
    const db = open(':memory:');
    opened.push(db);
    return db;
  };
  afterEach(() => {
    for (const db of opened.splice(0)) db.close();
  });

  it('returns the same statement for the same SQL on one connection, and a separate one on another', () => {
    const a = connection(),
      b = connection();
    const sql = 'SELECT 1 AS one';
    expect(stmt(a, sql)).toBe(stmt(a, sql));
    expect(stmt(b, sql)).not.toBe(stmt(a, sql));
    expect(stmt(b, sql)).toBe(stmt(b, sql));
  });

  for (const [name, c] of Object.entries(CASES)) {
    it(`${name}: a repeated write prepares nothing new, and a second connection prepares its own`, () => {
      const first = connection();
      const account = c.account(first);
      expect(cycle(first, c, account, 'm1')).toBeGreaterThan(0);
      expect(cycle(first, c, account, 'm2')).toBe(0);
      expect(cycle(first, c, account, 'm3')).toBe(0);

      const second = connection();
      const other = c.account(second);
      expect(cycle(second, c, other, 'm1')).toBeGreaterThan(0);
      expect(cycle(second, c, other, 'm2')).toBe(0);
    });
  }
});
