/**
 * The Slack reaction writer in main (add-emoji-reactions-and-picker D1, D3, D5). The IPC handler accepts a request
 * in the journal and calls `dispatch(row)` one time. This writer:
 *
 * - checks the account and the message before the queue, as a send's `active()` and `validateTarget()` do: an
 *   archived conversation, one the user is not a member of, a paused or signed-out account, or a store without the
 *   reaction commands settles the request `failed` at once, with no helper call;
 * - hands the request to the backfill worker (`execute`), which waits for the account's Slack work queue, claims it,
 *   runs the helper one time, reads the message back, ingests it and settles the journal;
 * - settles a work that broke by what it left: a request never claimed was not sent (`not-dispatched`), a claimed
 *   one may have reached Slack (`unconfirmed`);
 * - announces the record after each change (`onMessageReactionsChanged`), and the account's changed source data;
 * - at launch, settles requests that were never claimed and reads the others again; after the account's next
 *   successful Slack work, reads its not-confirmed requests again, at most once in 5 minutes and 6 times in one
 *   launch for each request. Only reads repeat, never a write (D5).
 *
 * `canReact` runs for each live message of a reader page. It never throws, makes no helper call, and reads one row
 * for the message; the account's facts are cached for one second and a store with the reaction commands is
 * remembered.
 */
import type { Db } from '../../../db/index.js';
import { writeWithoutHolding } from '../../../db/writeRetry.js';
import {
  reactionRequest,
  settleReactionRequest,
  unresolvedReactionRequests,
  type ReactionRequestRow,
} from '../../../db/reactions/reactionRequests.js';
import {
  slackReactionAccountRefusal,
  slackReactionTarget,
  slackReactionTargetRefusal,
} from '../../../db/slack/slackReactions.js';
import { slackStoreHasReactions } from '../../../connectors/slack/slacrawl-client.js';
import type { ReactionAvailability, ReactionReason } from '../../../shared/web/messageReactions.js';
import type { ReactionWriter } from '../../reactions/reactionWriters.js';
import type { SlackReactionResult, SlackReactionWork } from '../../workers/backfill-protocol.js';
import { describeSyncError } from '../../sourceSyncErrors.js';

export interface SlackReactingDeps {
  db(): Db;
  now?(): number;
  /** The account's helper store directory, or null without an account. */
  storeDir(accountId: string): string | null;
  /** Whether a helper store has the reaction commands; tests count the calls. */
  storeHasReactions?(storeDir: string): boolean;
  /** Runs the work on the backfill worker; null when the account has no session to run with. */
  execute(work: SlackReactionWork, accountId: string, signal: AbortSignal): Promise<SlackReactionResult | null>;
  /** `onMessageReactionsChanged` for the record (the registry's shared channel). */
  announce(recordId: string): void;
  /** The account's source data changed: the read-back stored the message again. */
  published(accountId: string): void;
}

/** How long `canReact` keeps an account's facts: one reader page at most. */
const ACCOUNT_FACTS_MS = 1_000;
/** How long a store without the reaction commands is believed: the next helper run upgrades it. */
const STORE_RETRY_MS = 30_000;
/** A not-confirmed request reads Slack again at most once in this time... */
const STATUS_READ_GAP_MS = 5 * 60_000;
/** ...and at most this many times in one launch. After that it stays not confirmed until the user dismisses it. */
const STATUS_READS_PER_LAUNCH = 6;

