/**
 * The WhatsApp reaction work in the backfill worker (add-emoji-reactions-and-picker D4, D5, task 6.6;
 * add-browser-session-sources task 9.5) against a fake WhatsApp Web page under the account's lease and a real profile
 * database of its own: dispatch one time, read the exact message back from the page, ingest it as source data and
 * settle the journal.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { reactionRequest } from '../../db/reactions/reactionRequests';
import { beginSourceOperation, getSourceConnection } from '../../db/source/sourceAccounts';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { whatsappRepository } from '../../db/whatsapp/whatsapp';
import { SourceIngestion } from '../../index/sourceIngestion';
import { WHATSAPP_WEB_STREAM } from '../../connectors/whatsapp/web-connector';
import { heldWhatsappPage } from '../../connectors/whatsapp/browser/client';
import { ANA_JID, reactionProfile, type ReactionProfile } from './testing/whatsappReaction';
import { whatsappReactionLane, whatsappReactionReason } from './whatsappReactionWorker';
import { BrowserLeaseDeniedError } from './browserLeaseClient';

let p: ReactionProfile | null = null;
afterEach(() => {
  p?.close();
  p = null;
});

describe('the reaction write', () => {
  it('sends once in the leased page and confirms the own reaction from the page read-back', async () => {
    p = await reactionProfile();
    const page = p.page();
    const row = p.accept(p.records.direct, '👍');
    expect(await page.run('react', row.id)).toEqual({ outcome: 'confirmed', ingested: true });
    expect(page.calls).toMatchObject({ execute: 1, status: 0 });
    expect(p.dispatched()).toBe(1);
    expect(reactionRequest(p.db, row.id)).toBeNull();
    expect(p.ownReactions(p.records.direct)).toEqual(['👍']);
  });

  it('leaves one own reaction after a replace, and none after a remove', async () => {
    p = await reactionProfile();
    const page = p.page();
    await page.run('react', p.accept(p.records.direct, '❤️').id);
    expect(p.ownReactions(p.records.direct)).toEqual(['❤️']);
    await page.run('react', p.accept(p.records.direct, '😂').id);
    expect(p.ownReactions(p.records.direct)).toEqual(['😂']);
    const remove = p.accept(p.records.direct, '😂', 'remove');
    expect(await page.run('react', remove.id)).toEqual({ outcome: 'confirmed', ingested: true });
    expect(p.ownReactions(p.records.direct)).toEqual([]);
    expect(p.dispatched()).toBe(3);
  });

  it('reads back the exact message outside every backfill window', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.old, '👍');
    expect(await p.page().run('react', row.id)).toEqual({ outcome: 'confirmed', ingested: true });
    expect(p.ownReactions(p.records.old)).toEqual(['👍']);
  });

  it("names the held sender of another person's group message", async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.group, '🎉');
    expect(await p.page().run('react', row.id)).toEqual({ outcome: 'confirmed', ingested: true });
    expect(p.ownReactions(p.records.group)).toEqual(['🎉']);
  });

  it('settles a refusal before dispatch as failed with its reason, and sends nothing more', async () => {
    p = await reactionProfile();
    const page = p.page({ write: 'refuse' });
    const row = p.accept(p.records.direct, '👍');
    expect(await page.run('react', row.id)).toEqual({
      outcome: 'failed',
      reason: 'target-unavailable',
      ingested: false,
    });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'failed', reason: 'target-unavailable' });
    expect(page.calls).toMatchObject({ execute: 1, status: 0 });
    expect(p.dispatched()).toBe(0);
    expect(whatsappReactionReason('pre-dispatch-failed')).toBe('not-dispatched');
  });

  it('sends only an accepted row of the same account generation, never a claimed or settled one', async () => {
    p = await reactionProfile();
    const page = p.page();
    const row = p.accept(p.records.direct, '👍');
    p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(row.id);
    expect(await page.run('react', row.id)).toEqual({ outcome: 'unchanged', ingested: false });
    const stale = p.accept(p.records.old, '👍');
    p.db.prepare('UPDATE message_reaction_requests SET generation=generation+7 WHERE id=?').run(stale.id);
    expect(await page.run('react', stale.id)).toEqual({ outcome: 'failed', reason: 'not-dispatched', ingested: false });
    expect(page.calls).toMatchObject({ execute: 0, status: 0 });
    expect(p.dispatched()).toBe(0);
  });

  it('runs a write in the outbound lane and the reads in the status lane', () => {
    expect(whatsappReactionLane('react')).toBe('outbound');
    expect(whatsappReactionLane('status')).toBe('status');
    expect(whatsappReactionLane('settle')).toBe('status');
  });

  it('a denied lease sends nothing and leaves the request accepted', async () => {
    p = await reactionProfile();
    const page = p.page({ deny: true });
    const row = p.accept(p.records.group, '🎉');
    await expect(page.run('react', row.id)).rejects.toBeInstanceOf(BrowserLeaseDeniedError);
    expect(page.calls.execute).toBe(0);
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'accepted' });
  });
});

describe('a lost response', () => {
  it('settles unconfirmed, reads the status one time and never sends again', async () => {
    p = await reactionProfile();
    const lost = p.page({ write: 'lost' });
    const row = p.accept(p.records.direct, '👍');
    expect(await lost.run('react', row.id)).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(lost.calls).toMatchObject({ execute: 1, status: 1 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
    // Any later work for the row is a read: a write never runs again.
    expect(await lost.run('react', row.id)).toEqual({ outcome: 'unchanged', ingested: false });
    await lost.run('status', row.id);
    expect(lost.calls).toMatchObject({ execute: 1, status: 2 });
    expect(p.dispatched()).toBe(1);
  });

  it('keeps an acknowledgement that the page did not show yet not confirmed', async () => {
    p = await reactionProfile();
    const page = p.page({ write: 'unstored' });
    const row = p.accept(p.records.direct, '👍');
    expect(await page.run('react', row.id)).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(page.calls).toMatchObject({ execute: 1, status: 0 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  });
});

describe('the next completed check', () => {
  it('confirms a not-confirmed request when the folded own reaction equals the request', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    await p.page({ write: 'lost' }).run('react', row.id);
    const settle = p.page();
    expect(await settle.run('settle', row.id)).toEqual({ outcome: 'confirmed', ingested: true });
    expect(settle.calls).toMatchObject({ execute: 0, status: 0, refresh: 1 });
    expect(reactionRequest(p.db, row.id)).toBeNull();
    expect(p.ownReactions(p.records.direct)).toEqual(['👍']);
  });

  it('fails a not-confirmed request with not-confirmed when the folded own reaction differs', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    await p.page({ write: 'lost' }).run('react', row.id);
    // WhatsApp shows another own reaction on the message now.
    p.showOwnReaction(ANA_JID, 'ana-1', '😂');
    expect(await p.page().run('settle', row.id)).toEqual({
      outcome: 'failed',
      reason: 'not-confirmed',
      ingested: true,
    });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'failed', reason: 'not-confirmed' });
    expect(p.ownReactions(p.records.direct)).toEqual(['😂']);
    expect(p.dispatched()).toBe(1);
  });
});

describe('a relaunch', () => {
  it('reads the status of a dispatching row and never sends a second time', async () => {
    p = await reactionProfile();
    const row = p.accept(p.records.direct, '👍');
    // The previous launch claimed the row and quit before the page was clicked.
    p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(row.id);
    const page = p.page();
    expect(await page.run('status', row.id)).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(page.calls).toMatchObject({ execute: 0, status: 1 });
    expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
    expect(p.dispatched()).toBe(0);
  });

  // Fix round 1 (group 6 review, Important 1): a claimed row of an earlier launch is never left pending.
  it('settles a dispatching row unconfirmed after a new binding or a generation change, with no page call', async () => {
    p = await reactionProfile();
    const rebound = p.accept(p.records.direct, '👍');
    p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(rebound.id);
    p.db.prepare("UPDATE whatsapp_stores SET epoch='reaction-epoch-2' WHERE account_id=?").run(p.accountId);
    const page = p.page();
    expect(await page.run('status', rebound.id)).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(reactionRequest(p.db, rebound.id)).toMatchObject({ state: 'unconfirmed' });
    const moved = p.accept(p.records.group, '🎉');
    p.db
      .prepare("UPDATE message_reaction_requests SET state='dispatching',generation=generation-1 WHERE id=?")
      .run(moved.id);
    expect(await page.run('status', moved.id)).toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(page.calls).toMatchObject({ execute: 0, status: 0 });
  });
});

// Fix round 1 (Important 2), a guard: the read-back's own source operation keeps a check's progress. The walk
// checkpoint is stored for its stream (source_checkpoints), and the next check resumes from it.
describe('a reaction beside an import read of its chat', () => {
  // Value: protects=a confirmed reaction stays stored after the next check page; fails_when=the import's held read of
  // the chat, made before the reaction, is imported again and replaces the message's reactions with the old ones;
  // why_new=e2e/whatsapp.spec.ts reactions stayed "pending" when a check page ran right after the write (task 17.7);
  // seam=heldWhatsappPage (the import's reads in this worker)
  it("drops the import's held read of the chat, so the next check page cannot store the old reactions", async () => {
    p = await reactionProfile();
    const generation = getSourceConnection(p.db, p.accountId).generation;
    const held = heldWhatsappPage(p.accountId, generation);
    held.chats.set(ANA_JID, {
      chat: { jid: ANA_JID, pageJid: ANA_JID, name: 'Ana Silva', mark: 'm', kind: 'dm', readAt: Date.now() },
      rows: new Map(),
      reactions: new Map(),
      deleted: new Map(),
      names: new Map(),
      start: false,
    });
    expect((await p.page().run('react', p.accept(p.records.direct, '👍').id)).outcome).toBe('confirmed');
    expect(heldWhatsappPage(p.accountId, generation).chats.has(ANA_JID)).toBe(false);
  });
});

describe('a reaction read-back beside an open check', () => {
  it("keeps the open walk's checkpoint for the next check", async () => {
    p = await reactionProfile();
    const generation = getSourceConnection(p.db, p.accountId).generation;
    const walk = beginSourceOperation(p.db, p.accountId, WHATSAPP_WEB_STREAM);
    const checkpoint = {
      version: 1,
      epoch: 'reaction-epoch-1',
      days: 365,
      lower: 1,
      phase: 'walk',
      chats: { [ANA_JID]: { mark: 'm', visited: 1 } },
      walkCompletedAt: null,
    };
    new SourceIngestion(p.db, { whatsapp: whatsappRepository }, { limits: { records: 10, bytes: 1 << 20 } }).accept(
      {
        contractVersion: 1,
        source: 'whatsapp',
        accountId: p.accountId,
        streamId: WHATSAPP_WEB_STREAM,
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
    expect((await p.page().run('react', p.accept(p.records.direct, '👍').id)).outcome).toBe('confirmed');
    // The next check begins its own operation for the walk stream (runSourceStream) and reads the same checkpoint.
    beginSourceOperation(p.db, p.accountId, WHATSAPP_WEB_STREAM);
    expect(sourceCheckpoint(p.db, p.accountId, WHATSAPP_WEB_STREAM)).toEqual(checkpoint);
  });
});
