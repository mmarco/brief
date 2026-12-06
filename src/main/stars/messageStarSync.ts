/**
 * Main's provider dispatch of exact-message stars (complete-uat-ws03-chat-threads-stars D5). A star choice is already
 * committed (`setMessageStar`, `retryMessageStar`) when it reaches here as `saving`; this sends it to its source's
 * writer and records the result, every write through writeWithoutHolding so the window's thread never waits on the
 * backfill worker's lock.
 *
 * - One write in flight per record; the newest choice wins: a write that finishes after a newer choice sends exactly
 *   one more (finishStarDispatch reports it).
 * - At most ACCOUNT_WRITE_LIMIT writes in flight per account: a conversation's Remove star can commit many `saving`
 *   rows at once (unify-inbox-stars D4). The other writes wait for a slot, then send.
 * - The grant is checked again before every dispatch; a missing writer or grant never sends.
 * - An account that starts deletion aborts its writes, which end `not-synced`/`removing` with no success claimed.
 * - A failure keeps the choice `not-synced` with its fixed code. Nothing here retries, schedules or runs at boot: only
 *   the user's Star, Unstar or Retry enqueues (boot only repairs, `repairInterruptedStars`).
 * - A run whose own db write throws records its end `not-synced` a bounded number of times (`recover`): `interrupted`
 *   while the provider outcome is unknown to Brief, else the provider's code. It never sends the write again.
 *
 * PR3 registers no writer (every source is Only in Brief, STAR_CAPABILITY); Gmail (PR4) and Outlook (PR5) add theirs.
 */
import type { Db } from '../../db/index';
import { writeWithoutHolding } from '../../db/writeRetry';
import { getSourceConnection, phaseHidden } from '../../db/source/sourceAccounts';
import {
  beginStarDispatch,
  failStarDispatch,
  finishStarDispatch,
  savingStarAccount,
  type StarTarget,
} from '../../db/stars/messageStars';
import type { SourceKind } from '../../source/contract';
import type { StarFailure } from '../../shared/web/messageStars';

export type { StarTarget } from '../../db/stars/messageStars';

/** A provider's exact star write: sets the message's native star to `starred`, or says why not (a fixed code). */
export interface StarWriter {
  write(
    target: StarTarget,
    starred: boolean,
    signal: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; failure: StarFailure }>;
}

export interface MessageStarSyncDeps {
  /** The open database, or undefined before boot and after quit. */
  db: () => Db | undefined;
  /** Each native source's writer; a source without one never dispatches. */
  writers: Partial<Record<SourceKind, StarWriter>>;
  /** Whether the account currently allows star sync for its source (checked before every dispatch). */
  granted: (accountId: string, source: SourceKind) => boolean;
  /** A committed star change (the Inbox `stars` event), so the window re-reads the states. */
  announce: (accountIds: string[]) => void;
  now?: () => number;
  /** The waits before each attempt to record a run that ended on a db error (RECOVERY_DELAYS_MS unless a test injects). */
  recoveryDelaysMs?: readonly number[];
}

/** The most provider star writes one account has in flight at once; the others wait for a slot. */
export const ACCOUNT_WRITE_LIMIT = 4;

/**
 * A run whose own db write threw (writeWithoutHolding gave up after its busy budget, or an I/O error) records its end
 * best-effort after these waits, so a star never stays Saving… with no Retry. Bounded: past them the row stays
 * `saving` until the next launch's repair (`repairInterruptedStars`).
 */
const RECOVERY_DELAYS_MS: readonly number[] = [250, 2_000, 10_000];

/** Where a run stands when its db write throws: what it records, and for which account. */
interface RunProgress {
  accountId: string | null;
  revision: number;
  /**
   * The failure to record: `interrupted` while the provider outcome is unknown to Brief (before dispatch, or after a
   * dispatch whose result could not be recorded); a provider's own failure code once the writer returned one.
   */
  failure: StarFailure;
}

export class MessageStarSync {
  private readonly running = new Map<string, Promise<void>>();
  private readonly inFlight = new Map<string, { accountId: string; controller: AbortController }>();
  /** Each account's writes in flight and the writes waiting for a slot (ACCOUNT_WRITE_LIMIT). */
  private readonly slots = new Map<string, { active: number; waiting: Array<() => void> }>();
  private readonly now: () => number;
  private readonly recoveryDelaysMs: readonly number[];

  constructor(private readonly deps: MessageStarSyncDeps) {
    this.now = deps.now ?? Date.now;
    this.recoveryDelaysMs = deps.recoveryDelaysMs ?? RECOVERY_DELAYS_MS;
  }

  /** Whether the account allows star sync for the source (the IPC domain asks before committing a choice). */
  granted(accountId: string, source: SourceKind): boolean {
    return this.deps.granted(accountId, source);
  }

