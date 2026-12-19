import type { BackfillSpec } from './workers/backfill-protocol';
import { SOURCE_SYNC_LANE, laneQueue, type LaneQueue } from './sourceSyncScheduler';

export interface RunIntent {
  priority: 'manual' | 'automatic' | 'boot';
  signal?: AbortSignal;
  phase?: 'metadata' | 'files';
}
interface Waiting<T> {
  key: string;
  lane: LaneQueue;
  priority: RunIntent['priority'];
  phase: RunIntent['phase'];
  signal?: AbortSignal;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

/** Arbitrates finite worker calls; scheduling cadence remains a separate concern. */
export class SourceSyncCoordinator {
  // Keep one disconnect key, but do not serialize the file queue behind its metadata walk.
  private slot(key: string, lane: LaneQueue): string {
    return lane.startsWith('mail-files:') ? lane : key;
  }
  private readonly busy = new Map<string, { promise: Promise<unknown>; phase: RunIntent['phase'] }>();
  private readonly lanes = new Set<LaneQueue>();
  private readonly waiting: Waiting<unknown>[] = [];

  /** Disconnect invalidates queued intent; the active operation is aborted by its source owner. */
  remove(key: string): void {
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      const item = this.waiting[i]!;
      if (item.key !== key) continue;
      this.waiting.splice(i, 1);
      item.reject(new Error('source-disconnected'));
    }
    this.drain();
  }

  removePrefix(prefix: string): void {
    for (const key of new Set(this.waiting.filter((item) => item.key.startsWith(prefix)).map((item) => item.key)))
      this.remove(key);
  }

  run<T>(key: string, lane: LaneQueue, intent: RunIntent, operation: () => Promise<T>): Promise<T> {
    // An automatic tick during a current operation is satisfied by that run.
    const slot = this.slot(key, lane);
    const active = this.busy.get(slot);
    if (intent.priority === 'automatic' && active && active.phase === intent.phase) return active.promise as Promise<T>;
    const queuedAuto =
      intent.priority === 'automatic'
        ? this.waiting.find(
            (entry) =>
              this.slot(entry.key, entry.lane) === slot &&
              entry.priority === 'automatic' &&
              entry.phase === intent.phase,
          )
        : undefined;
    if (queuedAuto)
      return new Promise<T>((resolve, reject) => {
        const originalResolve = queuedAuto.resolve,
          originalReject = queuedAuto.reject;
        queuedAuto.resolve = (value) => {
          originalResolve(value);
          resolve(value as T);
        };
        queuedAuto.reject = (error) => {
          originalReject(error);
          reject(error);
        };
      });
    return new Promise<T>((resolve, reject) => {
      this.waiting.push({
        key,
        lane,
        priority: intent.priority,
        phase: intent.phase,
        ...(intent.signal ? { signal: intent.signal } : {}),
        run: operation,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.drain();
    });
  }

  private drain(): void {
    // Each queue with work waiting: a lane, or one account's queue on a per-account lane (Slack's).
    for (const lane of new Set(this.waiting.map((item) => item.lane))) {
      if (this.lanes.has(lane)) continue;
      // User requests precede boot and automatic checks, while preserving FIFO
      // among requests of the same priority and their window/activation intent.
      const rank = (priority: RunIntent['priority']): number =>
        priority === 'manual' ? 0 : priority === 'boot' ? 1 : 2;
      let choice = -1;
      for (let i = 0; i < this.waiting.length; i++) {
        const item = this.waiting[i]!;
        if (item.lane !== lane || this.busy.has(this.slot(item.key, item.lane))) continue;
        if (choice < 0 || rank(item.priority) < rank(this.waiting[choice]!.priority)) choice = i;
      }
      if (choice < 0) continue;
      const item = this.waiting.splice(choice, 1)[0]!;
      if (item.signal?.aborted) {
        item.reject(item.signal.reason ?? new Error('aborted'));
        this.drain();
        continue;
      }
      this.lanes.add(lane);
      let result: Promise<unknown>;
      try {
        result = Promise.resolve(item.run());
      } catch (error) {
        result = Promise.reject(error);
      }
      const slot = this.slot(item.key, item.lane);
      this.busy.set(slot, { promise: result, phase: item.phase });
      void result.then(item.resolve, item.reject).finally(() => {
        if (this.busy.get(slot)?.promise === result) this.busy.delete(slot);
        this.lanes.delete(lane);
        this.drain();
      });
    }
  }
}

/**
 * The ONE execution key of a store-wide source: every account of the Mail
 * store, or the Notes store of the Apple Account, runs under it. The scheduler
 * (`SourceModule.scheduledKey`), the coordinator (`backfillExecutionKey`) and
 * the module's `stopScheduled` all use it, so one exact key drops queued,
 * scheduled and running work alike. Brief reads one store per source, and the
 * local lane runs one operation at a time, so the store's path (the user's
 * index, an override or the fixture) is not part of the key.
 */
export function storeExecutionKey(kind: 'apple-mail' | 'apple-notes'): string {
  return `${kind}-store`;
}

export function backfillExecutionKey(spec: BackfillSpec): { key: string; lane: LaneQueue } {
  if (
    ((spec.kind === 'outlook-mail' || spec.kind === 'gmail') && spec.step === 'files') ||
    (spec.kind === 'apple-mail' && spec.sourceModel.step === 'files')
  ) {
    const key = sourceExecutionKey(spec);
    return { key, lane: `mail-files:${key}` };
  }
  // The runs that are not a source kind's own carry their own lane: WhatsApp's
  // and Slack's downloads (their own key and lane, so they never wait behind a
  // check or an older-history request). Slack's lanes are one queue per
  // workspace (laneQueue).
  if (spec.kind === 'whatsapp' && spec.step === 'files')
    return { key: `whatsapp:files:${spec.sourceAccount.id}`, lane: 'whatsapp-files' };
  if (spec.kind === 'slack' && (spec.step === 'files' || spec.step === 'free-files'))
    return { key: `slack:files:${spec.sourceAccount.id}`, lane: laneQueue('slack-files', spec.sourceAccount.id) };
  if (spec.kind === 'slack' && (spec.step === 'emoji' || spec.step === 'emoji-files'))
    return { key: `slack:emoji:${spec.sourceAccount.id}`, lane: laneQueue('slack-emoji', spec.sourceAccount.id) };
  // Every other spec is a source kind's, on that kind's lane (SOURCE_SYNC_LANE), per account where the lane is.
  return {
    key: sourceExecutionKey(spec),
    lane: laneQueue(SOURCE_SYNC_LANE[spec.kind], 'sourceAccount' in spec ? spec.sourceAccount.id : undefined),
  };
}

function sourceExecutionKey(spec: BackfillSpec): string {
  switch (spec.kind) {
    case 'apple-mail':
    case 'apple-notes':
      return storeExecutionKey(spec.kind);
    case 'apple-contacts':
      return `apple-contacts:${spec.sourceModel.accountId}`;
    // A vault's checks and relabels share its key (D95); a WhatsApp check and its
    // older-history requests share the scheduler's `whatsapp:<id>`.
    default:
      return `${spec.kind}:${spec.sourceAccount.id}`;
  }
}
