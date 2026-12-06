/** Priority answers (add-inbox-priorities D4, D5): the missing-work query, the message text and the batch write. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setDefaultLevels } from '../contacts/contactGroups';
import type { SourcePayload } from '../../source/contract';
import { addPriority, editPriorityText, listPriorities, removePriority } from './priorities';
import {
  PRIORITY_MATCH_THRESHOLD,
  PRIORITY_MATCH_WINDOW_MS,
  PRIORITY_TEXT_CHARS,
  countPriorityWork,
  missingPriorityWork,
  priorityMatchText,
  writePriorityAnswers,
  type PriorityAnswer,
} from './priorityAnswers';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30, 12);
const ME = 'me@example.test';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  // A sender with no Contact is By priority, so a plain fixture message is featured and not muted.
  setDefaultLevels(db, { unknown: 'usual' }, 0);
});
afterEach(() => db.close());

const revision = (): number =>
  (db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').get() as { revision: number }).revision;
const ids = (work: ReturnType<typeof missingPriorityWork>): string[] => work.map((w) => w.recordId);
const answerRows = (): Array<{ record_id: string; priority_id: string; probability: number; answered_at: number }> =>
  db
    .prepare(
      'SELECT record_id,priority_id,probability,answered_at FROM inbox_priority_answers ORDER BY record_id,priority_id',
    )
    .all() as Array<{ record_id: string; priority_id: string; probability: number; answered_at: number }>;

type Gmail = Extract<SourcePayload, { source: 'gmail' }>;
/** A Gmail Inbox message to the user from another person, held at `at`, in the user's own account. */
function gmail(key: string, at: number, edit?: (p: Gmail) => void): string {
  return seedRecord(db, 'gmail', key, {
    accountKey: ME,
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.timestamp = at;
      p.sentAt = at;
      p.receivedAt = at;
      p.participants = [
        { role: 'sender', kind: 'email', value: 'person@example.test' },
        { role: 'to', kind: 'email', value: ME },
      ];
      edit?.(p);
    },
  }).id;
}
function whatsapp(key: string, at: number): string {
  return seedRecord(db, 'whatsapp', key, {
    edit: (p) => {
      if (p.source === 'whatsapp') p.timestamp = at;
    },
  }).id;
}
const answersFor = (recordId: string, probability: number): PriorityAnswer[] =>
  listPriorities(db).map((p) => ({ recordId, priorityId: p.id, textUpdatedAt: p.textUpdatedAt, probability }));

describe('missingPriorityWork', () => {
  it('lists only featured incoming messages that are not muted and are in the window', () => {
    const fresh = gmail('fresh', NOW - DAY);
    // Cc only: the Cc message type is Never by default, so the message is muted.
    gmail('muted', NOW - DAY, (p) => {
      p.participants = [
        { role: 'sender', kind: 'email', value: 'person@example.test' },
        { role: 'to', kind: 'email', value: 'other@example.test' },
        { role: 'cc', kind: 'email', value: ME },
      ];
    });
    // In Inbox and sent by the user (a message to self): featured, but not incoming.
    gmail('mine', NOW - DAY, (p) => {
      p.labels = ['INBOX', 'SENT'];
      p.participants = [
        { role: 'sender', kind: 'email', value: ME },
        { role: 'to', kind: 'email', value: ME },
      ];
    });
    gmail('old', NOW - 45 * DAY);
    const edge = gmail('edge', NOW - PRIORITY_MATCH_WINDOW_MS);
    gmail('just-out', NOW - PRIORITY_MATCH_WINDOW_MS - 1);
    expect(missingPriorityWork(db, NOW, 10)).toEqual([]);
    expect(countPriorityWork(db, NOW)).toEqual({ missing: 0, total: 0 });

    const priority = addPriority(db, 1, 'Decide my birthday party plans', NOW - 2 * DAY);
    const work = missingPriorityWork(db, NOW, 10);
    expect(ids(work)).toEqual([fresh, edge]);
    expect(work[0]!.priorities).toEqual([
      { id: priority.id, text: 'Decide my birthday party plans', textUpdatedAt: NOW - 2 * DAY },
    ]);
    expect(countPriorityWork(db, NOW)).toEqual({ missing: 2, total: 2 });
  });

  it('lists a message again with only a new priority after every current priority has an answer', () => {
    const message = gmail('answered', NOW - DAY);
    addPriority(db, 1, 'Define pricing', NOW - 3 * DAY);
    addPriority(db, 2, 'Hire a designer', NOW - 3 * DAY);
    expect(writePriorityAnswers(db, answersFor(message, 0.2), NOW).written).toBe(2);
    expect(missingPriorityWork(db, NOW, 10)).toEqual([]);
    expect(countPriorityWork(db, NOW)).toEqual({ missing: 0, total: 1 });

    const added = addPriority(db, 3, 'Plan the offsite', NOW);
    expect(missingPriorityWork(db, NOW, 10)).toEqual([
      { recordId: message, priorities: [{ id: added.id, text: 'Plan the offsite', textUpdatedAt: NOW }] },
    ]);
    expect(countPriorityWork(db, NOW)).toEqual({ missing: 1, total: 1 });
  });

  it('orders the messages newest first across sources and bounds them by the limit', () => {
    addPriority(db, 1, 'Define pricing', NOW);
    const older = gmail('older', NOW - 3 * DAY);
    const chat = whatsapp('chat', NOW - DAY);
    const newer = gmail('newer', NOW - 2 * DAY);
    const tie = whatsapp('tie', NOW - 2 * DAY);
    const tieIds = [newer, tie].sort();
    expect(ids(missingPriorityWork(db, NOW, 10))).toEqual([chat, ...tieIds, older]);
    expect(ids(missingPriorityWork(db, NOW, 2))).toEqual([chat, tieIds[0]]);
    expect(missingPriorityWork(db, NOW, 0)).toEqual([]);
    expect(countPriorityWork(db, NOW)).toEqual({ missing: 4, total: 4 });
  });
});

