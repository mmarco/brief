import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setDefaultLevels } from '../contacts/contactGroups';
import { setAccountKind, setAccountMode } from '../accountMode';
import { addPriority, answerPriorityDayPrompt, setPriorityMatchingOn } from './priorities';
import { writePriorityAnswers } from './priorityAnswers';
import { listInboxConversations } from './inboxConversations';
import {
  currentPriorityRowSummaryInputs,
  getInboxPriorityRowOriginal,
  priorityRowSummaryInputs,
} from './priorityRowSummaryInput';
import { priorityRowSummaryVersion } from './priorityRowSummaryVersion';
import { getSourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { captureSourceVersion } from '../source/sourceVersions';
import type { InboxConversationRequest } from '../../shared/web/inboxConversations';
import type { SourcePayload } from '../../source/contract';

const NOW = new Date(2026, 10, 30, 12).getTime();
const REQUEST: InboxConversationRequest = { mode: 'prioritized', bucket: 'attention', limit: 50 };
type Gmail = Extract<SourcePayload, { source: 'gmail' }>;
let db: Db;

beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, 0);
  answerPriorityDayPrompt(db, 'reset', '2026-11-30', 0);
  setPriorityMatchingOn(db, true);
});
afterEach(() => db.close());

function mail(key: string, body: string, at = NOW - 1000, thread = key, edit?: (p: Gmail) => void): string {
  return seedRecord(db, 'gmail', key, {
    accountKey: 'me@example.test',
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.threadId = thread;
      p.timestamp = at;
      p.sentAt = at;
      p.receivedAt = at;
      p.body = body;
      p.bodyFormat = 'text';
      p.labels = ['INBOX'];
      p.participants = [
        { role: 'sender', kind: 'email', value: 'person@example.test' },
        { role: 'to', kind: 'email', value: 'me@example.test' },
      ];
      edit?.(p);
    },
  }).id;
}

function assigned(id: string, priorityId: string, textUpdatedAt: number): void {
  writePriorityAnswers(db, [{ recordId: id, priorityId, textUpdatedAt, probability: 0.9 }], NOW);
}

function page() {
  return listInboxConversations(db, REQUEST, NOW);
}

