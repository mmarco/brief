/**
 * The WhatsApp reaction work in the backfill worker (add-emoji-reactions-and-picker D4, D5, task 6.6) against the
 * spawned fixture helper and a real profile database of its own: dispatch one time, read the exact message back
 * from the helper store, ingest it as source data and settle the journal.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { reactionRequest } from '../../db/reactions/reactionRequests';
import { beginSourceOperation, getSourceConnection } from '../../db/source/sourceAccounts';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { whatsappRepository } from '../../db/whatsapp/whatsapp';
import { SourceIngestion } from '../../index/sourceIngestion';
import { WacliError } from '../../connectors/whatsapp/wacli-client';
import { WHATSAPP_SOURCE_STREAM } from '../../connectors/whatsapp/source-connector';
import { FIXTURE_JIDS } from '../../connectors/whatsapp/fixture-core.mjs';
import { reactionProfile, type ReactionProfile } from './testing/whatsappReaction';
import { runWhatsappReactionWorker, whatsappReactionLane, whatsappReactionReason } from './whatsappReactionWorker';
import type { WhatsappReactionWork } from './backfill-protocol';

let p: ReactionProfile | null = null;
afterEach(() => {
  p?.close();
  p = null;
});
const signal = (): AbortSignal => new AbortController().signal;
async function run(
  profile: ReactionProfile,
  action: WhatsappReactionWork['action'],
  requestId: string,
  fixtureEnv: Record<string, string> = {},
  helper = profile.helper(fixtureEnv),
) {
  const result = await runWhatsappReactionWorker(profile.db, { action, requestId }, profile.context(fixtureEnv), {
    signal: signal(),
    client: helper.client,
    supported: true,
  });
  return { result, calls: helper.calls };
}

describe('the reaction write', () => {
  it('maps the target again from the helper store after a confirmed add, so Brief holds the own reaction', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const { result, calls } = await run(p, 'react', row.id);
    expect(result).toEqual({ outcome: 'confirmed', ingested: true });
    expect(calls).toEqual({ execute: 1, status: 0 });
    expect(p.dispatched()).toBe(1);
    expect(reactionRequest(p.db, row.id)).toBeNull();
    expect(p.ownReactions(p.records.direct)).toEqual(['👍']);
  }, 30_000);

  it('leaves one own reaction after a replace, and none after a remove', async () => {
    p = await reactionProfile();
    await run(p, 'react', p.accept(p.records.direct, '❤️').id);
    expect(p.ownReactions(p.records.direct)).toEqual(['❤️']);
    await run(p, 'react', p.accept(p.records.direct, '😂').id);
    expect(p.ownReactions(p.records.direct)).toEqual(['😂']);
    const remove = p.accept(p.records.direct, '😂', 'remove');
    expect((await run(p, 'react', remove.id)).result).toEqual({ outcome: 'confirmed', ingested: true });
    expect(p.ownReactions(p.records.direct)).toEqual([]);
    expect(p.dispatched()).toBe(3);
  }, 30_000);

  it('reads back the exact message outside every backfill window', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.old, '👍');
    expect((await run(p, 'react', row.id)).result).toEqual({ outcome: 'confirmed', ingested: true });
    expect(p.ownReactions(p.records.old)).toEqual(['👍']);
  }, 30_000);

  it("names the held sender of another person's group message", async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.group, '🎉');
    expect((await run(p, 'react', row.id)).result).toEqual({ outcome: 'confirmed', ingested: true });
    expect(p.ownReactions(p.records.group)).toEqual(['🎉']);
  }, 30_000);

  it('settles a helper refusal before dispatch as failed with its reason, and sends nothing more', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const { result, calls } = await run(p, 'react', row.id, { WACLI_STUB_REACT: 'refuse' });
    expect(result).toEqual({ outcome: 'failed', reason: 'target-unavailable', ingested: false });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'failed', reason: 'target-unavailable' });
    expect(calls).toEqual({ execute: 1, status: 0 });
    expect(p.dispatched()).toBe(0);
    expect(whatsappReactionReason('pre-dispatch-failed')).toBe('not-dispatched');
  }, 30_000);

  it('sends only an accepted row of the same account generation, never a claimed or settled one', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(row.id);
    expect((await run(p, 'react', row.id)).result).toEqual({ outcome: 'unchanged', ingested: false });
    const stale = p.accept(p.records.old, '👍');
    p.db.prepare('UPDATE message_reaction_requests SET generation=generation+7 WHERE id=?').run(stale.id);
    const { result, calls } = await run(p, 'react', stale.id);
    expect(result).toEqual({ outcome: 'failed', reason: 'not-dispatched', ingested: false });
    expect(calls).toEqual({ execute: 0, status: 0 });
    expect(p.dispatched()).toBe(0);
  }, 30_000);

  it('refuses on a platform whose pinned helper has no reaction kind (Windows), before any helper call', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const helper = p.helper();
    const result = await runWhatsappReactionWorker(p.db, { action: 'react', requestId: row.id }, p.context(), {
      signal: signal(),
      client: helper.client,
      supported: false,
    });
    expect(result).toEqual({ outcome: 'failed', reason: 'reactions-unsupported', ingested: false });
    expect(helper.calls).toEqual({ execute: 0, status: 0 });
  }, 30_000);

  it('runs a write in the outbound lane and the reads in the status lane', () => {
    expect(whatsappReactionLane('react')).toBe('outbound');
    expect(whatsappReactionLane('status')).toBe('status');
    expect(whatsappReactionLane('settle')).toBe('status');
  });
});

describe('a lost response', () => {
  it('settles unconfirmed, runs operation-status one time and never execute again', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const helper = p.helper({ WACLI_STUB_REACT: 'lost' });
    const { result } = await run(p, 'react', row.id, { WACLI_STUB_REACT: 'lost' }, helper);
    expect(result).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(helper.calls).toEqual({ execute: 1, status: 1 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
    // Any later work for the row is a read: a write never runs again.
    await run(p, 'react', row.id, {}, helper);
    await run(p, 'status', row.id, {}, helper);
    expect(helper.calls).toEqual({ execute: 1, status: 2 });
    expect(p.dispatched()).toBe(1);
  }, 30_000);

  it('is confirmed by the ledger when the helper recorded the acknowledgement before the answer was lost', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '😂');
    const helper = p.helper({ WACLI_STUB_REACT: 'lost-after-ack' });
    const { result } = await run(p, 'react', row.id, { WACLI_STUB_REACT: 'lost-after-ack' }, helper);
    expect(result).toEqual({ outcome: 'confirmed', ingested: true });
    expect(helper.calls).toEqual({ execute: 1, status: 1 });
    expect(p.ownReactions(p.records.direct)).toEqual(['😂']);
  }, 30_000);

  it('keeps an acknowledgement whose own row the helper could not store not confirmed', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const { result, calls } = await run(p, 'react', row.id, { WACLI_STUB_REACT: 'unstored' });
    expect(result).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(calls).toEqual({ execute: 1, status: 0 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  }, 30_000);
});

describe('the next completed check', () => {
  it('confirms a not-confirmed request when the folded own reaction equals the request', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    await run(p, 'react', row.id, { WACLI_STUB_REACT: 'lost' });
    // A later sync brings the user's own reaction into the helper store.
    p.storeOwnReaction(FIXTURE_JIDS.ana, 'ana-1', '👍');
    const { result, calls } = await run(p, 'settle', row.id);
    expect(result).toEqual({ outcome: 'confirmed', ingested: true });
    expect(calls).toEqual({ execute: 0, status: 0 });
    expect(reactionRequest(p.db, row.id)).toBeNull();
    expect(p.ownReactions(p.records.direct)).toEqual(['👍']);
  }, 30_000);

  it('fails a not-confirmed request with not-confirmed when the folded own reaction differs', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    await run(p, 'react', row.id, { WACLI_STUB_REACT: 'lost' });
    const { result } = await run(p, 'settle', row.id);
    expect(result).toEqual({ outcome: 'failed', reason: 'not-confirmed', ingested: true });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'failed', reason: 'not-confirmed' });
    expect(p.ownReactions(p.records.direct)).toEqual([]);
    expect(p.dispatched()).toBe(1);
  }, 30_000);
});

describe('a relaunch', () => {
  it('reads the ledger for a dispatching row and never runs a second execute', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    // The previous launch claimed the row and quit before the helper ran.
    p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(row.id);
    const { result, calls } = await run(p, 'status', row.id);
    expect(result).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(calls).toEqual({ execute: 0, status: 1 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
    expect(p.dispatched()).toBe(0);
  }, 30_000);
});

// Fix round 1 (group 6 review, Important 1): a claimed row of an earlier launch is never left pending.
describe('a relaunch after the account changed', () => {
  it('settles a dispatching row unconfirmed when the store was paired again (new store epoch), with no helper call', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(row.id);
    p.db.prepare("UPDATE whatsapp_stores SET store_epoch='reaction-epoch-2' WHERE account_id=?").run(p.accountId);
    const { result, calls } = await run(p, 'status', row.id);
    expect(result).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(calls).toEqual({ execute: 0, status: 0 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  }, 30_000);

  it('settles a dispatching row unconfirmed after a generation change, with no helper call', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    p.db
      .prepare("UPDATE message_reaction_requests SET state='dispatching',generation=generation-1 WHERE id=?")
      .run(row.id);
    const { result, calls } = await run(p, 'status', row.id);
    expect(result).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(calls).toEqual({ execute: 0, status: 0 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  }, 30_000);
});

// Fix round 1, ruling 3: a failure that leaves no row in the helper's ledger was never sent.
describe('a write that never reached the helper ledger', () => {
  it('settles failed: not-dispatched when the client refuses before any process', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const helper = p.helper();
    const refusing = {
      executeOperation: async () => {
        helper.calls.execute++;
        throw new WacliError('whatsapp-command-refused');
      },
      operationStatus: helper.client.operationStatus,
    };
    const result = await runWhatsappReactionWorker(p.db, { action: 'react', requestId: row.id }, p.context(), {
      signal: signal(),
      supported: true,
      client: refusing,
    });
    expect(result).toEqual({ outcome: 'failed', reason: 'not-dispatched', ingested: false });
    expect(helper.calls).toEqual({ execute: 1, status: 0 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
  }, 30_000);

  it('settles failed: not-dispatched when the work is cut before the helper starts', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const helper = p.helper();
    const cut = new AbortController();
    cut.abort();
    const result = await runWhatsappReactionWorker(p.db, { action: 'react', requestId: row.id }, p.context(), {
      supported: true,
      signal: cut.signal,
      client: helper.client,
    });
    expect(result).toEqual({ outcome: 'failed', reason: 'not-dispatched', ingested: false });
    expect(helper.calls).toEqual({ execute: 1, status: 0 });
    expect(p.dispatched()).toBe(0);
  }, 30_000);

  it('keeps a failure after the helper recorded the operation not confirmed', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    const { result, calls } = await run(p, 'react', row.id, { WACLI_STUB_REACT: 'lost' });
    expect(result).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(calls).toEqual({ execute: 1, status: 1 });
  }, 30_000);
});

// Fix round 1 (Important 2), a guard: the read-back's own source operation keeps a yielded check's progress. The
// walk checkpoint is stored for its stream (source_checkpoints), and the next check resumes from it.
describe('a reaction read-back beside a yielded check', () => {
  it("keeps the yielded walk's checkpoint for the next check", async () => {
    p = await reactionProfile();
    const generation = getSourceConnection(p.db, p.accountId).generation;
    const walk = beginSourceOperation(p.db, p.accountId, WHATSAPP_SOURCE_STREAM);
    const checkpoint = {
      version: 1,
      epoch: 'reaction-epoch-1',
      days: 365,
      lower: 1,
      phase: 'walk',
      afterRowid: 600,
      walkCompletedAt: null,
    };
    new SourceIngestion(p.db, { whatsapp: whatsappRepository }, { limits: { records: 10, bytes: 1 << 20 } }).accept(
      {
        contractVersion: 1,
        source: 'whatsapp',
        accountId: p.accountId,
        streamId: WHATSAPP_SOURCE_STREAM,
        ingestionOperationId: walk.ingestion_operation_id!,
        generation,
        batchId: randomUUID(),
        sequence: 0,
        checkpoint,
        type: 'batch',
        terminal: false,
        mutations: [],
      },
      'available',
    );
    expect(sourceCheckpoint(p.db, p.accountId, WHATSAPP_SOURCE_STREAM)).toEqual(checkpoint);
    expect((await run(p, 'react', p.accept(p.records.direct, '👍').id)).result.outcome).toBe('confirmed');
    // The next check begins its own operation for the walk stream (runSourceStream) and reads the same checkpoint.
    beginSourceOperation(p.db, p.accountId, WHATSAPP_SOURCE_STREAM);
    expect(sourceCheckpoint(p.db, p.accountId, WHATSAPP_SOURCE_STREAM)).toEqual(checkpoint);
  }, 30_000);
});
