import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { chatUnreadCandidates } from './chatCatchUp';
import { seedRecord, startChatUnreadAt } from '../rag/testing';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { setRecordRead } from '../inbox/recordReadState';
import { CHAT_UNREAD_SEED_MS } from '../inbox/chatUnreadStarts';
import {
  cancelChatReadJob,
  failChatReadJob,
  getChatReadJob,
  markVisibleChatRecords,
  pauseInterruptedChatReadJobs,
  snapshotChatReadJob,
  stepChatReadJob,
  sweepChatReadJobs,
} from './chatReadJobs';
let db: Db;
const now = 1_700_001_000_000;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
/** The unread candidate messages of a scope, as a Mark read job snapshots them. */
function unread(scope: { sources: Array<'slack' | 'whatsapp' | 'imessage'>; accountIds: string[] }) {
  const { sql, params } = chatUnreadCandidates(db, scope, now);
  return db.prepare(`SELECT id,source,nativeConversationId FROM (${sql}) ORDER BY id`).all(params) as Array<{
    id: string;
    source: string;
    nativeConversationId: string;
  }>;
}
const scope = {
  sources: ['slack', 'whatsapp', 'imessage'] as Array<'slack' | 'whatsapp' | 'imessage'>,
  accountIds: [],
};
it('finds unread candidates, including Slack outside Inbox, chats from their account start and explicit older choices', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { lastRead: '1000000000.000000' })], db);
  h.send(
    [1, 2, 3, 4].map((n) =>
      slackMessage({
        conversation: 'C1',
        ts: `1700000000.00000${n}`,
        from: party('U1'),
        body: `Line one ${n}\nLine two ${n}`,
      }),
    ),
  );
  const fresh = seedRecord(db, 'imessage', 'fresh', {
    edit: (p) => {
      p.timestamp = now;
    },
  });
  const old = seedRecord(db, 'whatsapp', 'old', {
    edit: (p) => {
      p.timestamp = now - CHAT_UNREAD_SEED_MS - 1;
    },
  });
  // The WhatsApp account was connected at `now`: its message from before the start reads read.
  startChatUnreadAt(db, old.account_id, now - CHAT_UNREAD_SEED_MS);
  const first = unread(scope);
  expect(first.filter((m) => m.source === 'slack')).toHaveLength(4);
  expect(first.map((m) => m.id)).toContain(fresh.id);
  expect(first.map((m) => m.id)).not.toContain(old.id);
  setRecordRead(db, fresh.id, true, now);
  setRecordRead(db, old.id, false, now);
  const second = unread(scope).map((m) => m.id);
  expect(second).not.toContain(fresh.id);
  expect(second).toContain(old.id);
  expect(unread({ sources: [], accountIds: [] })).toEqual([]);
});
it('snapshot jobs exclude new arrivals with old dates; a same-millisecond newer unread choice wins; transactions stop at 50', () => {
  for (let i = 0; i < 60; i++)
    seedRecord(db, 'imessage', String(i), {
      edit: (p) => {
        p.timestamp = now;
      },
    });
  const job = snapshotChatReadJob(db, scope, now);
  expect(job.total).toBe(60);
  const arriving = seedRecord(db, 'imessage', 'arriving', {
    edit: (p) => {
      p.timestamp = now - 1;
    },
  });
  setRecordRead(db, 'imessage:0', false, now);
  const first = stepChatReadJob(db, job.id, now);
  expect(first.processed).toBe(50);
  expect(first.skipped).toBe(1);
  expect(first.state).toBe('running');
  const last = stepChatReadJob(db, job.id, now);
  expect(last.state).toBe('complete');
  const held = unread(scope).map((m) => m.id);
  expect(held).toContain(arriving.id);
  expect(held).toContain('imessage:0');
});
it('a job interrupted by a restart stays paused and can only be cancelled', () => {
  for (let i = 0; i < 60; i++)
    seedRecord(db, 'imessage', String(i), {
      edit: (p) => {
        p.timestamp = now;
      },
    });
  const job = snapshotChatReadJob(db, scope, now);
  stepChatReadJob(db, job.id, now);
  pauseInterruptedChatReadJobs(db);
  expect(stepChatReadJob(db, job.id, now)).toMatchObject({ state: 'paused', processed: 50 });
  expect(cancelChatReadJob(db, job.id)).toMatchObject({ state: 'cancelled', processed: 50 });
});
// Value: protects=a job that can no longer progress (paused by a crash, or failed) is swept on the same 7-day rule as
// a finished one, with its records and accounts, so no job stays forever; fails_when=the sweep deletes only complete
// and cancelled jobs; why_new=final review A Minor 1 / B Important 1 (resume removed); seam=none
it('sweeps paused and failed jobs, with their records, once they are older than 7 days', () => {
  seedRecord(db, 'imessage', 'm', {
    edit: (p) => {
      p.timestamp = now;
    },
  });
  const failed = snapshotChatReadJob(db, scope, now);
  failChatReadJob(db, failed.id);
  const paused = snapshotChatReadJob(db, scope, now),
    recent = snapshotChatReadJob(db, scope, now + 2 * 86400000);
  pauseInterruptedChatReadJobs(db);
  expect(getChatReadJob(db, failed.id)).toMatchObject({ state: 'failed' });
  expect(getChatReadJob(db, paused.id)).toMatchObject({ state: 'paused' });
  sweepChatReadJobs(db, now + 8 * 86400000);
  expect(getChatReadJob(db, paused.id)).toBeNull();
  expect(getChatReadJob(db, failed.id)).toBeNull();
  expect(getChatReadJob(db, recent.id)).toMatchObject({ state: 'paused' });
  const left = (table: string) =>
    db.prepare(`SELECT DISTINCT job_id FROM ${table} ORDER BY job_id`).pluck().all() as string[];
  expect(left('chat_mark_read_records')).toEqual([recent.id]);
  expect(left('chat_mark_read_accounts')).toEqual([recent.id]);
});
it('cancels with honest partial results and skips changed/deleted/removing records without provider writes', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { lastRead: '1000000000.000000' })], db);
  h.send(
    Array.from({ length: 61 }, (_, i) =>
      slackMessage({ conversation: 'C1', ts: `1700000000.${String(i + 1).padStart(6, '0')}`, from: party('U1') }),
    ),
  );
  const before = db.prepare('SELECT * FROM slack_conversations').all();
  const job = snapshotChatReadJob(db, scope, now);
  stepChatReadJob(db, job.id, now);
  const cancelled = cancelChatReadJob(db, job.id);
  expect(cancelled.processed).toBe(50);
  expect(cancelled.state).toBe('cancelled');
  expect(stepChatReadJob(db, job.id, now).processed).toBe(50);
  const remainder = snapshotChatReadJob(db, scope, now);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(() => markVisibleChatRecords(db, [h.record('message:C1:1700000000.000061').id], true, now)).toThrow(
    'chat-account-removing',
  );
  const skipped = stepChatReadJob(db, remainder.id, now);
  expect(skipped.skipped).toBe(11);
  expect(skipped.state).toBe('complete');
  expect(db.prepare('SELECT * FROM slack_conversations').all()).toEqual(before);
});
it('marks a whole conversation snapshot, including unshown messages, without changing another conversation or later arrivals', () => {
  const h = slackHarness(
    [
      catalogEntry('C1', 'channel', { lastRead: '1000000000.000000' }),
      catalogEntry('C2', 'channel', { lastRead: '1000000000.000000' }),
    ],
    db,
  );
  h.send(
    Array.from({ length: 67 }, (_, i) =>
      slackMessage({ conversation: 'C1', ts: `1700000000.${String(i + 1).padStart(6, '0')}`, from: party('U1') }),
    ),
  );
  h.send([slackMessage({ conversation: 'C2', ts: '1700000000.000001', from: party('U1') })]);
  const scope = { sources: ['slack' as const], accountIds: [h.account] },
    ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' };
  const job = snapshotChatReadJob(db, scope, now, ref);
  expect(job.total).toBe(67);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000100', from: party('U1') })]);
  stepChatReadJob(db, job.id, now);
  const done = stepChatReadJob(db, job.id, now);
  expect(done.state).toBe('complete');
  const left = unread(scope);
  expect(left.filter((m) => m.nativeConversationId === 'C1')).toHaveLength(1);
  expect(left.filter((m) => m.nativeConversationId === 'C2')).toHaveLength(1);
});

