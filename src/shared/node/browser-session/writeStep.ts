/**
 * The write step of a browser-session write (add-browser-session-sources D6). The existing composers, attempt
 * owners, Undo and the "uncertain never retries" rule stay. Only the last step acts in the account's hidden page:
 *
 * 1. The account's session must be usable.
 * 2. The adapter reads the recipients or the conversation back from the provider's own form. A mismatch, an extra
 *    recipient, an address that the form did not commit or a disabled send control stops the write before dispatch.
 * 3. The adapter dispatches once.
 * 4. The adapter confirms the write from provider state. No confirmation in time, a throw after the dispatch began,
 *    or an abort after it gives `unknown`, and nothing dispatches again.
 */
import type { BrowserAccountState } from '../../web/browserSession';
import type { ProviderEvidence, ProviderOutcome } from '../emailComposeProvider';
import { abortableSleep, type Clock } from './clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from './errors';
import { IN_PAGE_CALL_TIMEOUT_MS } from './observe';

export type WriteTarget =
  { kind: 'recipients'; to: string[]; cc: string[]; bcc: string[] } | { kind: 'conversation'; id: string };

/** What the provider's form shows just before the send. */
export interface WriteReadBack {
  target: WriteTarget;
  sendEnabled: boolean;
  /** Text that the form holds as typed text, not as a committed recipient. */
  uncommitted: string[];
}

export interface WriteStep {
  sessionState(): BrowserAccountState;
  expected: WriteTarget;
  readBack(): Promise<WriteReadBack>;
  dispatch(): Promise<void>;
  /** True when provider state shows the write: the sent folder, the thread or the message row. */
  confirm(): Promise<boolean>;
}

export type WriteStepOutcome =
  | {
      kind: 'not-sent';
      reason: 'sign-in-needed' | 'mismatch' | 'extra-recipient' | 'uncommitted' | 'send-disabled' | 'needs-update';
    }
  | { kind: 'sent-confirmed' }
  | { kind: 'unknown' };

type NotSentReason = Extract<WriteStepOutcome, { kind: 'not-sent' }>['reason'];

const CONFIRM_POLL_MS = 1_000;

const normal = (address: string): string => address.trim().toLowerCase();

/** The first reason the form does not match the attempt, or null when it matches exactly. */
function compare(expected: WriteTarget, read: WriteReadBack): NotSentReason | null {
  if (read.uncommitted.some((text) => text.trim() !== '')) return 'uncommitted';
  const target = read.target;
  if (expected.kind === 'conversation') {
    if (target.kind !== 'conversation' || target.id !== expected.id) return 'mismatch';
    return read.sendEnabled ? null : 'send-disabled';
  }
  if (target.kind !== 'recipients') return 'mismatch';
  const fields = ['to', 'cc', 'bcc'] as const;
  const want = new Set(fields.flatMap((field) => expected[field].map((a) => `${field}:${normal(a)}`)));
  const wantAny = new Set(fields.flatMap((field) => expected[field].map(normal)));
  const shown = new Set(fields.flatMap((field) => target[field].map((a) => `${field}:${normal(a)}`)));
  if (fields.some((field) => target[field].some((a) => !wantAny.has(normal(a))))) return 'extra-recipient';
  if (want.size !== shown.size || [...want].some((entry) => !shown.has(entry))) return 'mismatch';
  return read.sendEnabled ? null : 'send-disabled';
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The write was aborted', 'AbortError');
}

/**
 * The longest wait for 1 dispatch: twice the time limit of 1 in-page call (`IN_PAGE_CALL_TIMEOUT_MS`), so an adapter's
 * own call limit ends first. It also bounds a dispatch that is a page control or another provider call.
 */
export const WRITE_DISPATCH_TIMEOUT_MS = 2 * IN_PAGE_CALL_TIMEOUT_MS;

/** The result of a wait that ended before its work: the time limit passed, or the signal aborted. */
const STOPPED = Symbol('stopped');

