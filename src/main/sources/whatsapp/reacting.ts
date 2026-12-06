/**
 * The WhatsApp reaction writer in main (add-emoji-reactions-and-picker D1, D4, D5). The IPC handler accepts a request
 * in the journal, with one unresolved request for each message (`onePerRecord`), and calls `dispatch(row)` one time.
 * This writer:
 *
 * - checks the platform's helper, the account and the message before the queue: a Windows helper without the
 *   reaction kind, a disabled, busy or link-lost account, or a message Brief does not hold live settles the request
 *   `failed` at once, with no helper call;
 * - hands the request to the backfill worker (`execute`). BackfillClient runs it in the account's `outbound` lane, so
 *   it waits for a running check; the worker claims it there, runs the helper one time, reads the message back from
 *   the helper store, ingests it and settles the journal;
 * - settles a work that broke by what it left: a request never claimed was not sent (`not-dispatched`), a claimed
 *   one may have reached WhatsApp (`unconfirmed`);
 * - announces the record after each change (`onMessageReactionsChanged`), and the account's changed source data;
 * - at launch, settles requests that were never claimed and reads the helper ledger again for the others; after the
 *   account's next completed check, settles its not-confirmed requests by the user's own folded reaction. Only reads
 *   repeat, never a write (D5).
 *
 * `canReact` runs for each live message of a reader page. It never throws, makes no helper call, and runs one indexed
 * read for the message, which joins the account's connection and store facts.
 */
import type { Db } from '../../../db/index.js';
import { writeWithoutHolding } from '../../../db/writeRetry.js';
import {
  reactionRequest,
  settleReactionRequest,
  unresolvedReactionRequests,
  type ReactionRequestRow,
} from '../../../db/reactions/reactionRequests.js';
import { prepareWhatsappReaction } from '../../../db/whatsapp/whatsappReplyTarget.js';
import { wacliSupportsReactions } from '../../../connectors/whatsapp/wacli-client.js';
import type { ReactionAvailability, ReactionReason } from '../../../shared/web/messageReactions.js';
import type { ReactionWriter } from '../../reactions/reactionWriters.js';
import type {
  WhatsappReactionContext,
  WhatsappReactionResult,
  WhatsappReactionWork,
} from '../../workers/backfill-protocol.js';
import { describeSyncError } from '../../sourceSyncErrors.js';

export interface WhatsappReactingDeps {
  db(): Db | null | undefined;
  now?(): number;
  /** The account's active sending binding (enabled, idle, linked) with the phone region, or null. */
  context(accountId: string): WhatsappReactionContext | null;
  /** Runs the work on the backfill worker, in the account's WhatsApp lane. */
  execute(
    work: WhatsappReactionWork,
    context: WhatsappReactionContext,
    signal: AbortSignal,
  ): Promise<WhatsappReactionResult>;
  /** `onMessageReactionsChanged` for the record (the registry's shared channel). */
  announce(recordId: string): void;
  /** The account's source data changed: the read-back stored the message again. */
  published(accountId: string): void;
  /** Whether the helper pinned for this platform has the reaction kind (Windows: no). */
  supported?(): boolean;
}