it('explicit unread is one live-record choice and refuses stale targets instead of claiming success', () => {
  const message = seedRecord(db, 'imessage', 'outgoing', {
      edit: (p) => {
        p.timestamp = now;
        if (p.source === 'imessage') p.direction = 'outgoing';
      },
    }),
    other = seedRecord(db, 'imessage', 'other', {
      edit: (p) => {
        p.timestamp = now;
      },
    });
  const before = db.prepare('SELECT * FROM imessage_messages').all();
  markVisibleChatRecords(db, [message.id], false, now);
  markVisibleChatRecords(db, [message.id], false, now + 1);
  expect(db.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(message.id)).toBe(0);
  expect(db.prepare('SELECT read FROM record_read_state WHERE record_id=?').get(other.id)).toBeUndefined();
  expect(db.prepare('SELECT * FROM imessage_messages').all()).toEqual(before);
  expect(() => markVisibleChatRecords(db, [other.id, 'imessage:missing'], false, now)).toThrow(
    'chat-message-unavailable',
  );
  expect(db.prepare('SELECT read FROM record_read_state WHERE record_id=?').get(other.id)).toBeUndefined();
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(message.id);
  expect(() => markVisibleChatRecords(db, [message.id], false, now)).toThrow('chat-message-unavailable');
  expect(markVisibleChatRecords(db, [message.id], true, now)).toEqual([]);
  const wa = seedRecord(db, 'whatsapp', 'deleted', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.deleted = { at: now, reason: 'sender-deleted' };
    },
  });
  expect(() => markVisibleChatRecords(db, [wa.id], false, now)).toThrow('chat-message-unavailable');
});
