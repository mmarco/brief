/**
 * One cooperative helper turn per account. A turn ends only when its work settles.
 *
 * The browser path (add-browser-session-sources task 9.4) uses the same turns for the account's WhatsApp Web page: a
 * check takes 1 acquisition turn for each committed page, a media download or an older-history request takes 1
 * acquisition turn, and each send or reaction takes its own turn. So a queued send gets the next turn, and after 2 sends
 * in a row the page work gets a turn again. In the worker the account's page lease keeps 1 page operation at a time.
 *
 * A waiting write may end an acquisition turn early (owner decision 2026-12-08). When a write (an `outbound` turn) waits
 * for a running acquisition turn of its account, the lane calls `onWriteWaiting`. Main then asks the account's held page
 * lease to yield, the same yield that a waiting write asks of an import (`leases.ts`). The turn ends at its next safe
 * point, after what it committed, and its result says that it yielded, so the scheduler runs the rest later. The lane
 * withdraws the ask when the turn ends or when no write waits any more. Two exceptions keep page work going: a write
 * that waits for its spacing asks only when it becomes due, and the page turn that 2 writes in a row gave to acquisition
 * is not asked.
 */
export type WhatsappWorkKind = 'acquisition' | 'outbound' | 'status' | 'lifecycle';

export interface WhatsappWorkClock {
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
  outboundSpacingMs?: number;
  onWaiting?: (accountId: string, kind: WhatsappWorkKind) => void;
  onProgress?: (accountId: string, kind: WhatsappWorkKind) => void;
  /**
   * Asks the running acquisition turn of the account to end early, for a write that waits. Returns the function that
   * withdraws the ask. Main sets it with `setWhatsappWriteWaiting`.
   */
  onWriteWaiting?: (accountId: string) => () => void;
}

interface Entry {
  kind: WhatsappWorkKind;
  signal: AbortSignal;
  start: () => void;
  cancel: () => void;
  /** An acquisition turn that 2 writes in a row gave to page work. A waiting write does not ask it to end early. */
  fair?: boolean;
}

interface Lane {
  active: boolean;
  /** The running turn, or null. */
  current: Entry | null;
  /** Withdraws the ask that a waiting write made of the running turn, or null when no ask is out. */
  urged: (() => void) | null;
  /** A timer waits for the spacing of a write before it asks. */
  urgeTimer: boolean;
  queued: Entry[];
  outboundStreak: number;
  lastOutboundAt: number | null;
  waitingForClock: boolean;
  quiet: Array<() => void>;
}

const cancelled = (): Error => new Error('whatsapp-cancelled');

