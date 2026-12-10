/**
 * The WhatsApp reaction writer in main (add-emoji-reactions-and-picker D4, task 6.6), registered for the request
 * handler of task 4.4 and run with the real account lane and worker over a fake WhatsApp Web page: one unresolved
 * request for each message, the wait behind a check, the settle by a completed check, and launch recovery.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { reactionRequest } from '../../../db/reactions/reactionRequests';
import { setSourceEnabled } from '../../../db/source/sourceAccounts';
import { createMessageReactionsIpc } from '../../ipc/messageReactions';
import { createReactionWriterRegistry, withReactionAvailability } from '../../reactions/reactionWriters';
import { reactionProfile, type PageWrite, type ReactionProfile } from '../../workers/testing/whatsappReaction';
import { whatsappReactionLane } from '../../workers/whatsappReactionWorker';
import { runWhatsappWork } from '../../workers/whatsappWork';
import type { WhatsappReactionResult, WhatsappReactionWork } from '../../workers/backfill-protocol';
import { createWhatsappReacting } from './reacting';
import { ANA_JID } from '../../workers/testing/whatsappReaction';

let p: ReactionProfile | null = null;
afterEach(() => {
  p?.close();
  p = null;
});

/** The writer with BackfillClient.whatsappReact's lane around the worker, in process. */
function writer(
  profile: ReactionProfile,
  o: { write?: PageWrite; execute?: () => Promise<WhatsappReactionResult> } = {},
) {
  const page = profile.page(o.write ? { write: o.write } : {});
  const works: WhatsappReactionWork[] = [];
  const announce = vi.fn(),
    published = vi.fn();
  const reacting = createWhatsappReacting({
    db: () => profile.db,
    context: () => profile.context(),
    execute: (work, context, signal) => {
      works.push(work);
      if (o.execute) return o.execute();
      return runWhatsappWork(context.accountId, whatsappReactionLane(work.action), signal, () =>
        page.run(work.action, work.requestId),
      );
    },
    announce,
    published,
  });
  return { reacting, calls: page.calls, works, announce, published };
}

it('is the handler writer: one unresolved request for each message, a double click is the same request', async () => {
  p = await reactionProfile();
  let release!: (result: WhatsappReactionResult) => void;
  const held = new Promise<WhatsappReactionResult>((r) => (release = r));
  const w = writer(p, { execute: () => held });
  const registry = createReactionWriterRegistry({ announce: () => undefined });
  registry.register(w.reacting.writer);
  const ipc = createMessageReactionsIpc({ db: () => p!.db, writers: registry });
  const act = (requestId: string, char: string) =>
    ipc.messageReactionAction({} as never, {
      requestId,
      recordId: p!.records.direct,
      emoji: { char },
      action: 'add',
    });
  expect(await act(randomUUID(), '👍')).toEqual({ ok: true });
  expect(await act(randomUUID(), '👍')).toEqual({ ok: true });
  expect(await act(randomUUID(), '😂')).toEqual({ ok: false, reason: 'request-pending' });
  // Another message is not blocked.
  expect(
    await ipc.messageReactionAction({} as never, {
      requestId: randomUUID(),
      recordId: p.records.old,
      emoji: { char: '😂' },
      action: 'add',
    }),
  ).toEqual({ ok: true });
  release({ outcome: 'unchanged', ingested: false });
  await w.reacting.quiesce();
  expect(w.works.filter((work) => work.action === 'react')).toHaveLength(2);
});

it('dispatches a request made while acquisition holds the lane after it, and exactly one time', async () => {
  p = await reactionProfile();
  const w = writer(p);
  let release!: () => void;
  const acquisition = runWhatsappWork(
    p.accountId,
    'acquisition',
    new AbortController().signal,
    () => new Promise<void>((r) => (release = r)),
  );
  const row = p.accept(p.records.direct, '👍');
  w.reacting.writer.dispatch(row);
  await new Promise((r) => setTimeout(r, 200));
  expect(w.calls.execute).toBe(0);
  expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'accepted' });
  release();
  await acquisition;
  await w.reacting.quiesce();
  expect(w.calls).toMatchObject({ execute: 1, status: 0 });
  expect(p.dispatched()).toBe(1);
  expect(reactionRequest(p.db, row.id)).toBeNull();
  expect(p.ownReactions(p.records.direct)).toEqual(['👍']);
  expect(w.published).toHaveBeenCalledWith(p.accountId);
  expect(w.announce).toHaveBeenCalledWith(p.records.direct);
}, 30_000);

