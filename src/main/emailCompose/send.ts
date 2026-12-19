import type { Db } from '../../db/index';
import { writeWithoutHolding } from '../../db/writeRetry';
import { readEmailDraft, requireEmailAccount } from '../../db/email-compose/drafts';
import {
  authorizeEmailAttempt,
  bindLocalEmailAttempt,
  cancelEmailAuthorization,
  consumeEmailAuthorization,
  getEmailAttempt,
  recordEmailOutcome,
  recordEmailSendRefusal,
  EMAIL_SEND_QUIT_REFUSAL,
  isUnboundLocalAttempt,
} from '../../db/email-compose/attempts';
import {
  beginEmailOperation,
  emailStageOperationForAttempt,
  finishEmailOperation,
} from '../../db/email-compose/operations';
import { readEmailRevisions } from '../../db/email-compose/revisions';
import { recordProviderRevision } from '../../db/email-compose/revisions';
import { privateSnapshot, type EmailAttempt } from '../../db/email-compose/types';
import { isSendable, type ComposeState } from '../../shared/web/emailCompose';
import {
  SEND_CONFIRMATION_DELAYS_MS,
  scheduleSendConfirmation,
  type ConfirmationTimers,
  type SendConfirmationSchedule,
} from '../../shared/web/sendConfirmation';
import { describeSyncError } from '../sourceSyncErrors';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderAttemptRef,
  ProviderOutcome,
  RenderedEmail,
} from '../../shared/node/emailComposeProvider';
import { samePreparedMessage, sameProviderVersion } from './service';
import { liveTestSendRefusal } from '../liveTestGuard';
import { requestConversationImport } from '../conversationImport';