export function createWhatsappWorkCoordinator(clock: WhatsappWorkClock = {}) {
  const now = clock.now ?? (() => Date.now());
  const wait = clock.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const spacing = clock.outboundSpacingMs ?? 5_000;
  const lanes = new Map<string, Lane>();
  let writeWaiting = clock.onWriteWaiting;

  const laneFor = (accountId: string): Lane => {
    let lane = lanes.get(accountId);
    if (!lane) {
      lane = {
        active: false,
        current: null,
        urged: null,
        urgeTimer: false,
        queued: [],
        outboundStreak: 0,
        lastOutboundAt: null,
        waitingForClock: false,
        quiet: [],
      };
      lanes.set(accountId, lane);
    }
    return lane;
  };

  /**
   * Asks the running acquisition turn to end early while a due write waits for it, and withdraws the ask when not. A
   * write that waits for its spacing asks when its spacing ends.
   */
  const urge = (accountId: string, lane: Lane): void => {
    const turn = lane.current;
    const wanted =
      turn !== null &&
      turn.kind === 'acquisition' &&
      !turn.fair &&
      lane.queued.some((entry) => entry.kind === 'outbound');
    if (!wanted || !writeWaiting) {
      const withdraw = lane.urged;
      lane.urged = null;
      withdraw?.();
      return;
    }
    if (lane.urged) return;
    const due = lane.lastOutboundAt === null ? 0 : lane.lastOutboundAt + spacing;
    if (now() < due) {
      if (lane.urgeTimer) return;
      lane.urgeTimer = true;
      void wait(Math.max(0, due - now())).then(() => {
        lane.urgeTimer = false;
        urge(accountId, lane);
      });
      return;
    }
    lane.urged = writeWaiting(accountId);
  };

  const pump = (accountId: string, lane: Lane): void => {
    if (lane.active) return;
    if (!lane.queued.length) {
      for (const resolve of lane.quiet.splice(0)) resolve();
      return;
    }
    const acquisition = lane.queued.findIndex((entry) => entry.kind === 'acquisition');
    const outbound = lane.queued.findIndex((entry) => entry.kind === 'outbound');
    const due = lane.lastOutboundAt === null ? 0 : lane.lastOutboundAt + spacing;
    const readyOutbound = outbound >= 0 && now() >= due;
    let index: number;
    if (readyOutbound && (acquisition < 0 || lane.outboundStreak < 2)) index = outbound;
    else if (acquisition >= 0) index = acquisition;
    else if (readyOutbound) index = outbound;
    else index = lane.queued.findIndex((entry) => entry.kind !== 'outbound');

    if (index < 0) {
      if (!lane.waitingForClock) {
        lane.waitingForClock = true;
        void wait(Math.max(0, due - now())).then(() => {
          lane.waitingForClock = false;
          pump(accountId, lane);
        });
      }
      return;
    }
    const [entry] = lane.queued.splice(index, 1);
    if (!entry) return;
    if (entry.signal.aborted) {
      entry.cancel();
      pump(accountId, lane);
      return;
    }
    lane.active = true;
    lane.current = entry;
    if (entry.kind === 'outbound') {
      lane.outboundStreak++;
    } else if (entry.kind === 'acquisition') {
      lane.outboundStreak = 0;
      // A due write waited and still did not get the turn: 2 writes ran in a row, and this is page work's turn.
      entry.fair = readyOutbound;
    }
    entry.start();
    urge(accountId, lane);
  };

  /** One part/step only. A worker-backed callback must await actual helper-child settlement (also on cancellation); an early BackfillClient rejection is insufficient. */
  const runWhatsappWork = <T>(
    accountId: string,
    kind: WhatsappWorkKind,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> => {
    if (signal.aborted) return Promise.reject(cancelled());
    const lane = laneFor(accountId);
    return new Promise<T>((resolve, reject) => {
      const entry: Entry = {
        kind,
        signal,
        cancel: () => reject(cancelled()),
        start: () => {
          signal.removeEventListener('abort', onAbort);
          clock.onProgress?.(accountId, kind);
          const finish = (): void => {
            if (kind === 'outbound') lane.lastOutboundAt = now();
            lane.active = false;
            lane.current = null;
            urge(accountId, lane);
            pump(accountId, lane);
          };
          void Promise.resolve()
            .then(work)
            .then(
              (value) => {
                finish();
                resolve(value);
              },
              (error: unknown) => {
                finish();
                reject(error);
              },
            );
        },
      };
      const onAbort = (): void => {
        const index = lane.queued.indexOf(entry);
        if (index < 0) return; // an active helper owns its own abort/settlement
        lane.queued.splice(index, 1);
        reject(cancelled());
        urge(accountId, lane);
        pump(accountId, lane);
      };
      lane.queued.push(entry);
      signal.addEventListener('abort', onAbort, { once: true });
      if (lane.active || lane.queued.length > 1) clock.onWaiting?.(accountId, kind);
      pump(accountId, lane);
      urge(accountId, lane);
    });
  };

  const quiesceWhatsappWork = (accountId: string, _generation: number): Promise<void> => {
    const lane = laneFor(accountId);
    if (!lane.active && !lane.queued.length) return Promise.resolve();
    return new Promise((resolve) => lane.quiet.push(resolve));
  };

  /** Sets the hook that asks a running acquisition turn to end early for a waiting write; null removes it. */
  const setWriteWaiting = (hook: ((accountId: string) => () => void) | null): void => {
    writeWaiting = hook ?? undefined;
  };

  return { runWhatsappWork, quiesceWhatsappWork, setWriteWaiting };
}

const defaultCoordinator = createWhatsappWorkCoordinator();
export const runWhatsappWork = defaultCoordinator.runWhatsappWork;
export const quiesceWhatsappWork = defaultCoordinator.quiesceWhatsappWork;
/** Main's hook for its lanes: a waiting write asks the account's held page lease to yield (`runtime.ts`). */
export const setWhatsappWriteWaiting = defaultCoordinator.setWriteWaiting;
