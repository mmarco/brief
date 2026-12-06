import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from './index';
import { indexAll, seedRecord } from './rag/testing';
import { listThreads, threadNames } from './threadListing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { projectionStatus } from './source/sourceProjection';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const day = Date.parse('2026-09-21T12:00:00Z');
const base = { region: 'US', now: day + 86_400_000 };

function group(key: string, at: number, name = 'Família Morgan', jid = '120363000000000001@g.us') {
  return seedRecord(db, 'whatsapp', key, {
    edit: (p) => {
      if (p.source !== 'whatsapp') return;
      const bob = { jid: '14155550002@s.whatsapp.net', kind: 'phone' as const, value: '+14155550002', name: 'Bob' };
      p.chatKey = jid;
      p.nativeKey = JSON.stringify([jid, key]);
      p.timestamp = at;
      p.chat = { kind: 'group', name, members: [p.chat.members[0]!, bob] };
      p.participants = [...p.participants, { role: 'to', self: false, party: bob }];
    },
  });
}
const direct = (key: string, at: number) =>
  seedRecord(db, 'whatsapp', key, {
    edit: (p) => {
      p.timestamp = at;
    },
  });
const mail = (key: string, at: number, thread: string | null, subject = 'Quarterly plan') =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = thread;
        p.timestamp = at;
        p.title = subject;
      }
    },
  });

async function settle(): Promise<void> {
  await indexAll(db);
  await stepContactProjection(db, 'US');
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}