  /**
   * Send the record's committed `saving` choice. A record whose write is in flight is not sent twice: that runner reads
   * the newest choice when its write finishes and sends one more when it changed.
   */
  enqueue(recordId: string): void {
    if (this.running.has(recordId)) return;
    const progress: RunProgress = { accountId: null, revision: 0, failure: 'interrupted' };
    const run = this.run(recordId, progress)
      .catch(async (error: unknown) => {
        // A code only: the error of a db write or a writer never carries message text here.
        console.warn('[stars] dispatch failed:', error instanceof Error ? error.name : 'unknown');
        await this.recover(recordId, progress);
      })
      .finally(() => this.running.delete(recordId));
    this.running.set(recordId, run);
  }

  /** The account starts deletion: its writes in flight are aborted and end `not-synced`/`removing`. */
  abortAccount(accountId: string): void {
    for (const flight of this.inFlight.values()) if (flight.accountId === accountId) flight.controller.abort();
  }

  /** Settles once no write is in flight (tests and quit). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()]);
  }

  private async run(recordId: string, progress: RunProgress): Promise<void> {
    for (;;) {
      const db = this.deps.db();
      if (!db) return;
      progress.failure = 'interrupted';
      // The account of the `saving` row, read only: the write waits for one of the account's slots BEFORE its choice is
      // read and stamped as sent, so a choice changed during the wait goes out once, with its newest value.
      const accountId = savingStarAccount(db, recordId);
      if (!accountId) {
        this.deps.announce([]);
        return;
      }
      progress.accountId = accountId;
      // Registered before the wait, so an account that starts deletion meanwhile aborts a waiting write too.
      const controller = new AbortController();
      this.inFlight.set(recordId, { accountId, controller });
      await this.acquire(accountId);
      let target: Awaited<ReturnType<typeof beginStarDispatch>>;
      let result: { ok: true } | { ok: false; failure: StarFailure };
      try {
        target = await writeWithoutHolding(db, () => beginStarDispatch(db, recordId, this.now()));
        if (!target) {
          // beginStarDispatch may have ended the row (gone, removing, retained): the window re-reads it.
          this.deps.announce([]);
          return;
        }
        progress.revision = target.revision;
        const writer = this.deps.writers[target.source];
        // The grant is asked after the wait for a slot, right before the write.
        if (!writer) result = { ok: false, failure: 'refused' };
        else if (controller.signal.aborted) result = { ok: false, failure: 'removing' };
        else if (!this.deps.granted(target.accountId, target.source)) result = { ok: false, failure: 'consent' };
        else
          try {
            result = await writer.write(target, target.starred, controller.signal);
          } catch {
            result = { ok: false, failure: controller.signal.aborted ? 'removing' : 'network' };
          }
      } finally {
        this.inFlight.delete(recordId);
        this.release(accountId);
      }
      if (controller.signal.aborted) result = { ok: false, failure: 'removing' };
      if (!result.ok) {
        progress.failure = result.failure;
        await this.fail(db, target, result.failure);
        return;
      }
      // Confirmed by the provider but not yet recorded: a write that throws now leaves the outcome unknown to Brief.
      progress.failure = 'interrupted';
      const again = await writeWithoutHolding(db, () => {
        // An account that started deletion meanwhile gets no success claim.
        if (phaseHidden(getSourceConnection(db, target.accountId).phase)) {
          failStarDispatch(db, recordId, target.revision, 'removing', this.now());
          return false;
        }
        return finishStarDispatch(db, recordId, target.revision, this.now());
      });
      this.deps.announce([target.accountId]);
      if (!again) return;
    }
  }

  /**
   * A run ended on a db error: end its `saving` row `not-synced` with the failure it reached, after each bounded wait,
   * until one write commits. It never calls a writer: the provider write is not sent again (only Retry sends).
   */
  private async recover(recordId: string, progress: RunProgress): Promise<void> {
    for (const delay of this.recoveryDelaysMs) {
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      const db = this.deps.db();
      if (!db) return; // quit: the next launch's repair ends it
      try {
        await writeWithoutHolding(db, () =>
          failStarDispatch(db, recordId, progress.revision, progress.failure, this.now()),
        );
        this.deps.announce(progress.accountId ? [progress.accountId] : []);
        return;
      } catch (error) {
        console.warn('[stars] recording a failed dispatch failed:', error instanceof Error ? error.name : 'unknown');
      }
    }
  }

  /** Wait for one of the account's ACCOUNT_WRITE_LIMIT write slots. */
  private async acquire(accountId: string): Promise<void> {
    const slot = this.slots.get(accountId) ?? { active: 0, waiting: [] };
    this.slots.set(accountId, slot);
    if (slot.active < ACCOUNT_WRITE_LIMIT) {
      slot.active++;
      return;
    }
    // A released slot passes to the oldest waiting write without becoming free in between.
    await new Promise<void>((resolve) => slot.waiting.push(resolve));
  }

  private release(accountId: string): void {
    const slot = this.slots.get(accountId);
    if (!slot) return;
    const next = slot.waiting.shift();
    if (next) next();
    else if (--slot.active === 0) this.slots.delete(accountId);
  }

  private async fail(db: Db, target: StarTarget & { revision: number }, failure: StarFailure): Promise<void> {
    await writeWithoutHolding(db, () => failStarDispatch(db, target.recordId, target.revision, failure, this.now()));
    this.deps.announce([target.accountId]);
  }
}