it('settles a lost response by the next completed check, with no second write', async () => {
  p = await reactionProfile();
  const w = writer(p, { write: 'lost' });
  const row = p.accept(p.records.direct, '👍');
  w.reacting.writer.dispatch(row);
  await w.reacting.quiesce();
  expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  expect(w.calls).toMatchObject({ execute: 1, status: 1 });
  // WhatsApp shows another own reaction by the next completed check.
  p.showOwnReaction(ANA_JID, 'ana-1', '😂');
  w.reacting.afterCheck(p.accountId);
  await w.reacting.quiesce();
  expect(reactionRequest(p.db, row.id)).toMatchObject({ state: 'failed', reason: 'not-confirmed' });
  expect(w.calls).toMatchObject({ execute: 1, status: 1 });
  expect(p.dispatched()).toBe(1);
}, 30_000);

it('after a relaunch: a request never claimed is not sent, a dispatching one only reads the page', async () => {
  p = await reactionProfile();
  const accepted = p.accept(p.records.direct, '👍');
  const dispatching = p.accept(p.records.old, '😂');
  p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(dispatching.id);
  const w = writer(p);
  await w.reacting.recover(Date.now() + 1);
  await w.reacting.quiesce();
  expect(reactionRequest(p.db, accepted.id)).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
  expect(reactionRequest(p.db, dispatching.id)).toMatchObject({ state: 'unconfirmed' });
  expect(w.works).toEqual([{ action: 'status', requestId: dispatching.id }]);
  expect(w.calls).toMatchObject({ execute: 0, status: 1 });
  expect(p.dispatched()).toBe(0);
}, 30_000);

it('canReact reads the message and the account', async () => {
  p = await reactionProfile();
  const w = writer(p);
  expect(w.reacting.writer.canReact(p.db, p.records.direct)).toEqual({ ok: true });
  expect(w.reacting.writer.canReact(p.db, 'whatsapp:missing')).toEqual({ ok: false, reason: 'target-unavailable' });
  setSourceEnabled(p.db, p.accountId, false);
  expect(w.reacting.writer.canReact(p.db, p.records.direct)).toEqual({ ok: false, reason: 'account-unavailable' });
  // The live detail overlay shows the writer's answer.
  const registry = createReactionWriterRegistry({ announce: () => undefined });
  registry.register(w.reacting.writer);
  expect(withReactionAvailability(registry, p.db, { source: 'whatsapp', id: p.records.direct } as never)).toMatchObject(
    { canReact: { ok: false, reason: 'account-unavailable' } },
  );
}, 30_000);

// Fix round 1 (group 6 review, Important 1): with no sending context at launch (disabled, busy or link lost), a
// claimed row of an earlier launch settles unconfirmed in main, so the user can dismiss it and react again.
it('after a relaunch with no sending context, a dispatching row is not confirmed and no work runs', async () => {
  p = await reactionProfile();
  const dispatching = p.accept(p.records.direct, '👍');
  p.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(dispatching.id);
  const works: WhatsappReactionWork[] = [];
  const announce = vi.fn();
  const reacting = createWhatsappReacting({
    db: () => p!.db,
    context: () => null,
    execute: async (work) => {
      works.push(work);
      return { outcome: 'unchanged', ingested: false };
    },
    announce,
    published: () => undefined,
  });
  await reacting.recover(Date.now() + 1);
  await reacting.quiesce();
  expect(reactionRequest(p.db, dispatching.id)).toMatchObject({ state: 'unconfirmed' });
  expect(works).toEqual([]);
  expect(announce).toHaveBeenCalledWith(p.records.direct);
}, 30_000);
