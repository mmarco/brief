import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index';
import { appleNotesAccounts, appleNotesControlGeneration, appleNotesRepository } from './appleNotes';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../source/sourceAccounts';
import { getSourceRecord } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import { makeSourceNoteStore } from '../../connectors/apple-notes/source-fixtures';
import { runAppleNotesSource } from '../../main/appleNotesSourceDriver';
import { inspectionSummaries, listInspectedContent, inspectContent } from '../source/sourceInspection';
import type { SourcePayloads } from '../../source/contract';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Apple Notes direct Content inspection', () => {
  it('keeps two accounts distinct, and paginates null dates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-note-inspection-'));
    dirs.push(dir);
    const path = join(dir, 'NoteStore.sqlite');
    makeSourceNoteStore(path).close();
    const db = open(join(dir, 'brief.db'));
    try {
      await runAppleNotesSource(db, {
        path,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
      const accounts = appleNotesAccounts(db);
      expect(accounts).toHaveLength(2);
      expect(
        inspectionSummaries(db)
          .filter((s) => s.source === 'apple-notes')
          .map((s) => s.count),
      ).toEqual([1, 1]);
      const first = listInspectedContent(db, { source: 'apple-notes', accountId: accounts[0]!.id, limit: 1 });
      const second = listInspectedContent(db, { source: 'apple-notes', accountId: accounts[1]!.id, limit: 1 });
      expect(first.rows).toHaveLength(1);
      expect(second.rows).toHaveLength(1);
      expect(first.rows[0]!.accountId).not.toBe(second.rows[0]!.accountId);
      expect(first.rows[0]).not.toHaveProperty('bodyMd');
      const detail = inspectContent(db, first.rows[0]!.id);
      expect(detail?.accountLabel).toBeNull();
      expect(detail?.fields.map((field) => field.label)).not.toEqual(
        expect.arrayContaining(['Folder ID', 'Parent folder ID', 'Native note ID', 'Stored ID']),
      );
      expect(detail?.fields).toEqual(
        expect.arrayContaining([
          { label: 'Pinned', value: 'Yes' },
          { label: 'Folder', value: 'Inbox' },
        ]),
      );
      expect(detail?.bodyStatus).toBe('not-downloaded');
      expect(detail?.bodyMd).toBe('');
      for (const status of ['ok', 'source-empty', 'not-downloaded', 'partial', 'encrypted', 'failed'] as const) {
        db.prepare('UPDATE apple_notes_notes SET normalized_status=? WHERE record_id=?').run(status, first.rows[0]!.id);
        expect(inspectContent(db, first.rows[0]!.id)?.bodyStatus).toBe(status);
      }
      setSourceEnabled(db, accounts[0]!.id, false);
      expect(inspectContent(db, first.rows[0]!.id)?.enabled).toBe(false);
      expect(() => listInspectedContent(db, { source: 'apple-notes', accountId: 'wrong', limit: 1 })).toThrow();
    } finally {
      db.close();
    }
  });

  it('sanitizes personal, work and ambiguous source reads without changing their context', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-note-privacy-'));
    dirs.push(dir);
    const path = join(dir, 'NoteStore.sqlite');
    makeSourceNoteStore(path).close();
    const db = open(join(dir, 'brief.db'));
    try {
      await runAppleNotesSource(db, {
        path,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
      const account = appleNotesAccounts(db)[0]!;
      const stored = db.prepare('SELECT id FROM source_records WHERE account_id=?').get(account.id) as { id: string };
      const record = getSourceRecord(db, stored.id)!;
      const base = appleNotesRepository.readStored(db, record)!.payload as SourcePayloads['apple-notes'];
      for (const [i, context] of (['personal', 'work', 'ambiguous'] as const).entries()) {
        const c = beginSourceOperation(db, account.id, 'note-privacy-v1');
        const ingest = new SourceIngestion(
          db,
          { 'apple-notes': appleNotesRepository },
          { limits: { records: 20, bytes: 1_000_000 } },
        );
        ingest.accept(
          {
            contractVersion: 1,
            source: 'apple-notes',
            accountId: account.id,
            streamId: 'note-privacy-v1',
            ingestionOperationId: c.ingestion_operation_id!,
            generation: c.generation,
            batchId: `privacy-${i}`,
            sequence: 0,
            checkpoint: null,
            type: 'batch',
            terminal: true,
            mutations: [
              {
                type: 'upsert',
                payload: {
                  ...base,
                  context,
                  bodyFormat: 'html',
                  body: '<script>alert(1)</script><p>Safe text</p><img src="https://tracker.invalid/a">',
                  bodyStatus: 'ok',
                },
              },
            ],
          },
          'available',
        );
        const detail = inspectContent(db, record.id)!;
        expect(detail.context).toBe(context);
        expect(detail.bodyFormat).toBe('html');
        expect(detail.bodyMd).toContain('Safe text');
        expect(detail.bodyMd).not.toMatch(/script|<img/i);
      }
      expect(getSourceConnection(db, account.id).enabled).toBe(1);
    } finally {
      db.close();
    }
  });

  it("lists an account until its deletion is pending, and refuses another source's account", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-note-listable-'));
    dirs.push(dir);
    const path = join(dir, 'NoteStore.sqlite');
    makeSourceNoteStore(path).close();
    const db = open(join(dir, 'brief.db'));
    try {
      await runAppleNotesSource(db, {
        path,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
      const account = appleNotesAccounts(db)[0]!;
      const request = { source: 'apple-notes' as const, accountId: account.id, limit: 10 };
      expect(listInspectedContent(db, request).rows.length).toBeGreaterThan(0);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      expect(listInspectedContent(db, request)).toEqual({ rows: [], nextCursor: null });
      const other = ensureSourceAccount(db, 'gmail', 'other');
      expect(() => listInspectedContent(db, { source: 'apple-notes', accountId: other.id, limit: 10 })).toThrow(
        'account-mismatch',
      );
    } finally {
      db.close();
    }
  });
});
