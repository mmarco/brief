import { AsyncLocalStorage } from 'node:async_hooks';
import type { ReadLane } from '../../shared/web/ipc/readIntent';

const context = new AsyncLocalStorage<ReadLane>();
export const currentReadLane = (): ReadLane => context.getStore() ?? 'foreground';
export const runWithReadLane = <T>(lane: ReadLane, fn: () => T): T => context.run(lane, fn);
