import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { gmailRepository } from './gmail';
sourceAcceptanceSuite({ source: 'gmail', repository: () => gmailRepository, payload: (key) => fixturePayload(key) });

import { describe, it, expect } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount, setSourceEnabled, beginSourceOperation } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { SourceEnvelope, SourcePayloads } from '../../source/contract';
import { seedRecord } from '../rag/testing';
import { gmailInboxReadPage, gmailAttachments } from './gmail';
import { beginStarDispatch, finishStarDispatch, setMessageStar } from '../stars/messageStars';

describe('Gmail source fidelity', () => {
  it('checks ten newest items again while a stable continuation advances across a deleted cursor', () => {
    const db = open(':memory:');
    try {
      const now = Date.now();
      const add = (i: number) =>
        seedRecord(db, 'gmail', 'held' + String(i).padStart(3, '0'), {
          edit: (p) => {
            if (p.source === 'gmail') {
              p.timestamp = now - Math.floor(i / 2) * 1000;
              p.labels = ['INBOX'];
            }
          },
        });
      const rows = Array.from({ length: 50 }, (_, i) => add(i));
      const id = rows[0]!.account_id;
      add(8000000);
      const first = gmailInboxReadPage(db, id, '', 25, now);
      expect(first).toHaveLength(25);
      const cursor = first.at(-1)!;
      db.prepare('DELETE FROM gmail_messages WHERE record_id=?').run(cursor.id);
      const second = gmailInboxReadPage(db, id, cursor.cursor, 25, now);
      expect(second.slice(0, 10)).toEqual(first.slice(0, 10));
      expect(new Set([...first, ...second].map((x) => x.id)).size).toBe(40);
      const end = gmailInboxReadPage(db, id, second.at(-1)!.cursor, 25, now);
      expect(end).toHaveLength(20);
      expect(end.at(-1)?.cursor).toBe('');
    } finally {
      db.close();
    }
  });
  it('rotates retained Inbox labels newest first without losing tied timestamps', () => {
    const db = open(':memory:');
    try {
      const make = (key: string, at: number) =>
        seedRecord(db, 'gmail', key, {
          edit: (p) => {
            if (p.source === 'gmail') {
              p.timestamp = at;
              p.labels = ['INBOX'];
            }
          },
        });
      const first = make('one', 10),
        other = make('two', 10),
        newest = make('three', 20);
      const page = gmailInboxReadPage(db, first.account_id, '', 2, 20);
      expect(page[0]?.id).toBe(newest.id);
      const rest = gmailInboxReadPage(db, first.account_id, page[1]!.id, 2, 20);
      expect(new Set([...page, ...rest].map((x) => x.id))).toEqual(new Set([first.id, other.id, newest.id]));
      expect(rest).toHaveLength(1);
    } finally {
      db.close();
    }
  });
  it('round-trips headers and roles, preserves download state on relabel, and journals deletion', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'fixture@example.test');
      expect(db.prepare('SELECT enabled FROM source_connections WHERE account_id=?').get(account.id)).toEqual({
        enabled: 0,
      });
      setSourceEnabled(db, account.id, true);
      const op = beginSourceOperation(db, account.id, 'mail');
      const ingest = new SourceIngestion(db, { gmail: gmailRepository }, { limits: { records: 100, bytes: 1000000 } });
      const payload = fixturePayload() as SourcePayloads['gmail'];
      payload.headers = [
        { name: 'X-Duplicate', value: 'one' },
        { name: 'X-Duplicate', value: 'two' },
      ];
      payload.participants = [
        { role: 'to', kind: 'email', value: 'same@example.test' },
        { role: 'cc', kind: 'email', value: 'same@example.test' },
      ];
      payload.attachments = [1, 2].map((i) => ({
        partKey: String(i),
        attachmentId: 'provider' + i,
        filename: 'same.pdf',
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 9 * 1024 ** 3,
        bodyFormat: null,
        charset: null,
        inlineData: null,
      }));
      const event = (sequence: number): Extract<SourceEnvelope, { type: 'batch' }> => ({
        contractVersion: 1,
        source: 'gmail',
        accountId: account.id,
        streamId: 'mail',
        ingestionOperationId: op.ingestion_operation_id!,
        generation: op.generation,
        batchId: String(sequence),
        sequence,
        checkpoint: sequence,
        type: 'batch',
        terminal: false,
        mutations: [{ type: 'upsert', payload }],
      });
      ingest.accept(event(0), 'available');
      const record = readSourceRecords(db, account.id, ['a']).get('a')!;
      expect(gmailRepository.readStored(db, record)?.payload).toEqual(payload);
      const attachments = gmailAttachments(db, record.id);
      expect(new Set(attachments.map((a) => a.id)).size).toBe(2);
      db.prepare(
        "UPDATE gmail_attachment_downloads SET state='downloaded',relative_path='account/file',digest='test',byte_count=1 WHERE attachment_id=?",
      ).run(attachments[0]!.id);
      payload.labels = ['STARRED'];
      ingest.accept(event(1), 'available');
      expect(
        db.prepare('SELECT state FROM gmail_attachment_downloads WHERE attachment_id=?').get(attachments[0]!.id),
      ).toEqual({ state: 'downloaded' });
      db.exec(
        "CREATE TEMP TRIGGER fail_header BEFORE INSERT ON gmail_message_headers BEGIN SELECT RAISE(ABORT,'header-failure'); END",
      );
      payload.title = 'changed';
      expect(() => ingest.accept(event(2), 'available')).toThrow('header-failure');
      expect(gmailRepository.readStored(db, record)?.payload.title).toBe('Subject');
      db.exec('DROP TRIGGER fail_header');
      ingest.accept({ ...event(2), mutations: [{ type: 'delete', nativeKey: 'a' }] }, 'available');
      // Gmail's deletion is retained (retain-deleted-source-records): the message, its attachments and the owned copy stay.
      expect(gmailAttachments(db, record.id)).toHaveLength(2);
      expect(db.prepare('SELECT relative_path FROM gmail_file_cleanup').all()).toEqual([]);
      // Only local purge removes them, and journals the owned copy.
      db.transaction(() => gmailRepository.remove(db, readSourceRecords(db, account.id, ['a']).get('a')!))();
      expect(gmailAttachments(db, record.id)).toEqual([]);
      expect(db.prepare('SELECT relative_path FROM gmail_file_cleanup').all()).toEqual([
        { relative_path: 'account/file' },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('Gmail star observation (complete-uat-ws03-chat-threads-stars D6)', () => {
  it('STARRED observation passes checkStartedAt to observeProviderStar', () => {
    const NOW = 1_800_000_000_000;
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'fixture@example.test');
      setSourceEnabled(db, account.id, true);
      const op = beginSourceOperation(db, account.id, 'mail');
      const ingestAt = (checkStartedAt?: number) =>
        new SourceIngestion(
          db,
          { gmail: gmailRepository },
          { limits: { records: 100, bytes: 1000000 }, ...(checkStartedAt === undefined ? {} : { checkStartedAt }) },
        );
      const payload = fixturePayload() as SourcePayloads['gmail'];
      let sequence = 0;
      const deliver = (ingest: SourceIngestion, labels: string[], title: string) => {
        payload.labels = labels;
        payload.title = title;
        ingest.accept(
          {
            contractVersion: 1,
            source: 'gmail',
            accountId: account.id,
            streamId: 'mail',
            ingestionOperationId: op.ingestion_operation_id!,
            generation: op.generation,
            batchId: String(sequence),
            sequence,
            checkpoint: sequence++,
            type: 'batch',
            terminal: false,
            mutations: [{ type: 'upsert', payload }],
          },
          'available',
        );
      };
      deliver(ingestAt(NOW - 1000), ['INBOX'], 'first');
      const record = readSourceRecords(db, account.id, ['a']).get('a')!;
      const star = () =>
        db.prepare('SELECT sync,starred FROM message_stars WHERE record_id=?').get(record.id) as
          { sync: string; starred: number } | undefined;
      // The user's star, sent and confirmed at NOW + 100.
      setMessageStar(db, record.id, true, true, NOW, true);
      beginStarDispatch(db, record.id, NOW);
      finishStarDispatch(db, record.id, 1, NOW + 100);
      // A check that started before the confirmation writes the message without STARRED: the star stays.
      deliver(ingestAt(NOW + 50), ['INBOX'], 'stale');
      expect(star()).toEqual({ sync: 'synced', starred: 1 });
      // A write with no check behind it (body hydration) observes nothing.
      deliver(ingestAt(), ['INBOX'], 'hydrated');
      expect(star()).toEqual({ sync: 'synced', starred: 1 });
      // A check that started after it adopts the provider's state: the row goes, the column decides.
      deliver(ingestAt(NOW + 200), ['INBOX'], 'later');
      expect(star()).toBeUndefined();
      expect(db.prepare('SELECT provider_starred FROM gmail_messages WHERE record_id=?').pluck().get(record.id)).toBe(
        0,
      );
    } finally {
      db.close();
    }
  });

  // Value: protects=a star unstarred in Gmail before any check saw Brief's star (so the next check delivers a payload
  // identical to the stored one) still clears the stale synced row; fails_when=only a changed payload observes the
  // provider's star; why_new=WS-03 review finding 5; seam=SourceIngestion over the Gmail repository
  it('an unchanged sighting from a later check observes the star too', () => {
    const NOW = 1_800_000_000_000;
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'fixture@example.test');
      setSourceEnabled(db, account.id, true);
      const op = beginSourceOperation(db, account.id, 'mail');
      const ingestAt = (checkStartedAt?: number) =>
        new SourceIngestion(
          db,
          { gmail: gmailRepository },
          { limits: { records: 100, bytes: 1000000 }, ...(checkStartedAt === undefined ? {} : { checkStartedAt }) },
        );
      const payload = fixturePayload() as SourcePayloads['gmail'];
      payload.labels = ['INBOX'];
      let sequence = 0;
      const deliver = (ingest: SourceIngestion) =>
        ingest.accept(
          {
            contractVersion: 1,
            source: 'gmail',
            accountId: account.id,
            streamId: 'mail',
            ingestionOperationId: op.ingestion_operation_id!,
            generation: op.generation,
            batchId: String(sequence),
            sequence,
            checkpoint: sequence++,
            type: 'batch',
            terminal: false,
            mutations: [{ type: 'upsert', payload }],
          },
          'available',
        );
      deliver(ingestAt(NOW - 1000));
      const record = readSourceRecords(db, account.id, ['a']).get('a')!;
      const star = () =>
        db.prepare('SELECT sync,starred FROM message_stars WHERE record_id=?').get(record.id) as
          { sync: string; starred: number } | undefined;
      setMessageStar(db, record.id, true, true, NOW, true);
      beginStarDispatch(db, record.id, NOW);
      finishStarDispatch(db, record.id, 1, NOW + 100);
      // The same payload again, with no check behind it or from a check older than the confirmation: the star stays.
      deliver(ingestAt());
      deliver(ingestAt(NOW + 50));
      expect(star()).toEqual({ sync: 'synced', starred: 1 });
      // A later check delivers the identical payload (unstarred in Gmail before any check saw the star): adopted.
      deliver(ingestAt(NOW + 200));
      expect(star()).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