/**
 * Waits for `work` for at most `ms` (real time: the wait of a real call) or until `signal` aborts. Gives STOPPED when
 * the wait ended first. The work keeps running: its later outcome is ignored.
 */
function within<T>(work: Promise<T>, ms: number, signal: AbortSignal): Promise<T | typeof STOPPED> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      done();
      resolve(STOPPED);
    };
    const timer = setTimeout(stop, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    work.then(
      (value) => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        reject(error);
      },
    );
  });
}

export async function runWriteStep(
  step: WriteStep,
  o: {
    confirmTimeoutMs: number;
    clock: Clock;
    signal: AbortSignal;
    /** The longest wait for the dispatch. Default WRITE_DISPATCH_TIMEOUT_MS. */
    dispatchTimeoutMs?: number;
  },
): Promise<WriteStepOutcome> {
  const state = step.sessionState();
  if (state === 'needs-update') return { kind: 'not-sent', reason: 'needs-update' };
  if (state !== 'connected') return { kind: 'not-sent', reason: 'sign-in-needed' };
  if (o.signal.aborted) throw abortError(o.signal);

  let read: WriteReadBack;
  try {
    read = await step.readBack();
  } catch (error) {
    if (error instanceof BrowserSignInNeededError) return { kind: 'not-sent', reason: 'sign-in-needed' };
    if (error instanceof BrowserNeedsUpdateError) return { kind: 'not-sent', reason: 'needs-update' };
    throw error;
  }
  const reason = compare(step.expected, read);
  if (reason) return { kind: 'not-sent', reason };
  // The last moment at which nothing is sent: after this line, the outcome is never `not-sent`.
  if (o.signal.aborted) throw abortError(o.signal);

  // A dispatch with no end in time, or an abort while it runs, can have reached the provider: unknown, never again.
  try {
    const dispatched = await within(step.dispatch(), o.dispatchTimeoutMs ?? WRITE_DISPATCH_TIMEOUT_MS, o.signal);
    if (dispatched === STOPPED) return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }

  const deadline = o.clock.now() + o.confirmTimeoutMs;
  for (;;) {
    if (o.signal.aborted) return { kind: 'unknown' };
    try {
      // 1 check that does not end before the confirmation time is over leaves the write unconfirmed.
      const left = Math.max(0, deadline - o.clock.now());
      const confirmed = await within(step.confirm(), left, o.signal);
      if (confirmed === STOPPED) return { kind: 'unknown' };
      if (confirmed) return { kind: 'sent-confirmed' };
    } catch {
      // Provider state did not load: not confirmed yet.
    }
    if (o.clock.now() >= deadline) return { kind: 'unknown' };
    try {
      await abortableSleep(o.clock, Math.min(CONFIRM_POLL_MS, Math.max(0, deadline - o.clock.now())), o.signal);
    } catch {
      return { kind: 'unknown' };
    }
  }
}

const NOT_SENT_CODES: Record<NotSentReason, string> = {
  'sign-in-needed': 'reconnect-needed',
  mismatch: 'browser-recipient-mismatch',
  'extra-recipient': 'browser-extra-recipient',
  uncommitted: 'browser-uncommitted-recipient',
  'send-disabled': 'browser-send-disabled',
  'needs-update': 'browser-needs-update',
};

/**
 * The compose provider outcome of a write step. A confirmation with the provider's evidence is `sent-confirmed`.
 * Without evidence it is `accepted`, and the composer's own outcome check finds the evidence.
 */
export function toProviderOutcome(outcome: WriteStepOutcome, evidence?: ProviderEvidence): ProviderOutcome {
  if (outcome.kind === 'not-sent') return { kind: 'not-sent', code: NOT_SENT_CODES[outcome.reason] };
  if (outcome.kind === 'unknown') return { kind: 'unknown' };
  return evidence ? { kind: 'sent-confirmed', evidence } : { kind: 'accepted', evidence: null };
}