export function createWhatsappReacting(deps: WhatsappReactingDeps) {
  const now = (): number => deps.now?.() ?? Date.now();
  const supported = (): boolean => deps.supported?.() ?? wacliSupportsReactions();
  const runs = new Map<string, { accountId: string; abort: AbortController; promise: Promise<void> }>();

  function canReact(db: Db, recordId: string): ReactionAvailability {
    try {
      if (!supported()) return { ok: false, reason: 'reactions-unsupported' };
      const target = prepareWhatsappReaction(db, recordId);
      return 'refused' in target ? { ok: false, reason: target.refused } : { ok: true };
    } catch {
      return { ok: false, reason: 'helper-unavailable' };
    }
  }

  async function settle(id: string, outcome: Parameters<typeof settleReactionRequest>[2]): Promise<void> {
    const db = deps.db();
    if (!db) return;
    await writeWithoutHolding(db, () => settleReactionRequest(db, id, outcome, now()));
  }

  /** Why main does not hand a new request to the worker, or null. */
  function refusal(db: Db, row: ReactionRequestRow): ReactionReason | null {
    if (!supported()) return 'reactions-unsupported';
    const target = prepareWhatsappReaction(db, row.record_id);
    if ('refused' in target) return target.refused;
    return target.accountId === row.account_id ? null : 'target-unavailable';
  }

  function start(row: ReactionRequestRow, action: WhatsappReactionWork['action']): Promise<void> {
    const running = runs.get(row.id);
    if (running) return running.promise;
    const abort = new AbortController();
    const promise = Promise.resolve().then(async () => {
      try {
        const db = deps.db();
        if (!db) return;
        if (action === 'react') {
          const reason = refusal(db, row);
          if (reason) {
            await settle(row.id, { failed: reason });
            return;
          }
        }
        const context = deps.context(row.account_id);
        if (!context) {
          if (action === 'react') await settle(row.id, { failed: 'account-unavailable' });
          // A read cannot run now (disabled, busy or link lost): a claimed row is not confirmed, so the user can
          // dismiss it. A local journal write; it sends nothing.
          else if (reactionRequest(db, row.id)?.state === 'dispatching') await settle(row.id, 'unconfirmed');
          return;
        }
        const result = await deps.execute({ action, requestId: row.id }, context, abort.signal);
        if (result.ingested) deps.published(row.account_id);
      } catch (error) {
        console.warn('[whatsapp] reaction work failed:', describeSyncError(error));
        try {
          const db = deps.db();
          const current = db ? reactionRequest(db, row.id) : null;
          if (current?.state === 'accepted' && action === 'react') await settle(row.id, { failed: 'not-dispatched' });
          else if (current?.state === 'dispatching') await settle(row.id, 'unconfirmed');
        } catch {
          /* A removed account's cleanup owns its journal. */
        }
      } finally {
        runs.delete(row.id);
        try {
          deps.announce(row.record_id);
        } catch {
          /* No window to tell. */
        }
      }
    });
    runs.set(row.id, { accountId: row.account_id, abort, promise });
    return promise;
  }

  const writer: ReactionWriter = {
    source: 'whatsapp',
    dispatch: (row) => {
      void start(row, 'react');
    },
    canReact,
  };

  /**
   * Launch recovery, for requests made before this launch (`cutoff`). A request never claimed was never sent: it
   * settles `failed: 'not-dispatched'` at once. A claimed one settles `unconfirmed` at once. A claimed or not-confirmed
   * one may have reached WhatsApp: it only reads the helper's offline ledger again. The reads are started, not awaited,
   * so scheduling does not wait on them.
   */
  async function recover(cutoff: number): Promise<void> {
    const db = deps.db();
    if (!db) return;
    for (const row of unresolvedReactionRequests(db, 'whatsapp')) {
      if (row.created_at >= cutoff || runs.has(row.id)) continue;
      if (row.state === 'accepted') {
        await settle(row.id, { failed: 'not-dispatched' });
        deps.announce(row.record_id);
        continue;
      }
      // A claimed request of an earlier launch may have reached WhatsApp: not confirmed, in main and with no helper
      // call, so the user can dismiss it even when its read cannot run (no context, a changed store or generation).
      if (row.state === 'dispatching') {
        await settle(row.id, 'unconfirmed');
        deps.announce(row.record_id);
      }
      void start({ ...row, state: 'unconfirmed' }, 'status');
    }
  }
  /** After the account's completed check: its not-confirmed requests are settled by the store, one time each. */
  function afterCheck(accountId: string): void {
    try {
      const db = deps.db();
      if (!db) return;
      for (const row of unresolvedReactionRequests(db, 'whatsapp', accountId))
        if (row.state === 'unconfirmed' && !runs.has(row.id)) void start(row, 'settle');
    } catch {
      /* The profile closed: the next launch's recovery reads them. */
    }
  }

  async function quiesce(accountId?: string): Promise<void> {
    for (;;) {
      const held = [...runs.values()].filter((run) => accountId === undefined || run.accountId === accountId);
      if (!held.length) return;
      await Promise.allSettled(held.map((run) => run.promise));
    }
  }
  /** Stop: end the account's (or every) running reaction work and wait for it. */
  async function stop(accountId?: string): Promise<void> {
    for (const run of runs.values()) if (accountId === undefined || run.accountId === accountId) run.abort.abort();
    await quiesce(accountId);
  }

  return { writer, recover, afterCheck, quiesce, stop };
}