export function createSlackReacting(deps: SlackReactingDeps) {
  const now = (): number => deps.now?.() ?? Date.now();
  const storeHasReactions = deps.storeHasReactions ?? slackStoreHasReactions;
  const runs = new Map<string, { accountId: string; abort: AbortController; promise: Promise<void> }>();
  const facts = new Map<string, { at: number; refusal: ReactionReason | null }>();
  /** By store directory: true for good, or when a store without the commands was last seen. */
  const stores = new Map<string, true | number>();
  /** By request ID: the status reads that this launch started (memory only, so a relaunch reads again). */
  const statusReads = new Map<string, { count: number; at: number }>();

  /** Start a status read of a not-confirmed request when its bound allows one. */
  function readStatus(row: ReactionRequestRow): void {
    if (runs.has(row.id)) return;
    const reads = statusReads.get(row.id);
    if (reads && (reads.count >= STATUS_READS_PER_LAUNCH || now() - reads.at < STATUS_READ_GAP_MS)) return;
    statusReads.set(row.id, { count: (reads?.count ?? 0) + 1, at: now() });
    void start(row, 'status');
  }

  function storeReady(accountId: string): boolean {
    const dir = deps.storeDir(accountId);
    if (!dir) return false;
    const known = stores.get(dir);
    if (known === true) return true;
    if (known !== undefined && now() - known < STORE_RETRY_MS) return false;
    const ready = storeHasReactions(dir);
    stores.set(dir, ready ? true : now());
    return ready;
  }

  /** Why the account takes no reaction now: its own checks, then the helper store. */
  function accountRefusal(db: Db, accountId: string): ReactionReason | null {
    return (
      slackReactionAccountRefusal(db, accountId, now()) ?? (storeReady(accountId) ? null : 'reactions-unsupported')
    );
  }

  function canReact(db: Db, recordId: string): ReactionAvailability {
    try {
      const target = slackReactionTarget(db, recordId);
      if (!target) return { ok: false, reason: 'target-unavailable' };
      let account = facts.get(target.accountId);
      if (!account || now() - account.at >= ACCOUNT_FACTS_MS) {
        account = { at: now(), refusal: accountRefusal(db, target.accountId) };
        facts.set(target.accountId, account);
      }
      const reason = account.refusal ?? slackReactionTargetRefusal(target);
      return reason ? { ok: false, reason } : { ok: true };
    } catch {
      return { ok: false, reason: 'helper-unavailable' };
    }
  }

  async function settle(id: string, outcome: Parameters<typeof settleReactionRequest>[2]): Promise<void> {
    const db = deps.db();
    await writeWithoutHolding(db, () => settleReactionRequest(db, id, outcome, now()));
  }

  function start(row: ReactionRequestRow, action: SlackReactionWork['action']): Promise<void> {
    const running = runs.get(row.id);
    if (running) return running.promise;
    const abort = new AbortController();
    const promise = Promise.resolve().then(async () => {
      try {
        if (action === 'react') {
          const db = deps.db();
          const refusal =
            accountRefusal(db, row.account_id) ?? slackReactionTargetRefusal(slackReactionTarget(db, row.record_id));
          if (refusal) {
            await settle(row.id, { failed: refusal });
            return;
          }
        }
        const result = await deps.execute({ action, requestId: row.id }, row.account_id, abort.signal);
        if (result === null) {
          if (action === 'react') await settle(row.id, { failed: 'account-unavailable' });
          return;
        }
        if (result.ingested) deps.published(row.account_id);
        // A reaction that went through is a successful Slack work turn: its account's open reads may run now.
        if (action === 'react' && result.outcome === 'confirmed') queueMicrotask(() => afterWork(row.account_id));
      } catch (error) {
        console.warn('[slack] reaction work failed:', describeSyncError(error));
        try {
          const current = reactionRequest(deps.db(), row.id);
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
    source: 'slack',
    dispatch: (row) => {
      void start(row, 'react');
    },
    canReact,
  };

  /**
   * Launch recovery, for requests made before this launch (`cutoff`). A request never claimed was never sent: it
   * settles `failed: 'not-dispatched'` at once. A claimed or not-confirmed one may have reached Slack: it only reads
   * Slack again. The reads are started, not awaited, so scheduling does not wait on the network.
   */
  async function recover(cutoff: number): Promise<void> {
    for (const row of unresolvedReactionRequests(deps.db(), 'slack')) {
      if (row.created_at >= cutoff || runs.has(row.id)) continue;
      if (row.state === 'accepted') {
        await settle(row.id, { failed: 'not-dispatched' });
        deps.announce(row.record_id);
        continue;
      }
      // A claimed request of an earlier launch may have reached Slack: not confirmed, in main and with no helper
      // call, so the user can dismiss it even when its read cannot run (no session, a changed generation).
      if (row.state === 'dispatching') {
        await settle(row.id, 'unconfirmed');
        deps.announce(row.record_id);
      }
      readStatus({ ...row, state: 'unconfirmed' });
    }
  }
  /**
   * After the account's successful Slack work: its not-confirmed requests read Slack again, one time each, at most
   * once in 5 minutes and 6 times in one launch for each request.
   */
  function afterWork(accountId: string): void {
    try {
      for (const row of unresolvedReactionRequests(deps.db(), 'slack', accountId))
        if (row.state === 'unconfirmed') readStatus(row);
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

  return { writer, recover, afterWork, quiesce, stop };
}