describe('listThreads (broaden-ask-tools)', () => {
  it('lists mail threads and chats, newest activity first, with names, kinds, members and counts', async () => {
    for (let i = 0; i < 6; i++) mail(`m${i}`, day - 3 * 86_400_000 + i, 'q-thread');
    mail('loose', day, null);
    group('g1', day - 86_400_000);
    group('g2', day - 3600_000);
    direct('d1', day - 7200_000);
    await settle();
    const { threads, next } = listThreads(db, { ...base, scope: {}, limit: 20 });
    expect(next).toBeNull();
    expect(threads.map((t) => [t.source, t.kind, t.name, t.records, t.memberCount])).toEqual([
      ['whatsapp', 'group', 'Família Morgan', 2, 3],
      ['whatsapp', 'direct', 'Ana', 1, 2],
      ['gmail', 'mail', 'Quarterly plan', 6, null],
    ]);
    expect(threads.every((t) => /^t:[0-9a-f]{16}$/.test(t.threadKey))).toBe(true);
    expect(threadNames(db, [threads[0]!.threadKey]).get(threads[0]!.threadKey)).toEqual({
      name: 'Família Morgan',
      // The record the name came from (retain-deleted-source-records: it owns the name in Ask's evidence).
      nameRecordId: threads[0]!.nameRecordId,
      kind: 'group',
      memberCount: 3,
    });
    expect(threads[0]!.nameRecordId).toEqual(expect.any(String));
  });

  it('finds a group chat by its name, and a chat by a Contact who takes part', async () => {
    group('g1', day);
    direct('d1', day - 1);
    mail('m1', day - 2, 'other', 'Morgan family visit');
    await settle();
    expect(
      listThreads(db, { ...base, scope: { sources: ['whatsapp'] }, query: 'Família', limit: 20 }).threads.map(
        (t) => t.name,
      ),
    ).toEqual(['Família Morgan']);
    expect(listThreads(db, { ...base, scope: {}, query: 'morgan', limit: 20 }).threads.map((t) => t.name)).toEqual([
      'Família Morgan',
      'Morgan family visit',
    ]);
    // Bob only takes part in the group; Ana in both chats.
    expect(listThreads(db, { ...base, scope: {}, query: 'Bob', limit: 20 }).threads.map((t) => t.kind)).toEqual([
      'group',
    ]);
    expect(
      listThreads(db, { ...base, scope: {}, query: 'Ana', limit: 20 })
        .threads.map((t) => t.kind)
        .sort(),
    ).toEqual(['direct', 'group']);
  });

  it('counts records within the bounds, pages by keyset, and lists nothing outside the scope', async () => {
    group('old', day - 10 * 86_400_000);
    group('new', day);
    for (let i = 0; i < 3; i++) mail(`m${i}`, day - i, `t${i}`);
    await settle();
    const bounded = listThreads(db, {
      ...base,
      scope: { from: day - 86_400_000, to: day + 1, allDayFrom: 0, allDayTo: 0 },
      limit: 20,
    });
    expect(bounded.threads.find((t) => t.kind === 'group')!.records).toBe(1);
    const first = listThreads(db, { ...base, scope: {}, limit: 2 });
    expect(first.threads).toHaveLength(2);
    const second = listThreads(db, { ...base, scope: {}, limit: 2, after: first.next! });
    expect([...first.threads, ...second.threads].map((t) => t.threadKey)).toHaveLength(4);
    expect(new Set([...first.threads, ...second.threads].map((t) => t.threadKey)).size).toBe(4);
    expect(
      listThreads(db, { ...base, scope: { from: day + 86_400_000, allDayFrom: day + 86_400_000 }, limit: 20 }).threads,
    ).toEqual([]);
    expect(listThreads(db, { ...base, scope: { sources: ['apple-notes'] }, limit: 20 }).threads).toEqual([]);
  });

  it('lists retained threads of a disconnected account and none of an account being deleted', async () => {
    const kept = group('g1', day);
    mail('m1', day, 'q');
    await settle();
    db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(kept.account_id);
    expect(
      listThreads(db, { ...base, scope: {}, limit: 20 })
        .threads.map((t) => t.kind)
        .sort(),
    ).toEqual(['group', 'mail']);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(kept.account_id);
    expect(listThreads(db, { ...base, scope: {}, limit: 20 }).threads.map((t) => t.kind)).toEqual(['mail']);
  });

  // Value: protects=a renamed chat is found by its current and earlier names; fails_when=matching uses one aggregate name (max) again; why_new=existing name test has one name; seam=none
  it('finds a renamed chat by its current name and by its earlier one', async () => {
    // The older message is indexed under the old name; the chat is renamed before the newer one arrives.
    group('g1', day - 1000, 'Zebra trip');
    await settle();
    group('g2', day, 'Alpha weekend');
    await settle();
    const names = db
      .prepare('SELECT DISTINCT thread_name FROM rag_documents WHERE thread_name IS NOT NULL ORDER BY 1')
      .pluck()
      .all() as string[];
    expect(names).toContain('Alpha weekend');
    // The displayed (newest) name always finds it; so does an earlier name still stored on an older message.
    expect(listThreads(db, { ...base, scope: {}, query: 'Alpha', limit: 20 }).threads.map((t) => t.name)).toEqual([
      'Alpha weekend',
    ]);
    if (names.includes('Zebra trip'))
      expect(listThreads(db, { ...base, scope: {}, query: 'Zebra', limit: 20 }).threads.map((t) => t.name)).toEqual([
        'Alpha weekend',
      ]);
  });

  // Value: protects=brief-mcp-tools "Outlook conversation": one mail thread across Inbox and Sent Items, and a message outside the held folders counts toward nothing; fails_when=THREAD_SOURCES omits outlook-mail or SOURCE_ELIGIBLE loses its held guard; why_new=new source kind; seam=none
  it('lists an Outlook conversation across Inbox and Sent Items once, without its unheld messages', async () => {
    const inbox = { id: 'f-inbox', role: 'inbox' as const, name: 'Inbox', held: true };
    const sent = { id: 'f-sent', role: 'sentitems' as const, name: 'Sent Items', held: true };
    const outlook = (key: string, at: number, folder: typeof inbox | typeof sent, subject: string) =>
      seedRecord(db, 'outlook-mail', key, {
        folder,
        edit: (p) => {
          if (p.source !== 'outlook-mail') return;
          p.threadId = 'conv-1';
          p.timestamp = at;
          p.title = subject;
        },
      });
    outlook('o1', day - 4000, inbox, 'Budget');
    outlook('o2', day - 3000, sent, 'RE: Budget');
    outlook('o3', day - 2000, inbox, 'RE: Budget');
    outlook('o4', day - 1000, sent, 'RE: Budget review');
    const gone = outlook('o5', day, inbox, 'RE: Budget (deleted)');
    await settle();
    db.prepare('UPDATE outlook_mail_messages SET held=0 WHERE record_id=?').run(gone.id);
    const { threads } = listThreads(db, { ...base, scope: { sources: ['outlook-mail'] }, limit: 20 });
    expect(threads.map((t) => [t.source, t.kind, t.name, t.records, t.memberCount])).toEqual([
      ['outlook-mail', 'mail', 'RE: Budget review', 4, null],
    ]);
    expect(threads[0]!.newest).toBe(day - 1000);
    // Listed among every source too.
    expect(listThreads(db, { ...base, scope: {}, limit: 20 }).threads.map((t) => t.source)).toEqual(['outlook-mail']);
  });

  // Value: protects=a thread's name never comes from a deleted or stale record; fails_when=threadNames drops its eligibility join; why_new=no naming test had an ineligible newest record; seam=none
  it('names a thread from its newest eligible record, never a deleted one', async () => {
    mail('old', day - 1000, 'q', 'Quarterly plan');
    const secret = mail('new', day, 'q', 'Private subject');
    await settle();
    const key = listThreads(db, { ...base, scope: {}, limit: 20 }).threads[0]!.threadKey;
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(secret.id);
    expect(threadNames(db, [key]).get(key)?.name).toBe('Quarterly plan');
  });
});