describe('priority row summary input', () => {
  it('uses Unicode code points and authored lines, excluding an unavailable body', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const samples = [
      ['short', 'x'.repeat(119)],
      ['edge', 'x'.repeat(120)],
      ['long', 'x'.repeat(121)],
      ['emoji-edge', 'x'.repeat(119) + '😀'],
      ['emoji-long', 'x'.repeat(120) + '😀'],
      ['crlf', '  first  \r\n \r\n second  '],
      ['blank', '\r\n  short  \r\n  '],
      ['two-short', 'first\nsecond'],
      ['missing', ''],
    ] as const;
    for (const [key, body] of samples) assigned(mail(key, body), p.id, p.textUpdatedAt);
    const accepted = page();
    const inputs = priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW);
    expect(
      accepted.rows
        .filter((row) => row.summaryVersion !== null)
        .map((row) => row.targetId)
        .sort(),
    ).toEqual(inputs.map((input) => input.id).sort());
    for (const input of inputs)
      expect(accepted.rows.find((row) => row.targetId === input.id)?.summaryVersion).toBe(input.version);
    expect(inputs.map((input) => input.id).sort()).toEqual(
      ['gmail:long', 'gmail:emoji-long', 'gmail:crlf', 'gmail:two-short'].sort(),
    );
    expect(inputs.find((input) => input.id === 'gmail:crlf')?.body).toBe('first\nsecond');
    expect(inputs.every((input) => input.version.length > 0 && input.priorityId === p.id)).toBe(true);
  });

  it('measures HTML paragraphs as authored lines and only reads the assigned waiting representative', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const long = mail('html', '<p>' + 'A'.repeat(130) + '</p>', NOW - 3000, 'html-thread', (payload) => {
      payload.bodyFormat = 'html';
    });
    assigned(long, p.id, p.textUpdatedAt);
    const newer = mail('reply', 'ok', NOW - 2000, 'html-thread');
    const accepted = page();
    expect(accepted.rows).toHaveLength(1);
    expect(accepted.rows[0]?.representative.id).toBe(long);
    expect(accepted.rows[0]?.targetId).toBe(long);
    expect(priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW)).toMatchObject([
      { id: long, priorityId: p.id, body: 'A'.repeat(130) },
    ]);
    expect(priorityRowSummaryInputs(db, REQUEST, 'old-generation', p.id, NOW)).toEqual([]);
    expect(newer).not.toBe(long);
  });

  it('marks Always rows and short authored lines with the exact input version', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const html = mail('short-html', '<p>first</p><p>second</p>', NOW - 3000, 'short-html', (payload) => {
      payload.bodyFormat = 'html';
    });
    const cr = mail('short-cr', 'first\rsecond', NOW - 2000);
    assigned(html, p.id, p.textUpdatedAt);
    assigned(cr, p.id, p.textUpdatedAt);
    const accepted = page();
    const inputs = priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW);
    for (const input of inputs)
      expect(accepted.rows.find((row) => row.targetId === input.id)?.summaryVersion).toBe(input.version);
    expect(accepted.rows.find((row) => row.targetId === html)?.summaryVersion).toBeTruthy();
    expect(accepted.rows.find((row) => row.targetId === cr)?.summaryVersion).toBeTruthy();
    const assignedRow = accepted.rows.find((row) => row.targetId === html)!;
    expect(priorityRowSummaryVersion(db, { ...assignedRow, priorityGroup: { id: 'always' } }, NOW)).toBe(
      assignedRow.summaryVersion,
    );
  });

  it('uses a retained source version for a modern row without qualifying its short body', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const id = mail('modern-short', 'short');
    const long = mail('modern-long', 'A'.repeat(121));
    assigned(id, p.id, p.textUpdatedAt);
    assigned(long, p.id, p.textUpdatedAt);
    const record = getSourceRecord(db, id)!;
    const stored = RETRIEVAL_REPOSITORIES.gmail.readStored(db, record)!;
    const version = db.transaction(() => captureSourceVersion(db, record, stored, NOW))();
    const longRecord = getSourceRecord(db, long)!;
    const longStored = RETRIEVAL_REPOSITORIES.gmail.readStored(db, longRecord)!;
    const longVersion = db.transaction(() => captureSourceVersion(db, longRecord, longStored, NOW))();
    const accepted = page();
    expect(accepted.rows.find((row) => row.targetId === id)?.summaryVersion).toBe(version.versionId);
    expect(accepted.rows.find((row) => row.targetId === long)?.summaryVersion).toBe(longVersion.versionId);
    expect(priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW)).toMatchObject([
      { id: long, version: longVersion.versionId },
    ]);
  });

  it('revalidates a completed row after generation drift and refuses an old cursor', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const first = mail('completion-first', 'A'.repeat(121), NOW - 2000);
    const second = mail('completion-second', 'B'.repeat(121), NOW - 1000);
    assigned(first, p.id, p.textUpdatedAt);
    assigned(second, p.id, p.textUpdatedAt);
    const original = page();
    const originalInputs = priorityRowSummaryInputs(db, REQUEST, original.generation, p.id, NOW);
    const oneRowRequest = { ...REQUEST, limit: 1 };
    const cursor = listInboxConversations(db, oneRowRequest, NOW).nextCursor!;
    setDefaultLevels(db, { unknown: 'quiet' }, NOW);
    expect(currentPriorityRowSummaryInputs(db, REQUEST, p.id, NOW).rows).toEqual([]);
    setDefaultLevels(db, { unknown: 'usual' }, NOW);
    const current = currentPriorityRowSummaryInputs(db, REQUEST, p.id, NOW);
    expect(current.generation).not.toBe(original.generation);
    expect(current.rows).toEqual(originalInputs);
    expect(priorityRowSummaryInputs(db, REQUEST, original.generation, p.id, NOW)).toEqual([]);
    expect(() => currentPriorityRowSummaryInputs(db, { ...oneRowRequest, cursor }, p.id, NOW)).toThrow(
      'inbox-conversations-changed',
    );
  });

  it('keeps the request within the current priority, date, account mode and sender choice', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const other = addPriority(db, 2, 'Hire the team', 1);
    const held = mail('held', 'A'.repeat(121));
    const otherId = mail('other', 'B'.repeat(121));
    const old = mail('old', 'C'.repeat(121), NOW - 45 * 86_400_000);
    assigned(held, p.id, p.textUpdatedAt);
    assigned(otherId, other.id, other.textUpdatedAt);
    assigned(old, p.id, p.textUpdatedAt);
    const accepted = page();
    expect(priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW).map((input) => input.id)).toEqual([
      held,
    ]);
    expect(priorityRowSummaryInputs(db, { ...REQUEST, mode: 'standard' }, accepted.generation, p.id, NOW)).toEqual([]);
    expect(priorityRowSummaryInputs(db, { ...REQUEST, bucket: 'caught-up' }, accepted.generation, p.id, NOW)).toEqual(
      [],
    );
    setDefaultLevels(db, { unknown: 'quiet' }, NOW);
    expect(priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW)).toEqual([]);
    setDefaultLevels(db, { unknown: 'usual' }, NOW);
    const accountId = accepted.rows[0]!.conversation.accountId;
    setAccountKind(db, accountId, 'personal', NOW);
    setAccountMode(db, 'work', NOW);
    expect(priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW)).toEqual([]);
  });

  it('bounds each sent body and changes its version when the held text changes', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const id = mail('edit', '😀'.repeat(2500));
    assigned(id, p.id, p.textUpdatedAt);
    const first = priorityRowSummaryInputs(db, REQUEST, page().generation, p.id, NOW)[0]!;
    expect(first.body).toHaveLength(2400);
    expect([...first.body]).toHaveLength(1200);
    expect(first.body.endsWith('😀')).toBe(true);
    seedRecord(db, 'gmail', 'edit', {
      accountKey: 'me@example.test',
      revision: 2,
      edit: (payload) => {
        if (payload.source !== 'gmail') return;
        payload.threadId = 'edit';
        payload.timestamp = NOW - 1000;
        payload.sentAt = NOW - 1000;
        payload.receivedAt = NOW - 1000;
        payload.body = 'changed ' + 'A'.repeat(121);
        payload.bodyFormat = 'text';
        payload.labels = ['INBOX'];
        payload.participants = [
          { role: 'sender', kind: 'email', value: 'person@example.test' },
          { role: 'to', kind: 'email', value: 'me@example.test' },
        ];
      },
    });
    const second = priorityRowSummaryInputs(db, REQUEST, page().generation, p.id, NOW)[0]!;
    expect(second.version).not.toBe(first.version);
    expect(page().rows.find((row) => row.targetId === id)?.summaryVersion).toBe(second.version);
    expect(second.body).toBe('changed ' + 'A'.repeat(121));
  });

  it('reads the original wording only for the same waiting row, priority and generation', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const other = addPriority(db, 2, 'Hire the team', 1);
    const id = mail('original', '  first  \r\n\r\n  second  ');
    assigned(id, p.id, p.textUpdatedAt);
    const unrelated = mail('unrelated', 'B'.repeat(121));
    assigned(unrelated, other.id, other.textUpdatedAt);
    const accepted = page();
    const version = priorityRowSummaryInputs(db, REQUEST, accepted.generation, p.id, NOW)[0]!.version;
    expect(getInboxPriorityRowOriginal(db, REQUEST, accepted.generation, p.id, id, version, NOW)).toBe('first\nsecond');
    expect(getInboxPriorityRowOriginal(db, REQUEST, accepted.generation, p.id, unrelated, version, NOW)).toBeNull();
    expect(getInboxPriorityRowOriginal(db, REQUEST, accepted.generation, other.id, id, version, NOW)).toBeNull();
    expect(getInboxPriorityRowOriginal(db, REQUEST, 'old-generation', p.id, id, version, NOW)).toBeNull();
    expect(
      getInboxPriorityRowOriginal(db, { ...REQUEST, mode: 'standard' }, accepted.generation, p.id, id, version, NOW),
    ).toBeNull();
    expect(
      getInboxPriorityRowOriginal(db, { ...REQUEST, view: 'starred' }, accepted.generation, p.id, id, version, NOW),
    ).toBeNull();
    expect(priorityRowSummaryInputs(db, { ...REQUEST, view: 'starred' }, accepted.generation, p.id, NOW)).toEqual([]);
  });

  it('refuses an original when the source version changes', () => {
    const p = addPriority(db, 1, 'Ship the release', 1);
    const id = mail('changed-original', 'A'.repeat(121));
    assigned(id, p.id, p.textUpdatedAt);
    const previous = priorityRowSummaryInputs(db, REQUEST, page().generation, p.id, NOW)[0]!;
    mail('changed-original', 'B'.repeat(121));
    const next = page();
    expect(getInboxPriorityRowOriginal(db, REQUEST, next.generation, p.id, id, previous.version, NOW)).toBeNull();
  });
});
