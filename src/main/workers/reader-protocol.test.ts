/** The reader's slow-read log (hot-read-probe-and-slow-read-log D2): name and duration only. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { answerRead, SLOW_READ_MS, type ReadGuard, type ReadName } from './reader-protocol';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  seedRecord(db, 'gmail', 'one', {
    edit: (p) => {
      p.title = 'Offsite in Lisbon';
    },
  });
});
afterEach(() => db.close());

/** A clock that advances `stepMs` on every reading after the first. */
function guardTaking(stepMs: number): { guard: ReadGuard; lines: string[] } {
  const lines: string[] = [];
  let t = 1_000;
  return {
    lines,
    guard: {
      now: () => {
        const at = t;
        t += stepMs;
        return at;
      },
      log: (line) => lines.push(line),
    },
  };
}

it('logs a read over the threshold with its name and duration only', () => {
  const { guard, lines } = guardTaking(250);
  const reply = answerRead(db, { id: 1, type: 'read', name: 'getContact', args: ['secret-contact-id'] }, guard);
  expect(reply.type).toBe('result');
  expect(lines).toEqual(['[reader] getContact took 250 ms']);
  expect(lines.join('')).not.toContain('secret-contact-id');
});

it('logs a slow read that fails, still without its arguments', () => {
  const { guard, lines } = guardTaking(SLOW_READ_MS + 1);
  const reply = answerRead(
    db,
    { id: 2, type: 'read', name: 'listInboxFeed', args: [{ limit: 50, cursor: 'Offsite|nope' }] },
    guard,
  );
  expect(reply.type).toBe('error');
  expect(lines).toEqual([`[reader] listInboxFeed took ${SLOW_READ_MS + 1} ms`]);
  expect(lines.join('')).not.toMatch(/Offsite|nope/);
});

it('logs nothing for a read at or under the threshold, or an unknown read', () => {
  const fast = guardTaking(SLOW_READ_MS);
  expect(answerRead(db, { id: 3, type: 'read', name: 'inspectionSummaries', args: [] }, fast.guard).type).toBe(
    'result',
  );
  expect(fast.lines).toEqual([]);
  const unknown = guardTaking(10_000);
  expect(answerRead(db, { id: 4, type: 'read', name: 'constructor' as ReadName, args: [] }, unknown.guard)).toEqual({
    id: 4,
    type: 'error',
    code: 'unknown-read',
  });
  expect(unknown.lines).toEqual([]);
});
it('answers recent-DM reads without writing in a query-only transaction', () => {
  seedRecord(db, 'imessage', 'recent');
  db.pragma('query_only = ON');
  const before = db.prepare('SELECT total_changes() n').pluck().get();
  const reply = answerRead(db, {
    id: 9,
    type: 'read',
    name: 'listRecentChatDirects',
    args: [{ sources: ['imessage'], accountIds: [] }, 100],
  });
  expect(reply.type).toBe('result');
  if (reply.type === 'result') expect(reply.value).toHaveLength(1);
  expect(db.prepare('SELECT total_changes() n').pluck().get()).toBe(before);
});
