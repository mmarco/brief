import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setDefaultLevels } from '../contacts/contactGroups';
import { addPriority, answerPriorityDayPrompt, setPriorityMatchingOn } from './priorities';
import { writePriorityAnswers } from './priorityAnswers';
import { inboxReads } from './inboxReads';
import { readCachedPriorityRowSummaries, writeCachedPriorityRowSummaries } from './priorityRowSummaryCache';
import { acceptRecordDeletion, previewRecordDeletion } from '../source/sourceRecordPurge';
import { beginSourceDisconnect, removeSourceRecordsPage } from '../source/sourceRetention';
import { getSourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { captureSourceVersion } from '../source/sourceVersions';
import { priorityRowSummaryInputs } from './priorityRowSummaryInput';

let db: Db;
const dirs: string[] = [];
const NOW = Date.now();
const REQUEST = { mode: 'prioritized' as const, bucket: 'attention' as const, limit: 25 };

beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, NOW);
  answerPriorityDayPrompt(db, 'reset', new Date(NOW).toISOString().slice(0, 10), NOW);
  setPriorityMatchingOn(db, true);
});
afterEach(() => {
  db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function waitingMail(key: string, revision = 1, body = 'A'.repeat(130), labels = ['INBOX']): string {
  return seedRecord(db, 'gmail', key, {
    accountKey: 'me@example.test',
    revision,
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.threadId = key;
      p.timestamp = NOW - 1000;
      p.sentAt = NOW - 1000;
      p.receivedAt = NOW - 1000;
      p.body = body;
      p.bodyFormat = 'text';
      p.labels = labels;
      p.participants = [
        { role: 'sender', kind: 'email', value: 'person@example.test' },
        { role: 'to', kind: 'email', value: 'me@example.test' },
      ];
    },
  }).id;
}

function assignedVersion(id: string): string {
  const priority = addPriority(db, 1, 'Ship release', NOW);
  writePriorityAnswers(
    db,
    [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    NOW,
  );
  const version = inboxReads
    .listInboxConversations(db, REQUEST)
    .rows.find((row) => row.targetId === id)?.summaryVersion;
  expect(version).toBeTruthy();
  return version!;
}

it('returns only the requested model and source version, then replaces its latest wording', () => {
  const id = waitingMail('a');
  const v1 = assignedVersion(id);
  writeCachedPriorityRowSummaries(db, [{ id, version: v1, summary: 'Detailed one', compact: 'Short one' }], 'model-a');
  writeCachedPriorityRowSummaries(db, [{ id, version: v1, summary: 'Other model' }], 'model-b');
  expect(readCachedPriorityRowSummaries(db, [{ id, version: v1 }], 'model-a')).toEqual([
    { id, version: v1, summary: 'Detailed one', compact: 'Short one' },
  ]);
  expect(readCachedPriorityRowSummaries(db, [{ id, version: 'wrong' }], 'model-a')).toEqual([]);
  expect(readCachedPriorityRowSummaries(db, [{ id, version: v1 }], 'model-b')).toEqual([
    { id, version: v1, summary: 'Other model' },
  ]);
  writeCachedPriorityRowSummaries(db, [{ id, version: v1, summary: 'Detailed two' }], 'model-a');
  expect(readCachedPriorityRowSummaries(db, [{ id, version: v1 }], 'model-a')).toEqual([
    { id, version: v1, summary: 'Detailed two' },
  ]);
});

it('saves a current versioned input without a second source body read', () => {
  const id = waitingMail('prepared');
  const priority = addPriority(db, 1, 'Ship release', NOW);
  writePriorityAnswers(
    db,
    [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    NOW,
  );
  const record = getSourceRecord(db, id)!;
  const stored = RETRIEVAL_REPOSITORIES.gmail.readStored(db, record)!;
  db.transaction(() => captureSourceVersion(db, record, stored, NOW))();
  const page = inboxReads.listInboxConversations(db, REQUEST);
  const input = priorityRowSummaryInputs(db, REQUEST, page.generation, priority.id, NOW)[0]!;
  const readBody = vi.spyOn(RETRIEVAL_REPOSITORIES.gmail, 'readStored');
  try {
    writeCachedPriorityRowSummaries(
      db,
      [{ id, version: input.version, summary: 'Prepared summary' }],
      'model-a',
      new Map([[id, input.body]]),
    );
    expect(readCachedPriorityRowSummaries(db, [{ id, version: input.version }], 'model-a')).toEqual([
      { id, version: input.version, summary: 'Prepared summary' },
    ]);
    expect(readBody).not.toHaveBeenCalled();
  } finally {
    readBody.mockRestore();
  }
});

it('reuses wording after a metadata-only source revision, but misses after the body changes', () => {
  const body = 'A'.repeat(130);
  const id = waitingMail('revision', 1, body);
  const v1 = assignedVersion(id);
  writeCachedPriorityRowSummaries(db, [{ id, version: v1, summary: 'Same request', compact: 'Same' }], 'model-a');
  waitingMail('revision', 2, body, ['INBOX', 'STARRED']);
  const v2 = inboxReads.listInboxConversations(db, REQUEST).rows.find((row) => row.targetId === id)?.summaryVersion;
  expect(v2).toBeTruthy();
  expect(v2).not.toBe(v1);
  expect(readCachedPriorityRowSummaries(db, [{ id, version: v2! }], 'model-a')).toEqual([
    { id, version: v2, summary: 'Same request', compact: 'Same' },
  ]);
  waitingMail('revision', 3, 'B'.repeat(130), ['INBOX', 'STARRED']);
  const v3 = inboxReads.listInboxConversations(db, REQUEST).rows.find((row) => row.targetId === id)?.summaryVersion;
  expect(v3).toBeTruthy();
  expect(readCachedPriorityRowSummaries(db, [{ id, version: v3! }], 'model-a')).toEqual([]);
});

it('returns stored detailed and compact wording with the first waiting page', () => {
  const priority = addPriority(db, 1, 'Ship release', NOW);
  const id = waitingMail('b');
  writePriorityAnswers(
    db,
    [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    NOW,
  );
  const first = inboxReads.listInboxConversations(db, REQUEST, 'model-a');
  const version = first.rows.find((row) => row.targetId === id)?.summaryVersion;
  expect(version).toBeTruthy();
  writeCachedPriorityRowSummaries(
    db,
    [{ id, version: version!, summary: 'Detailed request', compact: 'Short request' }],
    'model-a',
  );
  expect(inboxReads.listInboxConversations(db, REQUEST, 'model-a').cachedSummaries).toEqual([
    { id, version, summary: 'Detailed request', compact: 'Short request' },
  ]);
  expect(inboxReads.listInboxConversations(db, REQUEST, 'model-b').cachedSummaries).toBeUndefined();
  expect(inboxReads.listInboxConversations(db, { limit: 25 }, 'model-a').cachedSummaries).toBeUndefined();
});

it('drops cached wording when Delete from Brief is accepted', () => {
  const id = waitingMail('c');
  const version = assignedVersion(id);
  writeCachedPriorityRowSummaries(db, [{ id, version, summary: 'Private text' }], 'model-a');
  const preview = previewRecordDeletion(db, id);
  expect(preview).not.toBeNull();
  acceptRecordDeletion(db, preview!, NOW);
  expect(readCachedPriorityRowSummaries(db, [{ id, version }], 'model-a')).toEqual([]);
  expect(db.prepare('SELECT count(*) n FROM inbox_priority_row_summaries WHERE record_id=?').get(id)).toEqual({ n: 0 });
  writeCachedPriorityRowSummaries(
    db,
    [{ id, version, summary: 'Late result' }],
    'model-a',
    new Map([[id, 'A'.repeat(130)]]),
  );
  expect(readCachedPriorityRowSummaries(db, [{ id, version }], 'model-a')).toEqual([]);
});

it('removes summaries when account Delete removes its source rows', () => {
  const id = waitingMail('delete-account');
  const version = assignedVersion(id);
  writeCachedPriorityRowSummaries(db, [{ id, version, summary: 'Private text' }], 'model-a');
  const [accountId] = beginSourceDisconnect(db, 'gmail', 'delete');
  expect(accountId).toBeTruthy();
  expect(removeSourceRecordsPage(db, 'gmail', accountId!)).toBeGreaterThan(0);
  expect(db.prepare('SELECT count(*) n FROM inbox_priority_row_summaries WHERE record_id=?').get(id)).toEqual({ n: 0 });
});

it('reads a persisted first page after reopening a disposable profile in read-only mode', () => {
  db.close();
  const dir = mkdtempSync(join(tmpdir(), 'brief-row-summary-cache-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  db = open(path);
  setDefaultLevels(db, { unknown: 'usual' }, NOW);
  setPriorityMatchingOn(db, true);
  const id = waitingMail('reopen');
  const version = assignedVersion(id);
  writeCachedPriorityRowSummaries(db, [{ id, version, summary: 'Saved detail', compact: 'Saved short' }], 'model-a');
  db.close();
  db = openReadOnly(path);
  expect(inboxReads.listInboxConversations(db, REQUEST, 'model-a').cachedSummaries).toEqual([
    { id, version, summary: 'Saved detail', compact: 'Saved short' },
  ]);
});
