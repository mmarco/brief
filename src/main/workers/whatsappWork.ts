/** One cooperative helper turn per account. A turn ends only when its work settles. */
export type WhatsappWorkKind = 'acquisition' | 'outbound' | 'status' | 'lifecycle';

export interface WhatsappWorkClock {
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
  outboundSpacingMs?: number;
  onWaiting?: (accountId: string, kind: WhatsappWorkKind) => void;
  onProgress?: (accountId: string, kind: WhatsappWorkKind) => void;
}

interface Entry {
  kind: WhatsappWorkKind;
  signal: AbortSignal;
  start: () => void;
  cancel: () => void;
}

interface Lane {
  active: boolean;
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

  const laneFor = (accountId: string): Lane => {
    let lane = lanes.get(accountId);
    if (!lane) {
      lane = { active: false, queued: [], outboundStreak: 0, lastOutboundAt: null, waitingForClock: false, quiet: [] };
      lanes.set(accountId, lane);
    }
    return lane;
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
    if (entry.kind === 'outbound') {
      lane.outboundStreak++;
    } else if (entry.kind === 'acquisition') lane.outboundStreak = 0;
    entry.start();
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
        pump(accountId, lane);
      };
      lane.queued.push(entry);
      signal.addEventListener('abort', onAbort, { once: true });
      if (lane.active || lane.queued.length > 1) clock.onWaiting?.(accountId, kind);
      pump(accountId, lane);
    });
  };

  const quiesceWhatsappWork = (accountId: string, _generation: number): Promise<void> => {
    const lane = laneFor(accountId);
    if (!lane.active && !lane.queued.length) return Promise.resolve();
    return new Promise((resolve) => lane.quiet.push(resolve));
  };

  return { runWhatsappWork, quiesceWhatsappWork };
}

const defaultCoordinator = createWhatsappWorkCoordinator();
export const runWhatsappWork = defaultCoordinator.runWhatsappWork;
export const quiesceWhatsappWork = defaultCoordinator.quiesceWhatsappWork;