/** The text of a message that may be sent; fails the test on any other result. */
function sendable(recordId: string): string {
  const read = priorityMatchText(db, recordId, NOW);
  if (read.kind !== 'text') throw new Error(`expected text, got ${read.kind}`);
  return read.text;
}

describe('priorityMatchText', () => {
  it('returns the sanitized text, cut to the limit, with no whitespace at its end', () => {
    // "Venue deposit\n\n" is 15 characters and 'word ' is 5, so the cut at 2400 falls right after a space.
    const long = gmail('long', NOW - DAY, (p) => {
      p.title = 'Venue deposit';
      p.body = 'word '.repeat(2000);
    });
    const short = gmail('short', NOW - DAY, (p) => {
      p.title = 'Venue deposit';
      p.body = 'The venue needs the deposit by Friday.';
    });
    const text = sendable(long);
    expect(text.length).toBeLessThanOrEqual(PRIORITY_TEXT_CHARS);
    expect(text.length).toBeGreaterThan(PRIORITY_TEXT_CHARS - 10);
    expect(text.startsWith('Venue deposit\n\nword word')).toBe(true);
    expect(text).not.toMatch(/\s$/);
    expect(sendable(short)).toContain('The venue needs the deposit by Friday.');
    expect(sendable(short)).toContain('person@example.test');
  });

  it('sends the title, the body and the participants, and no source metadata', () => {
    const mail = gmail('labelled', NOW - DAY, (p) => {
      p.title = 'Venue deposit';
      p.body = 'The venue needs the deposit by Friday.';
      p.labels = ['INBOX', 'Project Falcon'];
    });
    expect(sendable(mail)).toBe(
      'Venue deposit\n\nThe venue needs the deposit by Friday.\n\nperson@example.test\nme@example.test',
    );
    // A chat message with no title is titled by its chat name; the chat identifier is never sent.
    const chat = seedRecord(db, 'imessage', 'group', {
      edit: (p) => {
        if (p.source !== 'imessage') return;
        p.timestamp = NOW - DAY;
        p.title = '';
        p.body = 'Who brings the cake?';
        p.chat = { ...p.chat, identifier: 'chat987654321', name: 'Party crew', isGroup: true };
      },
    }).id;
    const text = sendable(chat);
    expect(text).toContain('Party crew');
    expect(text).toContain('Who brings the cake?');
    expect(text).toContain('+15555550100');
    expect(text).not.toContain('chat987654321');
    expect(text.split('Party crew')).toHaveLength(2);
  });

  it('refuses a message that the work query no longer lists, at the time of the read', () => {
    const never = gmail('never', NOW - DAY);
    const removed = gmail('removed', NOW - DAY);
    const atSource = gmail('at-source', NOW - DAY);
    const old = gmail('old', NOW - 45 * DAY);
    const kept = gmail('kept', NOW - DAY);
    addPriority(db, 1, 'Define pricing', NOW);
    for (const id of [never, removed, atSource, kept]) expect(priorityMatchText(db, id, NOW).kind).toBe('text');
    expect(priorityMatchText(db, old, NOW)).toEqual({ kind: 'ineligible' });
    expect(priorityMatchText(db, 'gmail:missing', NOW)).toEqual({ kind: 'ineligible' });

    // Delete from Brief leaves a tombstone; a source deletion keeps the retained version readable.
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(removed);
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(atSource);
    db.prepare(
      `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,deletion_reason,updated_at)
       SELECT id,'gmail',account_id,'deleted-at-source','source',1 FROM source_records WHERE id=?
       ON CONFLICT(record_id) DO UPDATE SET state='deleted-at-source',deletion_reason='source'`,
    ).run(atSource);
    expect(priorityMatchText(db, removed, NOW)).toEqual({ kind: 'ineligible' });
    expect(priorityMatchText(db, atSource, NOW)).toEqual({ kind: 'ineligible' });

    // The sender's effective setting becomes Never.
    setDefaultLevels(db, { unknown: 'quiet' }, NOW);
    expect(priorityMatchText(db, never, NOW)).toEqual({ kind: 'ineligible' });
    setDefaultLevels(db, { unknown: 'usual' }, NOW);
    expect(priorityMatchText(db, never, NOW).kind).toBe('text');
    expect(ids(missingPriorityWork(db, NOW, 10))).toEqual([never, kept].sort());
  });

  it('refuses every message of an account that Brief is deleting or disconnecting', () => {
    const message = gmail('message', NOW - DAY);
    addPriority(db, 1, 'Define pricing', NOW);
    for (const phase of ['deleting', 'disconnecting']) {
      db.prepare(
        'UPDATE source_connections SET phase=? WHERE account_id=(SELECT account_id FROM source_records WHERE id=?)',
      ).run(phase, message);
      expect(priorityMatchText(db, message, NOW)).toEqual({ kind: 'ineligible' });
      expect(missingPriorityWork(db, NOW, 10)).toEqual([]);
    }
  });

  it('prepares no Search statement on a connection that has run nothing else', () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-priority-answers-'));
    try {
      const seeding = open(join(root, 'brief.db'));
      setDefaultLevels(seeding, { unknown: 'usual' }, 0);
      const message = seedRecord(seeding, 'gmail', 'text', {
        accountKey: ME,
        edit: (p) => {
          if (p.source !== 'gmail') return;
          p.timestamp = NOW - DAY;
          p.body = 'The venue needs the deposit by Friday.';
          p.participants = [
            { role: 'sender', kind: 'email', value: 'person@example.test' },
            { role: 'to', kind: 'email', value: ME },
          ];
        },
      }).id;
      seeding.close();
      // The spy is on the prototype before the connection opens, so the per-connection statement cache cannot hold a
      // statement the spy did not see.
      const prepare = vi.spyOn(Database.prototype, 'prepare');
      const fresh = open(join(root, 'brief.db'));
      try {
        const read = priorityMatchText(fresh, message, NOW);
        expect(read.kind === 'text' ? read.text : read.kind).toContain('The venue needs the deposit by Friday.');
        const onFresh = prepare.mock.contexts.flatMap((context, index) =>
          context === fresh ? [String(prepare.mock.calls[index]![0])] : [],
        );
        expect(onFresh.some((sql) => /\bsource_records\b/.test(sql))).toBe(true);
        expect(onFresh.filter((sql) => /\brag_/.test(sql))).toEqual([]);
      } finally {
        prepare.mockRestore();
        fresh.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('returns empty for a message with no text, which then leaves the work', () => {
    addPriority(db, 1, 'Define pricing', NOW);
    addPriority(db, 2, 'Hire a designer', NOW);
    // A Slack attachment with no caption in an unnamed direct conversation with a sender who has no name.
    const empty = seedRecord(db, 'slack', 'empty', {
      edit: (p) => {
        if (p.source !== 'slack' || p.type !== 'message') return;
        p.timestamp = NOW - DAY;
        p.title = '';
        p.body = '';
        p.conversation = { ...p.conversation, name: '', members: [] };
        if (p.sender) p.sender = { ...p.sender, name: null };
        p.participants = p.participants.map((x) => ({ ...x, party: { ...x.party, name: null } }));
      },
    }).id;
    expect(ids(missingPriorityWork(db, NOW, 10))).toEqual([empty]);
    expect(priorityMatchText(db, empty, NOW)).toEqual({ kind: 'empty' });
    // The caller stores 0 for each priority, so the message is not asked again on every pass.
    expect(writePriorityAnswers(db, answersFor(empty, 0), NOW)).toEqual({ written: 2, matchesChanged: false });
    expect(missingPriorityWork(db, NOW, 10)).toEqual([]);
  });
});

describe('writePriorityAnswers', () => {
  it('drops a stale text, a deleted record and a deleted priority, and keeps the rest of the batch', () => {
    const kept = gmail('kept', NOW - DAY);
    const deleted = gmail('deleted', NOW - DAY);
    const edited = addPriority(db, 1, 'Define pricing', NOW - 3 * DAY);
    const removed = addPriority(db, 2, 'Hire a designer', NOW - 3 * DAY);
    const stable = addPriority(db, 3, 'Plan the offsite', NOW - 3 * DAY);
    const batch: PriorityAnswer[] = [
      { recordId: kept, priorityId: edited.id, textUpdatedAt: edited.textUpdatedAt, probability: 0.9 },
      { recordId: kept, priorityId: removed.id, textUpdatedAt: removed.textUpdatedAt, probability: 0.9 },
      { recordId: kept, priorityId: stable.id, textUpdatedAt: stable.textUpdatedAt, probability: 0.3 },
      { recordId: deleted, priorityId: stable.id, textUpdatedAt: stable.textUpdatedAt, probability: 0.8 },
    ];
    // While the request is in flight: a text edit, a removal and a record deletion.
    editPriorityText(db, edited.id, 'Define pricing increments for the Pro tier', NOW - DAY);
    removePriority(db, removed.id, NOW - DAY);
    db.prepare('DELETE FROM source_records WHERE id=?').run(deleted);

    expect(writePriorityAnswers(db, batch, NOW)).toEqual({ written: 1, matchesChanged: false });
    expect(answerRows()).toEqual([{ record_id: kept, priority_id: stable.id, probability: 0.3, answered_at: NOW }]);
    // The edited priority has no answer, so the message is asked again for its new text only.
    expect(missingPriorityWork(db, NOW, 10)).toEqual([
      {
        recordId: kept,
        priorities: [{ id: edited.id, text: 'Define pricing increments for the Pro tier', textUpdatedAt: NOW - DAY }],
      },
    ]);
  });

  it('moves the attention revision once, and only when a match is added or removed', () => {
    const first = gmail('first', NOW - DAY);
    const second = gmail('second', NOW - DAY);
    addPriority(db, 1, 'Define pricing', NOW - 3 * DAY);
    addPriority(db, 2, 'Hire a designer', NOW - 3 * DAY);
    expect(PRIORITY_MATCH_THRESHOLD).toBe(0.5);

    let before = revision();
    expect(writePriorityAnswers(db, [...answersFor(first, 0.4), ...answersFor(second, 0.49)], NOW)).toEqual({
      written: 4,
      matchesChanged: false,
    });
    expect(revision()).toBe(before);

    const [a, b] = answersFor(first, 0.6);
    before = revision();
    expect(writePriorityAnswers(db, [a!, { ...b!, probability: 0.7 }], NOW)).toEqual({
      written: 2,
      matchesChanged: true,
    });
    expect(revision()).toBe(before + 1);

    // A replacement that keeps every pair on its side of the threshold changes no match.
    before = revision();
    expect(
      writePriorityAnswers(
        db,
        [
          { ...a!, probability: 0.5 },
          { ...b!, probability: 0.95 },
        ],
        NOW,
      ),
    ).toEqual({
      written: 2,
      matchesChanged: false,
    });
    expect(revision()).toBe(before);

    // A replacement that ends a match changes it.
    before = revision();
    expect(writePriorityAnswers(db, [{ ...a!, probability: 0.1 }], NOW + 1)).toEqual({
      written: 1,
      matchesChanged: true,
    });
    expect(revision()).toBe(before + 1);
    expect(answerRows().find((r) => r.record_id === first && r.priority_id === a!.priorityId)).toMatchObject({
      probability: 0.1,
      answered_at: NOW + 1,
    });

    // An empty batch and a batch of only dropped answers write nothing.
    before = revision();
    expect(writePriorityAnswers(db, [], NOW)).toEqual({ written: 0, matchesChanged: false });
    expect(writePriorityAnswers(db, [{ ...a!, textUpdatedAt: 1, probability: 0.9 }], NOW)).toEqual({
      written: 0,
      matchesChanged: false,
    });
    expect(revision()).toBe(before);
  });

  it('drops a probability outside 0 to 1 and keeps the rest of the batch', () => {
    const message = gmail('message', NOW - DAY);
    const valid = addPriority(db, 1, 'Define pricing', NOW);
    const invalid = addPriority(db, 2, 'Hire a designer', NOW);
    const answer = (priorityId: string, probability: number): PriorityAnswer => ({
      recordId: message,
      priorityId,
      textUpdatedAt: NOW,
      probability,
    });
    expect(writePriorityAnswers(db, [answer(valid.id, 0.9), answer(invalid.id, 1.1)], NOW)).toEqual({
      written: 1,
      matchesChanged: true,
    });
    const before = revision();
    for (const probability of [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(writePriorityAnswers(db, [answer(invalid.id, probability), answer(valid.id, probability)], NOW)).toEqual({
        written: 0,
        matchesChanged: false,
      });
    expect(revision()).toBe(before);
    // The valid answer stays as written; the message is asked again for the priority whose answer was dropped.
    expect(answerRows()).toEqual([{ record_id: message, priority_id: valid.id, probability: 0.9, answered_at: NOW }]);
    expect(missingPriorityWork(db, NOW, 10)).toEqual([
      { recordId: message, priorities: [{ id: invalid.id, text: 'Hire a designer', textUpdatedAt: NOW }] },
    ]);
  });
});