export interface EmailSendDeps {
  db(): Db;
  now(): number;
  provider(account: ComposeAccountFence, attempt?: EmailAttempt): EmailComposeProvider;
  materialize(attempt: EmailAttempt, signal: AbortSignal): Promise<RenderedEmail>;
  emit(draftId: string, state: ComposeState): void;
  /**
   * A reply or reply-all reached sent-confirmed (prioritized-attention-by-turn D7): main marks the parent's
   * conversation answered. Never called for a forward, a new message, or an attempt that is not confirmed. Called once
   * per attempt, on the outcome that records the change to sent-confirmed. `sentAt` is the attempt's dispatch time, so
   * a late confirmation never covers a message that arrived after the send; `accountId` is the attempt's account.
   */
  onReplyConfirmed(parentRecordId: string, sentAt: number, accountId: string): void | Promise<void>;
  /**
   * Before each scheduled check of an accepted Gmail send, asks for acquisition of that account (a read), so the proof
   * stays the acquired exact Sent message (complete-uat-ws08-compose-sending D11; confirm-sends-soon-after-send D2).
   */
  requestAcquisition?(attempt: EmailAttempt): void;
  /** The confirmation schedule's timers; real timers when omitted. */
  confirmationTimers?: ConfirmationTimers;
}
/** How long a normal Quit waits for a dispatch's result, from the start of that dispatch (REV-32, D4). */
export const QUIT_SEND_SETTLE_MS = 30_000;
/** Allow another 10 seconds to record the outcome and stop the sessions. */
export const QUIT_COMPOSE_BOUND_MS = QUIT_SEND_SETTLE_MS + 10_000;
type OwnedSend = {
  attempt: EmailAttempt;
  controller: AbortController;
  flight: Promise<void> | null;
  startedAt: number;
  /** The quit bound's abort timer, armed only while draining. */
  bound: ReturnType<typeof setTimeout> | null;
  /** Settles once this send is stopped or its dispatch has finished. */
  done: Promise<void>;
  finish: () => void;
  /** The raw provider and materialize work; stop and drain wait for it to settle after an abort. */
  inner: Promise<unknown>[];
};
/** Rejects when `signal` aborts, so the outcome is recorded at once; the raw work is awaited separately. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('email-compose-aborted'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Only send() creates authorization. Startup and Check again never enter dispatch. */
export class EmailSendCoordinator {
  private readonly owned = new Map<string, OwnedSend>();
  private readonly checks = new Map<
    string,
    { accountId: string; controller: AbortController; flight: Promise<ProviderOutcome> }
  >();
  /** Confirmation schedules of sends accepted in this run, by attempt id (confirm-sends-soon-after-send D3, D4). */
  private readonly confirmations = new Map<string, { accountId: string; schedule: SendConfirmationSchedule }>();
  private stopped = false;
  /** Set by drainForQuit: no new Send starts, and each dispatch is bounded by this many ms. */
  private quitBound: number | null = null;
  private draining: Promise<void> | null = null;
  /** Send requests between their arrival in main and authorization (the provider flush). */
  private readonly preparing = new Set<Promise<unknown>>();
  constructor(private readonly deps: EmailSendDeps) {}
  /**
   * An explicit Send request as main received it: `prepare` (the provider flush) runs, then send(). A
   * request that reached main before a quit drain began is pending from its arrival, so the drain admits it: it
   * dispatches once like any pending send (REV-32, D4). One that arrives after the drain
   * began is refused and recorded Not sent (`email-compose-quitting`), shown now and when the draft next opens.
   */
  async request(
    draftId: string,
    expectedRevision: number,
    prepare: () => Promise<RenderedEmail | void>,
  ): Promise<EmailAttempt> {
    if (this.stopped) throw new Error('email-compose-stopped');
    if (this.quitBound !== null) return this.refuseQuitting(draftId, expectedRevision);
    const flight = (async () => {
      const localMessage = await prepare();
      return this.start(draftId, expectedRevision, true, localMessage);
    })();
    this.preparing.add(flight);
    try {
      return await flight;
    } finally {
      this.preparing.delete(flight);
    }
  }
  /** A Send without a preparation step; refused once a quit drain has begun. */
  send(draftId: string, expectedRevision: number): Promise<EmailAttempt> {
    return this.start(draftId, expectedRevision, false);
  }
  private async refuseQuitting(draftId: string, expectedRevision: number): Promise<never> {
    try {
      await this.write(() =>
        recordEmailSendRefusal(this.deps.db(), draftId, expectedRevision, EMAIL_SEND_QUIT_REFUSAL, this.deps.now()),
      );
    } catch {
      // A database that cannot record it leaves the draft unsent; the refusal still reaches its caller.
    }
    this.deps.emit(draftId, { state: 'not-sent', code: EMAIL_SEND_QUIT_REFUSAL });
    throw new Error(EMAIL_SEND_QUIT_REFUSAL);
  }
  /** `admitted`: the request reached main before a quit drain began (request()), so the drain does not refuse it. */
  private async start(
    draftId: string,
    expectedRevision: number,
    admitted: boolean,
    localMessage?: RenderedEmail | void,
  ): Promise<EmailAttempt> {
    const refused = () => this.stopped || (!admitted && this.quitBound !== null);
    if (refused()) throw new Error('email-compose-stopped');
    const draft = readEmailDraft(this.deps.db(), draftId);
    if (!draft || !isSendable(draft.fields)) throw new Error('email-compose-not-sendable');
    const attempt = await this.write(() =>
      authorizeEmailAttempt(this.deps.db(), draftId, expectedRevision, this.deps.now(), localMessage || undefined),
    );
    if (refused()) {
      await this.write(() => cancelEmailAuthorization(this.deps.db(), attempt.id, this.deps.now()));
      throw new Error('email-compose-stopped');
    }
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const owned: OwnedSend = {
      attempt,
      controller: new AbortController(),
      flight: null,
      startedAt: this.deps.now(),
      bound: null,
      done,
      finish,
      inner: [],
    };
    this.owned.set(draftId, owned);
    this.deps.emit(draftId, { state: 'sending', ...(this.quitBound !== null ? { quitting: true as const } : {}) });
    owned.flight = this.dispatch(owned).finally(() => {
      if (owned.bound) clearTimeout(owned.bound);
      owned.bound = null;
      owned.flight = null;
      if (this.owned.get(draftId) === owned) this.owned.delete(draftId);
      owned.finish();
    });
    this.armQuitBound(owned);
    return attempt;
  }
  /**
   * A normal Quit waits for each admitted send. Each dispatch is aborted boundMs after it started, which
   * records Outcome unknown once its authorization was consumed; the drain still waits for the provider's own
   * work to settle. A Send request already in main (request(), still preparing) is waited for and then drained like
   * the rest; one that arrives later is refused and recorded Not sent. A second call joins the first.
   */
  drainForQuit(boundMs: number = QUIT_SEND_SETTLE_MS): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.draining ??= this.drain(boundMs);
    return this.draining;
  }
  private async drain(boundMs: number): Promise<void> {
    this.quitBound = boundMs;
    const owned = [...this.owned.values()];
    for (const entry of owned) {
      this.deps.emit(entry.attempt.draftId, { state: 'sending', quitting: true });
      this.armQuitBound(entry);
    }
    // Include requests that reached main before quit but were still preparing.
    await Promise.allSettled([...this.preparing]);
    for (const entry of this.owned.values()) if (!owned.includes(entry)) owned.push(entry);
    await Promise.allSettled(owned.map((entry) => entry.done));
    await Promise.allSettled(owned.flatMap((entry) => entry.inner));
  }
  /** Holds `work` on the send so stop and drain await it, and rejects at once when the send is aborted. */
  private hold<T>(owned: OwnedSend, work: Promise<T>): Promise<T> {
    owned.inner.push(work);
    return untilAborted(work, owned.controller.signal);
  }
  private armQuitBound(owned: OwnedSend): void {
    if (this.quitBound === null || !owned.flight || owned.bound) return;
    owned.bound = setTimeout(
      () => {
        owned.bound = null;
        owned.controller.abort();
      },
      Math.max(0, owned.startedAt + this.quitBound - this.deps.now()),
    );
  }
  private async dispatch(owned: OwnedSend): Promise<void> {
    let { attempt } = owned;
    const { controller } = owned;
    let consumed = false;
    let dispatched = false;
    try {
      if (this.stopped || controller.signal.aborted) return;
      const draft = readEmailDraft(this.deps.db(), attempt.draftId);
      if (!draft || draft.state !== 'active' || draft.revision !== attempt.localRevision) return;
      requireEmailAccount(this.deps.db(), attempt.snapshot.binding);
      // The live test send guard (add-personal-test-profiles D12), before the provider stages or sends anything. A
      // refusal consumes nothing: `finally` cancels the authorization, and the text stays in the draft. A provider
      // draft save (save.ts) is not guarded: a saved draft stays in the account's own Drafts and reaches no recipient
      // until a send, which passes here first.
      const { from, to, cc, bcc } = attempt.snapshot.message;
      const refusal = liveTestSendRefusal({
        sourceKind: attempt.snapshot.binding.provider,
        conversation: 'mail',
        recipients: [...to, ...cc, ...bcc],
        self: [from],
      });
      if (refusal) {
        this.deps.emit(attempt.draftId, { state: 'not-sent', code: refusal });
        return;
      }
      const provider = this.deps.provider(attempt.snapshot.binding, attempt);
      if (isUnboundLocalAttempt(attempt)) {
        const message = await this.hold(owned, this.deps.materialize(attempt, controller.signal));
        if (!samePreparedMessage(draft.provider, message, attempt.snapshot.message))
          throw new Error('email-compose-attempt-content-changed');
        consumed = await this.write(() =>
          consumeEmailAuthorization(this.deps.db(), attempt.id, attempt.authorizationId, this.deps.now()),
        );
        if (!consumed) return;
        const operation = await this.write(() =>
          beginEmailOperation(this.deps.db(), attempt.draftId, attempt.localRevision, 'save', this.deps.now(), message),
        );
        let result: Awaited<ReturnType<EmailComposeProvider['saveDraft']>>;
        try {
          result = await this.hold(
            owned,
            provider.saveDraft(
              {
                ...attempt.snapshot.binding,
                logicalDraftId: attempt.draftId,
                operationId: operation.id,
                localRevision: attempt.localRevision,
                stageForAttempt: attempt.id,
                binding: null,
                expectedRevision: null,
                message,
              },
              controller.signal,
            ),
          );
        } catch {
          await this.write(() => finishEmailOperation(this.deps.db(), operation.id, 'unknown', this.deps.now()));
          await this.outcome(attempt, { kind: 'unknown' });
          return;
        }
        if (result.kind !== 'saved') {
          await this.write(() =>
            finishEmailOperation(
              this.deps.db(),
              operation.id,
              result.kind === 'unknown' ? 'unknown' : 'settled',
              this.deps.now(),
              undefined,
              result.kind === 'unknown' || result.kind === 'conflict' ? (result.candidate ?? undefined) : undefined,
            ),
          );
          // A refused read-back leaves the draft that this attempt staged at the provider. The local draft has no
          // binding to it, so Discard in Brief cannot remove it. Remove it here, only at the revision that was read:
          // a draft that changed since then stays. The attempt is not sent in each case.
          if (result.kind === 'conflict' && result.candidate && result.current) {
            const staged = { binding: result.candidate, expectedRevision: result.current.revision };
            const removed = await this.hold(
              owned,
              provider.discardDraft(
                {
                  ...attempt.snapshot.binding,
                  logicalDraftId: attempt.draftId,
                  operationId: operation.id,
                  localRevision: attempt.localRevision,
                  ...staged,
                },
                controller.signal,
              ),
            ).then(
              (discard) => discard.kind,
              () => 'failed' as const,
            );
            if (removed !== 'discarded') console.warn(`[email-compose] staged draft not removed: ${removed}`);
          }
          const code = result.kind === 'unavailable' ? result.code : `email-compose-stage-${result.kind}`;
          // The composer shows 1 sentence for this. The code is the only record of why a send was refused.
          console.warn(`[email-compose] send not dispatched: ${result.kind === 'unknown' ? 'unknown' : code}`);
          await this.outcome(attempt, result.kind === 'unknown' ? { kind: 'unknown' } : { kind: 'not-sent', code });
          return;
        }
        if (!samePreparedMessage(draft.provider, message, result.snapshot.message)) {
          await this.write(() =>
            finishEmailOperation(
              this.deps.db(),
              operation.id,
              'unknown',
              this.deps.now(),
              privateSnapshot(result.snapshot),
              result.snapshot.binding,
            ),
          );
          await this.outcome(attempt, { kind: 'unknown' });
          return;
        }
        attempt = await this.write(() =>
          this.deps.db().transaction(() => {
            const snapshot = privateSnapshot(result.snapshot);
            const bound = bindLocalEmailAttempt(this.deps.db(), attempt.id, snapshot, this.deps.now());
            finishEmailOperation(this.deps.db(), operation.id, 'settled', this.deps.now(), snapshot, snapshot.binding);
            return bound;
          })(),
        );
        owned.attempt = attempt;
      }
      // Outlook checks the staged content on the final read of the same page lease as its send.
      const stagedOutlook = draft.savePolicy === 'local' && draft.provider === 'outlook-mail';
      const read = stagedOutlook
        ? null
        : await this.hold(owned, provider.readDraft(attempt.snapshot.binding, controller.signal));
      if (read && (read.kind !== 'found' || !sameProviderVersion(attempt.snapshot, read.snapshot))) {
        if (read.kind === 'found')
          await this.write(() =>
            recordProviderRevision(this.deps.db(), {
              draftId: attempt.draftId,
              operationId: `send-observed-${attempt.id}`,
              localRevision: attempt.localRevision,
              snapshot: read.snapshot,
              stage: 'prepared',
              now: this.deps.now(),
            }),
          );
        if (consumed)
          await this.outcome(attempt, {
            kind: 'not-sent',
            code:
              read.kind === 'gone'
                ? 'email-compose-staged-draft-gone'
                : read.kind === 'found'
                  ? 'email-compose-staged-draft-changed'
                  : read.code,
          });
        else
          this.deps.emit(
            attempt.draftId,
            read.kind === 'gone'
              ? { state: 'draft-gone' }
              : read.kind === 'found'
                ? { state: 'conflict' }
                : { state: 'not-sent', code: read.code },
          );
        return;
      }
      const message = await this.hold(owned, this.deps.materialize(attempt, controller.signal));
      if (!sameProviderVersion(attempt.snapshot, { ...attempt.snapshot, message }))
        throw new Error('email-compose-attempt-content-changed');
      if (this.stopped || controller.signal.aborted) return;
      if (!consumed)
        consumed = await this.write(() =>
          consumeEmailAuthorization(this.deps.db(), attempt.id, attempt.authorizationId, this.deps.now()),
        );
      if (!consumed) return;
      dispatched = true;
      const result = await this.hold(
        owned,
        provider.dispatch(
          {
            ...this.ref(attempt),
            authorizationId: attempt.authorizationId,
            ...(stagedOutlook ? { locallyStaged: true as const } : {}),
            message,
          },
          controller.signal,
        ),
      );
      if (result.kind === 'conflict') {
        const current = result.current;
        if (current)
          await this.write(() =>
            recordProviderRevision(this.deps.db(), {
              draftId: attempt.draftId,
              operationId: `dispatch-observed-${attempt.id}`,
              localRevision: attempt.localRevision,
              snapshot: current,
              stage: 'prepared',
              now: this.deps.now(),
            }),
          );
        await this.write(() =>
          recordEmailOutcome(this.deps.db(), attempt.id, { kind: 'not-sent', code: 'external-edit' }, this.deps.now()),
        );
        this.deps.emit(attempt.draftId, { state: 'conflict' });
      } else {
        await this.outcome(attempt, result);
        if (result.kind === 'accepted') this.confirmSoon(attempt);
        // The provider took the send: the account imports at once (messaging-polish D6). Mail has no per-conversation
        // read, so the account's ordinary check runs; the draft id only names the send.
        if (result.kind === 'accepted' || result.kind === 'sent-confirmed')
          requestConversationImport({
            accountId: attempt.snapshot.binding.accountId,
            generation: attempt.snapshot.binding.generation,
            source: attempt.snapshot.binding.provider,
            nativeConversationId: attempt.draftId,
          });
      }
    } catch {
      if (consumed)
        await this.outcome(
          attempt,
          dispatched ? { kind: 'unknown' } : { kind: 'not-sent', code: 'email-compose-stage-preflight-failed' },
        );
      else this.deps.emit(attempt.draftId, { state: 'not-sent', code: 'email-compose-preflight-failed' });
    } finally {
      if (!consumed) await this.write(() => cancelEmailAuthorization(this.deps.db(), attempt.id, this.deps.now()));
    }
  }
  async checkOutcome(attemptId: string): Promise<ProviderOutcome> {
    if (this.stopped) throw new Error('email-compose-stopped');
    const underway = this.checks.get(attemptId);
    if (underway) return underway.flight;
    const attempt = getEmailAttempt(this.deps.db(), attemptId);
    if (!attempt || !['dispatching', 'accepted', 'unknown'].includes(attempt.state))
      throw new Error('email-compose-no-uncertain-attempt');
    if (isUnboundLocalAttempt(attempt)) {
      const operation = emailStageOperationForAttempt(this.deps.db(), attempt);
      const observed =
        operation &&
        readEmailRevisions(this.deps.db(), attempt.draftId).find((revision) => revision.operationId === operation.id)
          ?.snapshot;
      const candidate = operation?.result ?? observed;
      let proven =
        !!candidate &&
        samePreparedMessage(attempt.snapshot.binding.provider, attempt.snapshot.message, candidate.message);
      if (!proven && operation?.candidate) {
        requireEmailAccount(this.deps.db(), attempt.snapshot.binding);
        const result = await this.deps
          .provider(attempt.snapshot.binding, attempt)
          .readDraft(operation.candidate, new AbortController().signal);
        proven =
          result.kind === 'found' &&
          samePreparedMessage(attempt.snapshot.binding.provider, attempt.snapshot.message, result.snapshot.message);
      }
      if (!proven) return { kind: 'unknown' };
      const outcome = { kind: 'not-sent' as const, code: 'email-compose-stage-not-dispatched' };
      await this.outcome(attempt, outcome);
      return outcome;
    }
    requireEmailAccount(this.deps.db(), attempt.snapshot.binding);
    const controller = new AbortController();
    const flight = (async () => {
      const result = await this.deps
        .provider(attempt.snapshot.binding, attempt)
        .checkOutcome(this.ref(attempt), controller.signal);
      await this.outcome(attempt, result);
      return result;
    })().finally(() => this.checks.delete(attemptId));
    this.checks.set(attemptId, { accountId: attempt.accountId, controller, flight });
    return flight;
  }
  /**
   * Checks a send accepted in this run on the shared confirmation schedule (confirm-sends-soon-after-send D1-D4). Each
   * check is the read-only checkOutcome: it never sends, saves or discards. A provider's `unknown` answer means no proof
   * yet, because an accepted attempt can only move to sent-confirmed. The schedule ends when the attempt leaves
   * accepted, after its last delay, and at stop() or stop(accountId). Gmail asks for acquisition first (D2, D11).
   */
  private confirmSoon(attempt: EmailAttempt): void {
    if (this.stopped || this.confirmations.has(attempt.id)) return;
    try {
      requireEmailAccount(this.deps.db(), attempt.snapshot.binding);
    } catch {
      return;
    }
    const settled = () => this.stopped || getEmailAttempt(this.deps.db(), attempt.id)?.state !== 'accepted';
    const check = async (): Promise<boolean> => {
      if (settled()) return true;
      if (attempt.snapshot.binding.provider === 'gmail') this.deps.requestAcquisition?.(attempt);
      await this.checkOutcome(attempt.id);
      return settled();
    };
    let runs = 0;
    const entry: { accountId: string; schedule: SendConfirmationSchedule } = {
      accountId: attempt.accountId,
      schedule: { cancel: () => {} },
    };
    entry.schedule = scheduleSendConfirmation(
      async () => {
        runs++;
        let ended = runs >= SEND_CONFIRMATION_DELAYS_MS.length;
        try {
          const done = await check();
          ended ||= done;
          return done;
        } finally {
          if (ended && this.confirmations.get(attempt.id) === entry) this.confirmations.delete(attempt.id);
        }
      },
      {
        ...(this.deps.confirmationTimers ? { timers: this.deps.confirmationTimers } : {}),
        onError: (error) => console.warn('[email-compose] scheduled send check failed:', describeSyncError(error)),
      },
    );
    this.confirmations.set(attempt.id, entry);
  }
  private cancelConfirmations(accountId?: string): void {
    for (const [id, entry] of this.confirmations) {
      if (accountId && entry.accountId !== accountId) continue;
      entry.schedule.cancel();
      this.confirmations.delete(id);
    }
  }
  private ref(attempt: EmailAttempt): ProviderAttemptRef {
    return {
      ...attempt.snapshot.binding,
      logicalDraftId: attempt.draftId,
      operationId: attempt.id,
      localRevision: attempt.localRevision,
      attemptId: attempt.id,
      binding: attempt.snapshot.binding,
      expectedRevision: attempt.snapshot.revision,
      messageFingerprint: attempt.snapshot.message.semanticFingerprint,
    };
  }
  private async outcome(attempt: EmailAttempt, outcome: ProviderOutcome): Promise<void> {
    const change = await this.write(() => recordEmailOutcome(this.deps.db(), attempt.id, outcome, this.deps.now()));
    try {
      requireEmailAccount(this.deps.db(), attempt.snapshot.binding);
    } catch {
      return;
    }
    if (this.stopped) return;
    const held = getEmailAttempt(this.deps.db(), attempt.id);
    if (!held) return;
    if (held.state === attempt.state && (held.state === 'accepted' || held.state === 'unknown')) return;
    const thread = attempt.snapshot.message.thread;
    // Only the outcome that recorded the change acts: a dispatch result and a concurrent Check again cannot both.
    // The mark uses the dispatch time only: an attempt with none (never a later update) writes no mark, and the next
    // source check clears the conversation by the normal rule.
    if (change?.to === 'sent-confirmed' && thread && thread.kind !== 'forward' && held.dispatchedAt !== null) {
      // The mark is local bookkeeping: its failure never changes the send's reported state.
      try {
        await this.deps.onReplyConfirmed(thread.parentRecordId, held.dispatchedAt, attempt.snapshot.binding.accountId);
      } catch {
        /* the next source check holds the sent message, which clears the conversation by the normal rule */
      }
    }
    const state: ComposeState =
      held.state === 'sent-confirmed'
        ? { state: 'sent' }
        : held.state === 'accepted'
          ? { state: 'accepted' }
          : outcome.kind === 'not-sent'
            ? { state: 'not-sent', code: outcome.code }
            : { state: 'unknown', operation: 'send' };
    this.deps.emit(attempt.draftId, state);
  }
  async stop(accountId?: string): Promise<void> {
    if (!accountId) this.stopped = true;
    this.cancelConfirmations(accountId);
    const checks = [...this.checks.values()].filter((entry) => !accountId || entry.accountId === accountId);
    for (const check of checks) check.controller.abort();
    const owned = [...this.owned.values()].filter((entry) => !accountId || entry.attempt.accountId === accountId);
    for (const entry of owned) {
      entry.controller.abort();
      await this.write(() => cancelEmailAuthorization(this.deps.db(), entry.attempt.id, this.deps.now()));
    }
    await Promise.allSettled(owned.map((entry) => entry.flight));
    await Promise.allSettled(owned.flatMap((entry) => entry.inner));
    await Promise.allSettled(checks.map((entry) => entry.flight));
    // A dispatch that recorded its acceptance while this stop waited may have armed a schedule after the first cancel.
    this.cancelConfirmations(accountId);
    for (const entry of owned) {
      if (this.owned.get(entry.attempt.draftId) === entry) this.owned.delete(entry.attempt.draftId);
      entry.finish();
    }
  }
  private async write<T>(fn: () => T): Promise<T> {
    return writeWithoutHolding(this.deps.db(), fn);
  }
}
