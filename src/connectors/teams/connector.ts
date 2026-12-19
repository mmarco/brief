import type { Connector, BackfillOptions } from '../types';
import type { TeamsBatch } from '../../source/teamsBatch';
import { withTeamsIdentity, type TeamsIdentity } from './identity';

type Mode = 'backfill' | 'refresh';
/** The worker supplies an account-bound lease and only read operations proven to preserve receipts. */
export interface TeamsReadPort {
  identity: () => Promise<TeamsIdentity | null>;
  current: () => boolean;
  checkpoint: (stream: string) => string | null;
  streams: (mode: Mode, since?: Date) => Promise<string[]>;
  page: (
    stream: string,
    cursor: string | null,
    mode: Mode,
    since?: Date,
  ) => Promise<{ batch: TeamsBatch; more: boolean; unsupported: number }>;
}

export class TeamsConnector implements Connector<TeamsBatch> {
  readonly id: string;
  readonly source = 'teams';
  readonly defaultContext = 'work';
  constructor(
    private readonly accountKey: string,
    private readonly port: TeamsReadPort,
  ) {
    this.id = 'microsoft-teams:' + accountKey;
  }
  private verified<T>(run: () => Promise<T>) {
    return withTeamsIdentity(
      { provider: 'microsoft', accountKey: this.accountKey },
      () => this.port.identity(),
      () => this.port.current(),
      run,
    );
  }
  async initialize() {
    await this.verified(async () => undefined);
  }
  backfill(options: BackfillOptions = {}) {
    return this.walk('backfill', options.since);
  }
  watch() {
    return this.walk('refresh');
  }

  private async *walk(mode: Mode, since?: Date): AsyncGenerator<TeamsBatch, void> {
    const streams = await this.verified(() => this.port.streams(mode, since));
    for (const stream of new Set(streams)) {
      const seen = new Set<string>();
      let cursor = this.port.checkpoint(stream);
      if (cursor !== null) seen.add(cursor);
      while (true) {
        const { batch, more, unsupported } = await this.verified(() => this.port.page(stream, cursor, mode, since));
        if (unsupported !== 0 || typeof more !== 'boolean') throw new Error('teams-incomplete-page');
        if (
          !this.port.current() ||
          batch.accountKey !== this.accountKey ||
          batch.stream !== stream ||
          batch.previous !== cursor ||
          !batch.next ||
          seen.has(batch.next)
        )
          throw new Error('teams-cursor');
        yield batch;
        if (!this.port.current() || this.port.checkpoint(stream) !== batch.next) throw new Error('teams-uncommitted');
        if (!more) break;
        cursor = batch.next;
        seen.add(cursor);
      }
    }
  }
}
