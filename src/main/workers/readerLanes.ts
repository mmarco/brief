import type { ReadLane } from '../../shared/web/ipc/readIntent';
import type { ReaderPort } from './reader-protocol';
import type { ReaderClient } from './reader-client';

/** Independent queues/processes, sharing the existing readonly worker implementation. */
export class ReaderLanes {
  private readonly clients: Record<ReadLane, ReaderClient>;

  constructor(makeClient: (lane: ReadLane) => ReaderClient) {
    this.clients = { foreground: makeClient('foreground'), background: makeClient('background') };
  }

  get(lane: ReadLane): ReaderPort {
    return this.clients[lane];
  }

  async stop(): Promise<void> {
    const results = await Promise.allSettled(Object.values(this.clients).map((client) => client.stop()));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
}
