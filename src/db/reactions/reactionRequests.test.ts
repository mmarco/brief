/** The reaction request journal (add-emoji-reactions-and-picker D1) on an owned in-memory profile. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateSlack } from '../slack/slackAccounts';
import { removeChatAccountState } from '../chat/chatRetention';
import { beginSourceDisconnect } from '../source/sourceRetention';
import { acceptRecordDeletion, previewRecordDeletion } from '../source/sourceRecordPurge';
import { seedRecord } from '../rag/testing';
import {
  acceptReactionRequest,
  claimReactionRequest,
  deleteReactionRequestsOfAccount,
  dismissReactionRequest,
  reactionRequest,
  reactionRequestsFor,
  settleReactionRequest,
  unresolvedReactionRequests,
  type ReactionRequestRow,
} from './reactionRequests';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function account(team = 'T0ACME'): string {
  return activateSlack(db, {
    teamId: team,
    userId: 'U0ME',
    teamName: team,
    teamUrl: `https://${team.toLowerCase()}.slack.com/`,
    enterpriseId: null,
    windowDays: 90,
    now: 1,
  }).id;
}

let serial = 0;
function input(
  accountId: string,
  over: Partial<Omit<ReactionRequestRow, 'state' | 'reason' | 'updated_at'>> = {},
): Omit<ReactionRequestRow, 'state' | 'reason' | 'updated_at'> {
  serial += 1;
  return {
    id: `request-${serial}`,
    source: 'slack',
    account_id: accountId,
    generation: 0,
    record_id: 'record-1',
    emoji: '+1',
    action: 'add',
    authorization_id: `authorization-${serial}`,
    request_digest: 'digest',
    created_at: 10,
    ...over,
  };
}

const accepted = (result: ReturnType<typeof acceptReactionRequest>): ReactionRequestRow => {
  if (!('row' in result)) throw new Error('refused');
  return result.row;
};

describe('acceptReactionRequest', () => {
  it('stores an accepted row, and a repeated id returns the same row with created: false', () => {
    const a = account();
    const first = acceptReactionRequest(db, input(a, { id: 'r1' }));
    expect(first).toEqual({
      created: true,
      row: expect.objectContaining({ id: 'r1', state: 'accepted', reason: null, created_at: 10, updated_at: 10 }),
    });
    const again = acceptReactionRequest(db, input(a, { id: 'r1', created_at: 99 }));
    expect(again).toEqual({ created: false, row: accepted(first) });
    expect(db.prepare('SELECT count(*) FROM message_reaction_requests').pluck().get()).toBe(1);
  });

  it('refuses a second unresolved request for the same record and emoji', () => {
    const a = account();
    const first = accepted(acceptReactionRequest(db, input(a)));
    expect(acceptReactionRequest(db, input(a))).toEqual({ refused: 'pending-exists' });
    claimReactionRequest(db, first.id, 0, 11);
    expect(acceptReactionRequest(db, input(a, { action: 'remove' }))).toEqual({ refused: 'pending-exists' });
    settleReactionRequest(db, first.id, 'unconfirmed', 12);
    expect(acceptReactionRequest(db, input(a))).toEqual({ refused: 'pending-exists' });
    // Another emoji of the same record is its own request.
    expect(acceptReactionRequest(db, input(a, { emoji: 'tada' }))).toMatchObject({ created: true });
  });

  it('with onePerRecord refuses any unresolved request of the record', () => {
    const a = account();
    acceptReactionRequest(db, input(a, { source: 'whatsapp', emoji: '❤️' }));
    expect(acceptReactionRequest(db, input(a, { source: 'whatsapp', emoji: '😂' }), { onePerRecord: true })).toEqual({
      refused: 'pending-exists',
    });
    expect(
      acceptReactionRequest(db, input(a, { source: 'whatsapp', emoji: '😂', record_id: 'record-2' }), {
        onePerRecord: true,
      }),
    ).toMatchObject({ created: true });
  });

  it('accepting over a failed row deletes that row in the same transaction', () => {
    const a = account();
    const failed = accepted(acceptReactionRequest(db, input(a)));
    settleReactionRequest(db, failed.id, { failed: 'archived' }, 11);
    expect(reactionRequest(db, failed.id)).toMatchObject({ state: 'failed', reason: 'archived' });
    const next = accepted(acceptReactionRequest(db, input(a)));
    expect(reactionRequest(db, failed.id)).toBeNull();
    expect(reactionRequest(db, next.id)).toMatchObject({ state: 'accepted' });
    // A trigger that refuses the insert rolls the delete back with it.
    const other = accepted(acceptReactionRequest(db, input(a, { emoji: 'eyes' })));
    settleReactionRequest(db, other.id, { failed: 'reaction-limit' }, 12);
    db.exec(
      "CREATE TRIGGER refuse_insert BEFORE INSERT ON message_reaction_requests BEGIN SELECT RAISE(ABORT,'refused'); END",
    );
    expect(() => acceptReactionRequest(db, input(a, { emoji: 'eyes' }))).toThrow('refused');
    expect(reactionRequest(db, other.id)).toMatchObject({ state: 'failed' });
  });
});

describe('claim, settle and dismiss', () => {
  it('claimReactionRequest moves only an accepted row of the same generation to dispatching', () => {
    const a = account();
    const row = accepted(acceptReactionRequest(db, input(a, { generation: 3 })));
    expect(claimReactionRequest(db, row.id, 4, 11)).toBeNull();
    expect(reactionRequest(db, row.id)?.state).toBe('accepted');
    expect(claimReactionRequest(db, row.id, 3, 11)).toMatchObject({ id: row.id, state: 'dispatching', updated_at: 11 });
    expect(claimReactionRequest(db, row.id, 3, 12)).toBeNull();
    expect(claimReactionRequest(db, 'no-such-request', 3, 12)).toBeNull();
  });

  it("settle('confirmed') deletes the row; unconfirmed and failed keep it with the outcome", () => {
    const a = account();
    const one = accepted(acceptReactionRequest(db, input(a)));
    claimReactionRequest(db, one.id, 0, 11);
    settleReactionRequest(db, one.id, 'unconfirmed', 12);
    expect(reactionRequest(db, one.id)).toMatchObject({ state: 'unconfirmed', reason: null, updated_at: 12 });
    settleReactionRequest(db, one.id, 'confirmed', 13);
    expect(reactionRequest(db, one.id)).toBeNull();
    const two = accepted(acceptReactionRequest(db, input(a)));
    settleReactionRequest(db, two.id, { failed: 'not-dispatched' }, 14);
    expect(reactionRequest(db, two.id)).toMatchObject({ state: 'failed', reason: 'not-dispatched', updated_at: 14 });
    // A failed row is final: a late outcome does not bring it back.
    settleReactionRequest(db, two.id, 'unconfirmed', 15);
    expect(reactionRequest(db, two.id)).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
  });

  it('dismissReactionRequest deletes a failed or unconfirmed row and refuses an accepted one', () => {
    const a = account();
    const pending = accepted(acceptReactionRequest(db, input(a)));
    expect(dismissReactionRequest(db, pending.id)).toBe(false);
    claimReactionRequest(db, pending.id, 0, 11);
    expect(dismissReactionRequest(db, pending.id)).toBe(false);
    settleReactionRequest(db, pending.id, 'unconfirmed', 12);
    expect(dismissReactionRequest(db, pending.id)).toBe(true);
    expect(reactionRequest(db, pending.id)).toBeNull();
    const failed = accepted(acceptReactionRequest(db, input(a)));
    settleReactionRequest(db, failed.id, { failed: 'archived' }, 13);
    expect(dismissReactionRequest(db, failed.id)).toBe(true);
    expect(dismissReactionRequest(db, failed.id)).toBe(false);
  });
});

describe('reads and account removal', () => {
  it('lists the requests of records, and the unresolved requests of a source or account', () => {
    const a = account('T0A'),
      b = account('T0B');
    const r1 = accepted(acceptReactionRequest(db, input(a, { created_at: 2 })));
    const r2 = accepted(acceptReactionRequest(db, input(a, { emoji: 'tada', created_at: 1 })));
    const r3 = accepted(acceptReactionRequest(db, input(b, { record_id: 'record-2' })));
    const r4 = accepted(
      acceptReactionRequest(db, input(b, { source: 'whatsapp', record_id: 'record-3', emoji: '❤️' })),
    );
    settleReactionRequest(db, r3.id, { failed: 'archived' }, 20);
    const map = reactionRequestsFor(db, ['record-1', 'record-2', 'record-9']);
    expect([...map.keys()].sort()).toEqual(['record-1', 'record-2']);
    expect(map.get('record-1')!.map((r) => r.id)).toEqual([r2.id, r1.id]);
    expect(map.get('record-2')!.map((r) => r.state)).toEqual(['failed']);
    expect(reactionRequestsFor(db, []).size).toBe(0);
    expect(unresolvedReactionRequests(db, 'slack').map((r) => r.id)).toEqual([r2.id, r1.id]);
    expect(unresolvedReactionRequests(db, 'slack', b)).toEqual([]);
    expect(unresolvedReactionRequests(db, 'whatsapp', b).map((r) => r.id)).toEqual([r4.id]);
  });

  it('deleteReactionRequestsOfAccount removes all rows of that account only', () => {
    const a = account('T0A'),
      b = account('T0B');
    acceptReactionRequest(db, input(a));
    const failed = accepted(acceptReactionRequest(db, input(a, { emoji: 'tada' })));
    settleReactionRequest(db, failed.id, { failed: 'archived' }, 20);
    const kept = accepted(acceptReactionRequest(db, input(b, { record_id: 'record-2' })));
    deleteReactionRequestsOfAccount(db, a);
    expect(db.prepare('SELECT id FROM message_reaction_requests').pluck().all()).toEqual([kept.id]);
  });

  it("an account's Delete removes its reaction requests with its other Chat state", async () => {
    const a = account('T0A'),
      b = account('T0B');
    acceptReactionRequest(db, input(a));
    const failed = accepted(acceptReactionRequest(db, input(a, { emoji: 'tada' })));
    settleReactionRequest(db, failed.id, { failed: 'archived' }, 20);
    const kept = accepted(acceptReactionRequest(db, input(b, { record_id: 'record-2' })));
    beginSourceDisconnect(db, 'slack', 'delete', a);
    await removeChatAccountState(db, a);
    expect(db.prepare('SELECT id FROM message_reaction_requests').pluck().all()).toEqual([kept.id]);
  });
});

describe('Delete from Brief', () => {
  it("removes every reaction request of the record at acceptance, where its stars go, and keeps other records' rows", () => {
    const a = account();
    const record = seedRecord(db, 'slack', 'purged', { accountId: a });
    const other = seedRecord(db, 'slack', 'kept', { accountId: a });
    acceptReactionRequest(db, input(a, { record_id: record.id }));
    const failed = accepted(acceptReactionRequest(db, input(a, { record_id: record.id, emoji: 'tada' })));
    settleReactionRequest(db, failed.id, { failed: 'archived' }, 20);
    const unconfirmed = accepted(acceptReactionRequest(db, input(a, { record_id: record.id, emoji: 'eyes' })));
    claimReactionRequest(db, unconfirmed.id, 0, 21);
    settleReactionRequest(db, unconfirmed.id, 'unconfirmed', 22);
    const kept = accepted(acceptReactionRequest(db, input(a, { record_id: other.id })));
    acceptRecordDeletion(db, previewRecordDeletion(db, record.id)!, 30);
    expect(db.prepare('SELECT id FROM message_reaction_requests').pluck().all()).toEqual([kept.id]);
  });
});
